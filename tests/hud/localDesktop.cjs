/* Windows smoke test. Compile electron/ and localIntent.ts to the two output
 * directories supplied on the command line. No network, audio or real sending. */
const {app, BrowserWindow, session} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve(process.argv[2]);
const {directDesktop} = require(path.resolve(process.argv[3]));
const apps = require(path.join(out,'windowsApps.js'));
const {registerLocalDesktop} = require(path.join(out,'localDesktop.js'));
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const root = fs.mkdtempSync(path.join(out,'fixture-'));
const profile = path.join(root,'profile');
fs.mkdirSync(profile);
app.setPath('userData',profile);
const project = path.join(root,'Projeto');
const testName = 'Teste Jarvis ' + Date.now();
const folder = path.join(project,testName);
fs.mkdirSync(folder,{recursive:true});
app.getAppPath = () => project;
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,cb) => cb({cancel:true}));
  const main = new BrowserWindow({show:false, width:460,height:56,webPreferences:{preload:path.join(out,'preload.js')}});
  registerLocalDesktop(() => main);
  await main.loadURL('data:text/html,<title>Teste Jarvis</title>');
  const run = text => {
    const request = directDesktop(text);
    assert(request, text);
    return main.webContents.executeJavaScript('window.electronAPI.localAction('+JSON.stringify(request)+')');
  };
  const panel = () => main.getChildWindows()[0];
  const check = code => panel().webContents.executeJavaScript(code);
  const found = await run('Encontre a pasta '+testName+' no projeto');
  assert(found.ok,found.message);
  assert(!JSON.stringify(found).includes(testName));
  assert.equal(await check('document.querySelector("#rows").textContent'),testName+folder);
  if (process.argv.includes('--explorer')) {
    const opened = await run('Abra essa pasta');
    assert(opened.ok,opened.message);
  }
  const made = await run('Cria Rascunhos dentro dela');
  assert(made.ok,made.message);
  assert(fs.statSync(path.join(folder,'Rascunhos')).isDirectory());
  assert.equal((await run('Crie a pasta Rascunhos em '+folder)).ok,false);
  console.log('OK · busca, painel, criação exclusiva e destino visível');
  if (process.argv.includes('--antigravity')) {
    const real = await run('Abre o Antigravity e cria um prompt pra revisar a interface');
    console.log('Windows ·',real.message);
    assert(real.ok);
    assert(await check('document.querySelector("#send").disabled'));
    const original = await check('document.querySelector("#draft").value');
    assert.match(original,/contraste/);
    await run('Calma, muda isso');
    assert.equal(await check('document.querySelector("#draft").value'), original);
    await run('Cancelar');
    assert(!panel());
    console.log('OK · Antigravity real, rascunho, revisão e cancelamento, sem envio');
  }
  // Mock the native application only. No send operation is registered.
  let writes = 0;
  apps.openInstalled = async () => ({ok:true,target:'mock'});
  apps.populateComposer = async () => { writes++; return {inserted:true,button:{x:800,y:440,width:40,height:40}}; };
  const prepare = () => run('Abre o Antigravity e cria um prompt pra revisar a interface');
  assert((await prepare()).ok);
  const draft = await check('document.querySelector("#draft").value');
  assert.match(draft,/contraste/);
  assert(await check('document.querySelector("#send").disabled'));
  await check('document.querySelector("#send").click(); document.querySelector("#send").click()');
  assert.equal((await run('Pode enviar')).ok,false);
  await run('Calma, muda isso');
  assert.equal(await check('document.querySelector("#draft").readOnly'),false);
  assert.equal(await check('document.querySelector("#draft").value'),draft);
  await check('document.querySelector("#draft").value="Versão revisada"');
  main.show();
  main.focus();
  await delay(180);
  assert.equal((await run('Envie')).ok,false);
  assert.equal(writes,1);
  if (process.argv.includes('--preview')) fs.writeFileSync(path.join(out,'panel.png'),(await panel().webContents.capturePage()).toPNG());
  await run('Cancelar');
  assert(!panel());
  apps.populateComposer = async () => ({inserted:false});
  await prepare();
  await check('document.querySelector("#review").click();document.querySelector("#cancel").click()');
  await delay(150);
  assert(!panel());
  console.log('OK · revisão, edição, duplo clique, troca de janela, cancelamento e envio somente nativo');
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
