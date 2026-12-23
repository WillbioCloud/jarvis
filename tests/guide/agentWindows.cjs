// Explicit opt-in Windows test. The planner is scripted; the native windows and inputs are real.
const { app, BrowserWindow } = require('electron');
const { resolve, join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { runAgent } = require('../../node_modules/.cache/jarvis-agent/desktopAgent.js');
const assert = require('node:assert/strict');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
const scenario = process.argv[2];
const profile = process.argv[3];
const tool = (name, args = {}) => ({ name, args: { effect: 'ordinary', ...args } });
app.setPath('userData', require('fs').mkdtempSync(join(app.getPath('temp'), 'agent-win-')));
app
  .whenReady()
  .then(async () => {
    const w = new BrowserWindow({ width: 600, height: 360 });
    await w.loadURL('data:text/html,<title>Ensaio local</title><h1>Ensaio</h1>');
    w.focus();
    await wait(500);
    const { readChromeProfiles } = require('../../node_modules/.cache/jarvis-agent/windowsApps.js');
    const selected = (await readChromeProfiles()).find((p) => p.name === profile || p.alias === profile);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('timeout')), 90000);
    const initial = w.getNativeWindowHandle().readUInt32LE();
    let stage = 0,
      verified = false,
      tabCount = 0;
    const decide = async (q) => {
      const v = JSON.parse(q.messages[1].content[0].text.split('DATA: ')[1]);
      const find = (name) => v.controls.find((c) => c[2] === name);
      const done = (evidence) => {
        verified = true;
        return q.agentTools[0].name === 'verify'
          ? tool('verify', { complete: true })
          : tool('done', { evidence });
      };
      if (scenario === 'settings') {
        if (stage === 0) {
          stage++;
          return tool('launch', { app: 'Configurações' });
        }
        if (stage === 1) {
          if (!find('Sistema')) return tool('wait');
          assert.ok(v.active.includes('Configurações'));
          stage++;
          return tool('control', { target: String(find('Sistema')[0]), action: 'click' });
        }
        const proof = v.controls.find((c) =>
          ['Tela', 'Som', 'Exibição', 'Armazenamento', 'Energia'].includes(c[2]),
        );
        if (proof) {
          verified = true;
          return tool('verify', { complete: true });
        }
        return tool('wait');
      }
      if (!['chrome', 'restore'].includes(scenario) || !profile) throw Error('Missing scenario or profile');
      if (stage === 0) {
        stage++;
        return tool('launch', { app: 'Google Chrome', profile });
      }
      assert.ok(v.active.includes('Google Chrome'), 'Chrome not in front');
      if (stage === 1) {
        const candidate = v.controls.some(
          (c) => c[1] === 'Button' && (c[2].includes(profile) || c[2].includes(selected.name)),
        );
        console.log('Profile label observed', candidate);
        if (!candidate && scenario === 'restore') console.log('Need visible profile confirmation');
        stage++;
        tabCount = v.controls.filter((c) => c[1] === 'TabItem').length;
        return tool('key', { key: scenario === 'restore' ? 'Ctrl+Shift+T' : 'Ctrl+T' });
      }
      if (scenario === 'restore') {
        if (v.controls.filter((c) => c[1] === 'TabItem').length > tabCount) return done(v.active);
        return tool('wait');
      }
      if (stage === 2) {
        assert.ok(
          v.active.includes('Nova guia') || v.active.includes('New Tab') || v.active.includes('Nova aba'),
          'No new tab',
        );
        stage++;
        return tool('key', { key: 'Ctrl+L' });
      }
      if (stage === 3) {
        assert.ok(
          v.controls.some((c) => c[1] === 'Edit' && c[3]),
          'Address bar not focused',
        );
        stage++;
        return tool('text', { text: 'https://www.instagram.com/' });
      }
      if (stage === 4) {
        stage++;
        return tool('key', { key: 'Enter' });
      }
      if (v.active.includes('Instagram')) return done('Instagram');
      return tool('wait');
    };
    try {
      await runAgent(
        scenario === 'settings'
          ? 'Abra Configurações e clique em Sistema'
          : scenario + ' no Google Chrome ' + profile + ' Instagram',
        'ordinary',
        {
          initial,
          decide,
          controller,
          exe,
          ignore: [],
          approve: async () => {
            throw Error('unexpected approval');
          },
          progress: () => {},
          origin: () => [700, 60],
        },
      );
      assert.ok(verified);
      console.log('PASS', scenario);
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
