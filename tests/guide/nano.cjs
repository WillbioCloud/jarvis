// Optional Windows integration. Only --remote enables one manually approved NVIDIA request.
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const wait = require('node:timers/promises').setTimeout;
const root = path.resolve(__dirname, '../..');
const out = path.join(root, 'native/window-guide/target');
app.setPath('userData', path.join(out, 'guide-test-profile'));
app.getAppPath = () => root;
app.commandLine.appendSwitch('disable-background-networking');
const { registerWindowGuide } = require(path.join(out, 'windows-main/windowGuide.js'));
const remote = process.argv.includes('--remote');
const question = 'Onde fica o menu Arquivo?';
const expected = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
const log = (...args) => console.log('NANO', ...args);
function check(ok, code) {
  if (!ok) throw Error('fixture:' + code);
}
async function until(test, code, timeout = 10000) {
  const start = Date.now();
  while (!(await test())) {
    check(Date.now() - start < timeout, code);
    await wait(60);
  }
}
function native(action, id) {
  try {
    return execFileSync(path.join(out, 'BlankNotepad.exe'), id ? [action, id] : [action], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      stdio: 'pipe',
    }).trim();
  } catch (error) {
    throw Error('fixture:' + action + ' ' + (/FAIL [\w-]+/.exec(error.stdout)?.[0] || 'unavailable'));
  }
}
async function run() {
  const id = native('open');
  check(/^\d+$/.test(id), 'identity');
  await wait(800);
  function inspect() {
    const values = native('file', id).split(' ').map(Number);
    check(values.length === 6 && values.every(Number.isFinite), 'menu');
    return values;
  }
  let box = inspect();
  const main = new BrowserWindow({ show: false });
  process.env.NVIDIA_API_KEY = remote
    ? require('dotenv').parse(fs.readFileSync(path.join(root, '.env'))).NVIDIA_API_KEY || ''
    : 'mock';
  check(process.env.NVIDIA_API_KEY, 'missing-key');
  let mode = 'still',
    requests = 0,
    shows = 0,
    finished = false,
    aborted = false,
    measured = false;
  const originalFetch = globalThis.fetch;
  let remoteStart;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    check(url === 'https://integrate.api.nvidia.com/v1/chat/completions' && body.model === expected, 'model');
    const parts = body.messages[1].content;
    check(
      body.messages.length === 2 &&
        parts.length === 2 &&
        parts[0].text === question &&
        parts[1].type === 'image_url',
      'payload',
    );
    requests++;
    if (remote) {
      check(requests === 1, 'duplicate');
      native('verify', id);
      box = inspect();
      init.signal.throwIfAborted();
      log('sending approved request', body.model);
      remoteStart = performance.now();
      const response = await originalFetch(url, init);
      log('HTTP', response.status, 'send to HTTP ms', Math.round(performance.now() - remoteStart));
      return response;
    }
    const header = Buffer.from(parts[1].image_url.url.split(',')[1].slice(0, 32), 'base64');
    const width = header.readUInt32BE(16),
      height = header.readUInt32BE(20);
    const [l, t, w, h, x, y] = box;
    const normalized = [(l - x) / width, (t - y) / height, (l + w - x) / width, (t + h - y) / height].map(
      (v) => Math.round(v * 1000),
    );
    await wait(400);
    if (mode !== 'still') native(mode, id);
    await wait(900);
    aborted = init.signal.aborted;
    finished = true;
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ status: 'found', kind: 'other', box: normalized }) } },
      ],
    });
  };
  registerWindowGuide(() => main, remote ? undefined : globalThis.fetch);
  const ask = ipcMain.listeners('guide:ask')[0];
  ipcMain.removeListener('guide:ask', ask);
  ipcMain.emit('guide:open', { sender: main.webContents, senderFrame: main.webContents.mainFrame });
  const panel = BrowserWindow.getAllWindows().find((w) => w !== main);
  panel.once('closed', () => app.quit());
  const js = (code) => panel.webContents.executeJavaScript(code);
  const area = screen.getPrimaryDisplay().workArea;
  panel.setPosition(area.x + area.width - panel.getBounds().width - 12, area.y + 30);
  await until(() => panel.isVisible(), 'guide');
  await until(
    () => js(`[...document.querySelector('#target').options].some(o=>o.text.endsWith(' · #${id}'))`),
    'select',
  );
  const index = await js(`(()=>{
    const s=document.querySelector('#target');
    const o=[...s.options].find(o=>o.text.endsWith(' · #${id}'));
    s.replaceChildren(o);
    s.value=o.value;
    s.dispatchEvent(new Event('change'));
    s.disabled=true;
    document.querySelector('#refresh').hidden=true;
    const model=document.querySelector('#model');
    if(model.value!=='deepseek')return -1;
    model.value='nano';
    model.dispatchEvent(new Event('change'));
    const q=document.querySelector('#question');
    q.value='${question}';q.readOnly=true;
    q.dispatchEvent(new Event('input'));
    return Number(o.value);
  })()`);
  check(index >= 0, 'default');
  app.on('browser-window-created', (_, win) =>
    win.on('show', async () => {
      shows++;
      if (remote) log('send to arrow ms', Math.round(performance.now() - remoteStart));
      await wait(200);
      if (win.isDestroyed()) return;
      const p = await win.webContents.executeJavaScript(
        '(()=>{const m=document.querySelector("path").getScreenCTM();return [m.e,m.f]})()',
      );
      const rect = win.getContentBounds(),
        pt = screen.dipToScreenPoint({ x: rect.x + p[0], y: rect.y + p[1] });
      const [l, t, w, h] = box;
      measured = win.isVisible() && pt.x >= l && pt.x < l + w && pt.y >= t && pt.y < t + h;
      log(
        'inside File menu',
        measured,
        'center error px',
        Math.hypot(pt.x - l - w / 2, pt.y - t - h / 2).toFixed(2),
      );
    }),
  );
  if (remote) {
    log('READY for manual authorization');
    ipcMain.once('guide:ask', (e, i, q, consent, model) => {
      try {
        check(
          e.sender === panel.webContents &&
            i === index &&
            q === question &&
            consent === true &&
            model === 'nano',
          'approval',
        );
        box = inspect();
        void ask(e, i, q, consent, model);
        until(() => js('!document.querySelector("#question").disabled'), 'deadline', 40000)
          .then(async () => {
            await wait(2400);
            app.exit(measured ? 0 : 1);
          })
          .catch(() => app.exit(1));
      } catch {
        log('approval or blank check failed');
        app.exit(1);
      }
    });
    return;
  }
  for (mode of ['still', 'minimize', 'close']) {
    if (mode === 'close') {
      native('restore', id);
      await wait(700);
    }
    box = inspect();
    finished = false;
    const before = shows;
    const count = requests;
    // Deliver the test request directly to the registered handler, with no OS input.
    void ask(
      { sender: panel.webContents, senderFrame: panel.webContents.mainFrame },
      index,
      question,
      true,
      'nano',
    );
    await wait(200);
    native('focus', id);
    await until(() => finished, 'mock-' + mode, 13000);
    await until(() => js('!document.querySelector("#question").disabled'), 'complete');
    await wait(350);
    check(requests === count + 1, 'one-request');
    check(mode === 'still' ? measured && shows === before + 1 : aborted && shows === before, mode);
    log('PASS', mode);
  }
  app.quit();
}
app
  .whenReady()
  .then(run)
  .catch((error) => {
    log(error.message.startsWith('fixture:') ? error.message : 'unexpected ' + error.name);
    app.exit(1);
  });
