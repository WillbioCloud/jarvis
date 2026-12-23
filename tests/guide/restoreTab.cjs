// Only close tabs belonging to this isolated, disposable Chrome window.
const { app } = require('electron');
const { resolve, join } = require('node:path');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { createHands } = require('../../node_modules/.cache/jarvis-agent/agentHands.js');
const { runAgent, route, decideWith } = require('../../node_modules/.cache/jarvis-agent/desktopAgent.js');
const { catalog } = require('../../node_modules/.cache/jarvis-agent/windowsApps.js');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
const temp = fs.mkdtempSync(join(app.getPath('temp'), 'jarvis-restore-'));
app.setPath('userData', temp);
app
  .whenReady()
  .then(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('timeout')), 178000);
    const title = 'Jarvis restore ' + Date.now();
    const urls = [1, 2].map((i) => {
      const file = join(temp, i + '.html');
      fs.writeFileSync(file, '<title>' + title + ' ' + i + '</title><h1>Teste ' + i + '</h1>');
      return pathToFileURL(file).href;
    });
    const chrome = (await catalog()).find((a) => a.id === 'Chrome');
    const child = spawn(
      chrome.target,
      [
        '--user-data-dir=' + join(temp, 'profile'),
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--new-window',
        ...urls,
      ],
      { stdio: 'ignore' },
    );
    const hands = createHands(exe, controller);
    const select = async () => {
      for (let i = 0; i < 24; i++) {
        const { windows } = await hands.list();
        const choice = windows.find(
          (w) => w.choice.pid === child.pid && w.choice.title.startsWith(title),
        )?.choice;
        if (choice) return choice;
        await wait(360);
      }
      throw Error('No disposable Chrome window');
    };
    try {
      await wait(2300);
      const tab = await select();
      await hands.focus(tab);
      await hands.observe(tab);
      await hands.act({ action: 'key', key: 'Ctrl+W' });
      await wait(800);
      const first = await select();
      assert.notEqual(tab.title, first.title);
      let restored = false;
      const goal = 'Restaure as abas fechadas';
      const live = process.argv.includes('--live');
      const decide = decideWith(
        { provider: 'ollama', model: 'gemma4:e2b', base: 'http://127.0.0.1:11434' },
        '',
      );
      const intent = live ? await route(goal, decide, controller.signal) : 'ordinary';
      assert.ok(intent);
      await runAgent(goal, intent, {
        exe,
        controller,
        initial: first.hwnd,
        hands,
        ignore: [],
        progress: () => {},
        approve: async () => {
          throw Error('approval');
        },
        decide: async (q) => {
          const v = JSON.parse(q.messages[1].content[0].text.split('DATA: ')[1]);
          assert.ok(v.active.startsWith(title));
          if (live) {
            const t = await decide(q, controller.signal);
            console.log('live', t.name, t.args.key);
            if (!v.history.length) {
              assert.ok(t.name === 'restore_tab' || (t.name === 'key' && t.args.key === 'Ctrl+Shift+T'));
            } else {
              restored = v.active === tab.title;
              console.log('Verified restored title', restored);
              assert.ok(['wait', 'done', 'verify'].includes(t.name));
            }
            return t;
          }
          if (!v.history.length) return { name: 'key', args: { key: 'Ctrl+Shift+T', effect: 'ordinary' } };
          if (v.active !== tab.title) return { name: 'wait', args: {} };
          restored = true;
          return q.agentTools[0].name === 'verify'
            ? { name: 'verify', args: { complete: true } }
            : { name: 'done', args: { evidence: tab.title } };
        },
      });
      assert.ok(restored);
      console.log('PASS Ctrl+Shift+T: verified unique title in isolated Chrome');
    } finally {
      clearTimeout(timer);
      controller.abort();
      child.kill();
    }
  })
  .then(
    () => app.exit(0),
    (err) => {
      console.error(err);
      app.exit(1);
    },
  );
