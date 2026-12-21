import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Development only: API calls go to the running dashboard proxy (which holds the token). The browser's
  // Origin is removed because the proxy refuses API requests from other origins, such as this dev server.
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env['A2A_DASHBOARD_PORT'] ?? '8788'}`,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (request) => {
            request.removeHeader('origin');
            request.removeHeader('sec-fetch-site');
          });
        },
      },
    },
  },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  test: {
    environment: 'jsdom',
    // A fixed zone with a non-whole-hour offset, so date and zone formatting is deterministic.
    env: { TZ: 'Asia/Kolkata' },
    include: ['src/**/*.test.{ts,tsx}', 'proxy/**/*.test.ts'],
  },
});
