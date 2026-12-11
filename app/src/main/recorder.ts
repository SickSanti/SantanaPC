import fs from 'node:fs';
import path from 'node:path';
import type { Hardware, SnapshotMessage, TopProcesses } from '../shared/protocol';
import type { RecorderColumn, RecorderData } from '../shared/types';

/*
  Czarna skrzynka (flight recorder).

  Zapis ciągły ostatnich ~2 minut kluczowych czujników NA DYSK — tak, żeby przetrwał twardy reset
  (Kernel-Power 41), BSOD albo zamrożenie. Dwa pliki naprzemienne po 60 s: w każdej chwili
  razem trzymają 60–120 s historii. Każdy plik zaczyna się nagłówkiem z listą kolumn,
  kolejne linie to {"t":…,"v":[…],"p":{top procesy}} — liczby bez nazw, więc zapis to ~1–2 KB/s
  (top procesy dodają ~150 B na próbkę).

  Po każdej linii fdatasync: dane trafiają na dysk, a nie tylko do pamięci podręcznej Windows,
  która przy twardym resecie przepada.

  state.json mówi, czy poprzednia sesja zakończyła się czysto. Jeśli nie — przy starcie
  incidents.ts sprawdza dziennik zdarzeń (Kernel-Power 41, BugCheck 1001, 6008).
*/

const RECORD_TYPES = new Set(['Temperature', 'Voltage', 'Fan', 'Control', 'Power', 'Load', 'Clock']);
const SKIP_NAME = /Limit|Resolution|Warning Temperature|Critical Temperature|Thread #|Used Space|Activity|Network Utilization|D3D (?!3D)|Bus|Memory Controller|Video Engine|PCIe/i;
const FILE_SPAN_MS = 60_000;
export const WINDOW_MS = 120_000;

interface Header {
  h: 1;
  session: string;
  mode: string;
  cols: RecorderColumn[];
}
interface Line {
  t: number;
  v: (number | null)[];
  /** top 3 procesy CPU / RAM / GPU (od 1.1; starsze zapisy go nie mają) */
  p?: TopProcesses | null;
}

function columnsFor(hw: Hardware[]): { cols: RecorderColumn[]; read: (hw: Hardware[]) => (number | null)[] } {
  const cols: RecorderColumn[] = [];
  const index: { hw: string; sensor: string }[] = [];
  for (const h of hw) {
    if (h.type === 'Network') continue;
    for (const s of h.sensors) {
      if (!RECORD_TYPES.has(s.type) || SKIP_NAME.test(s.name)) continue;
      if (h.type === 'Storage' && s.type !== 'Temperature') continue;
      cols.push({ k: s.id, n: s.name, t: s.type, h: h.name.trim(), ht: h.type });
      index.push({ hw: h.id, sensor: s.id });
    }
  }
  const read = (list: Hardware[]) => {
    const byHw = new Map(list.map((h) => [h.id, h]));
    return index.map(({ hw: hid, sensor }) => {
      const v = byHw.get(hid)?.sensors.find((s) => s.id === sensor)?.value;
      return v === null || v === undefined ? null : Math.round(v * 100) / 100;
    });
  };
  return { cols, read };
}

const SIGNAL_COLS: RecorderColumn[] = [
  { k: 'sig:cpuPerf', n: 'CPU % taktowania bazowego', t: 'Factor', h: 'Windows', ht: 'Signals' },
  { k: 'sig:cpuLimit', n: 'CPU limit wydajności', t: 'Factor', h: 'Windows', ht: 'Signals' },
  { k: 'sig:cpuUtil', n: 'CPU obciążenie (Windows)', t: 'Load', h: 'Windows', ht: 'Signals' },
  { k: 'sig:gpuReasons', n: 'GPU powody spowolnienia (NVML)', t: 'Factor', h: 'NVML', ht: 'Signals' },
];

export class FlightRecorder {
  private dir: string;
  private fd: number | null = null;
  private fileIdx = 0;
  private fileStart = 0;
  private signature = '';
  private reader: ((hw: Hardware[]) => (number | null)[]) | null = null;
  private header: Header | null = null;
  private session = new Date().toISOString();
  private mode = 'safe';
  /** Kopia w pamięci — do podglądu na żywo bez czytania plików. */
  private live: { header: Header; lines: Line[] }[] = [];

