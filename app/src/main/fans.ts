import fs from 'node:fs';
import path from 'node:path';
import {
  curveFor,
  defaultSource,
  evalCurve,
  floorFor,
  isManaged,
  sanitizeCurve,
  type ChannelConfig,
  type CurveProfile,
  type FanConfig,
  type FanProfile,
  type FanRole,
  type FanSource,
  type FanState,
  type FanView,
} from '../shared/fans';
import { extractMetrics } from '../shared/metrics';
import type { Calibration, FansMessage, SnapshotMessage } from '../shared/protocol';
import type { SidecarManager } from './sidecar';

/*
  Pętla sterowania wentylatorami (proces główny, co próbkę ~1 s).
  Sidecar tylko wykonuje polecenia i pilnuje bezpieczeństwa (watchdog 6 s, awaria termiczna, powrót do BIOS przy wyjściu).

  Płynność: temperatura wygładzana (szybko w górę, powoli w dół), moc rośnie do 10%/s, spada do 2%/s,
  a drobne spadki (< 2%) są ignorowane — wentylator nie „pływa” przy skokach temperatury procesora.
*/

const ROLES: FanRole[] = ['cpu', 'case', 'gpu', 'pump', 'none'];
const SOURCES: FanSource[] = ['cpu', 'gpu', 'max'];
const PROFILES: FanProfile[] = ['bios', 'quiet', 'balanced', 'performance'];

export class FanManager {
  private readonly file: string;
  private cfg: FanConfig = { profile: 'bios', channels: {} };
  private meta: FansMessage | null = null;
  private live = new Map<string, { rpm: number | null; duty: number | null }>();
  private sent = new Map<string, number>();
  private targets = new Map<string, number>();
  private cal = new Map<string, Calibration>();
  private cpu: number | null = null;
  private gpu: number | null = null;
  private paused = false;
  private mode: 'safe' | 'full' | null = null;
  private pid: number | null = null;
  private lastEvent: FanState['lastEvent'] = null;

  constructor(
    userData: string,
    private readonly sidecar: SidecarManager,
    private readonly push: (s: FanState) => void,
    private readonly onProfile: (p: FanProfile) => void,
  ) {
    this.file = path.join(userData, 'fans.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, ''));
      if (PROFILES.includes(raw.profile)) this.cfg.profile = raw.profile;
      if (raw.channels && typeof raw.channels === 'object') this.cfg.channels = raw.channels;
    } catch {
      /* pierwszy start */
    }
    sidecar.on('fans', (m) => {
      this.meta = m;
      this.emit();
    });
    sidecar.on('calibration', (c) => {
      this.cal.set(c.id, c);
      if (c.phase === 'done') {
        this.channel(c.id).calibration = { ...c, points: c.points };
        this.save();
      }
      this.sent.delete(c.id); // po kalibracji sidecar oddał kanał BIOS-owi — krzywa nałoży się od nowa
      this.emit();
    });
    sidecar.on('fanEvent', (e) => {
      this.lastEvent = { kind: e.kind, message: e.message, at: Date.now() };
      // Watchdog oddał kanały BIOS-owi, a awaria ustawiła 100% — w obu przypadkach nasze „ostatnio wysłane” jest nieaktualne.
      if (e.kind === 'watchdog' || e.kind === 'emergency') this.sent.clear();
      this.emit();
    });
    sidecar.on('status', (st) => {
      const pid = st.hello?.pid ?? null;
      if (pid !== this.pid) {
        // Nowy proces sidecara: nie wie nic o naszych ustawieniach.
        this.pid = pid;
        this.sent.clear();
        this.meta = null;
      }
      this.mode = st.hello?.mode ?? null;
    });
  }

  get profile() {
    return this.cfg.profile;
  }

  private channel(id: string): ChannelConfig {
    return (this.cfg.channels[id] ??= {});
  }

