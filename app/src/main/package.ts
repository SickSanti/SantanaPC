import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AuditReport } from '../shared/audit';
import type { DiagReport, DumpsResult } from '../shared/diag';
import {
  MAX_FILE_BYTES,
  MAX_JSON_BYTES,
  PACKAGE_EXT,
  SCHEMA_VERSION,
  packageFileName,
  validatePackage,
  type ExportResult,
  type OpenResult,
  type SantanaPackage,
} from '../shared/package';
import type { Disk } from '../shared/protocol';
import { Sanitizer } from '../shared/sanitize';
import type { Incident } from '../shared/types';
import { cachedWu, scanInventory } from './drivers';
import type { IncidentStore } from './incidents';
import { extraIdentities, localContext } from './local-identity';
import type { SidecarManager } from './sidecar';
import type { SmartHistory } from './smart-history';
import type { SnapshotStore } from './snapshots';

/*
  Paczka .santanapc — eksport (zanonimizowany JSON + gzip) i otwieranie do podglądu.
  Otwieranie tylko CZYTA plik i oddaje dane do okna: niczego nie zapisuje i nie dotyka sidecara,
  wentylatorów, profili automatycznych, ikony, czarnej skrzynki ani historii SMART.
*/

interface Deps {
  win: () => BrowserWindow | null;
  showWindow: () => void;
  sidecar: SidecarManager;
  diag: { report: () => Promise<DiagReport>; dumps: () => Promise<DumpsResult> };
  audit: () => Promise<AuditReport>;
  incidents: () => IncidentStore | null;
  snapshots: SnapshotStore;
  smart: SmartHistory;
  disks: () => Disk[] | null;
}

const settle = async <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<null>((r) => (t = setTimeout(() => r(null), ms)))]);
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
};

async function collect(d: Deps): Promise<SantanaPackage> {
  const notes: string[] = [];
  const status = d.sidecar.getStatus();
  const [report, dumps, audit, inventory] = await Promise.all([d.diag.report(), settle(d.diag.dumps(), 30_000), settle(d.audit(), 45_000), settle(scanInventory(), 60_000)]);
  if (!dumps || dumps.error) notes.push(`Zrzuty pamięci: ${dumps?.error ?? 'brak odpowiedzi'}`);
  if (!audit) notes.push('Konfiguracja: audyt nie odpowiedział.');
  if (!inventory?.ok) notes.push('Sterowniki: nie udało się odczytać listy.');
  const wu = cachedWu();
  if (!wu) notes.push('Windows Update pominięty (nie był sprawdzany w tej sesji — otwórz Narzędzia → Sterowniki przed eksportem, żeby go dołączyć).');
  const store = d.incidents();
  const incidents = (store?.list() ?? []).map((s) => store!.get(s.id)).filter((x): x is Incident => !!x);
  const snapshots = d.snapshots
    .list()
    .map((s) => d.snapshots.get(s.id))
    .filter((x): x is NonNullable<typeof x> => !!x);
  const disks = d.disks();
  if (!disks) notes.push('Dyski: SMART niedostępny (wymaga uprawnień administratora).');
  return {
    format: 'santanapc',
    schemaVersion: SCHEMA_VERSION,
    appVersion: app.getVersion(),
    exportedAt: Date.now(),
    hardware: { ...report.system, monitors: audit?.monitors ?? null, mode: status.hello?.mode ?? null, isAdmin: status.hello?.isAdmin ?? null },
    stability: { report, dumps },
    recorder: { incidents },
    disks: { disks, smart: d.smart.list() },
    audit,
    snapshots,
    drivers: { inventory, wu },
    notes,
  };
}

/** Anonimizacja + kontrola końcowa. Rzuca błąd, jeśli coś identyfikującego zostało. */
export function sanitizePackage(pkg: SantanaPackage): string {
  const diskKeys = [
    ...(pkg.disks.disks ?? []).map((x) => x.key ?? ''),
    ...pkg.disks.smart.map((x) => x.key),
    ...pkg.snapshots.flatMap((s) => s.disks.map((x) => x.key ?? '')),
  ];
  const san = new Sanitizer(localContext(diskKeys));
  let clean = san.deep(pkg);
  // Wynik WinDbg bywa długi — zostawiamy go, ale już po filtrze. Drugi przebieg dla loginu/nazwy ze zmiennych środowiskowych.
  for (const extra of extraIdentities()) clean = new Sanitizer(extra).deep(clean);
  const json = JSON.stringify(clean);
  const leaks = [...san.findLeaks(json), ...extraIdentities().flatMap((c) => new Sanitizer(c).findLeaks(json))];
  if (leaks.length) throw new Error(`Kontrola anonimizacji zatrzymała zapis: w danych zostało: ${[...new Set(leaks)].join(', ')}. Zgłoś to — plik nie został zapisany.`);
  return json;
}

