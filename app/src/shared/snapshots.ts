import type { AuditItem, Verdict } from './audit';
import type { DiagCategory } from './diag';

/*
  Migawki „Przed / Po”: nazwany stan bazowy komputera (np. „Przed DDU i wymianą dysku”)
  i porównanie dwóch migawek (albo migawki z bieżącym stanem). Czysta logika porównania.
*/

export interface SnapshotDisk {
  /** odcisk dysku (do dopasowania między migawkami) — usuwany przy eksporcie */
  key: string | null;
  name: string;
  health: string;
  temperature: number | null;
  lifeRemainingPct: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
  mediaErrors: number | null;
  crcErrors: number | null;
  unsafeShutdowns: number | null;
  powerOnHours: number | null;
}

export interface PcSnapshot {
  id: string;
  name: string;
  createdAt: number;
  appVersion: string;
  mode: string | null;
  system: {
    os: string | null;
    cpu: string | null;
    microcode: string | null;
    board: string | null;
    bios: string | null;
    gpus: { name: string; driver: string | null }[];
    ramGB: number | null;
    ramMTs: number | null;
  };
  /** średnie z ostatniej minuty przed zapisem */
  idle: {
    seconds: number;
    busy: boolean;
    cpuTemp: number | null;
    cpuLoad: number | null;
    cpuPower: number | null;
    gpuTemp: number | null;
    gpuLoad: number | null;
    gpuPower: number | null;
    ramLoad: number | null;
  };
  disks: SnapshotDisk[];
  /** liczba zdarzeń w dzienniku z ostatnich 30 dni */
  stability: { days: number; counts: Record<DiagCategory, number> | null };
  audit: { id: string; title: string; verdict: Verdict; value: string }[];
}

export type SnapshotSummary = Pick<PcSnapshot, 'id' | 'name' | 'createdAt'>;

export type Change = 'same' | 'better' | 'worse' | 'changed' | 'new' | 'gone';

export interface DiffRow {
  label: string;
  a: string;
  b: string;
  change: Change;
  /** np. „+3” albo „−4 °C” */
  delta?: string;
}

export interface DiffSection {
  title: string;
  rows: DiffRow[];
}

const STAB_LABEL: Record<DiagCategory, string> = {
  crash: 'Nagłe restarty / zawieszenia',
  bsod: 'Niebieskie ekrany (BSOD)',
  whea: 'Błędy sprzętowe WHEA',
  gpu: 'Błędy sterownika GPU',
  disk: 'Błędy dysków',
  livedump: 'Zrzuty „na żywo” (sterowniki)',
};

const s = (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);
const num = (v: number | null | undefined, unit = '', digits = 0) => (v === null || v === undefined ? '—' : `${v.toFixed(digits)}${unit}`);

function textRow(label: string, a: string | null | undefined, b: string | null | undefined): DiffRow {
  return { label, a: s(a), b: s(b), change: s(a) === s(b) ? 'same' : 'changed' };
}

/** lowerIsBetter: temperatura, błędy. Próg: różnice mniejsze niż `tol` traktujemy jak brak zmiany. */
function numRow(label: string, a: number | null | undefined, b: number | null | undefined, opt: { unit?: string; digits?: number; tol?: number; lowerIsBetter?: boolean; neutral?: boolean } = {}): DiffRow {
  const { unit = '', digits = 0, tol = 0, lowerIsBetter = true, neutral = false } = opt;
  const row: DiffRow = { label, a: num(a, unit, digits), b: num(b, unit, digits), change: 'same' };
  if (a === null || a === undefined || b === null || b === undefined) {
    if (row.a !== row.b) row.change = 'changed';
    return row;
  }
  const d = b - a;
  if (Math.abs(d) <= tol) return row;
  row.delta = `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(digits)}${unit}`;
  row.change = neutral ? 'changed' : (d < 0) === lowerIsBetter ? 'better' : 'worse';
  return row;
}

