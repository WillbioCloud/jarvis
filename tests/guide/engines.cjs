// Isolated Windows integration test. No credentials, model downloads or network.
const { app, BrowserWindow, ipcMain, safeStorage, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const out = path.resolve('node_modules/.cache/jarvis-engines');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engine-ui-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app
  .whenReady()
  .then(async () => {
    const { registerEngines } = require(path.join(out, 'engines/runtime.js'));
    const { EngineCatalog } = require(path.join(out, 'engines/catalog.js'));
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'wss://*/*'] },
      (_, cb) => cb({ cancel: true }),
    );
    ipcMain.handle('engines:defaults', () => ({ available: { local: true } }));
    global.fetch = async () => {
      throw Error('Network disabled');
    };
    const win = new BrowserWindow({
      show: false,
      width: 780,
      height: 530,
      webPreferences: { preload: path.join(out, 'preload.js') },
    });
    const { store } = registerEngines(() => win);
    await win.loadURL('data:text/html,<div id="root"></div>');
    const run = (code) => win.webContents.executeJavaScript(code);
    await run(fs.readFileSync(path.join(out, 'panel.js'), 'utf8'));
    const until = async (code) => {
      for (let i = 0; i < 80; i++) {
        if (await run(code)) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw Error('HUD did not reach state ' + code);
    };
    await until('document.body.innerText.includes("Por função")');
    await run('[...document.querySelectorAll("button")].find(b=>b.textContent==="Por função").click()');
    await until('document.querySelectorAll("select").length >= 8');
    const secret = randomUUID();
    const command = (cmd) => run('window.electronAPI.engineCommand(' + JSON.stringify(cmd) + ')');
    const { cheaperDraft } = require(path.join(out, 'engines/cheaper.js'));
    const muse = 'muse-realtime-voice-1.0';
    await store.save(
      cheaperDraft(
        {
          id: '',
          provider: 'cheaper',
          base: 'https://api.cheaperinference.com/v1',
          name: 'Muse',
          model: muse,
          caps: [],
        },
        [{ id: muse, endpoints: ['/v1/realtime'], tools: false }],
      ),
    );
    await run('window.electronAPI.engineCommand({op:"assign",choices:{}})');
    await until(
      `[...document.querySelectorAll("option")].some(o=>o.disabled && o.textContent.includes("muse-realtime-voice-1.0"))`,
    );
    await run(
      `(()=>{const option=[...document.querySelectorAll('option')].find(o=>!o.disabled&&o.textContent==='muse-realtime-voice-1.0');option.selected=true;option.closest('select').dispatchEvent(new Event('change',{bubbles:true}))})()`,
    );
    await until('document.body.innerText.includes("Testar WebSocket")');
    assert.equal(store.selected('realtime'), undefined);
    const before = await command({ op: 'read' });
    assert.equal(before.catalog.choices.embedding, undefined);
    const saved = await command({
      op: 'save',
      draft: {
        id: '',
        name: 'Exemplo local',
        provider: 'local',
        model: 'teste',
        base: 'http://127.0.0.1:8181/v1',
        caps: ['text', 'tools'],
        key: secret,
      },
    });
    assert.ok(!saved.error, saved.error);
    const m = saved.catalog.models.at(-1);
    assert.equal(m.hasKey, true);
    assert.ok(!JSON.stringify(saved).includes(secret));
    assert.ok(!fs.readFileSync(path.join(profile, 'engines.json'), 'utf8').includes(secret));
    const reopened = new EngineCatalog(profile, safeStorage);
    assert.ok((await reopened.key(m)) === secret);
    await until('document.querySelector("select").textContent.includes("Exemplo local")');
    await run(
      'var pick=document.querySelector("select");pick.value=' +
        JSON.stringify(m.id) +
        ';pick.dispatchEvent(new Event("change",{bubbles:true}))',
    );
    await until('document.querySelectorAll("select")[1].textContent.includes("Herdar de Planejador")');
    assert.equal(store.selected('planner')?.id, m.id);
    await until('document.querySelector("select").closest("label").innerText.includes("Salvo")');
    assert.equal(new EngineCatalog(profile, safeStorage).selected('planner')?.id, m.id);
    await run(`var router = [...document.querySelectorAll("select")].find(el =>
      el.closest("label")?.innerText.includes("Decisor / Roteador"))`);
    assert.equal(await run('router.value'), '');
    assert.equal(await run('router.options.length'), 1);
    const decision = await command({
      op: 'save',
      draft: {
        id: '', name: 'Decisão simulada', model: 'simulado', provider: 'openai',
        base: 'https://integrate.api.nvidia.com/v1', caps: ['decision'],
      },
    });
    assert.ok(!decision.error, decision.error);
    const id = decision.catalog.models.at(-1).id;
    await until('router.options.length === 2');
    assert.equal(await run('router.value'), '');
    assert.equal(await run('pick.textContent.includes("Decisão simulada")'), false);
    await run('router.selectedIndex=1;router.dispatchEvent(new Event("change",{bubbles:true}))');
    await until('router.closest("label").innerText.includes("Salvo")');
    const persisted = new EngineCatalog(profile, safeStorage);
    assert.equal(persisted.selected('decision')?.id, id);
    assert.equal(persisted.selected('planner')?.id, m.id);
    await run('router.selectedIndex=0;router.dispatchEvent(new Event("change",{bubbles:true}))');
    await until('!router.closest("label").innerText.includes("Salvo")');
    assert.equal(store.selected('decision'), undefined);
    assert.ok(!(await command({ op: 'remove', id })).error);
    assert.ok(!(await run('document.body.textContent.includes(' + JSON.stringify(secret) + ')')));
    assert.ok(!(await command({ op: 'assign', choices: {} })).error);
    assert.ok(!(await command({ op: 'remove', id: m.id })).error);
    assert.equal(store.view().models.length, before.catalog.models.length);
    console.log('PASS · React, preload IPC, live role selection, Windows safeStorage roundtrip and deletion');
    win.destroy();
    fs.unlinkSync(path.join(profile, 'engines.json'));
    app.exit(0);
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
