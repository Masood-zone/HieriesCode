import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// `pnpm dev` serves the app on :5173 and proxies /api to `h-chat web --dev` (port 4517 by default,
// or HIERIES_PORT). The browser's Origin stays http://localhost:5173, which --dev allows.
const port = Number(process.env.HIERIES_PORT) || 4517;

// The page knows which release it was built from, so it can tell when the server runs a newer one.
const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  plugins: [react(), tailwindcss()],
  base: '/',
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: `http://127.0.0.1:${port}`, changeOrigin: true } },
  },
  // Served from the user's own disk, so one larger bundle (mostly the code highlighter) is fine.
  build: { outDir: 'dist', license: { fileName: 'THIRD-PARTY-LICENSES.md' }, emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, chunkSizeWarningLimit: 1000 },
  test: { environment: 'jsdom', globals: false },
});
