// Wspólne ustawienia esbuild dla procesu głównego i preloadu (używane przez dev.mjs i build.mjs).
export const mainBuildOptions = {
  entryPoints: { main: 'src/main/main.ts', preload: 'src/main/preload.ts' },
  outdir: 'dist/main',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'koffi', 'electron-updater'],
  sourcemap: true,
  logLevel: 'warning',
};
