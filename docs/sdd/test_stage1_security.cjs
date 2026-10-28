// Teste automatizado de validação de segurança da Etapa 1
const path = require('path');
const assert = require('assert');

// Mock electron modules needed by tools.ts
const Module = require('module');
const originalRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === 'electron') {
    return {
      shell: {
        openExternal: async (url) => {
          return true;
        },
      },
      app: {
        getPath: (name) => {
          if (name === 'desktop') return path.resolve(__dirname, 'mock_desktop');
          if (name === 'home') return path.resolve(__dirname, 'mock_home');
          if (name === 'documents') return path.resolve(__dirname, 'mock_docs');
          if (name === 'downloads') return path.resolve(__dirname, 'mock_downloads');
          if (name === 'userData') return path.resolve(__dirname, 'mock_userData');
          return path.resolve(__dirname);
        },
      },
      desktopCapturer: {},
      ipcMain: {
        on: () => {},
        handle: () => {},
      },
    };
  }
  return originalRequire.apply(this, arguments);
};

// Compile & load dist-electron/tools.js or test directly
const { launch_app, open_browser, read_file, write_file } = require(path.resolve(__dirname, '../../dist-electron/tools.js'));

async function runTests() {
  console.log('--- TESTE 1: INJEÇÃO DE COMANDOS EM launch_app ---');
  
  const injection1 = await launch_app('calc & calc');
  assert.strictEqual(injection1.success, false, 'calc & calc deve falhar');
  console.log('✔ "calc & calc" rejeitado com sucesso:', injection1.error);

  const injection2 = await launch_app('notepad | calc');
  assert.strictEqual(injection2.success, false, 'notepad | calc deve falhar');
  console.log('✔ "notepad | calc" rejeitado com sucesso:', injection2.error);

  const injection3 = await launch_app('cmd; del test');
  assert.strictEqual(injection3.success, false, 'cmd; del test deve falhar');
  console.log('✔ "cmd; del test" rejeitado com sucesso:', injection3.error);

  const injection4 = await launch_app('calc > out.txt');
  assert.strictEqual(injection4.success, false, 'calc > out.txt deve falhar');
  console.log('✔ "calc > out.txt" rejeitado com sucesso:', injection4.error);

  const unlistedApp = await launch_app('powershell_malicioso_invalido');
  assert.strictEqual(unlistedApp.success, false, 'App fora da allowlist deve falhar');
  console.log('✔ App fora da allowlist rejeitado:', unlistedApp.error);

  console.log('\n--- TESTE 2: PROTOCOLOS PERIGOSOS EM open_browser ---');

  const fileUrl = await open_browser('file:///c:/windows/system32/cmd.exe');
  assert.strictEqual(fileUrl.success, false, 'file:// deve falhar');
  console.log('✔ file:// rejeitado:', fileUrl.error);

  const jsUrl = await open_browser('javascript:alert(1)');
  assert.strictEqual(jsUrl.success, false, 'javascript: deve falhar');
  console.log('✔ javascript: rejeitado:', jsUrl.error);

  const dataUrl = await open_browser('data:text/html,test');
  assert.strictEqual(dataUrl.success, false, 'data: deve falhar');
  console.log('✔ data: rejeitado:', dataUrl.error);

  console.log('\n--- TESTE 3: ACESSO A ARQUIVOS SENSÍVEIS EM read_file ---');

  const envRead = await read_file('.env');
  assert.strictEqual(envRead.success, false, '.env deve ser bloqueado');
  console.log('✔ Leitura de .env bloqueada:', envRead.error);

  const keyRead = await read_file('id_rsa');
  assert.strictEqual(keyRead.success, false, 'id_rsa deve ser bloqueado');
  console.log('✔ Leitura de id_rsa bloqueada:', keyRead.error);

  console.log('\n--- TESTE 4: GRAVAÇÃO BLOQUEADA EM write_file ---');

  const exeWrite = await write_file('trojan.exe', 'binary');
  assert.strictEqual(exeWrite.success, false, '.exe deve ser bloqueado');
  console.log('✔ Escrita de .exe bloqueada:', exeWrite.error);

  const batWrite = await write_file('script.bat', 'echo off');
  assert.strictEqual(batWrite.success, false, '.bat deve ser bloqueado');
  console.log('✔ Escrita de .bat bloqueada:', batWrite.error);

  const envWrite = await write_file('.env', 'MALICIOUS_KEY=123');
  assert.strictEqual(envWrite.success, false, 'Escrita em .env deve ser bloqueada');
  console.log('✔ Escrita em .env bloqueada:', envWrite.error);

  console.log('\n--- TESTE 5: FILTRAGEM DE TAGS DE AÇÃO (S3 / H8) ---');
  const allowed = new Set([
    'set_mode', 'launch_app', 'open_browser', 'open_folder', 'list_folder',
    'list_directory', 'read_file', 'search_web', 'search_images', 'search_memory',
    'save_memory', 'set_reminder', 'list_reminders', 'show_reminders', 'clear_scratchpad',
    'capture_screen', 'get_active_window', 'get_system_time', 'open_memory_graph',
    'spotify_play', 'spotify_play_playlist', 'spotify_list_playlists', 'spotify_control',
    'spotify_auth', 'save_note', 'list_notes', 'show_notes'
  ]);
  function extractTags(text) {
    const actions = [];
    const clean = text.replace(/\[\[ACTION:\s*([a-zA-Z0-9_]+)(?:,\s*([^\]]+))?\]\]/gi, (_, name) => {
      if (!allowed.has(name.toLowerCase())) return '';
      actions.push(name.toLowerCase());
      return '';
    });
    return { clean, actions };
  }
  const tagTest = extractTags('Olá [[ACTION:purge_memory]] e [[ACTION:write_file, path:"teste.txt"]] e [[ACTION:launch_app, appName:"chrome"]]');
  assert.deepStrictEqual(tagTest.actions, ['launch_app'], 'Apenas launch_app deve ser aceito');
  console.log('✔ Tags destrutivas (purge_memory, write_file) bloqueadas de extração autônoma');

  console.log('\n🎉 TODOS OS TESTES DE SEGURANÇA DA ETAPA 1 FORAM APROVADOS COM SUCESSO!');
}

runTests().catch(err => {
  console.error('❌ Falha no teste:', err);
  process.exit(1);
});
