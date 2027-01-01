import { Detector, foregroundApp } from './detect-game';
import { Gaming } from './gaming';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, shell, Tray } from 'electron';
import { PROFILE_LABEL, type FanProfile } from '../shared/fans';
import { FanManager } from './fans';
import { RgbManager } from './rgb';
import path from 'node:path';
import { extractMetrics, HISTORY_MAX, toHistoryPoint, type HistoryPoint } from '../shared/metrics';
import type { Disk, Mode } from '../shared/protocol';
import type { IncidentSummary } from '../shared/types';
import { IncidentStore } from './incidents';
import { registerDiagnostics } from './diag-ipc';
import { registerSetup } from './setup-ipc';
import { FlightRecorder } from './recorder';
import { getSettings, loadSettings, updateSettings } from './settings';
import { SidecarManager } from './sidecar';
import { Notifier } from './notify';
import { SmartHistory } from './smart-history';
import { SnapshotStore } from './snapshots';
import { runAudit } from './audit';
import { describeIncrease } from '../shared/smart';
import { StressTest } from './stress';
import { temperatureIcon, tierFor } from './tray-icon';
import { Updater } from './updater';
import { registerDrivers } from './drivers';
import { registerPackage } from './package';
import { sendActivation, targetFromArgv, watchActivation, type ToastTarget } from './activation';
import { appUserModelId, cleanupDevShortcut, initToasts, toast } from './toast';
import type { Metrics } from '../shared/metrics';
import type { TrayTemp } from '../shared/types';

/*
  SantanaPC — proces główny.
  Interfejs działa BEZ uprawnień administratora. Uprawnienia dostaje tylko sidecar (okno UAC),
  a tryb Anti-Cheat działa też bez nich (wersja ograniczona).
*/

if (!app.requestSingleInstanceLock()) {
  // Działająca SantanaPC może być podniesiona i nie dostać `second-instance` — sygnał idzie też przez plik.
  if (!process.argv.includes('--autostart')) sendActivation(targetFromArgv(process.argv) ?? 'show');
  app.quit();
} else {
  // Drugie uruchomienie (np. dwuklik pliku .santanapc, gdy SantanaPC już działa) → paczka do podglądu albo pokaż okno.
  app.on('second-instance', (_e, argv) => {
    // Kliknięte powiadomienie (santanapc://) obsługuje watchActivation.
    if (targetFromArgv(argv)) return;
    if (!pkgApi?.openFromArgv(argv)) openByUser();
  });
  // Ten sam AUMID co appId w electron-builder (skrót NSIS w Menu Start). W `npm run dev` osobny, żeby skrót
  // Electron.lnk tworzony przez Electrona dla node_modules\electron nie przejmował powiadomień wersji zainstalowanej.
  app.setAppUserModelId(appUserModelId());
  app.whenReady().then(start);
}

const sidecar = new SidecarManager();
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let recorder: FlightRecorder | null = null;
let incidents: IncidentStore | null = null;
const history: HistoryPoint[] = [];
let disks: Disk[] | null = null;
let fans: FanManager | null = null;
let rgb: RgbManager | null = null;
let notifier: Notifier | null = null;
let updater: Updater | null = null;
let pkgApi: { openFromArgv: (argv: string[]) => boolean } | null = null;
const stress = new StressTest((s) => win?.webContents.send('stress:state', s));
/** Zapisuje trwające sesje gier (koniec pracy aplikacji, uśpienie, wylogowanie). */
let stopGaming = () => {};
let trayKey = '';
let trayTip = '';
let startHidden = process.argv.includes('--autostart');

