// Wydanie na GitHub Releases (SickSanti/SantanaPC): instalator, wersja przenośna i latest.yml dla aktualizatora.
// Token: zmienna GH_TOKEN albo dane logowania Git (Git Credential Manager) — nigdzie nie jest zapisywany.
// Notatki wydania: build/release-notes.md (trafiają też do okna „Dostępna nowa wersja”).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

function gitExe() {
  for (const p of ['git', 'D:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe']) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch {}
  }
  return null;
}

let token = process.env.GH_TOKEN;
if (!token) {
  const git = gitExe();
  if (git) {
    const out = execFileSync(git, ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
    token = /^password=(.+)$/m.exec(out)?.[1];
  }
}
if (!token) {
  console.error('Brak tokenu GitHuba: ustaw GH_TOKEN albo zaloguj się w Git (git push).');
  process.exit(1);
}
if (!existsSync('build/release-notes.md')) console.warn('Uwaga: brak build/release-notes.md — wydanie bez opisu zmian.');

const cli = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const r = spawnSync(cli, ['electron-builder', '--win', '--x64', '--publish', 'always'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, GH_TOKEN: token },
});
process.exit(r.status ?? 1);
