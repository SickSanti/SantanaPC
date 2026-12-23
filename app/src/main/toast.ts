import { app, Notification, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { activationUrl, protocolName, type ToastTarget } from './activation';
import { isInstalled } from './setup-ipc';

/*
  Powiadomienia Windows (toast) w jednym miejscu.

  Dlaczego tak:
   - Windows wiąże powiadomienie ze skrótem w Menu Start o tym samym AUMID. Electron sam tworzy taki skrót
     dla każdego .exe, z którego go uruchomiono — także dla node_modules\electron\dist\electron.exe w `npm run dev`.
     Gdy dwa skróty mają ten sam AUMID, Windows potrafi wybrać deweloperski i po kliknięciu uruchamia goły
     electron.exe (ekran „To run a local app…”). Dlatego wersja deweloperska ma osobny AUMID (`.dev`),
     a wersja zainstalowana raz sprząta stary skrót deweloperski.
   - Wersja zainstalowana startuje z Harmonogramu jako administrator i wtedy kliknięcie przez COM do niej nie dociera
     (zob. activation.ts). Dlatego jej powiadomienia otwierają adres santanapc://open/<cel>.
     Wersja przenośna nie rejestruje protokołu i zostaje przy zdarzeniu `click`.
   - Electron gubi zdarzenie `click`, gdy obiekt Notification zostanie posprzątany przez GC — trzymamy referencje.
*/

export const APP_ID = 'pl.santanapc.app';
export const appUserModelId = () => (app.isPackaged ? APP_ID : `${APP_ID}.dev`);

const alive: Notification[] = [];
const MAX_ALIVE = 60;

let handler: (target: ToastTarget) => void = () => {};
let useProtocol = false;
let icon: () => string = () => '';

/** Wywoływane raz przy starcie: co zrobić po kliknięciu (pokazać okno + przejść do zakładki). */
export function initToasts(onClick: (target: ToastTarget) => void, iconPath: () => string) {
  handler = onClick;
  icon = iconPath;
  if (isInstalled()) useProtocol = app.setAsDefaultProtocolClient(protocolName());
  // Test w wersji deweloperskiej (protokół santanapc-dev, ten sam folder danych).
  else if (!app.isPackaged && process.env.SANTANAPC_TOAST_PROTOCOL === '1')
    useProtocol = app.setAsDefaultProtocolClient(protocolName(), process.execPath, [app.getAppPath(), `--user-data-dir=${app.getPath('userData')}`]);
}

const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function toastXml(opts: ToastOptions, target: ToastTarget): string {
  return (
    `<toast activationType="protocol" launch="${xml(activationUrl(target))}"><visual><binding template="ToastGeneric">` +
    `<text>${xml(opts.title)}</text><text>${xml(opts.body)}</text></binding></visual>` +
    `${opts.silent ? '<audio silent="true"/>' : ''}</toast>`
  );
}

interface ToastOptions {
  title: string;
  body: string;
  silent?: boolean;
}

/** Pokazuje powiadomienie. Kliknięcie: okno SantanaPC na wierzch i zakładka `target` ('show' = bez zmiany zakładki). */
export function toast(opts: ToastOptions, target: ToastTarget): boolean {
  if (!Notification.isSupported()) return false;
  show(opts, target, useProtocol);
  return true;
}

function show(opts: ToastOptions, target: ToastTarget, protocol: boolean) {
  const n = protocol
    ? new Notification({ toastXml: toastXml(opts, target) })
    : new Notification({ title: opts.title, body: opts.body, icon: icon(), silent: opts.silent ?? false });
  const drop = () => {
    const i = alive.indexOf(n);
    if (i >= 0) alive.splice(i, 1);
  };
  n.on('click', () => {
    drop();
    handler(target);
  });
  n.on('failed', () => {
    drop();
    if (protocol) show(opts, target, false);
  });
  alive.push(n);
  if (alive.length > MAX_ALIVE) alive.splice(0, alive.length - MAX_ALIVE);
  n.show();
}

/**
 * Jednorazowo (tylko wersja zainstalowana): usuwa skrót „Electron.lnk” z Menu Start użytkownika, jeśli wskazuje na
 * node_modules\electron i ma nasz AUMID, oraz jego wpis aktywatora powiadomień w HKCU\Software\Classes\CLSID.
 * Nie rusza niczego innego.
 */
export function cleanupDevShortcut() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk');
  if (!fs.existsSync(lnk)) return;
  let info: Electron.ShortcutDetails;
  try {
    info = shell.readShortcutLink(lnk);
  } catch {
    return;
  }
  if (!/[\\/]node_modules[\\/]electron[\\/]dist[\\/]electron\.exe$/i.test(info.target)) return;
  if (info.appUserModelId !== APP_ID) return;
  try {
    fs.unlinkSync(lnk);
  } catch {
    return;
  }
  const clsid = info.toastActivatorClsid;
  if (clsid && /^\{[0-9A-F-]{36}\}$/i.test(clsid)) {
    execFile('reg.exe', ['delete', `HKCU\\Software\\Classes\\CLSID\\${clsid}`, '/f'], { windowsHide: true }, () => {});
  }
}
