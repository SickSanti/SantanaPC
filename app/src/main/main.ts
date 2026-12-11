import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import path from 'node:path';
import type { Mode } from '../shared/protocol';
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
  createWindow();
  buildTray();

  sidecar.on('status', (st) => win?.webContents.send('sidecar:status', st));
  sidecar.on('snapshot', (snap) => {
    // Okno schowane = nie wysyłamy danych do interfejsu (oszczędność CPU). Etap 2: czarna skrzynka zapisuje dalej.
    if (win && win.isVisible()) win.webContents.send('sidecar:snapshot', snap);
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

// Zamykanie: najpierw grzecznie zatrzymujemy sidecar (w etapie 4 przywróci on sterowanie wentylatorami BIOS).
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  void sidecar.stop().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  /* zostajemy w zasobniku */
});