const iconPath = () => path.join(app.getAppPath(), 'resources', 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 920,
    minHeight: 600,
    show: false,
    backgroundColor: '#08090b',
    title: 'SantanaPC',
    icon: iconPath(),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#08090b', symbolColor: '#8b9099', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Start z Windows (--autostart): od razu do zasobnika, bez okna.
  win.once('ready-to-show', () => {
    if (!startHidden) win?.show();
    startHidden = false;
  });
  // Zamknięcie okna chowa aplikację do zasobnika — monitoring działa dalej.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
  win.on('closed', () => (win = null));
  // Stres-test działa tylko na oczach użytkownika.
  win.on('hide', () => stress.stop('Przerwano: okno zostało schowane.'));
  win.on('minimize', () => stress.stop('Przerwano: okno zostało zminimalizowane.'));
  // Wylogowanie / wyłączenie Windows: before-quit się wtedy nie wywołuje — oznaczamy czysty koniec tutaj.
  win.on('session-end', () => {
    recorder?.markClean();
    stopGaming();
  });

  // Upuszczony plik nie może przełączyć okna na file:// (paczki .santanapc obsługuje interfejs).
  win.webContents.on('will-navigate', (e, url) => {
    if (!process.env.VITE_DEV_SERVER_URL || !url.startsWith(process.env.VITE_DEV_SERVER_URL)) e.preventDefault();
  });

  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(dev);
  else win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function showWindow() {
  if (!win) createWindow();
  win?.show();
  if (win?.isMinimized()) win.restore();
  win?.focus();
}

/** Użytkownik sam otwiera okno: jeśli czeka aktualizacja, od razu o niej mówimy. */
function openByUser() {
  showWindow();
  updater?.promptIfPending();
}

/** Kliknięcie powiadomienia: okno na wierzch i przejście do zakładki (także gdy okno dopiero się ładuje). */
function showAt(target: ToastTarget) {
  if (target === 'show') return openByUser();
  if (target === 'update') return void updater?.openFromToast();
  showWindow();
  if (!win) return;
  const w = win;
  const send = () => w.webContents.send('nav:go', target);
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send);
  else send();
}

const baseTrayIcon = () => nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16, quality: 'best' });

function buildTray() {
  tray = new Tray(baseTrayIcon());
  tray.setToolTip('SantanaPC');
  tray.on('click', () => openByUser());
  refreshTray();
}

function refreshTray() {
  const s = getSettings();
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Pokaż SantanaPC', click: () => openByUser() },
      { type: 'separator' },
      { label: 'Tryb Pełny (PawnIO)', type: 'radio', checked: s.mode === 'full', click: () => setMode('full') },
      { label: 'Tryb Anti-Cheat (awaryjny, bez sterownika)', type: 'radio', checked: s.mode === 'safe', click: () => setMode('safe') },
      { type: 'separator' },
      {
        label: fans?.autoTrigger ? `Wentylatory (auto: ${fans.autoTrigger})` : 'Wentylatory',
        submenu: (['bios', 'quiet', 'balanced', 'performance'] as FanProfile[]).map((p) => ({
          label: p === 'bios' ? 'BIOS (bez sterowania)' : PROFILE_LABEL[p],
          type: 'radio' as const,
          checked: fans?.profile === p,
          click: () => fans?.setProfile(p),
        })),
      },
      {
        label: 'Temperatura na ikonie',
        submenu: (['off', 'cpu', 'gpu'] as TrayTemp[]).map((v) => ({
          label: v === 'off' ? 'Wyłączona' : v.toUpperCase(),
          type: 'radio' as const,
          checked: s.trayTemp === v,
          click: () => setTrayTemp(v),
        })),
      },
      { type: 'separator' },
      updaterMenuItem(),
      { label: 'Zamknij', click: () => app.quit() },
    ]),
  );
}

function updaterMenuItem(): Electron.MenuItemConstructorOptions {
  const u = updater?.state();
  if (!u) return { label: 'Sprawdź aktualizacje', click: () => void updater?.check(true) };
  if (u.phase === 'disabled') return { label: 'Aktualizacje wyłączone (tryb deweloperski)', enabled: false };
  if (u.phase === 'available' && u.latest) return { label: `Aktualizuj do ${u.latest}…`, click: () => void updater?.ask() };
  if (u.phase === 'downloading') return { label: `Pobieranie aktualizacji… ${u.percent ?? 0}%`, enabled: false };
  if (u.phase === 'checking') return { label: 'Sprawdzanie aktualizacji…', enabled: false };
  return { label: 'Sprawdź aktualizacje', click: () => void updater?.check(true) };
}

function setTrayTemp(v: TrayTemp) {
  updateSettings({ trayTemp: v });
  trayKey = '';
  if (v === 'off') tray?.setImage(baseTrayIcon());
  refreshTray();
  win?.webContents.send('settings:changed', getSettings());
}

