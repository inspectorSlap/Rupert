import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Kiosk SPA build. Output → dist/ (served by Firebase Hosting).
export default defineConfig({
  plugins: [react()],
  server: { host: true, port: 5173 },
  build: { outDir: 'dist', sourcemap: true },
});
