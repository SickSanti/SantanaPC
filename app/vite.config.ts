import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './', // ścieżki względne, bo w wersji zainstalowanej strona ładuje się z file://
  plugins: [react(), tailwindcss()],
  server: { port: 5299, strictPort: false },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome130',
  },
});
