import { build } from 'vite';
import react from '@vitejs/plugin-react';

await build({
  configFile: false,
  envDir: false,
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'node_modules/.cache/jarvis-engines',
    emptyOutDir: false,
    lib: {
      entry: 'tests/guide/engine-panel.jsx',
      formats: ['iife'],
      name: 'PanelTest',
      fileName: () => 'panel.js',
    },
  },
});
