import { execFile } from 'node:child_process';
import { clipboard, ipcMain, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DiagReport, DumpsResult, InstallWinDbgResult, ScreenInfo } from '../shared/diag';
import { buildReport, crashCandidates } from '../shared/diagnose';
import type { Disk, DumpAnalysis, DumpFile } from '../shared/protocol';
import { buildAiDumpReport, buildTextReport } from '../shared/report';
import { runCdbAsUser } from './cdb-user';
import { cdbInfo, collectEvents, diskMap, dumpConfig, eventsNear, lastEventBefore, systemInfo } from './diagnostics';
import type { IncidentStore } from './incidents';
import { getSettings, updateSettings } from './settings';
import type { SidecarManager } from './sidecar';
import { localSanitizer } from './local-identity';
import { userSid } from './user-sid';

/*
  IPC diagnostyki. Dzienniki czyta proces główny (bez administratora), zrzuty — sidecar (administrator).
  Wyniki analiz cdb są zapamiętywane w analyses.json (analiza trwa kilkanaście sekund).
*/

/** Starsze wersje zapisywały jako udane także puste wyniki — takie pomijamy, żeby dało się ponowić analizę. */
const usable = (a: DumpAnalysis) => a.ok && !!(a.bugcheckCode || a.failureBucket || a.symbolName);

