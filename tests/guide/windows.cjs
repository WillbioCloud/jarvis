// Explicit Windows integration test. Launches only the guide and a blank fixture.
// No app startup, .env, voice, disk images, network, system keyboard or mouse.
const { app, BrowserWindow, ipcMain, screen, session } = require('electron');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const wait = require('node:timers/promises').setTimeout;
const root = path.resolve(__dirname, '../..');
const out = path.join(root, 'native/window-guide/target');
const fixture = path.join(out, 'BlankNotepad.exe');
app.setPath('userData', path.join(out, 'guide-test-profile'));
app.getAppPath = () => root;
app.commandLine.appendSwitch('disable-background-networking');
process.env.NVIDIA_API_KEY = 'local-fixture-only';
const { registerWindowGuide } = require(path.join(out, 'windows-main/windowGuide.js'));
const trace = (...args) => console.log('WINTEST', ...args);
function check(ok, code) {
  if (!ok) throw Error('test:' + code);
}
function native(action, id) {
  try {
    return execFileSync(fixture, id ? [action, id] : [action], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    throw Error('test:fixture ' + action + ' ' + (/FAIL [\w-]+/.exec(e.stdout)?.[0] || 'unknown'));
  }
}
async function until(fn, what, limit = 5000) {
  const start = Date.now();
  while (!(await fn())) {
    check(Date.now() - start < limit, what);
    await wait(50);
  }
}
async function run() {
  const id = process.env.GUIDE_FIXTURE || native('open');
  check(/^\d+$/.test(id), 'id');
  await wait(500);
  const [left, top, w, h, x, y] = native('restore', id).split(' ').map(Number);
  check([left, top, w, h, x, y].every(Number.isFinite), 'button');
  trace('verified single empty document and close button');
  for (const s of [session.defaultSession, session.fromPartition('guide')])
    s.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({ cancel: true }));
  const main = new BrowserWindow({ show: false });
  registerWindowGuide(
    () => main,
    (url, init) => globalThis.fetch(url, init),
  );
  ipcMain.emit('guide:open', { sender: main.webContents, senderFrame: main.webContents.mainFrame });
  const panel = BrowserWindow.getAllWindows().find((win) => win !== main);
  const js = (code) => panel.webContents.executeJavaScript(code);
  await until(() => panel.isVisible(), 'panel');
  await until(() => js('document.querySelector("select").options.length>1'), 'list');
  let arrow,
    shows = 0,
    mode = '',
    requests = 0,
    done = false,
    aborted = false;
  const handle = String(panel.getNativeWindowHandle().readUInt32LE());
  app.on('browser-window-created', (_, win) => {
    arrow = win;
    win.on('show', () => {
      shows++;
      trace('overlay show');
    });
  });
  globalThis.fetch = async (url, init) => {
    check(url === 'https://integrate.api.nvidia.com/v1/chat/completions', 'destination');
    requests++;
    const msg = JSON.parse(init.body).messages[1].content;
    check(msg[0].text === 'Onde fica o botão de fechar?', 'question');
    const png = Buffer.from(msg[1].image_url.url.split(',')[1].slice(0, 32), 'base64');
    const width = png.readUInt32BE(16),
      height = png.readUInt32BE(20);
    const box = [(left - x) / width, (top - y) / height, (left + w - x) / width, (top + h - y) / height].map(
      (v) => Math.round(v * 1000),
    );
    trace(mode, 'real PNG received locally, NVIDIA=no');
    await wait(350);
    if (mode === 'switch') {
      panel.show();
      panel.focus();
      await wait(120);
      trace('switch attempted, guide focused=' + panel.isFocused());
      trace('Win32 panel=' + native('panel', handle));
      if (native('panel', handle) !== 'front') native('return', handle);
      await wait(120);
      trace('Win32 after switch=' + native('panel', handle));
      check(native('panel', handle) === 'front', 'activation');
    }
    if (mode === 'stop') await js("document.querySelector('#stop').click()");
    if (mode === 'target')
      await js(
        "document.querySelector('select').selectedIndex=0;document.querySelector('select').dispatchEvent(new Event('change'))",
      );
    await wait(1300); // even a non-cooperative late response must not show an arrow
    trace(mode, 'mock returned, aborted=' + init.signal.aborted);
    aborted = init.signal.aborted;
    done = true;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ status: 'found', kind: 'window_close', box }) } }],
    });
  };
  async function ask(test) {
    mode = test;
    done = false;
    const before = shows;
    const count = requests;
    panel.focus();
    await until(() => panel.isFocused(), 'panel-focus');
    const ok = await js(`(()=>{
      const model=document.querySelector('#model');
      model.value='super';
      model.dispatchEvent(new Event('change'));
      const select=document.querySelector('select');
      const options=[...select.options].filter(o=>o.text.endsWith(' · #${id}'));
      if(options.length!==1)return false;
      select.value=options[0].value;
      select.dispatchEvent(new Event('change'));
      const q=document.querySelector('#question');
      q.value='Onde fica o botão de fechar?';
      q.dispatchEvent(new Event('input'));
      document.querySelector('#consent').click();
      document.querySelector('#ask').focus();
      return !document.querySelector('#ask').disabled;
    })()`);
    check(ok, 'selection');
    native('inspect', id);
    // Activate Localizar in this renderer only. No SendInput or cursor action.
    ipcMain.once('guide:ask', () => trace('IPC ask received'));
    await js("document.querySelector('#ask').focus()");
    for (const type of ['keyDown', 'char', 'keyUp']) panel.webContents.sendInputEvent({ type, keyCode: ' ' });
    await wait(150);
    trace('panel', await js("document.activeElement.id+' '+document.querySelector('output').textContent"));
    await until(() => js("document.querySelector('output').textContent.includes('Traga')"), 'Localizar');
    trace(test, 'Localizar accepted');
    native('focus', id);
    trace(test, 'Notepad foreground');
    await until(
      async () => shows > before || (await js("!document.querySelector('#question').disabled")),
      'outcome',
      14000,
    );
    trace(test, await js("document.querySelector('output').textContent"));
    if (requests > count) await until(() => done, 'mock');
    if (test !== 'still') {
      await wait(500);
      check(requests === count + 1 && shows === before && aborted, 'late-arrow');
      trace('PASS ' + test + ' during mock, no late arrow');
      return;
    }
    check(shows === before + 1 && arrow.isVisible(), 'arrow-missing');
    await wait(450);
    native('verify', id);
    const offset = await arrow.webContents.executeJavaScript(`(()=>{
      const p=document.querySelector('path');
      const m=p.getScreenCTM();
      return {x:m.e,y:m.f,painted:p.getBoundingClientRect().width>10&&getComputedStyle(p).visibility==='visible'};
    })()`);
    const a = arrow.getContentBounds();
    const pt = screen.dipToScreenPoint({ x: a.x + offset.x, y: a.y + offset.y });
    const error = Math.hypot(pt.x - left - w / 2, pt.y - top - h / 2);
    trace('visible=' + arrow.isVisible(), 'tip error px=' + error.toFixed(2));
    check(
      offset.painted && arrow.isVisible() && pt.x >= left && pt.x < left + w && pt.y >= top && pt.y < top + h,
      'miss',
    );
    trace('PASS visible on close X, Notepad still foreground');
    await until(() => arrow.isDestroyed(), 'arrow-cleanup');
  }
  await ask('still');
  await ask('switch');
  await ask('stop');
  await ask('target');
}
app
  .whenReady()
  .then(run)
  .then(() => app.quit())
  .catch((e) => {
    trace(e.message.startsWith('test:') ? e.message : 'unexpected ' + e.name);
    app.exit(1);
  });
