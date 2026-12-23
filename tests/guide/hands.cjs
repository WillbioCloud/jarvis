const { app, BrowserWindow, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { createHands } = require('../../node_modules/.cache/jarvis-agent/agentHands.js');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
app.setPath('userData', require('fs').mkdtempSync(require('node:path').join(app.getPath('temp'), 'hands-')));
app.commandLine.appendSwitch('force-renderer-accessibility');
app
  .whenReady()
  .then(async () => {
    app.setAccessibilitySupportEnabled(true);
    const win = new BrowserWindow({
      width: 700,
      height: 490,
      x: 90,
      y: 140,
      webPreferences: { sandbox: true },
    });
    const html =
      '<title>Jarvis hands fixture</title><style>body{height:2200px;padding:35px}button,input{font-size:22px;margin:10px}</style><button onmouseenter="window.hovered=true" onclick="window.done=true" ondblclick="window.twice=true">Confirmar teste</button><br><input id="field"><input type=password aria-label="secret42">';
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    win.setAlwaysOnTop(true);
    win.show();
    win.focus();
    await wait(1200);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('timeout')), 35000);
    try {
      const hands = createHands(exe, controller);
      const choice = (await hands.list()).windows.find(
        (w) => w.choice.hwnd === win.getNativeWindowHandle().readUInt32LE(),
      ).choice;
      await hands.focus(choice);
      const get = () => hands.observe(choice);
      const js = (code) => win.webContents.executeJavaScript(code);
      let view = await get();
      for (let i = 0; i < 8 && !view.controls.some((c) => c.name === 'Confirmar teste'); i++)
        view = await get();
      const button = view.controls.find((c) => c.name === 'Confirmar teste');
      console.log('frame', view.frame, 'button', button?.point);
      assert.ok(button);
      const overlay = new BrowserWindow({
        width: 140,
        height: 100,
        frame: false,
        focusable: false,
        show: false,
        alwaysOnTop: true,
        x: 485,
        y: 370,
      });
      try {
        overlay.setContentProtection(true);
        await overlay.loadURL('data:text/html,<body style="background:rgb(255,0,255)">');
        overlay.showInactive();
        await wait(400);
        const shot = await get();
        const pixel = nativeImage
          .createFromBuffer(Buffer.from(shot.png, 'base64'))
          .crop({ x: 550 - shot.frame.x, y: 420 - shot.frame.y, width: 1, height: 1 })
          .toBitmap();
        assert.ok(!(pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 255), 'protected overlay visible');
        console.log('PASS protected overlay');
      } finally {
        overlay.destroy();
      }
      await get();
      assert.equal(JSON.stringify(view.controls).includes('secret42'), false);
      assert.equal(
        nativeImage.createFromBuffer(Buffer.from(view.png, 'base64')).getSize().width,
        view.frame.width,
      );
      const cursor = await require('../../node_modules/.cache/jarvis-agent/nativeCursor.js').takeCursor(exe,controller.signal);
      try {
        const fresh = await get();
        await cursor.move(fresh.frame.x+button.point[0],fresh.frame.y+button.point[1]);
        assert.equal(await hands.hover(button.point),true);
        await wait(850);
        assert.ok(await js('window.hovered && !window.done'));
        console.log('PASS native hover without clicking');
      } finally { await cursor.restore(); }
      await get();
      await hands.act({ action: 'click', point: button.point });
      await wait(160);
      assert.ok(await js('window.done'));
      await wait(500);
      await get();
      await hands.act({ action: 'double', point: button.point });
      await wait(160);
      assert.ok(await js('window.twice'));
      view = await get();
      await hands.act({ action: 'click', point: view.controls.find((c) => c.role === 'Edit').point });
      await wait(100);
      await get();
      await hands.act({ action: 'text', text: 'Olá, ação 🪟' });
      await wait(100);
      assert.equal(await js('field.value'), 'Olá, ação 🪟');
      await get();
      await hands.act({ action: 'key', key: 'Ctrl+A' });
      await wait(100);
      await get();
      await hands.act({ action: 'key', key: 'Backspace' });
      await wait(100);
      assert.equal(await js('field.value'), '');
      await get();
      await hands.act({ action: 'down', point: button.point });
      await wait(500);
      assert.ok(await js('window.scrollY>0'));
      console.log('PASS UIA, PNG, click, double, Unicode, chord, key, scroll');
    } finally {
      clearTimeout(timer);
      controller.abort();
      win.destroy();
    }
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