  constructor(baseDir: string) {
    this.dir = path.join(baseDir, 'recorder');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private file(i: number) {
    return path.join(this.dir, `ring-${i}.jsonl`);
  }
  private stateFile() {
    return path.join(this.dir, 'state.json');
  }

  /** Czyta zapis z poprzedniej sesji (przed rozpoczęciem nowego zapisu!). */
  readPrevious(): { clean: boolean; session: string | null; data: RecorderData | null } {
    let clean = true;
    let session: string | null = null;
    try {
      const st = JSON.parse(fs.readFileSync(this.stateFile(), 'utf8'));
      clean = !!st.clean;
      session = st.session ?? null;
    } catch {
      /* brak pliku = pierwsze uruchomienie */
    }
    const parts: { header: Header; lines: Line[] }[] = [];
    for (const i of [0, 1]) {
      const p = parseFile(this.file(i));
      if (p) parts.push(p);
    }
    return { clean, session, data: parts.length ? merge(parts) : null };
  }

  setMode(mode: string) {
    this.mode = mode;
  }

  start() {
    fs.writeFileSync(this.stateFile(), JSON.stringify({ session: this.session, clean: false, startedAt: Date.now() }));
  }

  /** Czysty koniec — przy następnym starcie nie szukamy awarii. */
  markClean() {
    try {
      this.close();
      fs.writeFileSync(this.stateFile(), JSON.stringify({ session: this.session, clean: true, endedAt: Date.now() }));
    } catch {
      /* nic */
    }
  }

  push(snap: SnapshotMessage) {
    const sig = snap.hardware.map((h) => h.id + ':' + h.sensors.length).join('|');
    if (sig !== this.signature || !this.reader) {
      const { cols, read } = columnsFor(snap.hardware);
      this.reader = read;
      this.signature = sig;
      this.header = { h: 1, session: this.session, mode: this.mode, cols: [...cols, ...SIGNAL_COLS] };
      this.rotate(snap.t);
    } else if (snap.t - this.fileStart >= FILE_SPAN_MS) {
      this.rotate(snap.t);
    }
    const s = snap.signals;
    const line: Line = {
      t: snap.t,
      v: [...this.reader(snap.hardware), s.cpuPerformancePct, s.cpuPerformanceLimitPct, s.cpuUtility, s.gpu[0]?.reasons ?? null],
    };
    if (snap.top) line.p = snap.top;
    this.write(JSON.stringify(line));
    this.live[this.live.length - 1]?.lines.push(line);
  }

  private rotate(t: number) {
    this.close();
    this.fileIdx = 1 - this.fileIdx;
    this.fileStart = t;
    this.fd = fs.openSync(this.file(this.fileIdx), 'w');
    this.write(JSON.stringify(this.header));
    this.live.push({ header: this.header!, lines: [] });
    // W pamięci trzymamy tylko to, co jest też na dysku (2 ostatnie pliki).
    if (this.live.length > 2) this.live.shift();
  }

  private write(s: string) {
    if (this.fd === null) return;
    try {
      fs.writeSync(this.fd, s + '\n');
      fs.fdatasyncSync(this.fd);
    } catch (err) {
      console.error('[recorder] zapis nieudany', err);
    }
  }

  private close() {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {
        /* nic */
      }
      this.fd = null;
    }
  }

  /** Ostatnie 2 minuty bieżącej sesji. */
  current(): RecorderData | null {
    return this.live.length ? merge(this.live) : null;
  }
}

function parseFile(file: string): { header: Header; lines: Line[] } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const rows = text.split('\n').filter(Boolean);
  if (!rows.length) return null;
  let header: Header;
  try {
    header = JSON.parse(rows[0]);
    if (header.h !== 1) return null;
  } catch {
    return null;
  }
  const lines: Line[] = [];
  for (const r of rows.slice(1)) {
    try {
      lines.push(JSON.parse(r)); // ostatnia linia może być ucięta przez reset — pomijamy
    } catch {
      /* nic */
    }
  }
  return { header, lines };
}

/** Łączy pliki (mogą mieć różne kolumny po zmianie trybu) w jedną tabelę ostatnich 2 minut. */
function merge(parts: { header: Header; lines: Line[] }[]): RecorderData | null {
  const all = parts.flatMap((p) => p.lines.map((l) => ({ l, cols: p.header.cols })));
  if (!all.length) return null;
  all.sort((a, b) => a.l.t - b.l.t);
  const end = all[all.length - 1].l.t;
  const recent = all.filter((x) => x.l.t >= end - WINDOW_MS);

  const columns: RecorderColumn[] = [];
  const pos = new Map<string, number>();
  for (const p of parts)
    for (const c of p.header.cols)
      if (!pos.has(c.k)) {
        pos.set(c.k, columns.length);
        columns.push(c);
      }

  const t: number[] = [];
  const top: (TopProcesses | null)[] = [];
  const series: (number | null)[][] = columns.map(() => []);
  for (const { l, cols } of recent) {
    t.push(l.t);
    top.push(l.p ?? null);
    const row = new Array<number | null>(columns.length).fill(null);
    cols.forEach((c, i) => (row[pos.get(c.k)!] = l.v[i] ?? null));
    row.forEach((v, i) => series[i].push(v));
  }
  const mode = parts[parts.length - 1].header.mode;
  return { mode, columns, t, series, top: top.some(Boolean) ? top : undefined };
}
