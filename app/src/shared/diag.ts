import type { DumpAnalysis, DumpFile } from './protocol';

/* Typy diagnostyki (etap 3). Logika: main/diagnostics.ts (zbieranie) + shared/diagnose.ts (wnioski). */

/** Surowe zdarzenie z dziennika Windows. */
export interface RawEvent {
  log: 'System' | 'Application';
  id: number;
  provider: string;
  level: number;
  time: number;
  data: Record<string, string>;
  unnamed: string[];
}

/** Zdarzenie z dziennika Windows blisko zrzutu (raport dla AI). */
export interface NearEvent {
  time: number;
  level: number;
  provider: string;
  id: number;
  message: string;
  /** ile takich samych zdarzeń było w oknie */
  count: number;
}

export interface ScreenInfo {
  width: number;
  height: number;
  hz: number;
  scale: number;
  primary: boolean;
  label: string;
}

export type DiagCategory = 'crash' | 'bsod' | 'gpu' | 'disk' | 'whea' | 'livedump';
export type Sev = 'info' | 'warn' | 'crit';

export interface TimelineItem {
  id: string;
  time: number;
  category: DiagCategory;
  severity: Sev;
  title: string;
  detail: string;
  /** Zdarzenia zagregowane (np. 340× uszkodzony blok jednego dnia). */
  count: number;
  code: string | null;
  device: string | null;
  /** dysk albo partycja, których nie ma już w komputerze */
  gone?: boolean;
}

export type CrashKind = 'bsod' | 'freeze' | 'power' | 'sleep';

export interface CrashItem {
  id: string;
  /** Moment ponownego uruchomienia (zdarzenie Kernel-Power 41 zapisane przy starcie). */
  bootAt: number;
  /** Ostatni ślad działania systemu przed awarią. */
  lastAliveAt: number | null;
  /** Czas wciśnięcia przycisku zasilania (zawieszenie). */
  buttonAt: number | null;
  kind: CrashKind;
  bugcheck: string | null;
  title: string;
  explanation: string;
  /** Zdarzenia w ciągu 30 min przed awarią. */
  before: { gpu: number; disk: number; whea: number; livedump: number; /** ile z błędów dysku dotyczy dysku już odłączonego */ diskGone?: number };
  recorderIncidentId: string | null;
}

export interface DumpConfig {
  crashDumpEnabled: number | null;
  label: string;
  minidumpDir: string | null;
  autoReboot: boolean | null;
  pagefile: string | null;
  ok: boolean;
  problems: string[];
}

export interface SystemInfo {
  os: string | null;
  cpu: string | null;
  microcode: string | null;
  board: string | null;
  bios: string | null;
  gpus: { name: string; driver: string | null }[];
  ram: { totalGB: number | null; modules: string[]; speedMTs: number | null };
}

export interface Finding {
  id: string;
  level: Sev;
  part: 'cpu' | 'ram' | 'gpu' | 'disk' | 'power' | 'system' | 'driver';
  title: string;
  body: string;
  actions: string[];
}

export interface DayCell {
  day: string; // YYYY-MM-DD (lokalnie)
  worst: Sev | null;
  counts: Partial<Record<DiagCategory, number>>;
}

export interface DiagReport {
  generatedAt: number;
  days: number;
  /** „Wyczyść”: raport pomija wszystko sprzed tej chwili (null = cały okres) */
  since?: number | null;
  system: SystemInfo;
  dumpConfig: DumpConfig;
  crashes: CrashItem[];
  timeline: TimelineItem[];
  findings: Finding[];
  counts: Record<DiagCategory, number>;
  perDay: DayCell[];
}

export interface DumpsResult {
  dumps: DumpFile[];
  error: string | null;
  analyses: Record<string, DumpAnalysis>;
}

export interface CdbInfo {
  path: string | null;
  symbolCache: string;
}

export interface InstallWinDbgResult {
  ok: boolean;
  message: string;
  cdb: CdbInfo;
}
