import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const fixture = process.argv.includes('--orb-usage') ? 'orb-usage'
  : process.argv.includes('--orb-stream') ? 'orb-stream' : 'settings';
await build({
  configFile: false,
  envDir: false,
  plugins: [react(), tailwindcss()],
  define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) },
  build: {
    outDir: 'node_modules/.cache/jarvis-engines',
    emptyOutDir: false,
    lib: {
      entry: 'tests/guide/'+fixture+'.jsx',
      formats: ['iife'],
      name: 'SettingsTest',
      fileName: () => fixture+'.js',
      cssFileName: fixture,
    },
  },
});
