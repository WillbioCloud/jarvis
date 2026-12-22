// Both children inherit the same per-launch identifier.
process.env.JARVIS_DEV_INSTANCE = require('node:crypto').randomUUID();
require('node:child_process').execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'dev:pair'], { stdio: 'inherit' });
