import { clipboard, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DiagReport, DumpsResult } from '../shared/diag';
import { buildReport, crashCandidates } from '../shared/diagnose';
import type { Disk, DumpAnalysis, DumpFile } from '../shared/protocol';
import { buildTextReport } from '../shared/report';
import { cdbInfo, collectEvents, dumpConfig, lastEventBefore, systemInfo } from './diagnostics';
import type { IncidentStore } from './incidents';
import type { SidecarManager } from './sidecar';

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

  ipcMain.handle('diag:dumps', async (): Promise<DumpsResult> => {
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
  });

  ipcMain.handle('diag:cdb', () => cdbInfo(userData));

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
    const text = buildTextReport(report, opts.disks(), lastDumps, analyses);
    clipboard.writeText(text);
    return text.length;
  });

  /** Skan dziennika dla innych modułów (migawki). Nie nadpisuje raportu pokazanego w zakładce Diagnostyka. */
  return {
    scanQuiet: async (days: number): Promise<DiagReport> => {
      const [events, system, cfg] = await Promise.all([collectEvents(days), systemInfo(), dumpConfig()]);
      const cands = crashCandidates(events);
      const crashes = [];
      for (const c of cands) crashes.push({ candidate: c, lastAlive: await lastEventBefore(c.bootStart) });
      return buildReport({ days, events, crashes, disks: opts.disks(), incidents: opts.incidents()?.list() ?? [], system, dumpConfig: cfg });
    },
  };
}
