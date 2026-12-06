import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  root: path.resolve(import.meta.dirname),
  base: '/',
  build: {
    outDir: path.resolve(import.meta.dirname, '..', 'out', 'webview'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
  },
});
