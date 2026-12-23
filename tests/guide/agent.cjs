const { app, BrowserWindow } = require('electron');
const { resolve, join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { route, runAgent, decideWith } = require('../../node_modules/.cache/jarvis-agent/desktopAgent.js');
const assert = require('node:assert/strict');
const exe = resolve('native/window-guide/target/release/jarvis-window-guide.exe');
app.commandLine.appendSwitch('force-renderer-accessibility');
app.setPath('userData', require('fs').mkdtempSync(join(app.getPath('temp'), 'agent-')));
app
  .whenReady()
  .then(async () => {
    app.setAccessibilitySupportEnabled(true);
    const w = new BrowserWindow({ width: 640, height: 460, x: 124, y: 140 });
    await w.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<title>Teste do agente</title><style>button{font:24px Arial;margin:65px}</style><button onclick="this.textContent=document.title=\'Concluído\';this.disabled=true">Confirmar teste</button>',
        ),
    );
    w.setAlwaysOnTop(true);
    w.setMenu(null);
    w.webContents.setZoomFactor(1.25);
    w.focus();
    await wait(900);
    const goal = 'Clique no botão Confirmar teste';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Error('timeout')), 178000);
    try {
      const predict = decideWith(
        { model: 'gemma4:e2b', provider: 'ollama', base: 'http://127.0.0.1:11434' },
        '',
      );
      const decide = async (q, s) => {
        if (q.messages[1].content instanceof Array) {
          const v = JSON.parse(q.messages[1].content[0].text.split('DATA: ')[1]);
          console.log(v.active, v.controls);
        }
        const t = await predict(q, s);
        console.log(
          'tool',
          t.name,
          t.args.action,
          t.args.target,
          t.args.x,
          t.args.y,
          t.args.effect,
          t.args.evidence,
          t.args.complete,
        );
        if (!['desktop', 'control', 'point', 'done', 'wait', 'verify'].includes(t.name))
          throw Error('unexpected');
        if (t.name === 'point')
          assert.ok(t.args.x >= 90 && t.args.x < 333 && t.args.y > 116 && t.args.y < 167);
        return t;
      };
      const intent = await route(goal, decide, controller.signal);
      assert.ok(intent);
      await runAgent(goal, intent, {
        initial: w.getNativeWindowHandle().readUInt32LE(),
        decide,
        controller,
        exe,
        ignore: [],
        approve: async () => {
          throw Error('approval');
        },
        progress: () => {},
      });
      assert.equal(
        await w.webContents.executeJavaScript('document.querySelector("button").textContent'),
        'Concluído',
      );
      console.log('PASS real Gemma4 visual tool and button receipt');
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