  private save() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 1));
      fs.renameSync(tmp, this.file);
    } catch {
      /* nic */
    }
  }

  // ---------- pętla ----------

  onSnapshot(snap: SnapshotMessage) {
    const m = extractMetrics(snap);
    const ema = (prev: number | null, raw: number | null) => (raw == null ? null : prev == null ? raw : prev + (raw > prev ? 0.5 : 0.15) * (raw - prev));
    this.cpu = ema(this.cpu, m.cpu.temp);
    this.gpu = ema(this.gpu, m.gpu.temp);

    const sensors = new Map<string, number | null>();
    for (const h of snap.hardware) for (const s of h.sensors) if (s.type === 'Fan' || s.type === 'Control') sensors.set(s.id, s.value);
    for (const ch of this.meta?.channels ?? []) {
      const fanId = ch.fanSensorId ?? ch.id.replace('/control/', '/fan/');
      this.live.set(ch.id, { rpm: sensors.get(fanId) ?? null, duty: sensors.get(ch.id) ?? null });
    }

    if (this.meta && !this.paused && !this.meta.emergency) this.control();
    this.emit();
  }

  private temp(src: FanSource): number | null {
    if (src === 'cpu') return this.cpu;
    if (src === 'gpu') return this.gpu;
    if (this.cpu == null) return null; // „cieplejszy” bez procesora byłby mylący
    return Math.max(this.cpu, this.gpu ?? 0);
  }

  private control() {
    const profile = this.cfg.profile;
    let any = false;
    this.targets.clear();
    for (const ch of this.meta!.channels) {
      const c = this.cfg.channels[ch.id];
      const t = c ? this.temp(c.source ?? defaultSource(c.role ?? 'case')) : null;
      if (ch.busy) continue;
      if (!c || !isManaged(c, profile) || t == null) {
        if (this.sent.has(ch.id)) {
          this.sidecar.send({ cmd: 'fanAuto', id: ch.id });
          this.sent.delete(ch.id);
        }
        continue;
      }
      any = true;
      const floor = floorFor(ch, c);
      const target = Math.min(ch.max, Math.max(floor, evalCurve(curveFor(c, profile as CurveProfile), t)));
      this.targets.set(ch.id, Math.round(target));
      const prev = this.sent.get(ch.id) ?? this.live.get(ch.id)?.duty ?? target;
      let next: number;
      if (target > prev) next = Math.min(target, prev + 10);
      else if (prev - target < 2) next = prev;
      else next = Math.max(target, prev - 2);
      next = Math.round(next);
      if (!this.sent.has(ch.id) || Math.abs(next - this.sent.get(ch.id)!) >= 1) {
        this.sidecar.send({ cmd: 'fanSet', id: ch.id, duty: next });
        this.sent.set(ch.id, next);
      }
    }
    if (any) this.sidecar.send({ cmd: 'fanKeepalive' });
  }

  // ---------- polecenia z interfejsu ----------

  setProfile(p: unknown) {
    if (!PROFILES.includes(p as FanProfile)) return;
    this.cfg.profile = p as FanProfile;
    this.save();
    if (p === 'bios') {
      this.sidecar.send({ cmd: 'fanAutoAll' });
      this.sent.clear();
    }
    this.onProfile(this.cfg.profile);
    this.emit();
  }

  setChannel(id: unknown, patch: unknown) {
    if (typeof id !== 'string' || !patch || typeof patch !== 'object') return;
    const p = patch as Record<string, unknown>;
    const c = this.channel(id);
    if (typeof p.name === 'string') c.name = p.name.trim().slice(0, 40) || undefined;
    if (ROLES.includes(p.role as FanRole)) {
      c.role = p.role as FanRole;
      c.source = defaultSource(c.role);
    }
    if (SOURCES.includes(p.source as FanSource)) c.source = p.source as FanSource;
    this.save();
    this.emit();
  }

  setCurve(id: unknown, profile: unknown, points: unknown) {
    if (typeof id !== 'string' || !['quiet', 'balanced', 'performance'].includes(profile as string)) return;
    const c = this.channel(id);
    c.curves ??= {};
    if (points === null) delete c.curves[profile as CurveProfile];
    else {
      const ok = sanitizeCurve(points);
      if (!ok) return;
      c.curves[profile as CurveProfile] = ok;
    }
    this.save();
    this.emit();
  }

  calibrate(id: unknown) {
    if (typeof id !== 'string') return;
    this.cal.set(id, { id, phase: 'running', progress: 0, points: [], stopDuty: null, startDuty: null, maxRpm: null, message: 'Rozkręcam wentylator…' });
    this.sent.delete(id);
    this.sidecar.send({ cmd: 'fanCalibrate', id });
    this.emit();
  }

  cancelCalibration() {
    this.sidecar.send({ cmd: 'fanCancelCalibration' });
  }

  identify(id: unknown) {
    if (typeof id === 'string') this.sidecar.send({ cmd: 'fanIdentify', id });
  }

  /** Uśpienie / zamykanie: wszystko do BIOS. */
  release() {
    this.paused = true;
    this.sidecar.send({ cmd: 'fanAutoAll' });
    this.sent.clear();
  }

  resume(afterMs = 5000) {
    setTimeout(() => (this.paused = false), afterMs);
  }

  // ---------- stan ----------

  state(): FanState {
    const meta = this.meta;
    const channels: FanView[] = (meta?.channels ?? []).map((ch) => {
      const config = this.cfg.channels[ch.id] ?? {};
      const live = this.live.get(ch.id);
      const managed = isManaged(config, this.cfg.profile) && this.sent.has(ch.id);
      return {
        ...ch,
        rpm: live?.rpm ?? ch.rpm,
        duty: live?.duty ?? ch.duty,
        config,
        managed,
        target: managed ? (this.targets.get(ch.id) ?? null) : null,
        sourceTemp: this.temp(config.source ?? defaultSource(config.role ?? 'case')),
        calibration: this.cal.get(ch.id) ?? config.calibration ?? null,
      };
    });
    let note: string | null = null;
    if (this.mode === 'safe') note = 'Tryb Anti-Cheat: dostępne są tylko wentylatory karty graficznej. Wentylatory płyty głównej wymagają trybu Pełnego.';
    else if (meta && this.cpu == null && channels.some((c) => c.kind === 'board')) note = 'Brak odczytu temperatury procesora — wentylatory płyty zostają pod kontrolą BIOS.';
    return {
      available: !!meta && meta.channels.length > 0,
      note,
      profile: this.cfg.profile,
      channels,
      emergency: meta?.emergency ?? false,
      recoveredFromCrash: meta?.recoveredFromCrash ?? false,
      cpuTemp: this.cpu == null ? null : Math.round(this.cpu * 10) / 10,
      gpuTemp: this.gpu == null ? null : Math.round(this.gpu * 10) / 10,
      lastEvent: this.lastEvent,
    };
  }

  private emit() {
    this.push(this.state());
  }
}
