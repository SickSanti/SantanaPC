import type { AuditReport } from './audit';
import type { DiagReport, DumpsResult, SystemInfo } from './diag';
import type { DriverInventory, WuResult } from './drivers';
import type { Disk, Mode, MonitorInfo } from './protocol';
import type { SmartDiskHistory } from './smart';
import type { PcSnapshot } from './snapshots';
import type { Incident } from './types';

/*
  Paczka diagnostyczna .santanapc (od 1.1.0): JSON spakowany gzipem, zanonimizowany (shared/sanitize.ts).
  Znajomy eksportuje ją w Stabilności, ja otwieram ją w trybie podglądu (tylko do odczytu, wyłącznie w oknie).
  Zmiana kształtu danych = nowy SCHEMA_VERSION; starsza SantanaPC odmówi otwarcia nowszego pliku.
*/

export const PACKAGE_EXT = 'santanapc';
export const SCHEMA_VERSION = 1;
/** limity przy otwieraniu (bezpieczeństwo): plik i dane po rozpakowaniu */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_JSON_BYTES = 150 * 1024 * 1024;

export interface PackageHardware extends SystemInfo {
  monitors: MonitorInfo[] | null;
  /** tryb czujników w chwili eksportu */
  mode: Mode | null;
  isAdmin: boolean | null;
}

export interface SantanaPackage {
  format: 'santanapc';
  schemaVersion: number;
  appVersion: string;
  exportedAt: number;
  hardware: PackageHardware;
  stability: { report: DiagReport; dumps: DumpsResult | null };
  recorder: { incidents: Incident[] };
  disks: { disks: Disk[] | null; smart: SmartDiskHistory[] };
  audit: AuditReport | null;
  snapshots: PcSnapshot[];
  drivers: { inventory: DriverInventory | null; wu: WuResult | null };
  /** uwagi o kompletności (np. „Windows Update pominięty”) */
  notes: string[];
}

/** Paczka otwarta w podglądzie: dane + nazwa pliku. */
export interface OpenedPackage {
  fileName: string;
  pkg: SantanaPackage;
}

export type OpenResult = { ok: true; fileName: string; pkg: SantanaPackage } | { ok: false; error: string };
export type ExportResult = { ok: true; path: string; sizeKB: number; notes: string[] } | { ok: false; error: string; canceled?: boolean };

/** santana-YYYY-MM-DD-HHmm.santanapc (czas lokalny) */
export function packageFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `santana-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.${PACKAGE_EXT}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const arrOf = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/**
 * Sprawdza i normalizuje rozpakowany JSON. Brakujące sekcje → puste (paczka może być niepełna),
 * zły format albo nowszy schemat → czytelny błąd po polsku.
 */
export function validatePackage(raw: unknown): { ok: true; pkg: SantanaPackage } | { ok: false; error: string } {
  if (!isObj(raw) || raw.format !== 'santanapc') return { ok: false, error: 'To nie jest paczka SantanaPC (zły format pliku).' };
  const v = raw.schemaVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return { ok: false, error: 'Paczka jest uszkodzona (brak wersji schematu).' };
  if (v > SCHEMA_VERSION)
    return { ok: false, error: `Paczkę utworzyła nowsza SantanaPC (${String(raw.appVersion ?? '?')}, schemat ${v}). Zaktualizuj aplikację: Ustawienia → Aktualizacje.` };
  const st = isObj(raw.stability) ? raw.stability : null;
  const rep = st && isObj(st.report) ? (st.report as unknown as DiagReport) : null;
  if (!rep || !Array.isArray(rep.findings) || !Array.isArray(rep.timeline) || !Array.isArray(rep.crashes) || !Array.isArray(rep.perDay) || !isObj(rep.system))
    return { ok: false, error: 'Paczka jest uszkodzona (brak danych Stabilności).' };
  const hw = isObj(raw.hardware) ? raw.hardware : {};
  const rec = isObj(raw.recorder) ? raw.recorder : {};
  const dk = isObj(raw.disks) ? raw.disks : {};
  const dr = isObj(raw.drivers) ? raw.drivers : {};
  const dumps = isObj(st!.dumps) ? (st!.dumps as unknown as DumpsResult) : null;
  const pkg: SantanaPackage = {
    format: 'santanapc',
    schemaVersion: v,
    appVersion: String(raw.appVersion ?? '?'),
    exportedAt: typeof raw.exportedAt === 'number' ? raw.exportedAt : 0,
    hardware: { ...(rep.system as SystemInfo), ...(hw as object), monitors: arrOf<MonitorInfo>(hw.monitors), mode: (hw.mode as Mode) ?? null, isAdmin: (hw.isAdmin as boolean) ?? null } as PackageHardware,
    stability: { report: rep, dumps: dumps ? { dumps: arrOf(dumps.dumps), error: dumps.error ?? null, analyses: isObj(dumps.analyses) ? dumps.analyses : {} } : null },
    recorder: { incidents: arrOf<Incident>(rec.incidents).filter((i) => isObj(i) && isObj(i.data) && Array.isArray(i.data.t)) },
    disks: { disks: Array.isArray(dk.disks) ? (dk.disks as Disk[]) : null, smart: arrOf<SmartDiskHistory>(dk.smart) },
    audit: isObj(raw.audit) && Array.isArray(raw.audit.items) ? (raw.audit as unknown as AuditReport) : null,
    snapshots: arrOf<PcSnapshot>(raw.snapshots).filter((s) => isObj(s) && typeof s.id === 'string'),
    drivers: {
      inventory: isObj(dr.inventory) && Array.isArray(dr.inventory.drivers) ? (dr.inventory as unknown as DriverInventory) : null,
      wu: isObj(dr.wu) && Array.isArray(dr.wu.items) ? (dr.wu as unknown as WuResult) : null,
    },
    notes: arrOf<string>(raw.notes).filter((x) => typeof x === 'string'),
  };
  return { ok: true, pkg };
}
