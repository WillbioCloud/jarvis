import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
await build({
  configFile: false,
  envDir: false,
  plugins: [react(), tailwindcss()],
  define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) },
  build: {
    outDir: 'node_modules/.cache/jarvis-engines',
    emptyOutDir: false,
    lib: {
      entry: 'tests/guide/settings.jsx',
      formats: ['iife'],
      name: 'SettingsTest',
      fileName: () => 'settings.js',
      cssFileName: 'settings',
    },
  },
});
