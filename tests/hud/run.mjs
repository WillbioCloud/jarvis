// node tests/hud/run.mjs
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import electron from 'electron';

const outDir = resolve('node_modules/.cache/jarvis-hud-test');
const tsc = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.electron.json', '--outDir', outDir], { stdio: 'inherit' });
if (tsc.status !== 0) process.exit(1);
await build({
  configFile: false, envFile: false, base: './', logLevel: 'error',
  plugins: [react(), tailwind()],
  build: { outDir, emptyOutDir: false, rollupOptions: { input: 'tests/hud/index.html' } },
});
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const options = process.argv.filter(arg => ['--guide-only', '--open-only'].includes(arg));
const run = spawnSync(electron, ['tests/hud/window.cjs', outDir, ...options], { stdio:'inherit', timeout: 60000, env });
process.exitCode = run.status ?? 1;
