import { execFile } from 'node:child_process';
import fs from 'node:fs';

/*
  Tryb awaryjny analizy zrzutu: gdy Windows nie pozwala uruchomić cdbX64.exe z procesu administratora (sidecar),
  robi to Electron na koncie zalogowanego użytkownika, na tymczasowej kopii zrzutu przygotowanej przez sidecar.
  Wynik wraca do sidecara („parseDump”), więc parser jest jeden: CdbOutput.cs.
  Argumenty muszą być takie same jak w DumpFiles.cs (AnalyzeAsync).
*/

const TIMEOUT_MS = 6 * 60_000;

export type CdbRun = { text: string; exitCode: number } | { error: string };

export function runCdbAsUser(cdb: string, dump: string, symbolCache: string): Promise<CdbRun> {
  return new Promise((resolve) => {
    try {
      fs.mkdirSync(symbolCache, { recursive: true });
    } catch (e) {
      return resolve({ error: `Folder symboli: ${e instanceof Error ? e.message : String(e)}` });
    }
    const args = ['-z', dump, '-y', `srv*${symbolCache}*https://msdl.microsoft.com/download/symbols`, '-c', '.symopt+0x100; !analyze -v; q'];
    execFile(
      cdb,
      args,
      { cwd: symbolCache, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 16 << 20, env: { ...process.env, _NT_SYMBOL_PROXY: '' } },
      (err, stdout, stderr) => {
        // Kody wyjścia Windows są bez znaku (0x80070002), a sidecar przyjmuje int32.
        if (!err || typeof err.code === 'number') return resolve({ text: `${stdout}\n${stderr}`, exitCode: err ? Number(err.code) | 0 : 0 });
        if (err.killed && (err.code as unknown) !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ error: 'Analiza przekroczyła 6 minut (wolne pobieranie symboli?).' });
        resolve({
          error: `Windows nie pozwolił uruchomić WinDbg ani jako administrator, ani na koncie użytkownika (${err.code ?? err.message}). Sprawdź, czy alias „cdbX64.exe” jest włączony (Ustawienia → Aplikacje → Zaawansowane ustawienia aplikacji → Aliasy wykonywania aplikacji), albo zainstaluj „Debugging Tools for Windows” z Windows SDK.`,
        });
      },
    );
  });
}