let exporting = false;

async function exportPackage(d: Deps): Promise<ExportResult> {
  if (exporting) return { ok: false, error: 'Eksport już trwa.' };
  exporting = true;
  try {
    const w = d.win();
    const opts = {
      title: 'Zapisz paczkę diagnostyczną',
      defaultPath: path.join(app.getPath('documents'), packageFileName()),
      filters: [{ name: 'Paczka SantanaPC', extensions: [PACKAGE_EXT] }],
    };
    const pick = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    if (pick.canceled || !pick.filePath) return { ok: false, error: 'Anulowano.', canceled: true };
    const target = pick.filePath.toLowerCase().endsWith(`.${PACKAGE_EXT}`) ? pick.filePath : `${pick.filePath}.${PACKAGE_EXT}`;
    const pkg = await collect(d);
    const json = sanitizePackage(pkg);
    const gz = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 9 });
    if (gz.length > MAX_FILE_BYTES) return { ok: false, error: `Paczka jest za duża (${(gz.length / 1048576).toFixed(1)} MB). Usuń stare incydenty w Czarnej skrzynce i spróbuj ponownie.` };
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, gz);
    fs.renameSync(tmp, target);
    return { ok: true, path: target, sizeKB: Math.round(gz.length / 1024), notes: pkg.notes };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    exporting = false;
  }
}

export function readPackage(file: string): OpenResult {
  const fileName = path.basename(file);
  try {
    if (!file.toLowerCase().endsWith(`.${PACKAGE_EXT}`)) return { ok: false, error: `To nie jest plik .${PACKAGE_EXT}.` };
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, error: 'To nie jest plik.' };
    if (st.size > MAX_FILE_BYTES) return { ok: false, error: `Plik jest za duży (${(st.size / 1048576).toFixed(1)} MB, limit ${MAX_FILE_BYTES / 1048576} MB).` };
    const buf = fs.readFileSync(file);
    if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) return { ok: false, error: 'Plik jest uszkodzony (to nie jest spakowana paczka SantanaPC).' };
    let text: string;
    try {
      text = zlib.gunzipSync(buf, { maxOutputLength: MAX_JSON_BYTES }).toString('utf8');
    } catch (e) {
      return { ok: false, error: /maxOutputLength|buffer|too large|RangeError/i.test(String(e)) ? 'Paczka po rozpakowaniu jest za duża.' : 'Plik jest uszkodzony (nie da się go rozpakować).' };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Plik jest uszkodzony (niepoprawne dane w środku).' };
    }
    const v = validatePackage(raw);
    return v.ok ? { ok: true, fileName, pkg: v.pkg } : { ok: false, error: v.error };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return { ok: false, error: code === 'ENOENT' ? 'Nie ma takiego pliku.' : code === 'EACCES' || code === 'EPERM' ? 'Brak dostępu do pliku.' : 'Nie udało się otworzyć pliku.' };
  }
}

/** Ścieżka .santanapc z argumentów (dwuklik pliku → instalator skojarzył rozszerzenie). */
export function packageArg(argv: string[]): string | null {
  return argv.slice(1).find((a) => !a.startsWith('-') && a.toLowerCase().endsWith(`.${PACKAGE_EXT}`)) ?? null;
}

export function registerPackage(d: Deps) {
  ipcMain.handle('package:export', () => exportPackage(d));
  ipcMain.handle('package:open-dialog', async (): Promise<OpenResult> => {
    const w = d.win();
    const opts = { title: 'Otwórz paczkę SantanaPC', properties: ['openFile' as const], filters: [{ name: 'Paczka SantanaPC', extensions: [PACKAGE_EXT] }] };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: '' };
    return readPackage(r.filePaths[0]);
  });
  ipcMain.handle('package:open-path', (_e, p: unknown) => (typeof p === 'string' && p ? readPackage(p) : { ok: false, error: 'Brak ścieżki pliku.' }));

  /** Otwarcie z dwukliku: przy starcie (argv) i gdy SantanaPC już działa (second-instance).
      Okno odbiera paczkę samo (package:pending) po załadowaniu interfejsu — wtedy nic nie ginie przy starcie. */
  let pending: OpenResult | null = null;
  let rendererReady = false;
  ipcMain.handle('package:pending', () => {
    rendererReady = true;
    const p = pending;
    pending = null;
    return p;
  });
  const deliver = (file: string) => {
    d.showWindow();
    const r = readPackage(file);
    const w = d.win();
    if (w && rendererReady && !w.webContents.isLoading()) w.webContents.send('package:opened', r);
    else pending = r;
  };
  return {
    openFromArgv: (argv: string[]) => {
      const f = packageArg(argv);
      if (f) deliver(f);
      return !!f;
    },
  };
}
