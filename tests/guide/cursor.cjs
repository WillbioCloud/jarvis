const { app, screen } = require('electron');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join, resolve } = require('node:path');
const { existsSync, mkdtempSync } = require('node:fs');
const assert = require('node:assert/strict');
const { takeCursor, recoverCursor } = require('../../node_modules/.cache/jarvis-agent/nativeCursor.js');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
const dir = mkdtempSync(join(app.getPath('temp'), 'cursor-'));
app.setPath('userData', dir);
const marker = () => existsSync(join(dir, 'jarvis-cursor.active'));
app
  .whenReady()
  .then(async () => {
    const starting = screen.dipToScreenPoint(screen.getCursorScreenPoint());
    const controller = new AbortController();
    try {
      const cursor = await takeCursor(exe, controller.signal);
      try {
        assert.equal(marker(),false);
        const xs = new Set();
        const timer = setInterval(() => xs.add(screen.getCursorScreenPoint().x), 30);
        try {
          await cursor.move(starting.x, starting.y, [600, 48]);
        } finally {
          clearInterval(timer);
        }
        console.log('cursor positions', xs.size);
        assert.equal(xs.size,1);
        await cursor.pulse();
        assert.deepEqual(screen.dipToScreenPoint(screen.getCursorScreenPoint()),starting);
      } finally {
        await cursor.restore();
      }
      assert.equal(marker(), false);
      const next = await takeCursor(exe, controller.signal);
      controller.abort();
      await next.restore();
      assert.equal(marker(), false);
      const crash = spawn(exe, ['overlay'], {
        windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot, JARVIS_CURSOR_DIR: dir },
      });
      try {
        await once(crash.stdout, 'data');
        const closed = once(crash, 'exit');
        crash.kill();
        await closed;
        assert.equal(marker(),false);
        recoverCursor(exe);
        assert.equal(marker(), false);
      } finally {
        crash.kill();
      }
      console.log('PASS Windows overlay: no cursor movement, cleanup, abort, crash');
    } finally {
      controller.abort();
      recoverCursor(exe);
    }
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