export function diffSnapshots(a: PcSnapshot, b: PcSnapshot): DiffSection[] {
  const out: DiffSection[] = [];

  out.push({
    title: 'System i sterowniki',
    rows: [
      textRow('BIOS', a.system.bios, b.system.bios),
      textRow('Windows', a.system.os, b.system.os),
      textRow('Mikrokod procesora', a.system.microcode, b.system.microcode),
      ...zipBy(a.system.gpus, b.system.gpus, (g) => g.name).map(([ga, gb, name]) => textRow(`Sterownik GPU (${name})`, ga?.driver, gb?.driver)),
      numRow('Pamięć RAM (MT/s)', a.system.ramMTs, b.system.ramMTs, { lowerIsBetter: false, neutral: true }),
    ],
  });

  const idleNote = (x: PcSnapshot) => (x.idle.busy ? ' (pod obciążeniem)' : '');
  out.push({
    title: `Spoczynek — średnia z minuty${idleNote(a) || idleNote(b) ? ' (uwaga: jedna z migawek była pod obciążeniem)' : ''}`,
    rows: [
      numRow('Temperatura CPU', a.idle.cpuTemp, b.idle.cpuTemp, { unit: ' °C', tol: 1.5 }),
      numRow('Obciążenie CPU', a.idle.cpuLoad, b.idle.cpuLoad, { unit: '%', tol: 2 }),
      numRow('Moc CPU', a.idle.cpuPower, b.idle.cpuPower, { unit: ' W', tol: 2 }),
      numRow('Temperatura GPU', a.idle.gpuTemp, b.idle.gpuTemp, { unit: ' °C', tol: 1.5 }),
      numRow('Obciążenie GPU', a.idle.gpuLoad, b.idle.gpuLoad, { unit: '%', tol: 2 }),
      numRow('Moc GPU', a.idle.gpuPower, b.idle.gpuPower, { unit: ' W', tol: 2 }),
      numRow('Zajęta pamięć RAM', a.idle.ramLoad, b.idle.ramLoad, { unit: '%', tol: 3 }),
    ],
  });

  for (const [da, db] of zipBy(a.disks, b.disks, (d) => d.key ?? d.name)) {
    if (!da || !db) {
      out.push({ title: `Dysk: ${(da ?? db)!.name}`, rows: [{ label: 'Dysk', a: da ? da.name : '—', b: db ? db.name : '—', change: da ? 'gone' : 'new' }] });
      continue;
    }
    out.push({
      title: `Dysk: ${db.name}`,
      rows: [
        textRow('Ocena', da.health, db.health),
        numRow('Przeniesione sektory', da.reallocated, db.reallocated),
        numRow('Niestabilne sektory', da.pending, db.pending),
        numRow('Sektory nie do odczytania', da.uncorrectable, db.uncorrectable),
        numRow('Błędy nośnika', da.mediaErrors, db.mediaErrors),
        numRow('Błędy CRC (kabel)', da.crcErrors, db.crcErrors),
        numRow('Żywotność', da.lifeRemainingPct, db.lifeRemainingPct, { unit: '%', lowerIsBetter: false }),
        numRow('Nagłe wyłączenia', da.unsafeShutdowns, db.unsafeShutdowns),
        numRow('Temperatura', da.temperature, db.temperature, { unit: ' °C', tol: 2 }),
      ].filter((r) => r.a !== '—' || r.b !== '—'),
    });
  }

  if (a.stability.counts || b.stability.counts) {
    const cats = Object.keys(STAB_LABEL) as DiagCategory[];
    out.push({
      title: `Stabilność — zdarzenia z ${b.stability.days} dni przed migawką`,
      rows: cats.map((c) => numRow(STAB_LABEL[c], a.stability.counts?.[c] ?? null, b.stability.counts?.[c] ?? null)),
    });
  }

  if (a.audit.length || b.audit.length) {
    const rank: Record<Verdict, number> = { ok: 0, info: 1, warn: 2 };
    out.push({
      title: 'Konfiguracja',
      rows: zipBy(a.audit, b.audit, (x) => x.id).map(([xa, xb, id]) => {
        const row = textRow(xb?.title ?? xa?.title ?? id, xa?.value, xb?.value);
        if (xa && xb && xa.verdict !== xb.verdict) row.change = rank[xb.verdict] < rank[xa.verdict] ? 'better' : 'worse';
        return row;
      }),
    });
  }
  return out;
}

/** Łączy dwie listy po kluczu: [elementA | null, elementB | null, klucz]. */
function zipBy<T>(a: T[], b: T[], key: (x: T) => string): [T | null, T | null, string][] {
  const keys = [...new Set([...a.map(key), ...b.map(key)])];
  return keys.map((k) => [a.find((x) => key(x) === k) ?? null, b.find((x) => key(x) === k) ?? null, k]);
}

export function summarizeDiff(sections: DiffSection[]): { better: number; worse: number; changed: number } {
  const all = sections.flatMap((x) => x.rows);
  return {
    better: all.filter((r) => r.change === 'better').length,
    worse: all.filter((r) => r.change === 'worse').length,
    changed: all.filter((r) => r.change === 'changed' || r.change === 'new' || r.change === 'gone').length,
  };
}

export type { AuditItem };
