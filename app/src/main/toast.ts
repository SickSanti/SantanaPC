import { app, Notification, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { NavTarget } from '../shared/types';

/*
  Powiadomienia Windows (toast) w jednym miejscu.

  Dlaczego tak:
   - Windows wiąże powiadomienie ze skrótem w Menu Start o tym samym AUMID. Electron sam tworzy taki skrót
     dla każdego .exe, z którego go uruchomiono — także dla node_modules\electron\dist\electron.exe w `npm run dev`.
     Gdy dwa skróty mają ten sam AUMID, Windows potrafi wybrać deweloperski i po kliknięciu uruchamia goły
     electron.exe (ekran „To run a local app…”). Dlatego wersja deweloperska ma osobny AUMID (`.dev`),
     a wersja zainstalowana raz sprząta stary skrót deweloperski.
   - Electron gubi zdarzenie `click`, gdy obiekt Notification zostanie posprzątany przez GC — trzymamy referencje.
*/

export const APP_ID = 'pl.santanapc.app';
export const appUserModelId = () => (app.isPackaged ? APP_ID : `${APP_ID}.dev`);

const alive: Notification[] = [];
const MAX_ALIVE = 60;

let handler: (target: NavTarget | null) => void = () => {};
let icon: () => string = () => '';

/** Wywoływane raz przy starcie: co zrobić po kliknięciu (pokazać okno + przejść do zakładki). */
export function initToasts(onClick: (target: NavTarget | null) => void, iconPath: () => string) {
  handler = onClick;
  icon = iconPath;
}

/** Pokazuje powiadomienie. Kliknięcie: okno SantanaPC na wierzch i zakładka `target` (null = bez zmiany zakładki). */
export function toast(
  opts: { title: string; body: string; silent?: boolean },
  target: NavTarget | null,
  onClick?: () => void,
): boolean {
  if (!Notification.isSupported()) return false;
  const n = new Notification({ title: opts.title, body: opts.body, icon: icon(), silent: opts.silent ?? false });
  const drop = () => {
    const i = alive.indexOf(n);
    if (i >= 0) alive.splice(i, 1);
  };
  n.on('click', () => {
    drop();
    if (onClick) onClick();
    else handler(target);
  });
  n.on('failed', drop);
  alive.push(n);
  if (alive.length > MAX_ALIVE) alive.splice(0, alive.length - MAX_ALIVE);
  n.show();
  return true;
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
