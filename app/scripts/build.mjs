// Produkcyjny build: proces główny + preload (esbuild) oraz interfejs (Vite).
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import { rmSync } from 'node:fs';
import { mainBuildOptions } from './esbuild.config.mjs';

process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true';

rmSync('dist', { recursive: true, force: true });
await esbuild(mainBuildOptions);
await viteBuild({ configFile: 'vite.config.ts' });
console.log('\n✔ Build gotowy w folderze dist/');
