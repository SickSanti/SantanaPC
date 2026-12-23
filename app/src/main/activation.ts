import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NavTarget } from '../shared/types';

/*
  Przekazywanie „pokaż okno / otwórz zakładkę” do działającej SantanaPC, także podniesionej (autostart).

  Dlaczego tak: z Harmonogramu SantanaPC działa jako administrator, a powłoka Windows (powiadomienia, skróty) nie.
  Kliknięcie powiadomienia przez COM nie trafia wtedy do działającego procesu: Windows uruchamia drugi egzemplarz
  (-Embedding), ten kończy się na blokadzie jednej instancji, a po 30 s w dzienniku jest DCOM 10010. Komunikat
  okienkowy, na którym opiera się `second-instance`, też może zostać zatrzymany (UIPI: niższy poziom → wyższy).
  Dlatego powiadomienie otwiera adres santanapc://open/<cel>, a drugi egzemplarz zapisuje cel do pliku,
  który działający egzemplarz obserwuje.

  Bezpieczeństwo: do pliku i adresu może pisać każdy program użytkownika. Przyjmujemy wyłącznie nazwę z białej listy,
  a jej jedynym skutkiem jest pokazanie okna. Żadnych ścieżek, poleceń ani parametrów.
*/

export type ToastTarget = NavTarget | 'show' | 'update';

const TARGETS: readonly ToastTarget[] = ['show', 'update', 'dashboard', 'disks', 'diag', 'recorder', 'fans', 'settings'];
/** Wersja deweloperska ma osobny protokół, żeby nie przejąć powiadomień zainstalowanej. */
export const protocolName = () => (app.isPackaged ? 'santanapc' : 'santanapc-dev');

const asTarget = (v: string | undefined): ToastTarget | null => TARGETS.find((t) => t === v) ?? null;

export const activationUrl = (t: ToastTarget) => `${protocolName()}://open/${t}`;

/** Cel z argumentów uruchomienia: tylko dokładny adres santanapc://open/<cel z białej listy>. */
export function targetFromArgv(argv: string[]): ToastTarget | null {
  for (const a of argv) {
    const m = /^([a-z-]+):\/\/open\/([a-z]+)\/?$/.exec(a);
    if (m && m[1] === protocolName()) return asTarget(m[2]);
  }
  return null;
}

const signalDir = () => path.join(app.getPath('userData'), 'activation');
const signalFile = () => path.join(signalDir(), 'signal');

/** Drugi egzemplarz: przekaż cel działającemu i pozwól mu wyjść na wierzch. */
export function sendActivation(target: ToastTarget) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    koffi.load('user32.dll').func('int __stdcall AllowSetForegroundWindow(uint32_t pid)')(0xffffffff);
  } catch {
    /* okno najwyżej zamiga na pasku zadań */
  }
  try {
    fs.mkdirSync(signalDir(), { recursive: true });
    const tmp = `${signalFile()}.${process.pid}`;
    fs.writeFileSync(tmp, `${target} ${randomBytes(8).toString('hex')}`);
    fs.renameSync(tmp, signalFile());
  } catch (err) {
    console.error('[activation] zapis nieudany', err);
  }
}

function readSignal(): { target: ToastTarget; id: string } | null {
  try {
    if (fs.statSync(signalFile()).size > 64) return null;
    const m = /^([a-z]+) ([0-9a-f]{16})$/.exec(fs.readFileSync(signalFile(), 'utf8'));
    const target = asTarget(m?.[1]);
    return m && target ? { target, id: m[2] } : null;
  } catch {
    return null;
  }
}

/** Działający egzemplarz: reaguje na sygnały zapisane po jego starcie. */
export function watchActivation(cb: (t: ToastTarget) => void) {
  let last = readSignal()?.id ?? null;
  const poll = () => {
    const s = readSignal();
    if (!s || s.id === last) return;
    last = s.id;
    cb(s.target);
  };
  // Odpytywanie małego pliku zamiast fs.watch: działa także po usunięciu i odtworzeniu folderu.
  setInterval(poll, 400);
}
