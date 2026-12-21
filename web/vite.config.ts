import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The web app. Built into web/dist, which the server hands out. While
// working on it (`npm run dev -w web`), the API is the server on :8096.
export default defineConfig({
  plugins: [react()],
  server: { port: 5180, proxy: { '/api': { target: process.env.SLOPIFY_SERVER ?? 'http://localhost:8096', ws: true, changeOrigin: true } } },
  build: { outDir: 'dist' },
});
