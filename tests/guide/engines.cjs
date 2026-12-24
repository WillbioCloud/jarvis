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
    await run(`var web = document.querySelector('option[value="searxng"]').closest('select');
      var familyPicker = document.querySelector('option[value="family"]').closest('select');`);
    assert(await run('web.closest("label").innerText.includes("Pesquisa na web")'));
    assert.equal(await run('web.value'), '');
    assert.equal(await run('web.textContent.includes("Exemplo local")'),false);
    const pending = await command({op:'save',draft:{
      id:'',name:'Busca sem adaptador',provider:'local',base:'http://localhost:8100',model:'outro',caps:['search'],
    }});
    assert(!pending.error);
    const pendingId = pending.catalog.models.at(-1).id;
    await until(`web.querySelector('option[value="${pendingId}"]')?.disabled`);
    assert.equal(await run('web.value'), '');
    await run('familyPicker.value="family";familyPicker.dispatchEvent(new Event("change",{bubbles:true}))');
    await run('web.value="off";web.dispatchEvent(new Event("change",{bubbles:true}))');
    await until('web.closest("label").innerText.includes("Salvo")');
    assert.equal(new EngineCatalog(profile,safeStorage).selected('search','family'),undefined);
    assert.equal(store.selected('search','owner').id,'searxng');
    const disabled = await run(`window.electronAPI.searchSelected('${randomUUID()}', 'family', 'teste')`);
    assert.equal(disabled.status,'error');
    assert.equal(disabled.provider,null);
    const offline = await run(`window.electronAPI.searchSelected('${randomUUID()}', 'owner', 'teste')`);
    assert.equal(offline.status,'error');
    assert.equal(offline.provider,'searxng');
    assert.ok(!(await command({op:'remove',id:pendingId})).error);
    console.log('PASS · Pesquisa por perfil, serviço local e integração pendente');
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
    const click = async text => {
      const button = `[...document.querySelectorAll('button')].find(b=>b.offsetWidth && !b.disabled && b.textContent.trim()===${JSON.stringify(text)})`;
      await until('!!' + button);
      await run(button + '.click()');
    };
    await command({op:'assign',choices:{realtime:'gemini-live'}});
    await click('Provedores');
    await until('[...document.querySelectorAll("strong")].some(x=>x.textContent==="Gemini")');
    await run('[...document.querySelectorAll("strong")].find(x=>x.textContent==="Gemini").closest("button").click()');
    await click('Adicionar por ID');
    const typeID=model=>run(`(()=>{
      const input=[...document.querySelectorAll('label')].find(l=>l.innerText.trim()==='ID do modelo').querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(model)});
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await typeID('gemini-4-live-translate');
    await until('document.body.innerText.includes("Tradução") && document.body.innerText.includes("integração pendente")');
    await typeID('gemini-transcribe-live-1');
    await until('document.body.innerText.includes("Transcrição (STT)")');
    await typeID('gemini-4-live');
    await until('document.body.innerText.includes("BidiGenerateContent") && !document.body.innerText.includes("integração pendente")');
    assert(await run(`['Áudio','Tempo real','Streaming'].every(text=>[...document.querySelectorAll('label')].some(l=>
      l.innerText.trim()===text && l.querySelector('input:checked')))`));
    await click('Salvar');
    await until('document.body.innerText.includes("Adicionar por ID")');
    assert.equal(store.selected('realtime').model,'gemini-3.8-live');
    const four=store.view().models.find(m=>m.model==='gemini-4-live');
    await click('Por função');
    await until(`!!document.querySelector('option[value="${four.id}"]:not(:disabled)')`);
    await run(`(()=>{const picker=document.querySelector('option[value="${four.id}"]').closest('select');
      picker.value='${four.id}';picker.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await until(`[...document.querySelectorAll('select')].some(s=>s.value==='${four.id}' && s.closest('label').innerText.includes('Salvo'))`);
    assert.equal(store.selected('realtime').model,'gemini-4-live');
    await command({op:'assign',choices:{}});
    console.log('PASS · Gemini Live 4 manual, streaming, seleção explícita e modos pendentes');
    await click('Provedores');
    await until('[...document.querySelectorAll("strong")].some(x=>x.textContent==="OpenRouter")');
    await run('[...document.querySelectorAll("strong")].find(x=>x.textContent==="OpenRouter").closest("button").click()');
    const choices = store.view().choices;
    for (const slug of ['stt-1.5', 'tts-2-flash', 'tts-2']) {
      await click('Adicionar por ID');
      await until('document.body.innerText.includes("ID do modelo")');
      const model = 'inworld/inworld-' + slug + '-realtime:free';
      await run(`(()=>{
        const input=[...document.querySelectorAll('label')].find(l=>l.innerText.trim()==='ID do modelo').querySelector('input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(model)});
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await until(slug.startsWith('stt') ? 'document.body.innerText.includes("Disponível em Por função")'
        : 'document.body.innerText.includes("Voz de sistema Inworld")');
      if(slug.startsWith('tts')) await run(`(()=>{
        const input=document.querySelector('input[placeholder="voiceId da biblioteca Inworld"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Dennis');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      assert(await run('document.body.innerText.includes("wss://openrouter.ai/api/alpha/realtime")'));
      await click('Salvar');
      await until('document.body.innerText.includes("Adicionar por ID")');
      const savedModel = store.view().models.at(-1);
      assert.equal(savedModel.model, model);
      assert.deepEqual(savedModel.audio, [slug.slice(0,3)]);
      assert.deepEqual(store.view().choices, choices);
      assert.match((await command({op:'test', id:savedModel.id, cap:'text'})).error, /Teste a voz no orbe|apenas durante a escuta/);
    }
    await click('Por função');
    await until('[...document.querySelectorAll("option")].some(o=>!o.disabled && o.textContent.includes("inworld-stt-1.5-realtime:free"))');
    assert.deepEqual(store.view().choices, choices);
    for(const slug of ['tts-2','tts-2-flash'])
      await until(`[...document.querySelectorAll('option')].some(o=>!o.disabled && o.textContent.includes('inworld-${slug}-realtime:free'))`);
    console.log('PASS · OpenRouter manual streaming registration and incompatible test guard');
    console.log('PASS · React, preload IPC, live role selection, Windows safeStorage roundtrip and deletion');
    win.destroy();
    fs.unlinkSync(path.join(profile, 'engines.json'));
    app.exit(0);
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
