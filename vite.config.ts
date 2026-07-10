import { defineConfig } from 'vite';
import { crx } from '@crxjs/vite-plugin';
import { fileURLToPath, URL } from 'node:url';
import manifest from './manifest.config';

// @crxjs is the single MV3 toolchain: it reads `manifest.config.ts`, wires the
// service-worker / content-script / popup entry points, and emits a loadable `dist/`.
export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  // Injected/popup UI is Preact; the mascot hot path stays vanilla.
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  plugins: [crx({ manifest })],
  build: {
    target: 'esnext',
    emptyOutDir: true,
  },
});
