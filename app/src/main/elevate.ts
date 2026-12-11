// Uruchamianie procesu z uprawnieniami administratora (okno UAC) przez ShellExecuteW("runas").
// Wywołanie jest asynchroniczne (koffi .async), więc okno UAC nie blokuje interfejsu.

type Fn = ((...args: unknown[]) => number) & { async: (...args: unknown[]) => void };

let shellExecute: Fn | null | undefined;

function load(): Fn | null {
  if (shellExecute !== undefined) return shellExecute;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const shell32 = koffi.load('shell32.dll');
    shellExecute = shell32.func(
      'intptr_t __stdcall ShellExecuteW(intptr_t hwnd, const char16_t *op, const char16_t *file, const char16_t *params, const char16_t *dir, int show)',
    ) as Fn;
  } catch (err) {
    console.error('[elevate] nie udało się załadować shell32 przez koffi', err);
    shellExecute = null;
  }
  return shellExecute;
}

export type ElevateResult = 'started' | 'denied' | 'error';

const SW_HIDE = 0;
const SE_ERR_ACCESSDENIED = 5; // użytkownik kliknął „Nie” w oknie UAC

/** Argumenty nie mogą zawierać spacji ani cudzysłowów (u nas: nazwa pipe, token hex, pid). */
export function runElevated(file: string, args: string[]): Promise<ElevateResult> {
  const fn = load();
  if (!fn) return Promise.resolve('error');
  const params = args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '')}"` : a)).join(' ');
  return new Promise((resolve) => {
    fn.async(0, 'runas', file, params, null, SW_HIDE, (err: unknown, rc: number | bigint) => {
      if (err) return resolve('error');
      const code = Number(rc);
      if (code > 32) resolve('started');
      else resolve(code === SE_ERR_ACCESSDENIED ? 'denied' : 'error');
    });
  });
}
