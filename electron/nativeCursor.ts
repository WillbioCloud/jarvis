import { app, screen } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const options = () => ({
  windowsHide: true,
  env: { SystemRoot: process.env.SystemRoot, JARVIS_CURSOR_DIR: app.getPath('userData') },
});
export function recoverCursor(exe: string) {
  if (process.platform !== 'win32' || !existsSync(join(app.getPath('userData'), 'jarvis-cursor.active')))
    return;
  execFileSync(exe, ['restore'], { ...options(), timeout: 3000 });
}
export async function takeCursor(exe: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(exe, ['overlay'], options());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  child.on('error', () => child.stdin.destroy());
  child.stderr.resume();
  child.stdin.on('error', () => {});
  const stop = () => {
    child.stdin.end();
  };
  signal.addEventListener('abort', stop, { once: true });
  async function read(field: string) {
    const { value, done } = await lines.next();
    signal.throwIfAborted();
    if (done || !JSON.parse(value)[field]) throw Error('cursor');
  }
  async function restore() {
    signal.removeEventListener('abort', stop);
    if (!child.stdin.writableEnded) stop();
    await closed;
  }
  try {
    await read('ready');
  } catch (e) {
    await restore();
    throw e;
  }
  return {
    restore,
    async pulse() {
      signal.throwIfAborted();
      child.stdin.write('pulse\n');
      await read('moved');
    },
    async move(x: number, y: number, origin?: [number, number]) {
      signal.throwIfAborted();
      const start = screen.dipToScreenPoint(screen.getCursorScreenPoint());
      child.stdin.write(JSON.stringify([...(origin ?? [start.x, start.y]), x, y]) + '\n');
      await read('moved');
    },
  };
}
