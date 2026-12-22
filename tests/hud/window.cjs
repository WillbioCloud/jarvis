const { app, BrowserWindow, ipcMain, session } = require('electron');
const { join } = require('node:path');
const { writeFileSync, mkdirSync } = require('node:fs');
const assert = require('node:assert/strict');
const dir = process.argv[2];
const { attachHudWindow, configureHudWindow, portalPreferences, registerHudShortcut } = require(join(dir, 'hudWindow.js'));
const { JarvisTtsService } = require(join(dir, 'jarvisTts.js'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
mkdirSync(join(dir, 'profile'), { recursive:true });
app.setPath('userData', join(dir, 'profile'));
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

async function run() {
  await app.whenReady();
  await session.defaultSession.clearStorageData();
  session.defaultSession.setPermissionRequestHandler((_wc, _request, allow) => allow(false));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, next) => next({ cancel:true }));
  let win = new BrowserWindow({ width:400, height:400, frame:false, transparent:true, resizable:false, show:false,
    webPreferences:{ preload: join(dir,'preload.js'), ...portalPreferences, webSecurity:false } });
  const wc = win.webContents;
  wc.on('console-message', event => { if (event.level === 'error') console.error(event.message); });
  const orb = win;
  const getHud = attachHudWindow(orb);
  let hud = false;
  function mode(value) {
    hud = value === 'hud';
    if (!hud) getHud()?.hide();
    win = hud ? getHud() : orb;
    wc.send('set-mode', value);
  }
  ipcMain.handle('window:set-mode', (_, value) => mode(value));
  ipcMain.handle('window:hide', () => win.hide());
  ipcMain.handle('window:get-config', () => ({hasNvidia:true}));
  ipcMain.handle('memory:load', () => ({ success:true, data:{ atoms:[] } }));
  ipcMain.handle('memory:save', () => ({ success:true }));
  const dictations = [];
  ipcMain.handle('cloudflare:transcribe', (_, wav, mode, hints) => {
    dictations.push({ mode, hints });
    return {success:true, text:'[Whisper local] marcar reunião'};
  });
  const calls = [];
  ipcMain.handle('llm:complete', (_, request) => {
    calls.push(request);
    return {text:'Resposta privada ' + calls.length};
  });
  ipcMain.handle('voice:status', () => null);
  const hudTts = new JarvisTtsService({
    userDataDir: join(dir, 'profile'),
    allowWorkspaceVoiceRefFallback: false,
    env: {
      OPENROUTER_API_KEY: 'stub_or_hud_key',
      FISH_AUDIO_API_KEY: 'stub_fish_hud_key',
      FISH_AUDIO_VOICE_ID: 'fish_voice_cfg_001',
      ELEVENLABS_VOICE_ID: 'eleven_voice_cfg_001',
    },
    protector: {
      isAvailable: () => true,
      encrypt: s => Buffer.from('dpapi:' + s, 'utf8'),
      decrypt: b => b.toString('utf8').replace(/^dpapi:/, ''),
    },
    fetchImpl: async () => {
      const mp3 = Buffer.alloc(1536, 0);
      mp3.write('ID3', 0, 'ascii');
      return new Response(mp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    },
  });
  ipcMain.handle('tts:get-state', () => hudTts.getPublicState());
  ipcMain.handle('tts:save-profile', (_, p) => hudTts.saveProfile(p));
  ipcMain.handle('tts:delete-profile', (_, id) => hudTts.deleteProfile(id));
  ipcMain.handle('tts:clear-profile-key', (_, id) => hudTts.clearSavedKey(id));
  ipcMain.handle('tts:save-routing', (_, r) => hudTts.saveRouting(r));
  ipcMain.handle('tts:speak', (_, t, o) => hudTts.speak(t, o));
  ipcMain.handle('tts:test-profile', (_, p) => hudTts.testProfile(p));
  ipcMain.handle('reminders:list', () => [{id:'1',title:'Reunião de teste', status:'pending', dueAt:Date.now()}]);
  ipcMain.handle('notes:list', () => [{id:'2',title:'Nota de teste',kind:'note',content:'Texto da nota',createdAt:Date.now()}]);
  if (process.argv.includes('--guide-only')) {
    // Render both production preloads and the existing Advanced tab off screen.
    app.getAppPath = () => process.cwd();
    const child = require('node:child_process');
    child.execFile = (_file, args, _options, done) => {
      assert.deepEqual(args, ['list']);
      done(null, '[]');
    };
    child.spawn = () => assert.fail('Unexpected capture');
    const { registerWindowGuide } = require(join(dir, 'windowGuide.js'));
    registerWindowGuide(() => win, async () => assert.fail('Unexpected upload'));
    await win.loadFile(join(dir,'tests/hud/index.html'), { search: '?guide' });
    const readHud = () => wc.executeJavaScript(`[...document.querySelectorAll('h3')]
      .find(el => el.textContent==='Modelos por função')?.parentElement.textContent`);
    const deepseek = 'CheaperInference / deepseek-v4.1-flash-1214';
    async function verifyHud(expected) {
      for (let i=0; i<60; i++) {
        if ((await readHud())?.includes('Visão do Guia Visual · Em uso: ' + expected)) return;
        await wait(50);
      }
      assert.fail('HUD model mismatch: ' + expected);
    }
    await verifyHud(deepseek);
    let guide;
    app.once('browser-window-created', (_event, panel) => {
      guide = panel;
      panel.show = () => {};
    });
    await wc.executeJavaScript('window.electronAPI.openWindowGuide()');
    for (let i=0; i<60 && !guide; i++) await wait(50);
    assert(guide);
    const inspect = code => guide.webContents.executeJavaScript(code);
    for (let i=0; i<60; i++) {
      if (await inspect('document.querySelector("#model")?.options.length===3')) break;
      await wait(50);
    }
    for (const [selection, expected] of [
      ['deepseek',deepseek], ['super','NVIDIA / nvidia/nemotron-3.5-super-vl-120b-a12b'],
      ['nano','NVIDIA / nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
    ]) {
      const state = await inspect(`(()=>{
        const m=document.querySelector('#model');
        const consent=document.querySelector('#consent');
        if ('${selection}'!=='deepseek') {
          consent.checked=true;
          m.value='${selection}';
          m.dispatchEvent(new Event('change'));
        }
        return [m.value,document.querySelector('#provider').textContent+' / '+m.title,
          document.querySelector('#destination').textContent,consent.checked];
      })()`);
      assert.deepEqual(state,[selection,expected,expected.split(' / ')[0],false]);
      await verifyHud(expected);
    }
    assert(!guide.isVisible() && !win.isVisible());
    guide.destroy();
    await verifyHud(deepseek);
    console.log('PASS Guide and HUD · Advanced · default, manual models, consent reset and close');
    return;
  }
  await win.loadFile(join(dir,'tests/hud/index.html'));
  win.showInactive();
  const js = code => wc.executeJavaScript(hud ?
    code.replaceAll('document.', 'hudTest.popup.document.').replaceAll('innerWidth, innerHeight','hudTest.popup.innerWidth, hudTest.popup.innerHeight') : code, true);
  if (process.argv.includes('--open-only')) {
    const until = async check => {
      for (let i=0;i<80;i++) {
        if (await check()) return;
        await wait(50);
      }
      assert.fail('Tempo limite ao conferir o HUD');
    };
    wc.on('console-message', e => {
      if (e.message?.startsWith('[HUD]')) console.log(e.message);
    });
    await until(() => js('!!document.querySelector("[data-orb-state]")'));
    await js('document.querySelector("button[aria-pressed]").click()');
    await until(() => js('hudTest.orb.sessionActive && !!hudTest.continuous'));
    const generation = await js('hudTest.orb.getSnapshot().sessionGeneration');
    const stable = async () => {
      assert(orb.isVisible() && orb.isAlwaysOnTop());
      assert(await js('hudTest.orb.sessionActive && !!hudTest.continuous && hudTest.opens === 1'));
      assert.equal(await js('hudTest.orb.getSnapshot().sessionGeneration'), generation);
    };
    assert(registerHudShortcut(getHud, () => wc.send('set-mode','hud')));
    try {
      orb.show();
      orb.focus();
      await wait(200);
      assert(orb.isFocused());
      require('node:child_process').execFileSync('powershell.exe',
        ['-NoProfile','-NonInteractive','-Command',"(New-Object -ComObject WScript.Shell).SendKeys('^+ ')"],
        { windowsHide:true, timeout:4000 });
      await until(() => getHud()?.isVisible() && js('!!hudTest.popup?.document.querySelector(".hud-chat")?.clientHeight'));
      await stable();
      console.log('PASS Ctrl+Shift+Space, chat montado e Orb no topo');
      await js('hudTest.popup.document.querySelector(\'[title="Fechar (Esc)"]\').click()');
      await until(() => !getHud());
      await stable();
      console.log('PASS fechamento só do HUD');
      await js('hudTest.voice("Abre o Grafo")');
      assert(getHud()?.isVisible() && !getHud().isMinimized());
      assert(await js('hudTest.popup.document.querySelector(".hud-graph")?.innerText.includes("REDE NEURAL")'));
      assert.match(await js('hudTest.spoken.at(-1)'), /Grafo em exibição/);
      await stable();
      assert.equal(calls.length,0);
      console.log('PASS Grafo visível, mesma sessão, uma captura simulada, chamadas ao modelo=0');
    } finally {
      require('electron').globalShortcut.unregister('CommandOrControl+Shift+Space');
      getHud()?.destroy();
    }
    return;
  }
  const click = async selector => { await js('document.querySelector(' + JSON.stringify(selector) + ').click()'); await wait(135); };
  const title = name => click('[title="' + name + '"]');
  const shot = async name => writeFileSync(join(dir,name+'.png'), (await win.webContents.capturePage()).toPNG());
  const check = async label => {
    await wait(300);
    await shot(label);
    const data = await js(`({
      size:[innerWidth, innerHeight],
      overflow:[...document.querySelectorAll('.hud,.hud *')].filter(el=>
        el.clientWidth && el.scrollWidth > el.clientWidth+2 && !el.matches('input,.truncate,output')
      ).map(el=>[el.className,el.scrollWidth,el.clientWidth]),
      input:document.querySelector('.hud-compose input[type=text]').clientWidth,
      height:document.querySelector('.hud-messages').clientHeight
    })`);
    console.log(label, data);
    assert.deepEqual(data.overflow, []);
    assert(data.input > 125 && data.height > 130);
  };
  await wait(550);
  await js('hudTest.bar = document.querySelector("[data-orb-state]"); void 0');
  await js('hudTest.voice("Abre a Agenda")');
  await wait(450);
  hud = true;
  win = getHud();
  assert(win && win.isResizable());
  assert(orb.isVisible() && orb.isAlwaysOnTop());
  assert(await wc.executeJavaScript('hudTest.bar === document.querySelector("[data-orb-state]") && !!hudTest.bar'));
  await js('hudTest.panel("Abre a Agenda")');
  await wait(150);
  assert.match(await js('document.querySelector(".hud-stage").innerText'), /Reunião de teste/);
  await js('hudTest.panel("Abre o Chat")');
  await js('delete hudTest.spoken');
  await wait(150);
  await check('default');
  const draft = 'document.querySelector(".hud-compose input[type=text]").value';
  async function dictate() {
    await title('Ditar no HUD');
    assert.equal(await js('document.querySelector(".hud-status small").innerText'), 'Ditando no HUD');
    await title('Parar ditado');
    assert.equal(await js(draft), 'marcar reunião');
    assert.equal(await js('hudTest.sends'), 0);
    assert.equal(dictations.at(-1).mode,'active');
    assert.deepEqual(dictations.at(-1).hints, {id:'owner',words:[],localOnly:true,skipSpeakerAuth:true});
    assert.equal(await js('document.querySelector(".hud-status small").innerText'), 'Pronto para ajudar');
    await js('document.querySelector(".hud-compose input[type=text]").select()');
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Backspace'});
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Backspace'});
    await wait(150);
    assert.equal(await js(draft),'');
  }
  await dictate();
  assert.equal(await js('hudTest.query'),undefined);
  const area = require('electron').screen.getDisplayMatching(win.getBounds()).workArea;
  assert.deepEqual(win.getSize(), [Math.min(1562, area.width), Math.min(768, area.height)]);
  mode('orb');
  assert.deepEqual(win.getSize(), [400,400]);
  configureHudWindow(win, false);
  win.setSize(760,400);
  assert.deepEqual(win.getSize(), [760,400]);
  win.setSize(400,400);
  mode('hud');
  await wait(500);
  const quiet = async () => {
    await wait(170);
    const before = await js('hudTest.frames');
    await wait(250);
    const after = await js('hudTest.frames');
    if (after !== before) console.log(await js('({reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, stack:hudTest.frameOrigin})'));
    assert.equal(after, before, 'quadros em segundo plano');
  };
  await quiet();
  const snapshot = async (id, text, final) => {
    await js('hudTest.transcript.update(' + id + ',' + JSON.stringify(text) + ',' + final + ')');
    await wait(80);
    return js('hudTest.transcript.caption.text');
  };
  const id = await js('hudTest.transcript.session.current');
  assert.equal(await snapshot(id,'marcar',false), 'marcar');
  assert.equal(await snapshot(id,'marcar consulta',false), 'marcar consulta');
  assert.equal(await snapshot(id,'[Whisper local] marcar reunião',true), 'marcar reunião');
  assert.equal(await snapshot(id,'atrasada',false), 'marcar reunião');
  await js('hudTest.transcript.reset()');
  assert.equal(await snapshot(id,'antiga',true), '');
  await js('hudTest.invalid()');
  assert.equal(await js('document.querySelector(".hud-stage").childElementCount'), 0);
  win.setSize(720,460);
  await check('small');
  for (const [name, content] of [['Agenda','Reunião de teste'],['Bloco de notas','Texto da nota'],['Grafo da memória','REDE NEURAL'],['Configurações de perfil e memória','Perfil']]) {
    await title(name);
    await check(name.split(' ')[0]);
    assert((await js('document.querySelector(".hud-stage").innerText')).includes(content));
    if (name.startsWith('Configurações')) {
      await js('[...document.querySelectorAll(".hud-stage nav button")].find(b=>b.textContent==="Voz do Jarvis").click()');
      await check('VozJarvis');
      assert((await js('document.querySelector(".hud-stage").innerText')).includes('Voz principal'));
    }
    await title(name);
  }
  const chatHeight = await js('document.querySelector(".hud-messages").clientHeight');
  await click('.hud-extras > button');
  await check('files');
  assert.equal(await js('document.querySelector(".hud-messages").clientHeight'), chatHeight);
  assert(await js('document.querySelector(".hud-extras .hud-pop").getBoundingClientRect().right <= document.querySelector(".hud-conversation").getBoundingClientRect().left'));
  await click('.hud-extras .hud-pop button:last-child');
  assert.equal(await js('hudTest.query'), undefined);
  await win.webContents.insertText('o oceano');
  await click('.hud-compose button[type=submit]');
  assert.equal(await js('hudTest.query'), 'Crie um texto sobre o oceano');
  await js('hudTest.attach(".hud-compose input[type=file]")');
  await wait(230);
  await click('.hud-compose button[type=submit]');
  assert.equal(await js('hudTest.image'), 'image/jpeg');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, 'vision');
  assert.match(calls[0].messages.at(-1).content[1].image_url.url, /^data:image\/jpeg;base64,\/9j/);
  assert.equal(await js('hudTest.spoken'), undefined);
  mode('orb');
  await wait(250);
  await click('button[aria-pressed]');
  await js('hudTest.ask(); hudTest.speech()');
  mode('hud');
  await wait(300);
  assert.equal(await js('hudTest.stops'), 0);
  assert.equal(await js('hudTest.orb.getSnapshot().phase'), 'speaking');
  assert.equal(await js('hudTest.opens'), 1);
  await js('hudTest.orb.updateSnapshot({phase:"listening"})');
  win.hide();
  await wait(150);
  win.showInactive();
  await wait(200);
  assert(await js('hudTest.orb.sessionActive && !!hudTest.continuous'));
  await title('Ditar no HUD');
  assert.match(await js('document.querySelector("[role=alert]").innerText'), /Orb está usando/);
  assert.equal(await js('hudTest.starts'),1);
  assert.equal(await js('hudTest.orb.sessionActive'),true);
  assert.equal(await js('document.querySelector(".hud-status small").innerText'),'Orb ouvindo');
  await js('hudTest.attach(".hud-compose input[type=file]")');
  for (let n = 0; n < 40 && await js('document.querySelector(".hud-compose button[type=submit]").disabled'); n++) await wait(100);
  assert.equal(await js('document.querySelector(".hud-compose button[type=submit]").disabled'), false);
  assert.equal(calls.length,1);
  await click('.hud-compose button[type=submit]');
  await wait(350);
  assert.equal(calls.length,2);
  assert.equal(calls[1].route,'vision');
  writeFileSync(join(dir,'synthetic.jpg'), Buffer.from(calls[1].messages.at(-1).content[1].image_url.url.split(',')[1],'base64'));
  assert.match(JSON.stringify(calls[1].messages), /Manda o print/);
  assert.doesNotMatch(JSON.stringify(calls[1].messages), /oceano|Resposta privada 1/);
  assert.deepEqual(await js('hudTest.spoken'), ['Resposta privada 2']);
  const log = await js('document.querySelector(".hud-messages").innerText');
  assert.match(log,/Resposta privada 1/);
  assert.doesNotMatch(log,/Manda o print|Resposta privada 2/);
  await js('document.querySelector(".hud-compose input[type=text]").focus()');
  await win.webContents.insertText('Que horas são?');
  await wait(120);
  assert.equal(await js('hudTest.spoken.length'),1);
  await click('.hud-compose button[type=submit]');
  await wait(180);
  assert.equal(await js('hudTest.spoken.length'),2);
  const time = await js('hudTest.spoken[1]');
  assert.match(time, /^(São|É) /);
  assert.equal(await js('document.querySelector(".hud-messages").innerText.includes(hudTest.spoken[1])'),false);
  assert.match(await js('document.querySelector(".hud-messages").innerText'), /Que horas são/);
  await js('document.querySelector(".hud-compose input[type=text]").focus()');
  await win.webContents.insertText('Cria o código HTML completo de uma loja de biscoitos');
  await wait(120);
  await click('.hud-compose button[type=submit]');
  await wait(150);
  assert.match(await js('document.querySelector(".hud-messages").innerText'), /<body>Loja de biscoitos \[\[ACTION:save_note\]\]<\/body>/);
  assert.equal(await js('hudTest.spoken.length'), 2);
  await js('hudTest.orb.stopSession()');
  await wait(200);
  await js('hudTest.file("conteúdo secreto","rascunho.txt")');
  await wait(150);
  await title('Remover anexo');
  assert.equal(calls.length,2);
  await js('hudTest.file("", "vazio.txt")');
  await wait(150);
  await click('.hud-compose button[type=submit]');
  assert.match(await js('document.querySelector("[role=alert]").innerText'), /ler o arquivo/);
  assert.equal(calls.length,2);
  await title('Remover anexo');
  await js('hudTest.file("Total 7392. Fala menos formal comigo","conta.csv")');
  await wait(150);
  await click('.hud-compose button[type=submit]');
  assert.equal(calls.length,3);
  assert.equal(calls[2].route,'chat');
  assert.match(calls[2].messages.at(-1).content[1].text,/Total 7392/);
  assert.doesNotMatch(JSON.stringify(calls[2].messages), /conteúdo secreto|Resposta privada 2|Manda o print/);
  assert.doesNotMatch(await js('JSON.stringify(localStorage)'), /Total 7392|menos formal|Resposta privada 2/);
  assert.deepEqual(await js('hudTest.spoken'),['Resposta privada 2', time]);
  await js('hudTest.attach(".hud-extras input")');
  await wait(250);
  assert(await js('document.querySelector(".hud-scene img").naturalWidth > 0'));
  await title('Limpar palco');
  await dictate();
  assert.equal(dictations.length,2);
  await title('Ditar no HUD');
  await click('.hud-record button');
  assert.equal(dictations.length,2);
  assert.equal(await js('document.querySelector("output").textContent'), '');
  win.setSize(1120,720);
  win.center();
  await check('medium');
  win.setSize(1152,720);
  await check('expanded');
  const gap = await js('((el) => el.scrollHeight - el.clientHeight - el.scrollTop)(document.querySelector(".hud-messages"))');
  assert(gap < 3, 'Distância do fim do chat após redimensionar: ' + gap);
  await title('Maximizar');
  await wait(400);
  assert(win.isMaximized());
  await check('max');
  await js('hudTest.draw();void 0');
  await wait(220);
  assert(await js('!!document.querySelector(".hud-stage canvas")'));
  await title('Minimizar');
  await wait(350);
  assert(win.isMinimized());
  assert(await js('!document.querySelector(".hud-stage canvas")'));
  await quiet();
  win.restore();
  await wait(1300);
  await shot('particles');
  await quiet();
  win.hide();
  await wait(300);
  assert(await js('!document.querySelector(".hud-stage canvas")'));
  await quiet();
  win.showInactive();
  await wait(300);
  await js('hudTest.clear()');
  await quiet();
  await title('Restaurar');
  await wait(400);
  assert(!win.isMaximized());
  wc.debugger.attach();
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{ features:[{name:'prefers-reduced-motion',value:'reduce'}] });
  await js('hudTest.draw();void 0');
  await quiet();
  await js('hudTest.clear()');
  await title('Grafo da memória');
  await quiet();
  await title('Grafo da memória');
  wc.debugger.detach();
  await title('Maximizar');
  await wait(350);
  assert(win.isMaximized());
  const beforeClose = orb.getBounds();
  await title('Abrir Orbe 3D');
  await wait(450);
  assert(!getHud());
  hud = false;
  win = orb;
  assert.deepEqual(orb.getBounds(), beforeClose);
  assert(!win.isResizable());
  // A barra do Orb substituiu o canvas no modo orb.
  for (const pressed of [true, false, true, false]) {
    await click('button[aria-pressed]');
    assert.equal(await js('hudTest.orb.sessionActive'), pressed);
  }
  assert.equal(await js('hudTest.opens'), 3);
  mode('hud');
  await wait(400);
  win = getHud();
  assert(win?.isVisible());
  assert(await js('document.querySelector(".hud-messages").innerText.includes("Sim, senhor.")'));
  // Validação real Orb -> HUD: gravação verbatim das 7 perguntas, sem duplicação e persistida ao reabrir
  win.hide();
  const sevenText = await js('hudTest.orbSevenToChat()');
  assert(win.isVisible() && orb.isVisible() && orb.isAlwaysOnTop());
  await wait(200);
  const hudTextAfterTransfer = await js('document.querySelector(".hud-messages").innerText');
  assert.equal(hudTextAfterTransfer.split('7. Projeto pessoal do ano?').length - 1, 1, 'Sete perguntas devem aparecer exatamente uma vez no HUD');
  assert(hudTextAfterTransfer.includes('1. Qual seu foco principal?'));
  await wc.reload();
  await wait(500);
  mode('hud');
  await wait(400);
  win = getHud();
  assert(win?.isVisible());
  const hudTextAfterReload = await js('document.querySelector(".hud-messages").innerText');
  assert.equal(hudTextAfterReload.split('7. Projeto pessoal do ano?').length - 1, 1, 'Sete perguntas devem permanecer salvas após reabrir o HUD');
  assert.ok(sevenText.includes('7. Projeto pessoal do ano?'));
  await title('Fechar (Esc)');
  assert(!getHud() && orb.isVisible());
  assert.deepEqual(await js('hudTest.errors'), []);
  console.log('HUD OK');
}
run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