/** Monitory w pikselach fizycznych (d.size jest po przeskalowaniu). */
function screens(): ScreenInfo[] {
  try {
    const primary = screen.getPrimaryDisplay().id;
    // Rozmiar logiczny jest zaokrąglony (2560 przy 150% → 1707 → 2561), a prawdziwe rozdzielczości są parzyste.
    const px = (v: number, scale: number) => (scale === 1 ? v : Math.round((v * scale) / 2) * 2);
    return screen.getAllDisplays().map((d) => ({
      width: px(d.size.width, d.scaleFactor),
      height: px(d.size.height, d.scaleFactor),
      hz: Math.round(d.displayFrequency || 0),
      scale: d.scaleFactor,
      primary: d.id === primary,
      label: d.label ?? '',
    }));
  } catch {
    return [];
  }
}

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

  async function build(days: number, since: number | null): Promise<DiagReport> {
    const [events, system, cfg, map] = await Promise.all([collectEvents(days), systemInfo(), dumpConfig(), diskMap()]);
    const cands = crashCandidates(events).filter((c) => !since || c.event.time >= since);
    const crashes = [];
    for (const c of cands) crashes.push({ candidate: c, lastAlive: await lastEventBefore(c.bootStart) });
    return buildReport({ days, since, events, crashes, disks: opts.disks(), incidents: opts.incidents()?.list() ?? [], system, dumpConfig: cfg, diskMap: map });
  }
  async function scan(days: number): Promise<DiagReport> {
    lastReport = await build(days, getSettings().diagSince);
    return lastReport;
  }
  /** Zrzuty sprzed „Wyczyść” też znikają z widoku (pliki zostają na dysku). */
  const visible = (dumps: DumpFile[]) => {
    const since = getSettings().diagSince;
    return since ? dumps.filter((d) => (d.time ?? d.modified) >= since) : dumps;
  };

  ipcMain.handle('diag:scan', async (_e, days: unknown) => {
    const d = typeof days === 'number' && days > 0 && days <= 365 ? days : 180;
    scanning ??= scan(d).finally(() => (scanning = null));
    return scanning;
  });

  /** „Wyczyść” (true) albo „Pokaż całą historię” (false). Dziennik Windows zostaje nietknięty. */
  ipcMain.handle('diag:clear', async (_e, clear: unknown): Promise<DiagReport> => {
    updateSettings({ diagSince: clear === true ? Date.now() : null });
    // Trwający skan liczył jeszcze według starej granicy.
    await scanning?.catch(() => null);
    scanning ??= scan(180).finally(() => (scanning = null));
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
    const dumps = visible(res.dumps);
    for (const d of dumps) {
      const a = analyses[d.path];
      if (a && a.modified === d.modified && usable(a)) valid[d.path] = a;
    }
    return { dumps, error: res.error, analyses: valid };
  }
  ipcMain.handle('diag:dumps', () => listDumps());

  ipcMain.handle('diag:cdb', () => cdbInfo(userData));

  // WinDbg to paczka MSIX: rejestruje się na koncie użytkownika, więc instaluje ją Electron, a nie sidecar (administrator).
  let installing: Promise<InstallWinDbgResult> | null = null;
  ipcMain.handle('diag:install-windbg', () => {
    installing ??= (async (): Promise<InstallWinDbgResult> => {
      const before = cdbInfo(userData);
      if (before.path) return { ok: true, message: 'Silnik analizy jest już zainstalowany.', cdb: before };
      const r = await new Promise<{ code: string | number | null; out: string }>((resolve) => {
        execFile(
          'winget.exe',
          ['install', '--id', 'Microsoft.WinDbg', '--exact', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
          { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout) => resolve({ code: err ? (err.code ?? null) : 0, out: String(stdout ?? '') }),
        );
      });
      const after = cdbInfo(userData);
      if (after.path) return { ok: true, message: 'Silnik analizy zainstalowany — możesz analizować zrzuty.', cdb: after };
      if (r.code === 'ENOENT') return { ok: false, message: 'Na tym komputerze nie ma narzędzia winget.', cdb: after };
      if (r.code === 0)
        return {
          ok: false,
          message: 'WinDbg jest zainstalowany, ale alias „cdbX64.exe” jest wyłączony. Włącz go: Ustawienia → Aplikacje → Zaawansowane ustawienia aplikacji → Aliasy wykonywania aplikacji.',
          cdb: after,
        };
      const tail = r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^[-\\|/█▒ ]+$/.test(l)).slice(-2).join(' ');
      return { ok: false, message: `Instalacja nie powiodła się${typeof r.code === 'number' ? ` (kod 0x${(r.code >>> 0).toString(16).toUpperCase()})` : ''}. ${tail}`.trim(), cdb: after };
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
    const cdb = cdbInfo(userData);
    if (!cdb.path) return fail('Brak silnika analizy (WinDbg). Zainstaluj go przyciskiem pod listą zrzutów.');
    const sid = await userSid();
    const wait = sidecar.waitFor('dumpAnalysis', (a) => a.path === dumpPath, 7 * 60_000);
    if (!sidecar.send({ cmd: 'analyzeDump', path: dumpPath, cdb: cdb.path, symbols: cdb.symbolCache, sid })) return fail('Czujniki nie działają.');
    let res = (await wait) ?? fail('Analiza nie zakończyła się w 7 minut.');
    if (res.dumpCopy) {
      // Windows zablokował debugger w procesie administratora: uruchamiamy go tutaj, a sidecar czyta wynik i usuwa kopię.
      const out = await runCdbAsUser(cdb.path, res.dumpCopy, cdb.symbolCache);
      const parsed = sidecar.waitFor('dumpAnalysis', (a) => a.path === dumpPath, 30_000);
      if (!sidecar.send({ cmd: 'parseDump', path: dumpPath, ...out })) return fail('Czujniki nie działają.');
      res = (await parsed) ?? fail('Brak odpowiedzi przy odczycie wyniku analizy.');
    }
    if (usable(res)) {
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

  /** Raport o jednym przeanalizowanym zrzucie, do wklejenia w czacie AI. */
  ipcMain.handle('diag:copy-ai-report', async (_e, dumpPath: unknown): Promise<boolean> => {
    const dump = lastDumps.find((d) => d.path === dumpPath);
    const a = dump && analyses[dump.path];
    if (!dump || !a || a.modified !== dump.modified || !usable(a)) return false;
    const all = lastDumps;
    const [sys, events] = await Promise.all([systemInfo(), eventsNear(dump.time ?? dump.modified)]);
    clipboard.writeText(buildAiDumpReport(sys, dump, a, all, { events, screens: screens() }, localSanitizer((opts.disks() ?? []).map((d) => d.key ?? ''))));
    return true;
  });

  ipcMain.handle('diag:copy-report', async () => {
    const report = lastReport ?? (await scan(180));
    const text = buildTextReport(report, opts.disks(), visible(lastDumps), analyses, localSanitizer((opts.disks() ?? []).map((d) => d.key ?? '')));
    clipboard.writeText(text);
    return text.length;
  });

  /** scanQuiet: skan dla migawek. Nie nadpisuje raportu ze Stabilności i pomija „Wyczyść” (migawki porównują pełne okresy). */
  return {
    /** Raport pokazany w Stabilności (albo świeży skan 180 dni) — do paczki .santanapc. */
    report: async (): Promise<DiagReport> => lastReport ?? (await (scanning ??= scan(180).finally(() => (scanning = null)))),
    /** Zrzuty z analizami (wymaga administratora; inaczej wynik z błędem). */
    dumps: listDumps,
    scanQuiet: (days: number): Promise<DiagReport> => build(days, null),
  };
}
