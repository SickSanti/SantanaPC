import { execFile } from 'node:child_process';
import { clipboard, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { CdbInfo, DiagReport, DumpsResult } from '../shared/diag';
import { buildReport, crashCandidates } from '../shared/diagnose';
import type { Disk, DumpAnalysis, DumpFile } from '../shared/protocol';
import { buildTextReport } from '../shared/report';
import { cdbInfo, collectEvents, dumpConfig, lastEventBefore, systemInfo } from './diagnostics';
import type { IncidentStore } from './incidents';
import type { SidecarManager } from './sidecar';
import { localSanitizer } from './local-identity';

/*
  IPC diagnostyki. Dzienniki czyta proces główny (bez administratora), zrzuty — sidecar (administrator).
  Wyniki analiz cdb są zapamiętywane w analyses.json (analiza trwa kilkanaście sekund).
*/

export function registerDiagnostics(opts: { userData: string; sidecar: SidecarManager; incidents: () => IncidentStore | null; disks: () => Disk[] | null }) {
  const { userData, sidecar } = opts;
  const analysesFile = path.join(userData, 'analyses.json');
  let analyses: Record<string, DumpAnalysis & { modified?: number }> = {};
  try {
    analyses = JSON.parse(fs.readFileSync(analysesFile, 'utf8'));
  } catch {
    /* brak */
  }
  const saveAnalyses = () => {
    try {
      fs.writeFileSync(analysesFile, JSON.stringify(analyses));
    } catch {
      /* nic */
    }
  };

  let lastReport: DiagReport | null = null;
  let lastDumps: DumpFile[] = [];
  let scanning: Promise<DiagReport> | null = null;

  async function scan(days: number): Promise<DiagReport> {
    const [events, system, cfg] = await Promise.all([collectEvents(days), systemInfo(), dumpConfig()]);
    const cands = crashCandidates(events);
    const crashes = [];
    for (const c of cands) crashes.push({ candidate: c, lastAlive: await lastEventBefore(c.bootStart) });
    lastReport = buildReport({ days, events, crashes, disks: opts.disks(), incidents: opts.incidents()?.list() ?? [], system, dumpConfig: cfg });
    return lastReport;
  }

  ipcMain.handle('diag:scan', async (_e, days: unknown) => {
    const d = typeof days === 'number' && days > 0 && days <= 365 ? days : 180;
    scanning ??= scan(d).finally(() => (scanning = null));
    return scanning;
  });

  async function listDumps(): Promise<DumpsResult> {
    if (!sidecar.getStatus().hello?.isAdmin) return { dumps: [], error: 'Zrzuty pamięci są chronione — potrzebne uprawnienia administratora.', analyses: {} };
    const wait = sidecar.waitFor('dumps', () => true, 20_000);
    if (!sidecar.send({ cmd: 'listDumps' })) return { dumps: [], error: 'Czujniki nie działają.', analyses: {} };
    const res = await wait;
    if (!res) return { dumps: [], error: 'Brak odpowiedzi.', analyses: {} };
    lastDumps = res.dumps;
    // Analizy tylko dla plików, które nadal istnieją i się nie zmieniły.
    const valid: Record<string, DumpAnalysis> = {};
    for (const d of res.dumps) if (analyses[d.path] && analyses[d.path].modified === d.modified) valid[d.path] = analyses[d.path];
    return { dumps: res.dumps, error: res.error, analyses: valid };
  }
  ipcMain.handle('diag:dumps', () => listDumps());

  ipcMain.handle('diag:cdb', () => cdbInfo(userData));

  // WinDbg ze Sklepu (MSIX, bez administratora) przez winget — jedno kliknięcie zamiast PowerShella.
  // Bez wingeta (starsze Windows): oficjalny instalator Microsoftu w przeglądarce (App Installer).
  let installing: Promise<{ ok: boolean; message: string; cdb: CdbInfo }> | null = null;
  ipcMain.handle('diag:install-windbg', () => {
    installing ??= (async () => {
      const before = await cdbInfo(userData, true);
      if (before.path) return { ok: true, message: 'WinDbg jest już zainstalowany.', cdb: before };
      const r = await new Promise<{ code: number | null; err: { code?: string | number | null } | null; out: string }>((resolve) => {
        execFile(
          'winget.exe',
          ['install', '--id', 'Microsoft.WinDbg', '--exact', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
          { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, err, out: String(stdout ?? '') }),
        );
      });
      const after = await cdbInfo(userData, true);
      if (after.path) return { ok: true, message: 'WinDbg zainstalowany — możesz analizować zrzuty.', cdb: after };
      if (r.err?.code === 'ENOENT') {
        void shell.openExternal('https://aka.ms/windbg/download');
        return {
          ok: false,
          message: 'Brak narzędzia winget. Otworzyłem oficjalną stronę Microsoftu z instalatorem WinDbg — kliknij „Zainstaluj”, potem wróć tutaj i odśwież.',
          cdb: after,
        };
      }
      const tail = r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^[-\\|/█▒ ]+$/.test(l)).slice(-2).join(' ');
      return { ok: false, message: `Instalacja nie powiodła się${r.code !== null ? ` (kod ${r.code})` : ''}. ${tail}`.trim(), cdb: after };
    })().finally(() => (installing = null));
    return installing;
  });

  ipcMain.handle('diag:analyze', async (_e, dumpPath: unknown): Promise<DumpAnalysis> => {
    const fail = (error: string): DumpAnalysis => ({
      path: String(dumpPath),
      ok: false,
      error,
      bugcheckCode: null,
      bugcheckStr: null,
      moduleName: null,
      imageName: null,
      processName: null,
      failureBucket: null,
      symbolName: null,
      text: null,
    });
    if (typeof dumpPath !== 'string') return fail('Zła ścieżka.');
    const dump = lastDumps.find((d) => d.path === dumpPath);
    if (!dump) return fail('Nie ma takiego zrzutu — odśwież listę.');
    const cdb = await cdbInfo(userData);
    if (!cdb.path) return fail('Brak narzędzia WinDbg (cdb.exe).');
    const wait = sidecar.waitFor('dumpAnalysis', (a) => a.path === dumpPath, 7 * 60_000);
    if (!sidecar.send({ cmd: 'analyzeDump', path: dumpPath, cdb: cdb.path, symbols: cdb.symbolCache })) return fail('Czujniki nie działają.');
    const res = (await wait) ?? fail('Analiza nie zakończyła się w 7 minut.');
    if (res.ok) {
      analyses[dumpPath] = { ...res, modified: dump.modified };
      saveAnalyses();
    }
    return res;
  });

  ipcMain.handle('diag:enable-dumps', async () => {
    const wait = sidecar.waitFor('actionResult', (a) => a.action === 'enableSmallDumps', 15_000);
    if (!sidecar.send({ cmd: 'enableSmallDumps' })) return { ok: false, message: 'Czujniki nie działają.' };
    const r = await wait;
    return r ? { ok: r.ok, message: r.message } : { ok: false, message: 'Brak odpowiedzi.' };
  });

  ipcMain.handle('diag:copy-report', async () => {
    const report = lastReport ?? (await scan(180));
    const text = buildTextReport(report, opts.disks(), lastDumps, analyses, localSanitizer((opts.disks() ?? []).map((d) => d.key ?? '')));
    clipboard.writeText(text);
    return text.length;
  });

  /** Skan dziennika dla innych modułów (migawki). Nie nadpisuje raportu pokazanego w zakładce Diagnostyka. */
  return {
    /** Raport pokazany w Stabilności (albo świeży skan 180 dni) — do paczki .santanapc. */
    report: async (): Promise<DiagReport> => lastReport ?? (await (scanning ??= scan(180).finally(() => (scanning = null)))),
    /** Zrzuty z analizami (wymaga administratora; inaczej wynik z błędem). */
    dumps: listDumps,
    scanQuiet: async (days: number): Promise<DiagReport> => {
      const [events, system, cfg] = await Promise.all([collectEvents(days), systemInfo(), dumpConfig()]);
      const cands = crashCandidates(events);
      const crashes = [];
      for (const c of cands) crashes.push({ candidate: c, lastAlive: await lastEventBefore(c.bootStart) });
      return buildReport({ days, events, crashes, disks: opts.disks(), incidents: opts.incidents()?.list() ?? [], system, dumpConfig: cfg });
    },
  };
}
