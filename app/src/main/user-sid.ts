import { execFile } from 'node:child_process';

/** SID konta, na którym działa Electron (null, gdy nie da się ustalić). */
export function userSid(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10_000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(/"(S-1-(?:5-21|12-1)(?:-\d+){4})"/.exec(out)?.[1] ?? null);
    });
  });
}
