import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, shell, Tray } from 'electron';
import path from 'node:path';
import { extractMetrics, HISTORY_MAX, toHistoryPoint, type HistoryPoint } from '../shared/metrics';
import type { Disk, Mode } from '../shared/protocol';
import type { IncidentSummary } from '../shared/types';
import { IncidentStore } from './incidents';
import { registerDiagnostics } from './diag-ipc';
import { FlightRecorder } from './recorder';
import { getSettings, loadSettings, updateSettings } from './settings';
import { SidecarManager } from './sidecar';

/*
  SantanaPC — proces główny.
  Interfejs działa BEZ uprawnień administratora. Uprawnienia dostaje tylko sidecar (okno UAC),
  a tryb Anti-Cheat działa też bez nich (wersja ograniczona).
*/

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.setAppUserModelId('pl.santanapc.app');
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
  win.once('ready-to-show', () => win?.show());
  // Zamknięcie okna chowa aplikację do zasobnika — monitoring działa dalej.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
  win.on('closed', () => (win = null));
  // Wylogowanie / wyłączenie Windows: before-quit się wtedy nie wywołuje — oznaczamy czysty koniec tutaj.
  win.on('session-end', () => recorder?.markClean());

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

function buildTray() {
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(img);
  tray.setToolTip('SantanaPC');
  tray.on('click', () => showWindow());
  refreshTray();
}

function refreshTray() {
  const s = getSettings();
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Pokaż SantanaPC', click: () => showWindow() },
      { type: 'separator' },
      { label: 'Tryb Pełny (PawnIO)', type: 'radio', checked: s.mode === 'full', click: () => setMode('full') },
      { label: 'Tryb Anti-Cheat (awaryjny, bez sterownika)', type: 'radio', checked: s.mode === 'safe', click: () => setMode('safe') },
      { type: 'separator' },
      { label: 'Zamknij', click: () => app.quit() },
    ]),
  );
}

function setMode(mode: Mode) {
  const s = updateSettings({ mode });
  refreshTray();
  void sidecar.start(s.mode, s.elevate, s.intervalMs);
}

function start() {
  const s = loadSettings();

  // Czarna skrzynka: najpierw odczyt poprzedniej sesji, potem nowy zapis.
  const dataDir = app.getPath('userData');
  recorder = new FlightRecorder(dataDir);
  incidents = new IncidentStore(dataDir);
  const prev = recorder.readPrevious();
  recorder.start();

  createWindow();
  buildTray();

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
    history.push(toHistoryPoint(extractMetrics(snap)));
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    // Okno schowane = nie wysyłamy danych do interfejsu (oszczędność CPU). Czarna skrzynka zapisuje dalej.
    if (win && win.isVisible()) win.webContents.send('sidecar:snapshot', snap);
  });
  sidecar.on('disks', (d) => {
    disks = d;
    win?.webContents.send('sidecar:disks', d);
  });

  registerDiagnostics({ userData: dataDir, sidecar, incidents: () => incidents, disks: () => disks });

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
  });

  void sidecar.start(s.mode, s.elevate, s.intervalMs);
}

/** Nowy incydent: powiadomienie Windows + baner w aplikacji. */
function announceIncident(summary: IncidentSummary) {
  const send = () => win?.webContents.send('incidents:new', summary);
  if (win?.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
  if (Notification.isSupported()) {
    const n = new Notification({
      title: 'SantanaPC: komputer uruchomił się ponownie po awarii',
      body: 'Czarna skrzynka zapisała 2 minuty przed awarią. Kliknij, żeby zobaczyć.',
      icon: iconPath(),
    });
    n.on('click', () => showWindow());
    n.show();
  }
}

// Zamykanie: najpierw grzecznie zatrzymujemy sidecar (w etapie 4 przywróci on sterowanie wentylatorami BIOS).
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  recorder?.markClean();
  e.preventDefault();
  void sidecar.stop().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  /* zostajemy w zasobniku */
});
