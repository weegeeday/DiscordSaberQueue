import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: '.',
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        manage: resolve(__dirname, 'manage.html'),
        privacy: resolve(__dirname, 'privacy.html'),
        tos: resolve(__dirname, 'tos.html'),
      },
    },
  },
  server: {
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        ws: true,
      },
      '/beatsaver': {
        target: 'https://api.beatsaver.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/beatsaver/, ''),
      },
      '/beatsaver-cdn': {
        target: 'https://cfcdn.beatsaver.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/beatsaver-cdn/, ''),
      },
    },
    hmr: {
      clientPort: 443,
    },
  },
});
