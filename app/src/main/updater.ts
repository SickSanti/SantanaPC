import { app, BrowserWindow, dialog, shell } from 'electron';
import { toast } from './toast';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/types';
import { getSettings, updateSettings } from './settings';
import { isPortable } from './setup-ipc';

/*
  Aktualizacje z GitHub Releases (SickSanti/SantanaPC, plik latest.yml).
  - Sprawdzanie: 60 s po starcie, potem co 6 h (przełącznik w Ustawieniach) + ręcznie (Ustawienia, zasobnik).
  - Nic nie pobiera się bez zgody: okno z pytaniem (gdy SantanaPC jest na wierzchu) albo powiadomienie Windows,
    które to okno otwiera. „Pomiń tę wersję” = cisza aż do następnej.
  - Wersja zainstalowana: pobranie → instalator w tle (jedno okno UAC, bo Program Files) → SantanaPC wraca sama.
    Zamykanie przechodzi przez zwykłe before-quit, więc wentylatory wracają do BIOS-u, a sidecar się zamyka.
  - Wersja przenośna: tylko link do strony pobierania. Tryb deweloperski: wyłączone.
*/

export const RELEASES_URL = 'https://github.com/SickSanti/SantanaPC/releases/latest';
const FIRST_CHECK_MS = 60_000;
const INTERVAL_MS = 6 * 60 * 60_000;

export class Updater {
  private st: UpdateState;
  private info: UpdateInfo | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** wersja, o której już powiadomiliśmy w tej sesji (bez powtórek co 6 h) */
  private announced: string | null = null;
  /** wersja, o którą okno już zapytało w tej sesji */
  private asked: string | null = null;
  private asking = false;
  private logFile: string;

  constructor(
    private win: () => BrowserWindow | null,
    private showWindow: () => void,
    private onState: (s: UpdateState) => void,
  ) {
    this.logFile = path.join(app.getPath('userData'), 'updater.log');
    this.st = {
      phase: app.isPackaged ? 'idle' : 'disabled',
      current: app.getVersion(),
      latest: null,
      percent: null,
      message: app.isPackaged ? null : 'W trybie deweloperskim aktualizacje są wyłączone.',
      checkedAt: null,
      portable: isPortable(),
    };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = { info: (m) => this.log('info', m), warn: (m) => this.log('warn', m), error: (m) => this.log('error', m), debug: () => {} };
    autoUpdater.on('download-progress', (p) => {
      this.set({ phase: 'downloading', percent: Math.round(p.percent) });
      this.win()?.setProgressBar(p.percent / 100);
    });
    autoUpdater.on('error', (err) => {
      this.win()?.setProgressBar(-1);
      if (this.st.phase === 'downloading') this.set({ phase: 'error', percent: null, message: `Pobieranie nieudane: ${short(err)}` });
    });
  }

  state = () => this.st;

