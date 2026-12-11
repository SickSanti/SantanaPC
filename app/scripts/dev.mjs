// Tryb deweloperski: Vite (interfejs z hot reload) + esbuild w trybie watch dla procesu głównego.
// Po każdej zmianie w src/main aplikacja Electron uruchamia się ponownie.
import { createServer } from 'vite';
import { context } from 'esbuild';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import electronPath from 'electron';
import { mainBuildOptions } from './esbuild.config.mjs';
import { SIDECAR_EXE } from './sidecar.mjs';

process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true';

if (!existsSync(SIDECAR_EXE)) {
  console.error('\n  Brak sidecara. Najpierw uruchom: npm run sidecar\n');
  process.exit(1);
}

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? `http://localhost:${server.config.server.port}/`;
console.log(`\n  Interfejs: ${url}`);

let child = null;
let restarting = false;

function startElectron() {
  child = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url.replace(/\/$/, '') + '/', SANTANA_SIDECAR: SIDECAR_EXE },
  });
  child.on('exit', () => {
    if (restarting) return;
    server.close();
    process.exit(0);
  });
}

function restartElectron() {
  if (!child) return startElectron();
  restarting = true;
  child.once('exit', () => {
    restarting = false;
    startElectron();
  });
  child.kill();
}

const ctx = await context({
  ...mainBuildOptions,
  plugins: [
    {
      name: 'restart-electron',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length) return;
          console.log('  Proces główny zbudowany, uruchamiam Electron…');
          restartElectron();
        });
      },
    },
  ],
});
await ctx.watch();

process.on('SIGINT', () => {
  child?.kill();
  ctx.dispose();
  server.close();
  process.exit(0);
});
