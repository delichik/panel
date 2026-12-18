import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const backendProxyTarget = process.env.PANEL_WEB_PROXY_TARGET ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    watch: {
      ignored: ['**/.*.tmpdir/**', '**/.*.tmp', '**/*.tmpdir/**'],
    },
    proxy: {
      '/api': {
        target: backendProxyTarget,
        changeOrigin: true,
      },
      // `/webdav` (no trailing slash) is the SPA route that renders the
      // WebDAV settings page; only the `/webdav/` mount belongs to the
      // backend WebDAV server. Proxying the bare prefix made the page return
      // the backend's 404/502 instead of the app shell during `vite dev`.
      '/webdav/': {
        target: backendProxyTarget,
        changeOrigin: true,
      },
    },
  },
  build: {},
});
