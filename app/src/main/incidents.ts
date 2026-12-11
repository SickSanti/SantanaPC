import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CrashEvent, Incident, IncidentSummary, RecorderData } from '../shared/types';

/*
  Incydenty: awaria systemu (BSOD, twardy reset, zawieszenie z resetem) + zapis czarnej skrzynki
  z ostatnich 2 minut przed nią. Dziennik System jest czytelny bez administratora (wevtutil).

  Szukamy po ostatniej próbce czarnej skrzynki:
   - Kernel-Power 41      — system uruchomił się ponownie bez czystego zamknięcia,
   - BugCheck 1001        — był BSOD (z kodem błędu); zapisany zrzut pamięci,
   - EventLog 6008        — poprzednie zamknięcie było nieoczekiwane.
  Zwykłe wyłączenie komputera z otwartą aplikacją NIE tworzy incydentu (brak tych zdarzeń).
*/

const MAX_INCIDENTS = 30;

export function bootTime(): number {
  return Date.now() - os.uptime() * 1000;
}

function wevtutil(query: string, count = 20): Promise<string> {
  return new Promise((resolve) => {
    execFile('wevtutil.exe', ['qe', 'System', `/q:${query}`, '/f:xml', `/c:${count}`, '/rd:true'], { windowsHide: true, maxBuffer: 4 << 20 }, (err, out) =>
      resolve(err ? '' : out),
    );
  });
}

function parseEvents(xml: string): CrashEvent[] {
  const out: CrashEvent[] = [];
  for (const m of xml.matchAll(/<Event [\s\S]*?<\/Event>/g)) {
    const e = m[0];
    const id = Number(/<EventID[^>]*>(\d+)<\/EventID>/.exec(e)?.[1]);
    const provider = /<Provider Name='([^']+)'/.exec(e)?.[1] ?? /<Provider Name="([^"]+)"/.exec(e)?.[1] ?? '';
    const time = Date.parse(/SystemTime='([^']+)'/.exec(e)?.[1] ?? /SystemTime="([^"]+)"/.exec(e)?.[1] ?? '');
    const data: Record<string, string> = {};
    const unnamed: string[] = [];
    for (const d of e.matchAll(/<Data(?: Name=['"]([^'"]+)['"])?>([^<]*)<\/Data>/g)) {
      if (d[1]) data[d[1]] = d[2];
      else unnamed.push(d[2]);
    }
    if (unnamed.length) data.param1 = unnamed[0];
    out.push({ id, provider, time, data, ...describe(id, provider, data) });
  }
  return out;
}

function hex(v: string | undefined): string | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? '0x' + n.toString(16).toUpperCase().padStart(8, '0') : v;
}

function describe(id: number, provider: string, data: Record<string, string>): { title: string; bugcheck: string | null } {
  if (id === 41 && /Kernel-Power/i.test(provider)) {
    const code = Number(data.BugcheckCode ?? 0);
    return {
      title: code ? 'Restart po błędzie krytycznym (BSOD)' : 'Twardy reset / zanik zasilania / zawieszenie',
      bugcheck: code ? hex(data.BugcheckCode) : null,
    };
  }
  if (id === 1001) {
    const code = /^(0x[0-9a-f]+)/i.exec(data.param1 ?? '')?.[1] ?? null;
    return { title: 'Niebieski ekran (BugCheck)', bugcheck: code };
  }
  if (id === 6008) return { title: 'Nieoczekiwane zamknięcie systemu', bugcheck: null };
  return { title: `Zdarzenie ${id}`, bugcheck: null };
}

/** Zdarzenia awarii od podanego momentu. */
export async function crashEventsSince(sinceMs: number): Promise<CrashEvent[]> {
  const iso = new Date(sinceMs).toISOString();
  const q = `*[System[(EventID=41 or EventID=1001 or EventID=6008) and TimeCreated[@SystemTime>='${iso}']]]`;
  return parseEvents(await wevtutil(q)).filter(
    (e) =>
      (e.id === 41 && /Kernel-Power/i.test(e.provider)) ||
      (e.id === 1001 && /BugCheck|WER-SystemErrorReporting/i.test(e.provider)) ||
      (e.id === 6008 && /EventLog/i.test(e.provider)),
  );
}

export class IncidentStore {
  private dir: string;
  constructor(baseDir: string) {
    this.dir = path.join(baseDir, 'incidents');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /**
   * Po nieczystym zakończeniu poprzedniej sesji: czy system się zrestartował i czy dziennik
   * pokazuje awarię? Jeśli tak — zapisujemy incydent z danymi czarnej skrzynki.
   */
  async checkPrevious(data: RecorderData | null): Promise<Incident | null> {
    if (!data || !data.t.length) return null;
    const last = data.t[data.t.length - 1];
    if (bootTime() < last) return null; // system działał dalej — padła tylko aplikacja
    const events = await crashEventsSince(last - 60_000);
    if (!events.length) return null; // zwykłe wyłączenie / restart
    return this.save({ kind: 'crash', lastSampleAt: last, events, data });
  }

  save(input: { kind: Incident['kind']; lastSampleAt: number; events: CrashEvent[]; data: RecorderData }): Incident {
    const at = input.events.length ? Math.min(...input.events.map((e) => e.time)) : input.lastSampleAt;
    const inc: Incident = {
      id: `${new Date(input.lastSampleAt).toISOString().replace(/[:.]/g, '-')}-${input.kind}`,
      kind: input.kind,
      at,
      lastSampleAt: input.lastSampleAt,
      events: input.events.sort((a, b) => a.time - b.time),
      data: input.data,
    };
    fs.writeFileSync(path.join(this.dir, `${inc.id}.json`), JSON.stringify(inc));
    this.prune();
    return inc;
  }

  private files() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
  }

  private prune() {
    for (const f of this.files().slice(MAX_INCIDENTS)) fs.rmSync(path.join(this.dir, f), { force: true });
  }

  list(): IncidentSummary[] {
    const out: IncidentSummary[] = [];
    for (const f of this.files()) {
      try {
        const inc: Incident = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        out.push({ id: inc.id, kind: inc.kind, at: inc.at, lastSampleAt: inc.lastSampleAt, events: inc.events, seconds: inc.data.t.length });
      } catch {
        /* uszkodzony plik — pomijamy */
      }
    }
    return out;
  }

  get(id: string): Incident | null {
    if (!/^[\w-]+$/.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  remove(id: string) {
    if (/^[\w-]+$/.test(id)) fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
  }
}
