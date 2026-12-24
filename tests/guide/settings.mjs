import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const stream = process.argv.includes('--orb-stream');
await build({
  configFile: false,
  envDir: false,
  plugins: [react(), tailwindcss()],
  define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) },
  build: {
    outDir: 'node_modules/.cache/jarvis-engines',
    emptyOutDir: false,
    lib: {
      entry: stream ? 'tests/guide/orb-stream.jsx' : 'tests/guide/settings.jsx',
      formats: ['iife'],
      name: 'SettingsTest',
      fileName: () => stream ? 'orb-stream.js' : 'settings.js',
      cssFileName: stream ? 'orb-stream' : 'settings',
    },
  },
});
