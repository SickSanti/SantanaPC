import fs from 'node:fs';
import path from 'node:path';
import type { AuditReport } from '../shared/audit';
import type { DiagReport } from '../shared/diag';
import { judgeDisk, HEALTH_LABEL } from '../shared/disks';
import { HISTORY_KEYS, type HistoryPoint } from '../shared/metrics';
import type { Disk } from '../shared/protocol';
import type { PcSnapshot, SnapshotSummary } from '../shared/snapshots';

/*
  Migawki „Przed / Po” w %APPDATA%\SantanaPC\snapshots\<id>.json (najwyżej 50, każda kilka KB).
  Migawka zbiera: system i sterowniki, średnie z ostatniej minuty, liczniki SMART, stabilność z 30 dni i audyt.
*/

const MAX = 50;
const STABILITY_DAYS = 30;
const IDLE_WINDOW_MS = 60_000;

export interface SnapshotContext {
  appVersion: string;
  mode: string | null;
  history: HistoryPoint[];
  disks: Disk[] | null;
  scan: (days: number) => Promise<DiagReport>;
  audit: () => Promise<AuditReport>;
}

export class SnapshotStore {
  private readonly dir: string;

  constructor(userData: string) {
    this.dir = path.join(userData, 'snapshots');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** Buduje migawkę bieżącego stanu (bez zapisu — także do porównania „z teraz”). */
  async build(name: string, ctx: SnapshotContext): Promise<PcSnapshot> {
    const [report, audit] = await Promise.all([ctx.scan(STABILITY_DAYS).catch(() => null), ctx.audit().catch(() => null)]);
    const now = Date.now();
    const recent = ctx.history.filter((p) => p.t >= now - IDLE_WINDOW_MS);
    const avg = (key: (typeof HISTORY_KEYS)[number]) => {
      const i = HISTORY_KEYS.indexOf(key);
      const v = recent.map((p) => p.v[i]).filter((x): x is number => x !== null && Number.isFinite(x));
      return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
    };
    const cpuLoad = avg('cpuLoad');
    const gpuLoad = avg('gpuLoad');
    const sys = report?.system;

    return {
      id: `${new Date(now).toISOString().replace(/[:.]/g, '-')}`,
      name: name.trim().slice(0, 80) || 'Migawka',
      createdAt: now,
      appVersion: ctx.appVersion,
      mode: ctx.mode,
      system: {
        os: sys?.os ?? null,
        cpu: sys?.cpu ?? null,
        microcode: sys?.microcode ?? null,
        board: sys?.board ?? null,
        bios: sys?.bios ?? null,
        gpus: sys?.gpus ?? [],
        ramGB: sys?.ram.totalGB ?? null,
        ramMTs: sys?.ram.speedMTs ?? null,
      },
      idle: {
        seconds: recent.length,
        busy: (cpuLoad ?? 0) > 20 || (gpuLoad ?? 0) > 25,
        cpuTemp: avg('cpuTemp'),
        cpuLoad,
        cpuPower: avg('cpuPower'),
        gpuTemp: avg('gpuTemp'),
        gpuLoad,
        gpuPower: avg('gpuPower'),
        ramLoad: avg('ramLoad'),
      },
      disks: (ctx.disks ?? []).map((d) => ({
        key: d.key,
        name: d.name,
        health: HEALTH_LABEL[judgeDisk(d).health],
        temperature: d.temperature,
        lifeRemainingPct: d.lifeRemainingPct,
        reallocated: d.reallocated,
        pending: d.pending,
        uncorrectable: d.uncorrectable,
        mediaErrors: d.mediaErrors,
        crcErrors: d.crcErrors,
        unsafeShutdowns: d.unsafeShutdowns,
        powerOnHours: d.powerOnHours,
      })),
      stability: { days: STABILITY_DAYS, counts: report?.counts ?? null },
      audit: (audit?.items ?? []).map((x) => ({ id: x.id, title: x.title, verdict: x.verdict, value: x.value })),
    };
  }

  save(s: PcSnapshot) {
    fs.writeFileSync(path.join(this.dir, `${s.id}.json`), JSON.stringify(s));
    for (const f of this.files().slice(MAX)) fs.rmSync(path.join(this.dir, f), { force: true });
  }

  private files() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
  }

  list(): SnapshotSummary[] {
    const out: SnapshotSummary[] = [];
    for (const f of this.files()) {
      try {
        const s: PcSnapshot = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        out.push({ id: s.id, name: s.name, createdAt: s.createdAt });
      } catch {
        /* uszkodzony plik */
      }
    }
    return out;
  }

  get(id: string): PcSnapshot | null {
    if (!/^[\w-]+$/.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  rename(id: string, name: string) {
    const s = this.get(id);
    if (!s) return;
    s.name = name.trim().slice(0, 80) || s.name;
    fs.writeFileSync(path.join(this.dir, `${s.id}.json`), JSON.stringify(s));
  }

  remove(id: string) {
    if (/^[\w-]+$/.test(id)) fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
  }
}
