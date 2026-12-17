import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const daemon = `127.0.0.1:${process.env.PWT_PORT ?? 4317}`;
// The daemon answers only its own pages: this dev server's requests come as from its origin.
const headers = { origin: `http://${daemon}` };

export default defineConfig({
  plugins: [react()],
  // One bundle (~750 kB, ~220 kB gzipped) served from this computer: it loads in milliseconds, so no splitting.
  build: { chunkSizeWarningLimit: 1000 },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: `http://${daemon}`, headers },
      '/ws': { target: `ws://${daemon}`, ws: true, headers },
      '/trace-viewer': { target: `http://${daemon}`, headers },
    },
  },
});
