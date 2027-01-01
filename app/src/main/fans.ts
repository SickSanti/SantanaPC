import fs from 'node:fs';
import path from 'node:path';
import { CONFLICT_EXES, detectConflicts, type DetectedConflict } from '../shared/conflicts';
import {
  clamp,
  curveFor,
  DEFAULT_COOLDOWN,
  defaultSource,
  evalCurve,
  floorFor,
  isManaged,
  sanitizeCurve,
  stepSmoothing,
  type AppRule,
  type ChannelConfig,
  type CurveProfile,
  type FanConfig,
  type FanProfile,
  type FanRole,
  type FanSource,
  type FanState,
  type FanView,
  type SmoothState,
} from '../shared/fans';
import { extractMetrics } from '../shared/metrics';
import { RGB_CONFLICT_EXES } from '../shared/rgb';
import type { Calibration, FansMessage, SnapshotMessage } from '../shared/protocol';
import { fullscreenActive } from './notify';
import type { SidecarManager } from './sidecar';

/*
  Pętla sterowania wentylatorami (proces główny, co próbkę ~1 s).
  Sidecar tylko wykonuje polecenia i pilnuje bezpieczeństwa (watchdog 6 s, awaria termiczna, powrót do BIOS przy wyjściu).

  Płynność (od 1.1 osobno dla każdego kanału): temperatura źródła wygładzana z czasem reakcji τ (w górę τ/2, w dół 2τ)
  i z histerezą H (zwalnia dopiero po spadku o H °C). Dalej jak dotąd: moc rośnie do 10%/s, spada do 2%/s,
  drobne spadki (< 2%) są ignorowane.

  Profile automatyczne: reguła „program.exe → profil” albo „dowolna aplikacja pełnoekranowa → profil”.
  Po zamknięciu programu profil podstawowy wraca dopiero po czasie schłodzenia (domyślnie 20 s).
  Ręczna zmiana profilu w trakcie wygrywa — reguła tego programu ożyje dopiero po jego ponownym uruchomieniu.
*/

const ROLES: FanRole[] = ['cpu', 'case', 'gpu', 'pump', 'none'];
const SOURCES: FanSource[] = ['cpu', 'gpu', 'max', 'custom'];
const PROFILES: FanProfile[] = ['bios', 'quiet', 'balanced', 'performance'];
const SKIP_SENSOR = /Distance to TjMax|Limit|Warning|Critical|Resolution|Max$|Average$/i;

