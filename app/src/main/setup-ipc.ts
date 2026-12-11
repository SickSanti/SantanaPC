import { app, ipcMain } from 'electron';
import { execFile } from 'node:child_process';
import type { AppInfo } from '../shared/types';
import { getSettings, updateSettings } from './settings';
import type { SidecarManager } from './sidecar';

/*
  Instalacja i autostart. Autostart = zadanie w Harmonogramie z najwyższymi uprawnieniami (tworzy je sidecar,
  bo ma administratora), dzięki czemu po zalogowaniu SantanaPC startuje bez okna UAC.
  Tylko dla wersji zainstalowanej w Program Files — wersja przenośna leży w folderze, do którego może pisać każdy program.
*/

export const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_DIR;

export function isInstalled(): boolean {
  if (!app.isPackaged || isPortable()) return false;
  const exe = process.execPath.toLowerCase();
  return [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter((p): p is string => !!p)
    .some((p) => exe.startsWith(p.toLowerCase().replace(/\\?$/, '\\')));
}

function userSid(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10_000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(/"(S-1-5-21(?:-\d+){4})"/.exec(out)?.[1] ?? null);
    });
  });
}

export function registerSetup(opts: { sidecar: SidecarManager; restartSidecar: () => void }) {
  const { sidecar } = opts;

  async function setAutostart(enabled: boolean): Promise<{ ok: boolean; message: string }> {
    if (enabled && !isInstalled()) return { ok: false, message: 'Start z Windows działa tylko w zainstalowanej wersji SantanaPC.' };
    if (!sidecar.getStatus().hello?.isAdmin) return { ok: false, message: 'Do zmiany startu z Windows potrzebne są uprawnienia administratora (tryb Pełny).' };
    const sid = enabled ? await userSid() : null;
    if (enabled && !sid) return { ok: false, message: 'Nie udało się ustalić konta użytkownika.' };
    const wait = sidecar.waitFor('actionResult', (a) => a.action === 'setAutostart', 40_000);
    if (!sidecar.send({ cmd: 'setAutostart', enabled, sid })) return { ok: false, message: 'Czujniki nie działają.' };
    const r = await wait;
    if (!r) return { ok: false, message: 'Brak odpowiedzi.' };
    if (r.ok) updateSettings({ autostart: enabled });
    return { ok: r.ok, message: r.message };
  }

  ipcMain.handle('app:info', (): AppInfo => ({
    version: app.getVersion(),
    installed: isInstalled(),
    portable: isPortable(),
    autostart: getSettings().autostart,
  }));
  ipcMain.handle('app:set-autostart', (_e, v: unknown) => (typeof v === 'boolean' ? setAutostart(v) : { ok: false, message: '' }));
  ipcMain.on('app:welcomed', () => updateSettings({ welcomed: true }));

  ipcMain.handle('pawnio:install', async () => {
    if (!sidecar.getStatus().hello?.isAdmin) return { ok: false, message: 'Instalacja wymaga uprawnień administratora.' };
    const wait = sidecar.waitFor('actionResult', (a) => a.action === 'installPawnIo', 7 * 60_000);
    if (!sidecar.send({ cmd: 'installPawnIo' })) return { ok: false, message: 'Czujniki nie działają.' };
    const r = await wait;
    if (!r) return { ok: false, message: 'Instalacja trwa zbyt długo — sprawdź później.' };
    // Sterownik ładuje się przy starcie czujników — uruchamiamy je ponownie.
    if (r.ok) setTimeout(opts.restartSidecar, 500);
    return { ok: r.ok, message: r.message };
  });

  // Wersja zainstalowana: autostart włączony domyślnie. Przy każdym starcie odświeżamy zadanie
  // (po aktualizacji zmienia się nic albo ścieżka — /F nadpisuje).
  let done = false;
  sidecar.on('status', (st) => {
    if (done || st.phase !== 'running' || !st.hello?.isAdmin || !isInstalled()) return;
    done = true;
    const want = getSettings().autostart;
    if (want !== false) void setAutostart(true);
  });
}
