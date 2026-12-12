// Wydanie na GitHub Releases (SickSanti/SantanaPC): instalator, wersja przenośna, blockmap i latest.yml dla aktualizatora.
// 1) electron-builder buduje pliki (bez publikacji), 2) ten skrypt sam, po kolei, tworzy wydanie i wysyła brakujące pliki.
//    (Wbudowana publikacja electron-buildera tworzy wydanie z dwóch wątków naraz i GitHub odrzuca jeden z nich.)
// Token: zmienna GH_TOKEN albo dane logowania Git (Git Credential Manager) — nigdzie nie jest zapisywany.
// Notatki wydania: build/release-notes.md. Ponowne uruchomienie uzupełnia brakujące pliki w istniejącym wydaniu.
// Tylko wysyłka (bez budowania): node scripts/release.mjs --upload-only
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const { owner, repo } = pkg.build.publish[0];
const version = pkg.version;
const tag = `v${version}`;
const dir = pkg.build.directories.output;
const api = `https://api.github.com/repos/${owner}/${repo}`;

function gitExe() {
  for (const p of ['git', 'D:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\cmd\\git.exe']) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      return p;
    } catch {}
  }
  return null;
}

function getToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  const git = gitExe();
  if (!git) return null;
  const out = execFileSync(git, ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
  return /^password=(.+)$/m.exec(out)?.[1] ?? null;
}

const token = getToken();
if (!token) {
  console.error('Brak tokenu GitHuba: ustaw GH_TOKEN albo zaloguj się w Git (git push).');
  process.exit(1);
}
const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'santanapc-release' };

async function gh(method, url, body) {
  const r = await fetch(url, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok && r.status !== 404) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
  return r.status === 404 ? null : r.json();
}

// 1) budowanie
if (!process.argv.includes('--upload-only')) {
  const cli = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const b = spawnSync(cli, ['electron-builder', '--win', '--x64', '--publish', 'never'], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const files = [
  pkg.build.nsis.artifactName.replace('${version}', version).replace('${ext}', 'exe'),
  pkg.build.nsis.artifactName.replace('${version}', version).replace('${ext}', 'exe.blockmap'),
  pkg.build.portable.artifactName.replace('${version}', version).replace('${ext}', 'exe'),
  'latest.yml',
];
for (const f of files) if (!existsSync(path.join(dir, f))) throw new Error(`Brak pliku ${path.join(dir, f)} — zbuduj najpierw wersję ${version}.`);
const latest = readFileSync(path.join(dir, 'latest.yml'), 'utf8');
if (!latest.startsWith(`version: ${version}\n`)) throw new Error(`latest.yml nie jest dla wersji ${version}.`);

// 2) wydanie (albo istniejące)
const notes = existsSync('build/release-notes.md') ? readFileSync('build/release-notes.md', 'utf8').trim() : '';
const body = `${notes}\n\n**Instalacja:** pobierz \`${files[0]}\` (polecane, aktualizuje się samo) albo \`${files[2]}\` (bez instalacji).\nWindows może pokazać ostrzeżenie SmartScreen (aplikacja nie jest podpisana): „Więcej informacji” → „Uruchom mimo to”.`;
let rel = await gh('GET', `${api}/releases/tags/${tag}`);
if (!rel) {
  const head = execFileSync(gitExe(), ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  rel = await gh('POST', `${api}/releases`, { tag_name: tag, target_commitish: head, name: version, body, draft: false, prerelease: false });
  console.log(`Utworzono wydanie ${tag}`);
} else console.log(`Wydanie ${tag} już istnieje — uzupełniam pliki.`);

// 3) pliki: latest.yml na końcu, żeby aktualizator nie zobaczył wersji, której instalatora jeszcze nie ma
const have = new Set((rel.assets ?? []).map((a) => a.name));
for (const f of files) {
  if (have.has(f)) {
    console.log(`  jest:   ${f}`);
    continue;
  }
  const data = readFileSync(path.join(dir, f));
  const url = `https://uploads.github.com/repos/${owner}/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(f)}`;
  const r = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) }, body: data });
  if (!r.ok) throw new Error(`Wysyłka ${f}: ${r.status} ${await r.text()}`);
  console.log(`  wysłano: ${f} (${(data.length / 1048576).toFixed(1)} MB)`);
}
if (!rel.body) await gh('PATCH', `${api}/releases/${rel.id}`, { body });
console.log(`\n✔ ${rel.html_url}`);
