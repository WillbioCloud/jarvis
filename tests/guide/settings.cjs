const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-settings-'));
const out = path.resolve('node_modules/.cache/jarvis-engines');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app
  .whenReady()
  .then(async () => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'wss://*/*'] },
      (_, cb) => cb({ cancel: true }),
    );
    const calls = [];
    const secret = require('node:crypto').randomUUID();
    global.fetch = async (url, opts) => {
      calls.push([url, opts.method]);
      assert.equal(opts.headers.Authorization, 'Bearer ' + secret);
      if (url === 'https://integrate.api.nvidia.com/v1/models' && opts.method === 'GET')
        return Response.json({
          data: [
            ...Array.from({ length: 24 }, (_, i) => ({ id: 'a/testing' + i })),
            {
              id: 'example/nim-test',
              owned_by: 'lab',
              input_modalities: ['image'],
              output_modalities: ['text'],
              supported_parameters: ['tools'],
            },
            { id: 'example/nim-2', owned_by: 'lab' },
          ],
        });
      if (url === 'https://integrate.api.nvidia.com/v1/chat/completions' && opts.method === 'POST')
        return Response.json({ choices: [{ message: { content: 'OK' } }] });
      throw Error('network disabled');
    };
    const { attachHudWindow, portalPreferences } = require(path.join(out, 'hudWindow.js'));
    const bar = new BrowserWindow({
      show: false,
      width: 332,
      height: 70,
      frame: false,
      alwaysOnTop: true,
      webPreferences: { ...portalPreferences, preload: path.join(out, 'preload.js') },
    });
    const getWindow = attachHudWindow(bar);
    const { JarvisTtsService } = require(path.join(out, 'jarvisTts.js'));
    const tts = new JarvisTtsService({ userDataDir: profile, env: {} });
    const voice = () => ({
      stt: 'local',
      tts: 'profiles',
      requireBiometrics: true,
      available: { local: true },
    });
    const { store } = require(path.join(out, 'engines/runtime.js')).registerEngines(() => bar, voice);
    for (const [channel, value] of Object.entries({
      'notes:list': [
        {
          id: 'teste',
          title: 'Reunião de projeto',
          content: 'Revisar os próximos passos com a equipe.',
          kind: 'note',
          createdAt: new Date(2026, 11, 21, 8).getTime(),
        },
      ],
      'memory:load': { atoms: [], episodicDigest: [] },
      'memory:save': { success: true },
      'voice:preferences': voice(),
      'voice:status': { profiles: [] },

      'ui:capture-setting': false,
      'guide:get-model': null,

      'window:get-config': {},
    }))
      ipcMain.handle(channel, () => value);

    ipcMain.handle('tts:get-state', () => tts.getPublicState());
    ipcMain.handle('tts:save-profile', (_e, payload) => tts.saveProfile(payload));
    ipcMain.handle('engines:defaults', () => {
      const state = tts.getPublicState();
      const primary = state.profiles.find((p) => p.id === state.primaryProfileId);
      return {
        available: { local: true },
        profiles: primary.provider + ' · ' + primary.model,
        heavy: 'Exemplo pesado',
      };
    });
    const page = path.join(profile, 'settings.html');
    fs.writeFileSync(
      page,
      '<!doctype html><meta charset="utf-8"><style>' +
        fs.readFileSync(path.join(out, 'settings.css'), 'utf8') +
        '</style><div id="root" style="height:100vh"></div>',
    );
    bar.webContents.on('console-message', (d) => {
      if (d.level === 'error') console.log(d.message.slice(0, 240));
    });
    await bar.loadFile(page);
    const owner = (s) => bar.webContents.executeJavaScript(s);
    await owner("window.testHud=window.open('about:blank','jarvis-hud');void 0");
    const win = getWindow();
    win.setSize(780, 530);
    bar.setPosition(...win.getPosition());
    await owner("window.electronAPI.hudWindow('show')");
    const run = async (s) => {
      try {
        return await win.webContents.executeJavaScript(s);
      } catch (err) {
        console.error(s.slice(0, 100));
        throw err;
      }
    };
    await owner(
      "localStorage.setItem('jarvis.models',JSON.stringify({router:'nim:fixture',heavy:'openrouter:fixture2'}))",
    );
    await owner(
      'window.process={env:{NODE_ENV:"production"}};try{' +
        fs.readFileSync(path.join(out, 'settings.js'), 'utf8') +
        '\n}catch(e){console.error(e.stack)}',
    );
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (code) => {
      for (let i = 0; i < 100; i++) {
        if (await run(code)) return;
        await wait(50);
      }
      throw Error(code + ' ' + (await run('document.body.innerText.slice(0,450)')));
    };
    const find = (text) =>
      '[...document.querySelectorAll(".hud-memory button,.hud-memory summary")].find(b=>b.textContent.trim().includes(' +
      JSON.stringify(text) +
      '))';
    const click = async (text) => {
      await until('!!' + find(text));
      await run(find(text) + '.click()');
      await wait(80);
    };
    const has = (text) => until('document.body.innerText.includes(' + JSON.stringify(text) + ')');
    const fill = async (sel, value) => {
      await run(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
      await wait(70);
    };
    const screenshot = async (name) => {
      await wait(270);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, name + '.png'), image.toPNG());
    };
    await has('NVIDIA NIM');
    win.setSize(1420, 780);
    await screenshot('providersWide');
    assert.deepEqual(
      await run(
        `['.hud-head','.hud-tools','.hud-conversation','.hud-voice'].map((s,i)=>document.querySelector(s)[i===0||i===3?'offsetHeight':'offsetWidth'])`,
      ),
      [56, 248, 368, 36],
    );
    for (const [state, width] of [
      ['input', 320],
      ['control', 256],
    ]) {
      assert.deepEqual(
        await owner(
          "Array.from(document.querySelectorAll('.orb-pill'),el=>[el.offsetWidth,el.offsetHeight])",
        ),
        [[width, 44]],
      );
      fs.writeFileSync(
        path.join(out, 'orb-' + state + '.png'),
        (await bar.webContents.capturePage()).toPNG(),
      );
      if (state === 'control') {
        for (const [phase, color] of [
          ['capturing_speech', 'rgb(74, 222, 128)'],
          ['thinking', 'none'],
          ['speaking', 'rgb(96, 165, 250)'],
          ['listening', 'none'],
        ]) {
          await owner('window.setTestPhase(' + JSON.stringify(phase) + ')');
          await wait(250);
          const [shadow, dock, caption] = await owner(`[
            getComputedStyle(document.querySelector('.orb-pill button')).boxShadow,
            getComputedStyle(document.querySelector('.orb-dock')).boxShadow,
            document.querySelector('.orb-info output').textContent]`);
          assert.ok(shadow.includes(color), phase + ' ' + shadow);
          assert.equal(dock, 'none');
          if (phase === 'thinking') assert.equal(caption, 'Trabalhando…');
          if (phase === 'listening') assert.equal(caption, 'Cursor pronto');
        }
        win.focus();
        assert.ok(bar.isAlwaysOnTop());
        console.log('PASS Orb speech feedback, working status and topmost with HUD focused');
      }
      await owner("document.querySelector('.orb-pill button').click()");
      await owner("new Promise(resolve=>requestAnimationFrame(()=>Promise.all(document.querySelector('.orb-pill').getAnimations().map(a=>a.finished)).then(()=>resolve(true))))");
    }
    win.setSize(780, 530);
    await screenshot('providers');
    await click('NVIDIA NIM');
    await fill('input[type=password]', secret);
    await click('Salvar provedor');
    await has('Provedor salvo.');
    assert.ok(!JSON.stringify(store.view()).includes(secret));
    assert.ok(!fs.readFileSync(path.join(profile, 'engines.json'), 'utf8').includes(secret));
    assert.equal(await run('document.querySelector("input[type=password]").value'), '');
    await click('Testar conexão');
    await has('Catálogo acessível');
    await click('Buscar modelos');
    await has('26 de 26');
    await has('Mostrar mais');
    await run(
      `(()=>{const el=document.querySelector('select[aria-label="Filtrar por autor"]');el.value='lab';el.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    );
    await has('2 de 26');
    await fill('input[aria-label="Buscar no provedor"]', 'lab nim-test');
    await has('1 de 26');
    await fill('input[aria-label="Buscar no provedor"]', 'lab nim');
    await has('2 de 26');
    await run(
      `(()=>{const el=document.querySelector('select[aria-label="Filtrar por capacidade"]');el.value='vision';el.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    );
    await has('1 de 26');
    await run(
      `document.querySelector('input[aria-label="Buscar no provedor"]').scrollIntoView({block:'center'})`,
    );
    await screenshot('discover');
    win.setSize(1420, 780);
    await run('document.querySelector(".hud-memory").scrollTop=0');
    await screenshot('discoveryWide');
    win.setSize(780, 530);
    await run('document.querySelector(\'[aria-label="Adicionar example/nim-test"]\').click()');
    await has('Adicionar modelo');
    await run(
      '[...document.querySelectorAll("button")].find(b=>b.innerText==="Salvar"&&b.offsetWidth).click()',
    );
    await has('Salvos (1)');
    await screenshot('savedNim');
    assert.ok(
      await run(`document.querySelector('.hud-memory [role="status"]').getBoundingClientRect().height < 48`),
      'Aviso deve caber em uma linha',
    );
    const model1 = store.view().models.at(-1);
    assert.equal(model1.model, 'example/nim-test');
    assert.equal(await store.key(model1), secret);
    assert.equal(calls.length, 2);
    await owner('window.confirm=()=>false;void 0');
    await click('Testar modelo');
    assert.equal(calls.length, 2);
    await owner('window.confirm=()=>true;void 0');
    await click('Testar modelo');
    await has('Resposta recebida');
    assert.equal(calls.length, 3);
    await click('Adicionar por ID');
    await has('Adicionar modelo');
    await fill('fieldset:not([hidden] *) input:not([type])', 'Segundo modelo');
    await fill('fieldset:not([hidden] *) label:nth-of-type(2) input', 'example/manual');
    await run(
      '[...document.querySelectorAll("button")].find(b=>b.innerText==="Salvar"&&b.offsetWidth).click()',
    );
    await has('Salvos (2)');
    assert.equal(await store.key(store.view().models.at(-1)), secret);
    console.log(
      'PASS NVIDIA, shared key, filtered models, manual ID, simulated test and payment confirmation',
    );
    await click('Por função');
    await has('NVIDIA · fixture');
    assert.equal(store.view().previous.heavy, 'openrouter:fixture2');
    assert.equal(await run('document.querySelectorAll("nav[aria-label*=Seções] button").length'), 4);
    assert.equal(bar.isAlwaysOnTop(), true);
    assert.ok(await owner('!!document.querySelector(\'[aria-label="Pergunte ao Jarvis"]\')'));
    assert.equal(
      await run('document.querySelector(".hud-memory fieldset").querySelectorAll("select").length'),
      Object.keys(require(path.join(out,'engines/schema.js')).roles).length,
    );
    await click('Salvos (');
    await run(
      `const search=document.querySelector('input[type=search]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,'Nemotron');search.dispatchEvent(new Event('input',{bubbles:true}))`,
    );
    await has('Nemotron');
    await until(
      `document.querySelector('[aria-label="Modelos salvos"]').querySelectorAll('fieldset').length===2`,
    );
    await click('Por função');
    console.log('PASS Modelos, migration, search and bar above HUD');
    await click('Modelos dos perfis de TTS');
    await until('!!document.querySelector("[aria-label^=Modelo]")');
    await run(`const model=document.querySelector('[aria-label="Modelo OpenRouter"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(model,'openai/tts-1');
      model.dispatchEvent(new Event('input',{bubbles:true}));`);
    await click('Salvar modelo do perfil');
    await has('Perfil salvo localmente.');
    await until(
      `document.querySelector('fieldset option[value="profiles"]').textContent.includes('openai/tts-1')`,
    );
    console.log('PASS Perfil TTS atualizado no seletor');
    await click('Voz');
    await has('Exigir biometria');
    await has('Verificar e iniciar Whisper');
    await has('Perfis de voz via API');
    await screenshot('voice');
    assert.equal(await run('document.querySelectorAll("select[aria-label^=Modelo]").length'), 0);
    console.log('PASS Voz');
    await click('Memória');
    await has('300 memórias');
    await screenshot('memory');
    await until(
      `document.querySelector('select[aria-label="Filtrar por categoria"]')?.innerText.includes('Perfil do usuário')`,
    );
    await click('Nova memória');
    await until(
      `document.querySelector('select[aria-label="Categoria da memória"]')?.innerText.includes('Relações')`,
    );
    await click('Cancelar');
    await click('Perfil e contexto pessoal');
    await has('Identidade e estilo');
    await run(
      `(()=>{const el=document.querySelector('textarea[name="description"]');el.value='Contexto de ensaio';el.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    );
    await has('Alterações não salvas');
    await click('Salvar alterações');
    await has('Perfil e contexto pessoal salvos neste dispositivo.');
    assert.equal(
      await owner(`JSON.parse(localStorage.getItem('jarvis.vaults.v1'))[0].description`),
      'Contexto de ensaio',
    );
    await click('Lista');
    await click('Perfil e contexto pessoal');
    assert.equal(
      await run(`document.querySelector('textarea[name="description"]').value`),
      'Contexto de ensaio',
    );
    console.log('PASS Contexto pessoal salvo e relido');
    await run(
      `const draw=CanvasRenderingContext2D.prototype.fillRect; 
   CanvasRenderingContext2D.prototype.fillRect=function(...args){
     if(!window.firstDraw){
       window.firstDraw=performance.now()-window.graphStart;
       requestAnimationFrame(()=>window.nextPaint=performance.now()-window.graphStart);
     }
     return draw.apply(this,args);
   };
   window.graphStart=performance.now();` +
        find('Grafo') +
        '.click()',
    );
    await until('window.nextPaint').catch(async (err) => {
      console.log(
        'Graph frame',
        await run(
          `[window.firstDraw,window.nextPaint,document.visibilityState,document.querySelector('canvas')?.width,document.querySelector('canvas')?.height,document.body.innerText.includes('Carregando grafo')]`,
        ),
      );
      await screenshot('graph-debug');
      throw err;
    });
    await until(
      `(()=>{const c=document.querySelector('.hud-memory canvas');return c&&c.height>0&&!document.body.innerText.includes('Carregando grafo')&&c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(v=>v>0)})()`,
    );
    await screenshot('graph');
    await until(`(() => {
      const counts = [...document.querySelectorAll('.map-filters button > span')];
      return counts.length === 12 && counts[0].textContent === '300' &&
        counts.slice(1).every(el => Number(el.textContent) ===
          (/^(Projetos|Preferências|Sistema)/.test(el.parentElement.textContent) ? 100 : 0));
    })()`);
    await has('Perfil do usuário');
    await has('Relações');
    console.log('PASS Memória + graph timing ms', await run('[window.firstDraw,window.nextPaint]'));
    win.setSize(1540, 850);
    await until("document.querySelector('.map-canvas canvas').width > 700");
    await wait(180);
    await screenshot('graph-wide');
    await owner('window.testGalaxy(66)');
    await has('66 nós');
    await wait(550);
    await screenshot('graph-spiral');
    await owner('window.testGalaxy(67)');
    await has('67 nós');
    await owner('window.testGalaxy(300)');
    await has('300 nós');
    win.setSize(780, 530);
    await click('Voltar');
    await has('300 memórias');
    await click('Avançado');
    await has('Permitir captura automática');
    await has('Comparação em português');
    await has('Armazenamento');
    await screenshot('advanced');
    console.log('PASS Voltar + Avançado');
    win.setSize(1420, 780);
    await run('document.querySelector("[aria-label=\\"Fechar configurações\\"]").click()');
    await has('Área do HUD');
    await screenshot('assistant');
    for (const [label, name] of [
      ['Agenda', 'agenda'],
      ['Bloco de notas', 'notes'],
    ]) {
      await run(`document.querySelector('.hud-tools button[title="${label}"]').click()`);
      await until(`!!document.querySelector('.hud-${name} .tool-heading')`);
      if (name === 'notes') await has('Reunião de projeto');
      await screenshot(name);
      await run('document.querySelector(".tool-heading .tool-primary").click()');
      await until('!!document.querySelector(".tool-form")');
      await run('document.querySelector(".tool-form button[type=button]").click()');
      await until('!document.querySelector(".tool-form")');
    }
    console.log('PASS Palco, agenda e notas');
    win.hide();
    assert.equal(bar.isAlwaysOnTop(), true);
    win.destroy();
    bar.destroy();
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
