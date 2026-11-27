import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        // heavy editors (Monaco, xterm, three, yjs) are split by dynamic import() only;
        // forcing them into manual chunks made the entry statically import Monaco.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          return undefined;
        },
      },
    },
  },
  worker: { format: 'es' },
  server: { port: 5173, proxy: { '/v1': { target: 'http://127.0.0.1:8787', ws: true }, '/mcp': 'http://127.0.0.1:8787', '/oauth': 'http://127.0.0.1:8787', '/.well-known': 'http://127.0.0.1:8787', '/healthz': 'http://127.0.0.1:8787', '/openapi.json': 'http://127.0.0.1:8787' } },
});