/** Liczba na ikonie zasobnika — przerysowana tylko, gdy zmieni się wartość albo kolor. */
function updateTray(m: Metrics) {
  if (!tray) return;
  const r = (v: number | null) => (v === null ? '—' : `${Math.round(v)} °C`);
  const tip = `SantanaPC · CPU ${r(m.cpu.temp)} · GPU ${r(m.gpu.temp)}${fans?.autoTrigger ? ` · wentylatory auto: ${fans.autoTrigger}` : ''}`;
  if (tip !== trayTip) {
    trayTip = tip;
    tray.setToolTip(tip);
  }
  const which = getSettings().trayTemp;
  if (which === 'off') return;
  const v = which === 'cpu' ? m.cpu.temp : m.gpu.temp;
  const tier = v === null ? 'normal' : tierFor(which, v);
  const key = `${v === null ? 'x' : Math.round(v)}|${tier}`;
  if (key === trayKey) return;
  trayKey = key;
  tray.setImage(temperatureIcon(v, tier));
}

function setMode(mode: Mode) {
  const s = updateSettings(mode === 'full' ? { mode, elevate: true } : { mode });
  refreshTray();
  void sidecar.start(s.mode, s.elevate, s.intervalMs);
}

function start() {
  const s = loadSettings();
  initToasts(showAt, iconPath);
  cleanupDevShortcut();

  // Czarna skrzynka: najpierw odczyt poprzedniej sesji, potem nowy zapis.
  const dataDir = app.getPath('userData');
  recorder = new FlightRecorder(dataDir);
  incidents = new IncidentStore(dataDir);
  const prev = recorder.readPrevious();
  recorder.start();

  fans = new FanManager(
    dataDir,
    sidecar,
    (st) => {
      if (win && win.isVisible()) win.webContents.send('fans:state', st);
    },
    () => refreshTray(),
  );
  const gaming = new Gaming(dataDir);
  const detector = new Detector();
  fans.watchGames(gaming.data.names);
  ipcMain.handle('gaming:get', () => gaming.data);
  ipcMain.handle('gaming:names', (_e, names: unknown) => {
    if (!Array.isArray(names) || names.length > 32 || names.some(n => typeof n !== 'string' || !/^[^\\/]{1,250}\.exe$/i.test(n))) return;
    gaming.data.names = [...new Set(names.map(n => n.toLowerCase()))];
    gaming.save();
    fans?.watchGames(gaming.watchList());
  });
  stopGaming = () => gaming.stop();
  powerMonitor.on('suspend', () => gaming.stop());
  sidecar.on('fanEvent', (e) => {
    if (e.kind === 'emergency') stress.stop('Przerwano: alarm termiczny — wentylatory na 100%.');
    if (e.kind === 'emergency' || e.kind === 'watchdog')
      toast(
        { title: e.kind === 'emergency' ? 'SantanaPC: wysoka temperatura' : 'SantanaPC: wentylatory wróciły do BIOS', body: e.message },
        e.kind === 'emergency' ? 'dashboard' : 'fans',
      );
  });
  // Podświetlenie: domyślnie wyłączone — wtedy RgbManager nie wysyła żadnej komendy rgb*.
  rgb = new RgbManager(sidecar, (st) => win?.webContents.send('rgb:changed', st));
  powerMonitor.on('suspend', () => {
    stress.stop('Przerwano: uśpienie komputera.');
    fans?.release();
    rgb?.suspend();
  });
  powerMonitor.on('resume', () => {
    fans?.resume();
    rgb?.resume();
  });
  powerMonitor.on('lock-screen', () => rgb?.lock());
  powerMonitor.on('unlock-screen', () => rgb?.unlock());

  createWindow();
  buildTray();

  notifier = new Notifier(dataDir, (e) => { gaming.alert(e); win?.webContents.send('notify:new', e); });
  notifier.start();
  let lastPhase = '';
  updater = new Updater(() => win, () => showWindow(), (u) => {
    win?.webContents.send('update:state', u);
    const key = `${u.phase}|${u.latest}|${u.phase === 'downloading' ? Math.floor((u.percent ?? 0) / 10) : ''}`;
    if (key !== lastPhase) {
      lastPhase = key;
      refreshTray();
    }
  });
  updater.start();
  refreshTray();
  registerDrivers();
  ipcMain.handle('update:state', () => updater?.state());
  ipcMain.handle('update:check', () => updater?.check(true));
  ipcMain.on('update:ask', () => void updater?.ask());
  ipcMain.handle('update:set-auto', (_e, v: unknown) => {
    if (typeof v === 'boolean') updateSettings({ updates: { ...getSettings().updates, auto: v } });
    return getSettings();
  });
  const smart = new SmartHistory(dataDir);
  const snapshots = new SnapshotStore(dataDir);

  if (!prev.clean && prev.data) {
    void incidents.checkPrevious(prev.data).then((inc) => {
      if (!inc) return;
      const summary = incidents!.list().find((x) => x.id === inc.id);
      if (!summary) return;
      announceIncident(summary);
    });
  }

  sidecar.on('status', (st) => {
    win?.webContents.send('sidecar:status', st);
    if (st.hello) recorder?.setMode(st.hello.mode);
  });
  sidecar.on('snapshot', (snap) => {
    recorder?.push(snap);
    fans?.onSnapshot(snap);
    rgb?.onSnapshot(snap);
    const m = extractMetrics(snap);
    // W trakcie zamykania próbki jeszcze przychodzą: nie mogą otworzyć nowej, pustej sesji.
    const detected = quitting ? [] : detector.detect(snap.top, m.t, foregroundApp());
    if (!quitting && (detected.length || gaming.data.names.length || gaming.data.active.length)) {
      const pump = fans?.state().channels.find(c => c.config.role === 'pump')?.rpm ?? null;
      const before=gaming.watchList().join('|');
      gaming.sample(snap.running,m,pump,detected);
      const after=gaming.watchList();
      if(before!==after.join('|')) fans?.watchGames(after);
    }
    history.push(toHistoryPoint(m));
    notifier?.onTop(snap.top);
    notifier?.onMetrics(m);
    stress.onTemp(m.cpu.temp);
    updateTray(m);
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    // Okno schowane = nie wysyłamy danych do interfejsu (oszczędność CPU). Czarna skrzynka zapisuje dalej.
    if (win && win.isVisible()) win.webContents.send('sidecar:snapshot', snap);
  });
  sidecar.on('disks', (d) => {
    disks = d;
    win?.webContents.send('sidecar:disks', d);
    // Przyrost liczników uszkodzeń SMART względem poprzedniego odczytu (także z poprzedniego uruchomienia).
    const grown = smart.update(d);
    const byDisk = new Map<string, string[]>();
    for (const g of grown) byDisk.set(g.disk, [...(byDisk.get(g.disk) ?? []), describeIncrease(g.inc)]);
    for (const [disk, lines] of byDisk) notifier?.post('smart', `dysk ${disk} się pogarsza`, `${lines.join('; ')}. Zrób kopię ważnych danych.`);
    win?.webContents.send('smart:history', smart.list());
  });

  const diag = registerDiagnostics({ userData: dataDir, sidecar, incidents: () => incidents, disks: () => disks });

  // ---------- etap 6: powiadomienia, historia SMART, audyt, migawki ----------
  ipcMain.handle('settings:set-notify', (_e, patch: unknown) => {
    const cur = getSettings().notify;
    const next = { ...cur };
    if (patch && typeof patch === 'object')
      for (const k of Object.keys(cur) as (keyof typeof cur)[]) {
        const v = (patch as Record<string, unknown>)[k];
        if (typeof v === 'boolean') next[k] = v;
      }
    return updateSettings({ notify: next });
  });
  ipcMain.handle('notify:list', () => notifier?.list() ?? []);
  ipcMain.handle('notify:clear', () => notifier?.clear());
  // Powiadomienie testowe: kliknięcie ma otworzyć okno na zakładce Dyski (sprawdza AUMID i nawigację).
  ipcMain.handle('notify:test', () => toast({ title: 'SantanaPC: powiadomienie testowe', body: 'Kliknij, żeby otworzyć SantanaPC na zakładce z dyskami.' }, 'disks'));
  ipcMain.handle('smart:history', () => smart.list());
  ipcMain.handle('smart:ack', (_e, key: unknown) => {
    if (typeof key === 'string') smart.ack(key);
    return smart.list();
  });
  ipcMain.handle('audit:run', () => runAudit(sidecar));
  const snapCtx = () => ({
    appVersion: app.getVersion(),
    mode: sidecar.getStatus().hello?.mode ?? null,
    history,
    disks,
    scan: diag.scanQuiet,
    audit: () => runAudit(sidecar),
  });
  ipcMain.handle('snapshots:list', () => snapshots.list());
  ipcMain.handle('snapshots:get', (_e, id: unknown) => (typeof id === 'string' ? snapshots.get(id) : null));
  ipcMain.handle('snapshots:current', () => snapshots.build('Teraz', snapCtx()));
  ipcMain.handle('snapshots:create', async (_e, name: unknown) => {
    const s = await snapshots.build(typeof name === 'string' ? name : '', snapCtx());
    snapshots.save(s);
    return { id: s.id, name: s.name, createdAt: s.createdAt };
  });
  ipcMain.handle('snapshots:rename', (_e, id: unknown, name: unknown) => {
    if (typeof id === 'string' && typeof name === 'string') snapshots.rename(id, name);
  });
  ipcMain.handle('snapshots:delete', (_e, id: unknown) => {
    if (typeof id === 'string') snapshots.remove(id);
  });
  pkgApi = registerPackage({
    win: () => win,
    showWindow,
    sidecar,
    diag,
    audit: () => runAudit(sidecar),
    incidents: () => incidents,
    snapshots,
    smart,
    disks: () => disks,
  });
  pkgApi.openFromArgv(process.argv);
  registerSetup({
    sidecar,
    restartSidecar: () => {
      const st = getSettings();
      void sidecar.start(st.mode, st.elevate, st.intervalMs);
    },
  });

  ipcMain.handle('fans:get', () => fans?.state() ?? null);
  ipcMain.on('fans:set-profile', (_e, p: unknown) => fans?.setProfile(p));
  ipcMain.on('fans:set-channel', (_e, id: unknown, patch: unknown) => fans?.setChannel(id, patch));
  ipcMain.on('fans:set-curve', (_e, id: unknown, profile: unknown, points: unknown) => fans?.setCurve(id, profile, points));
  ipcMain.on('fans:calibrate', (_e, id: unknown) => fans?.calibrate(id));
  ipcMain.on('fans:cancel-calibration', () => fans?.cancelCalibration());
  ipcMain.on('fans:identify', (_e, id: unknown) => fans?.identify(id));
  ipcMain.on('fans:set-auto', (_e, patch: unknown) => fans?.setAuto(patch));
  ipcMain.handle('fans:processes', () => fans?.listProcesses() ?? []);
  ipcMain.handle('fans:pick-exe', async () => {
    const r = win
      ? await dialog.showOpenDialog(win, { title: 'Wybierz program (.exe)', filters: [{ name: 'Programy', extensions: ['exe'] }], properties: ['openFile'] })
      : null;
    if (!r || r.canceled || !r.filePaths[0]) return null;
    return path.basename(r.filePaths[0]);
  });
  ipcMain.handle('rgb:get', () => rgb?.ui());
  ipcMain.handle('rgb:set-enabled', (_e, v: unknown) => rgb?.setEnabled(v));
  ipcMain.on('rgb:set-config', (_e, cfg: unknown) => rgb?.setConfig(cfg));
  ipcMain.handle('rgb:set-options', (_e, patch: unknown) => rgb?.setOptions(patch));
  ipcMain.handle('rgb:save', () => rgb?.save());
  ipcMain.on('rgb:test', (_e, zone: unknown, count: unknown) => rgb?.test(zone, count));
  ipcMain.handle('rgb:restore-snapshot', () => rgb?.restoreSnapshot());
  ipcMain.handle('rgb:set-ram', (_e, v: unknown) => rgb?.setRam(v));
  ipcMain.handle('rgb:ram-save-static', (_e, color: unknown) => rgb?.ramSaveStatic(color));
  ipcMain.handle('stress:get', () => stress.state());
  ipcMain.handle('stress:start', (_e, opts: unknown) => {
    const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
    return stress.start({ level: o.level, seconds: o.seconds, limit: o.limit }, history.length ? (history[history.length - 1].v[0] ?? null) : null);
  });
  ipcMain.on('stress:stop', () => stress.stop('Zatrzymano przyciskiem STOP.'));
  ipcMain.handle('settings:set-tray-temp', (_e, v: unknown) => {
    if (v === 'off' || v === 'cpu' || v === 'gpu') setTrayTemp(v);
    return getSettings();
  });

  ipcMain.handle('history:get', () => history);
  ipcMain.handle('disks:get', () => disks);
  ipcMain.on('disks:refresh', () => sidecar.refreshDisks());
  ipcMain.handle('recorder:live', () => recorder?.current() ?? null);
  ipcMain.handle('incidents:list', () => incidents?.list() ?? []);
  ipcMain.handle('incidents:get', (_e, id: unknown) => (typeof id === 'string' ? (incidents?.get(id) ?? null) : null));
  ipcMain.handle('incidents:delete', (_e, id: unknown) => {
    if (typeof id === 'string') incidents?.remove(id);
  });
  // Zapis testowy: bieżące 2 minuty jako incydent — do sprawdzenia, czy czarna skrzynka działa.
  ipcMain.handle('incidents:test', () => {
    const data = recorder?.current();
    if (!data || !data.t.length || !incidents) return null;
    const inc = incidents.save({ kind: 'test', lastSampleAt: data.t[data.t.length - 1], events: [], data });
    return incidents.list().find((x) => x.id === inc.id) ?? null;
  });
  ipcMain.on('settings:set-advanced', (_e, v: unknown) => {
    if (typeof v === 'boolean') updateSettings({ advanced: v });
  });

  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('sidecar:status', () => sidecar.getStatus());
  ipcMain.on('sidecar:set-mode', (_e, mode: unknown) => {
    if (mode === 'safe' || mode === 'full') setMode(mode);
  });
  ipcMain.on('sidecar:set-elevate', (_e, elevate: unknown) => {
    if (typeof elevate !== 'boolean') return;
    const st = updateSettings({ elevate });
    void sidecar.start(st.mode, st.elevate, st.intervalMs);
  });
  ipcMain.on('sidecar:restart', () => {
    const st = getSettings();
    void sidecar.start(st.mode, st.elevate, st.intervalMs);
  });
  ipcMain.on('open-external', (_e, target: unknown) => {
    if (target === 'pawnio') void shell.openExternal('https://pawnio.eu/');
    if (target === 'windbg-store') void shell.openExternal('ms-windows-store://pdp/?productid=9PGJGD53TN86');
  });

  watchActivation(showAt);
  // Powiadomienie kliknięte w Centrum powiadomień, gdy SantanaPC nie działała.
  const cold = targetFromArgv(process.argv);
  if (cold) showAt(cold);

  void sidecar.start(s.mode, s.elevate, s.intervalMs);
}

/** Nowy incydent: powiadomienie Windows + baner w aplikacji. */
function announceIncident(summary: IncidentSummary) {
  const send = () => win?.webContents.send('incidents:new', summary);
  if (win?.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
  toast({ title: 'SantanaPC: komputer uruchomił się ponownie po awarii', body: 'Czarna skrzynka zapisała 2 minuty przed awarią. Kliknij, żeby zobaczyć.' }, 'diag');
}

// Zamykanie: wentylatory do BIOS, światła RGB oddane płycie (rgbClose), potem grzecznie zatrzymujemy sidecar
// (który i tak oddaje wentylatory BIOS-owi, a światła płycie przy wyjściu).
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  recorder?.markClean();
  stopGaming();
  notifier?.stop();
  updater?.stop();
  stress.stop('Zamykanie aplikacji.');
  fans?.release();
  e.preventDefault();
  void (rgb?.shutdown() ?? Promise.resolve())
    .catch(() => {})
    .then(() => sidecar.stop())
    .finally(() => app.quit());
});

app.on('window-all-closed', () => {
  /* zostajemy w zasobniku */
});
