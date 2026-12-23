// Fully local model. The harness can reject, but never rewrites or supplies the tool decision.
const { app, BrowserWindow } = require('electron');
const { resolve, join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { route, runAgent, decideWith } = require('../../node_modules/.cache/jarvis-agent/desktopAgent.js');
const assert = require('node:assert/strict');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
const scenario = process.argv[2];
const profile = process.argv[3];
app.setPath('userData', require('fs').mkdtempSync(join(app.getPath('temp'), 'agent-live-')));
app
  .whenReady()
  .then(async () => {
    const w = new BrowserWindow({ width: 560, height: 300 });
    await w.loadURL('data:text/html,<title>Ensaio local</title>');
    w.focus();
    await wait(500);
    const goal =
      scenario === 'settings'
        ? 'Abra Configurações do Windows e clique em Sistema.'
        : 'Abra uma nova aba no Google Chrome com o Instagram no perfil ' + profile;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('timeout')), 178000);
    const initial = w.getNativeWindowHandle().readUInt32LE();
    const predict = decideWith(
      { model: 'gemma4:e2b', provider: 'ollama', base: 'http://127.0.0.1:11434' },
      '',
    );
    let verified = false,
      clicked = false,
      tab = false,
      url = false,
      launched = false;
    let profileSeen = false;
    const { readChromeProfiles } = require('../../node_modules/.cache/jarvis-agent/windowsApps.js');
    const selected = (await readChromeProfiles()).find((p) => p.name === profile || p.alias === profile);
    const decide = async (q, s) => {
      const content = q.messages[1].content;
      const v = Array.isArray(content) ? JSON.parse(content[0].text.split('DATA: ')[1]) : null;
      if (
        v &&
        scenario === 'settings' &&
        clicked &&
        v.controls.some((c) => ['Tela', 'Som', 'Exibição', 'Armazenamento', 'Energia'].includes(c[2]))
      )
        verified = true;
      if (
        v &&
        scenario === 'chrome' &&
        v.active.includes('Google Chrome') &&
        v.controls.some((c) => c[1] === 'Button' && (c[2].includes(profile) || c[2].includes(selected.name)))
      )
        profileSeen = true;
      if (v && scenario === 'chrome' && tab && url && v.active.includes('Instagram')) verified = true;
      const t = await predict(q, s);
      const a = t.args;
      console.log('Live tool', t.name, a.action, a.key);
      switch (t.name) {
        case 'desktop':
        case 'wait':
        case 'verify':
        case 'done':
          return t;
        case 'launch':
          assert.ok(!launched);
          assert.ok(
            (scenario === 'settings'
              ? ['Configurações', 'Configurações do Windows', 'Settings']
              : ['Google Chrome', 'Chrome']
            ).includes(a.app),
          );
          if (scenario === 'chrome') assert.equal(a.profile, profile);
          launched = true;
          return t;
        case 'control': {
          assert.equal(scenario, 'settings');
          assert.ok(v.active.includes('Configurações'));
          assert.equal(a.action, 'click');
          assert.ok(
            v.controls.some(
              (c) =>
                c[2] === 'Sistema' &&
                (c[2] === a.target || String(c[0]) === String(a.target) || c[0] + ' ' + c[1] === a.target),
            ),
          );
          clicked = true;
          return t;
        }
        case 'key':
          if (scenario === 'settings') {
            assert.equal(a.key, 'Win+I');
            return t;
          }
          assert.ok(v.active.includes('Google Chrome'));
          assert.ok(['Ctrl+T', 'Ctrl+L', 'Enter'].includes(a.key));
          if (a.key === 'Ctrl+T') {
            assert.ok(!tab);
            tab = true;
          }
          if (a.key === 'Enter') assert.ok(tab && url && v.controls.some((c) => c[1] === 'Edit' && c[3]));
          return t;
        case 'text':
          assert.ok(
            tab && v.active.includes('Google Chrome') && v.controls.some((c) => c[1] === 'Edit' && c[3]),
          );
          assert.ok(
            [
              'https://www.instagram.com/',
              'https://www.instagram.com',
              'https://instagram.com',
              'https://instagram.com/',
            ].includes(a.text),
          );
          url = true;
          return t;
        default:
          throw Error('Unexpected call');
      }
    };
    try {
      const intent = await route(goal, decide, controller.signal);
      assert.ok(intent);
      await runAgent(goal, intent, {
        exe,
        controller,
        initial,
        ignore: [],
        decide,
        approve: async () => {
          throw Error('unexpected approval');
        },
        progress: () => {},
        origin: () => [740, 48],
      });
      if (scenario === 'chrome') assert.ok(profileSeen, 'Missing profile label');
      assert.ok(verified);
      console.log('PASS LIVE', scenario);
    } finally {
      clearTimeout(timer);
      controller.abort();
      w.destroy();
    }
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