  start() {
    if (this.st.phase === 'disabled') return;
    setTimeout(() => void this.check(false), FIRST_CHECK_MS);
    this.timer = setInterval(() => void this.check(false), INTERVAL_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** manual = kliknięte przez użytkownika: pokazujemy wynik także wtedy, gdy nic nowego nie ma. */
  async check(manual: boolean): Promise<UpdateState> {
    if (this.st.phase === 'disabled' || this.st.phase === 'downloading' || this.st.phase === 'ready') return this.st;
    if (!manual && !getSettings().updates.auto) return this.st;
    this.set({ phase: 'checking', message: null });
    try {
      const r = await autoUpdater.checkForUpdates();
      const info = r?.updateInfo ?? null;
      const newer = !!r?.isUpdateAvailable && !!info;
      this.info = newer ? info : null;
      this.set({ phase: newer ? 'available' : 'none', latest: info?.version ?? null, checkedAt: Date.now() });
      if (newer && info) {
        if (manual) void this.ask();
        else if (getSettings().updates.skip !== info.version && this.announced !== info.version) {
          this.announced = info.version;
          this.announce(info.version);
        }
      } else if (manual) {
        void this.message('Masz najnowszą wersję', `SantanaPC ${app.getVersion()} jest aktualna.`);
      }
    } catch (err) {
      this.set({ phase: 'error', checkedAt: Date.now(), message: `Nie udało się sprawdzić aktualizacji: ${short(err)}` });
      if (manual) void this.message('Nie udało się sprawdzić aktualizacji', `${short(err)}\n\nSprawdź połączenie z internetem albo zajrzyj na stronę wydań.`);
    }
    return this.st;
  }

  /** Kliknięte powiadomienie o aktualizacji (także z Centrum powiadomień po restarcie, gdy jeszcze nie sprawdzaliśmy). */
  async openFromToast(): Promise<void> {
    this.showWindow();
    if (this.st.phase === 'available') await this.ask();
    else await this.check(true);
  }

  /** Użytkownik sam otworzył okno, a aktualizacja czeka: pytamy raz na wersję w tej sesji. */
  promptIfPending() {
    const v = this.info?.version;
    if (!v || this.st.phase !== 'available' || this.asked === v || getSettings().updates.skip === v) return;
    void this.ask();
  }

  /** Okno z pytaniem — zawsze na życzenie użytkownika albo po kliknięciu powiadomienia. */
  async ask(): Promise<void> {
    const info = this.info;
    if (!info) return;
    if (this.asking) return this.showWindow();
    this.asking = true;
    this.asked = info.version;
    try {
      this.showWindow();
      const w = this.win();
      const notes = plainNotes(info.releaseNotes);
      const portable = this.st.portable;
      const opts: Electron.MessageBoxOptions = {
        type: 'info',
        title: 'Aktualizacja SantanaPC',
        message: `Dostępna jest nowa wersja SantanaPC ${info.version}`,
        detail:
          `Masz wersję ${app.getVersion()}.` +
          (notes ? `\n\nCo nowego:\n${notes}` : '') +
          (portable
            ? '\n\nTo wersja przenośna — pobierz nowy plik ze strony wydań.'
            : '\n\nSantanaPC pobierze aktualizację, zamknie się na chwilę i uruchomi ponownie. Ustawienia, krzywe wentylatorów i historia zostają. Wentylatory na czas instalacji wracają pod BIOS.'),
        buttons: [portable ? 'Otwórz stronę pobierania' : 'Aktualizuj teraz', 'Później', 'Pomiń tę wersję'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      };
      const { response } = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
      if (response === 2) {
        updateSettings({ updates: { ...getSettings().updates, skip: info.version } });
        this.onState(this.st);
      } else if (response === 0) {
        if (portable) void shell.openExternal(RELEASES_URL);
        else void this.download();
      }
    } finally {
      this.asking = false;
    }
  }

  private async download() {
    this.set({ phase: 'downloading', percent: 0, message: null });
    try {
      await autoUpdater.downloadUpdate();
      this.win()?.setProgressBar(-1);
      this.set({ phase: 'ready', percent: 100 });
      this.log('info', 'Pobrano, uruchamiam instalator.');
      // isSilent: bez okna instalatora; isForceRunAfter: SantanaPC startuje sama po instalacji.
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 800);
    } catch (err) {
      this.win()?.setProgressBar(-1);
      this.set({ phase: 'error', percent: null, message: `Pobieranie nieudane: ${short(err)}` });
    }
  }

  private announce(version: string) {
    const w = this.win();
    if (w && w.isVisible() && w.isFocused()) {
      void this.ask();
      return;
    }
    toast({ title: `SantanaPC ${version} jest dostępna`, body: 'Kliknij, żeby zobaczyć, co nowego, i zaktualizować.' }, 'update');
  }

  private async message(message: string, detail: string) {
    const w = this.win();
    const opts: Electron.MessageBoxOptions = { type: 'info', title: 'Aktualizacje SantanaPC', message, detail, buttons: ['OK'], noLink: true };
    if (w) await dialog.showMessageBox(w, opts);
    else await dialog.showMessageBox(opts);
  }

  private set(patch: Partial<UpdateState>) {
    this.st = { ...this.st, ...patch };
    this.onState(this.st);
  }

  private log(level: string, msg: unknown) {
    try {
      const line = `${new Date().toISOString()} ${level} ${typeof msg === 'string' ? msg : JSON.stringify(msg)}\n`;
      const st = fs.statSync(this.logFile, { throwIfNoEntry: false });
      if (st && st.size > 256 * 1024) fs.renameSync(this.logFile, `${this.logFile}.old`);
      fs.appendFileSync(this.logFile, line);
    } catch {
      /* dziennik jest pomocniczy */
    }
  }
}

function short(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|net::ERR/i.test(m)) return 'brak połączenia z serwerem.';
  return m.split('\n')[0].slice(0, 200);
}

/** Notatki wydania z GitHuba (HTML albo Markdown) → krótki zwykły tekst do okna. */
function plainNotes(n: UpdateInfo['releaseNotes']): string {
  const raw = Array.isArray(n) ? n.map((x) => x.note ?? '').join('\n') : (n ?? '');
  const text = raw
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(p|li|h\d|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > 900 ? `${text.slice(0, 900).trimEnd()}…` : text;
}
