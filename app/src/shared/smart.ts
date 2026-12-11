import type { Disk } from './protocol';

/*
  Śledzenie przyrostu błędów SMART między odczytami (także między uruchomieniami aplikacji).
  Wzrost choćby o 1 któregoś z liczników uszkodzeń = natychmiastowe ostrzeżenie z informacją,
  ile przybyło i w jakim przedziale czasu (od poprzedniego odczytu, w którym wartość była niższa).
  Czysta logika — zapis do pliku robi main/smart-history.ts.
*/

export const TRACKED = [
  { k: 'reallocated', label: 'przeniesionych sektorów', short: 'Przeniesione sektory' },
  { k: 'pending', label: 'niestabilnych sektorów', short: 'Niestabilne sektory' },
  { k: 'uncorrectable', label: 'sektorów nie do odczytania', short: 'Sektory nie do odczytania' },
  { k: 'mediaErrors', label: 'błędów nośnika', short: 'Błędy nośnika' },
] as const;

export type TrackedKey = (typeof TRACKED)[number]['k'];

export interface SmartIncrease {
  field: TrackedKey;
  from: number;
  to: number;
  /** odczyt, w którym wzrost zauważono */
  at: number;
  /** poprzedni odczyt (wtedy wartość była jeszcze niższa) */
  prevAt: number;
  acked: boolean;
}

export interface SmartDiskHistory {
  key: string;
  name: string;
  firstSeen: number;
  lastAt: number;
  last: Partial<Record<TrackedKey, number>>;
  /** najnowsze na końcu, najwyżej 50 */
  increases: SmartIncrease[];
}

export interface SmartHistoryFile {
  version: 1;
  disks: Record<string, SmartDiskHistory>;
}

export const MAX_INCREASES = 50;

export function trackedValues(d: Disk): Partial<Record<TrackedKey, number>> {
  const out: Partial<Record<TrackedKey, number>> = {};
  for (const { k } of TRACKED) {
    const v = d[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/** Porównuje nowy odczyt z historią; zwraca nowe wzrosty (i aktualizuje historię w miejscu). */
export function applyReading(file: SmartHistoryFile, d: Disk, now: number): SmartIncrease[] {
  if (!d.key || !d.smartAvailable) return [];
  const cur = trackedValues(d);
  const h = file.disks[d.key];
  if (!h) {
    file.disks[d.key] = { key: d.key, name: d.name, firstSeen: now, lastAt: now, last: cur, increases: [] };
    return [];
  }
  const found: SmartIncrease[] = [];
  for (const { k } of TRACKED) {
    const before = h.last[k];
    const after = cur[k];
    if (before === undefined || after === undefined) continue;
    if (after > before) found.push({ field: k, from: before, to: after, at: now, prevAt: h.lastAt, acked: false });
  }
  h.name = d.name;
  // Zapamiętujemy też spadki (np. „Pending” maleje, gdy dysk przeniesie sektor) — następny wzrost liczymy od nowej wartości.
  h.last = { ...h.last, ...cur };
  h.lastAt = now;
  if (found.length) h.increases = [...h.increases, ...found].slice(-MAX_INCREASES);
  return found;
}

export function labelFor(k: TrackedKey): string {
  return TRACKED.find((t) => t.k === k)?.label ?? k;
}

export function describeIncrease(i: SmartIncrease): string {
  const d = i.to - i.from;
  return `+${d} ${labelFor(i.field)} (${i.from} → ${i.to})`;
}