export class FanManager {
  private readonly file: string;
  private cfg: FanConfig = { profile: 'bios', channels: {} };
  private meta: FansMessage | null = null;
  private live = new Map<string, { rpm: number | null; duty: number | null }>();
  private sent = new Map<string, number>();
  private targets = new Map<string, number>();
  private cal = new Map<string, Calibration>();
  private smooth = new Map<string, SmoothState>();
  private lastT = 0;
  private cpu: number | null = null;
  private gpu: number | null = null;
  private paused = false;
  private resumeTimer?: NodeJS.Timeout;
  private pendingCal = new Map<string, NodeJS.Timeout>();
  private games: string[] = [];
  private hotter = new Map<string,string>();
  watchGames(names: string[]) {
    this.games = names;
    this.sendWatch();
  }
  private mode: 'safe' | 'full' | null = null;
  private pid: number | null = null;
  private lastEvent: FanState['lastEvent'] = null;
  private auto: FanState['auto'] = null;
  /** Wyzwalacz wyłączony ręczną zmianą profilu — do czasu, aż zniknie. */
  private suppressed: string | null = null;
  private conflicts: DetectedConflict[] = [];
  private tempSensors: FanState['tempSensors'] = [];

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
      if (Array.isArray(raw.rules)) this.cfg.rules = raw.rules.map(sanitizeRule).filter(Boolean) as AppRule[];
      if (raw.fullscreen && PROFILES.includes(raw.fullscreen.profile)) this.cfg.fullscreen = { enabled: !!raw.fullscreen.enabled, profile: raw.fullscreen.profile };
      if (typeof raw.cooldownSec === 'number') this.cfg.cooldownSec = clamp(Math.round(raw.cooldownSec), 0, 600);
    } catch {
      /* pierwszy start */
    }
    sidecar.on('fans', (m) => {
      this.meta = m;
      this.emit();
    });
    sidecar.on('calibration', (c) => {
      clearTimeout(this.pendingCal.get(c.id));
      this.pendingCal.delete(c.id);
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
        for (const [id, c] of this.cal) if (c.phase === 'running') {
          clearTimeout(this.pendingCal.get(id));
          this.pendingCal.delete(id);
          this.cal.set(id, { ...c, phase: 'error', message: 'Przerwano połączenie z modułem.' });
        }
        this.sent.clear();
        this.meta = null;
        this.live.clear();
        this.hotter.clear();
        this.emit();
        if (pid) this.sendWatch();
      }
      this.mode = st.hello?.mode ?? null;
    });
  }

  /** Profil faktycznie działający (automatyczny albo podstawowy). */
  get profile(): FanProfile {
    return this.auto?.profile ?? this.cfg.profile;
  }

  get autoTrigger(): string | null {
    return this.auto?.trigger ?? null;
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

  /**
   * Sidecar raportuje w każdej próbce, które z tych procesów działają. Komenda `watch` zastępuje CAŁĄ listę,
   * więc to jedyne miejsce, które ją wysyła: reguły profili + programy od wentylatorów + programy od RGB (RgbManager).
   */
  private sendWatch() {
    const names = [...new Set([...(this.cfg.rules ?? []).map((r) => r.exe.toLowerCase()), ...this.games, ...CONFLICT_EXES, ...RGB_CONFLICT_EXES])];
    this.sidecar.send({ cmd: 'watch', names });
  }

  // ---------- pętla ----------

  onSnapshot(snap: SnapshotMessage) {
    const m = extractMetrics(snap);
    const dt = this.lastT ? (snap.t - this.lastT) / 1000 : 1;
    this.lastT = snap.t;
    // Do wyświetlania: dotychczasowe wygładzenie wspólne dla CPU i GPU.
    const ema = (prev: number | null, raw: number | null) => (raw == null ? null : prev == null ? raw : prev + (raw > prev ? 0.5 : 0.15) * (raw - prev));
    this.cpu = ema(this.cpu, m.cpu.temp);
    this.gpu = ema(this.gpu, m.gpu.temp);

    const sensors = new Map<string, number | null>();
    const temps: FanState['tempSensors'] = [];
    for (const h of snap.hardware)
      for (const s of h.sensors) {
        if (s.type === 'Fan' || s.type === 'Control') sensors.set(s.id, s.value);
        else if (s.type === 'Temperature') {
          sensors.set(s.id, s.value);
          if (!SKIP_SENSOR.test(s.name) && h.type !== 'Network') temps.push({ id: s.id, name: s.name, hardware: h.name, value: s.value });
        }
      }
    this.tempSensors = temps;
    for (const ch of this.meta?.channels ?? []) {
      const fanId = ch.fanSensorId ?? ch.id.replace('/control/', '/fan/');
      this.live.set(ch.id, { rpm: sensors.get(fanId) ?? null, duty: sensors.get(ch.id) ?? null });
    }

    // Temperatura każdego kanału: surowa wartość źródła → wygładzanie i histereza.
    for (const ch of this.meta?.channels ?? []) {
      const c = this.cfg.channels[ch.id];
      if (!c?.role) continue;
      const raw = this.rawTemp(c, m.cpu.temp, m.gpu.temp, sensors);
      if (raw != null && (c.source ?? defaultSource(c.role)) === 'max')
        this.hotter.set(ch.id, raw === m.cpu.temp ? 'CPU' : 'GPU');
      else this.hotter.delete(ch.id);
      this.smooth.set(ch.id, stepSmoothing(this.smooth.get(ch.id) ?? { smooth: null, eff: null }, raw, dt, c));
    }

    const running = snap.running ?? [];
    this.conflicts = detectConflicts(running);
    this.evalRules(running, snap.t);

    if (this.meta && !this.paused && !this.meta.emergency) this.control();
    this.emit();
  }

  private rawTemp(c: ChannelConfig, cpu: number | null, gpu: number | null, sensors: Map<string, number | null>): number | null {
    const src = c.source ?? defaultSource(c.role ?? 'case');
    if (src === 'cpu') return cpu;
    if (src === 'gpu') return gpu;
    if (src === 'custom') {
      const v = (c.sensors ?? []).map((id) => sensors.get(id)).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
      if (!v.length) return null; // żaden wybrany czujnik nie działa → BIOS
      return c.sensorMode === 'avg' ? v.reduce((a, b) => a + b, 0) / v.length : Math.max(...v);
    }
    if (cpu == null) return null; // „cieplejszy” bez procesora byłby mylący
    return Math.max(cpu, gpu ?? 0);
  }

  private evalRules(running: string[], now: number) {
    const set = new Set(running);
    let trigger: { key: string; profile: FanProfile } | null = null;
    for (const r of this.cfg.rules ?? []) {
      if (r.enabled && set.has(r.exe.toLowerCase())) {
        trigger = { key: r.exe, profile: r.profile };
        break;
      }
    }
    if (!trigger && this.cfg.fullscreen?.enabled && fullscreenActive()) trigger = { key: 'aplikacja pełnoekranowa', profile: this.cfg.fullscreen.profile };

    if (this.suppressed && trigger?.key !== this.suppressed) this.suppressed = null;
    if (trigger && trigger.key === this.suppressed) trigger = null;

    const before = this.profile;
    if (trigger) {
      this.auto = { profile: trigger.profile, trigger: trigger.key, revertAt: null };
    } else if (this.auto) {
      // Czas schłodzenia: gorący układ nie zostaje nagle z cichymi wentylatorami.
      if (this.auto.revertAt === null) this.auto = { ...this.auto, revertAt: now + (this.cfg.cooldownSec ?? DEFAULT_COOLDOWN) * 1000 };
      else if (now >= this.auto.revertAt) this.auto = null;
    }
    if (this.profile !== before) this.profileChanged();
  }

  /** Zmiana profilu działającego: BIOS = oddajemy wszystko od razu. */
  private profileChanged() {
    if (this.profile === 'bios') {
      this.sidecar.send({ cmd: 'fanAutoAll' });
      this.sent.clear();
    }
    this.onProfile(this.profile);
  }

  private channelTemp(id: string): number | null {
    return this.smooth.get(id)?.eff ?? null;
  }

  private control() {
    const profile = this.profile;
    let any = false;
    this.targets.clear();
    for (const ch of this.meta!.channels) {
      const c = this.cfg.channels[ch.id];
      const t = c ? this.channelTemp(ch.id) : null;
      if (ch.busy) continue;
      if (!c || !isManaged(c, profile) || t == null) {
        if (this.sent.has(ch.id)) {
          if (this.sidecar.send({ cmd: 'fanAuto', id: ch.id })) this.sent.delete(ch.id);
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
        if (this.sidecar.send({ cmd: 'fanSet', id: ch.id, duty: next })) this.sent.set(ch.id, next);
      }
    }
    if (any) this.sidecar.send({ cmd: 'fanKeepalive' });
  }

  // ---------- polecenia z interfejsu ----------

  setProfile(p: unknown) {
    if (!PROFILES.includes(p as FanProfile)) return;
    const before = this.profile;
    this.cfg.profile = p as FanProfile;
    // Ręczna zmiana wygrywa z regułą, dopóki jej program działa.
    if (this.auto) {
      this.suppressed = this.auto.revertAt === null ? this.auto.trigger : null;
      this.auto = null;
    }
    this.save();
    if (this.profile !== before || p === 'bios') this.profileChanged();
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
    if (typeof p.hysteresis === 'number' && Number.isFinite(p.hysteresis)) c.hysteresis = clamp(Math.round(p.hysteresis * 2) / 2, 0, 10);
    if (typeof p.response === 'number' && Number.isFinite(p.response)) c.response = clamp(Math.round(p.response * 2) / 2, 1, 10);
    if (Array.isArray(p.sensors)) c.sensors = p.sensors.filter((s): s is string => typeof s === 'string').slice(0, 8);
    if (p.sensorMode === 'max' || p.sensorMode === 'avg') c.sensorMode = p.sensorMode;
    this.smooth.delete(id); // nowe źródło / parametry — wygładzanie od nowa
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

  /** Reguły profili automatycznych, pełny ekran i czas schłodzenia. */
  setAuto(patch: unknown) {
    if (!patch || typeof patch !== 'object') return;
    const p = patch as Record<string, unknown>;
    if (Array.isArray(p.rules)) {
      const seen = new Set<string>();
      this.cfg.rules = (p.rules.map(sanitizeRule).filter(Boolean) as AppRule[]).filter((r) => !seen.has(r.exe.toLowerCase()) && seen.add(r.exe.toLowerCase())).slice(0, 30);
      this.sendWatch();
    }
    if (p.fullscreen && typeof p.fullscreen === 'object') {
      const f = p.fullscreen as Record<string, unknown>;
      this.cfg.fullscreen = { enabled: !!f.enabled, profile: PROFILES.includes(f.profile as FanProfile) ? (f.profile as FanProfile) : 'performance' };
    }
    if (typeof p.cooldownSec === 'number' && Number.isFinite(p.cooldownSec)) this.cfg.cooldownSec = clamp(Math.round(p.cooldownSec), 0, 600);
    this.save();
    this.emit();
  }

  async listProcesses(): Promise<string[]> {
    const wait = this.sidecar.waitFor('processes', () => true, 5000);
    if (!this.sidecar.send({ cmd: 'listProcesses' })) return [];
    return (await wait)?.names ?? [];
  }

  calibrate(id: unknown) {
    if (typeof id !== 'string') return;
    if (this.cal.get(id)?.phase === 'running') return;
    const ok = this.sidecar.send({ cmd: 'fanCalibrate', id });
    this.cal.set(id, { id, phase: ok ? 'running' : 'error', progress: 0, points: [], stopDuty: null, startDuty: null, maxRpm: null,
      message: ok ? 'Oczekiwanie na potwierdzenie…' : 'Brak połączenia. Spróbuj ponownie.' });
    if (ok) {
      this.sent.delete(id);
      this.pendingCal.set(id, setTimeout(() => {
        this.pendingCal.delete(id);
        const c = this.cal.get(id);
        if (c) this.cal.set(id, { ...c, phase: 'error', message: 'Brak potwierdzenia. Sprawdź stan kanału.' });
        this.emit();
      }, 20_000)); // pierwszy pomiar trwa ok. 7 s, a na złączu bez wcześniejszych obrotów ok. 12 s
    }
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
    clearTimeout(this.resumeTimer);
    this.paused = true;
    this.sidecar.send({ cmd: 'fanAutoAll' });
    this.sent.clear();
  }

  resume(afterMs = 5000) {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => (this.paused = false), afterMs);
  }

  // ---------- stan ----------

  state(): FanState {
    const meta = this.meta;
    const profile = this.profile;
    const channels: FanView[] = (meta?.channels ?? []).map((ch) => {
      const config = this.cfg.channels[ch.id] ?? {};
      const live = this.live.get(ch.id);
      const managed = isManaged(config, profile) && this.sent.has(ch.id);
      return {
        ...ch,
        rpm: live ? live.rpm : ch.rpm,
        duty: live?.duty ?? ch.duty,
        config,
        managed,
        sampleAt: this.lastT, hotter: this.hotter.get(ch.id),
        sentDuty: managed ? this.sent.get(ch.id) ?? null : null,
        target: managed ? (this.targets.get(ch.id) ?? null) : null,
        sourceTemp: this.channelTemp(ch.id),
        calibration: this.cal.get(ch.id) ?? config.calibration ?? null,
      };
    });
    let note: string | null = null;
    if (this.mode === 'safe') note = 'Tryb Anti-Cheat: dostępne są tylko wentylatory karty graficznej. Wentylatory płyty głównej wymagają trybu Pełnego.';
    else if (meta && this.cpu == null && channels.some((c) => c.kind === 'board')) note = 'Brak odczytu temperatury procesora — wentylatory płyty zostają pod kontrolą BIOS.';
    return {
      available: !!meta && meta.channels.length > 0,
      note,
      profile,
      channels,
      emergency: meta?.emergency ?? false,
      recoveredFromCrash: meta?.recoveredFromCrash ?? false,
      cpuTemp: this.cpu == null ? null : Math.round(this.cpu * 10) / 10,
      gpuTemp: this.gpu == null ? null : Math.round(this.gpu * 10) / 10,
      lastEvent: this.lastEvent,
      baseProfile: this.cfg.profile,
      auto: this.auto,
      rules: this.cfg.rules ?? [],
      fullscreen: this.cfg.fullscreen ?? { enabled: false, profile: 'performance' },
      cooldownSec: this.cfg.cooldownSec ?? DEFAULT_COOLDOWN,
      conflicts: this.conflicts,
      tempSensors: this.tempSensors,
    };
  }

  private emit() {
    this.push(this.state());
  }
}

function sanitizeRule(r: unknown): AppRule | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  const exe = typeof x.exe === 'string' ? x.exe.trim().split(/[\\/]/).pop()! : '';
  if (!/^[^<>:"|?*]{1,80}\.exe$/i.test(exe)) return null;
  return { exe, profile: PROFILES.includes(x.profile as FanProfile) ? (x.profile as FanProfile) : 'performance', enabled: x.enabled !== false };
}
