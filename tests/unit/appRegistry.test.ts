import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadAppRegistry,
  saveAppRegistry,
  findAppByAlias,
  setUserDataPathForTesting,
  setDialogConfirmImplForTesting,
  resolveExecutableTarget,
  launchRegisteredApp,
  DEFAULT_REGISTERED_APPS,
  AppEntry,
} from '../../electron/appRegistry';
import { jarvisStreamService } from '../../src/services/geminiStream';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: App Launcher Registry (Etapa 4.4 - D7) ===\n');

  const testTempDir = path.join(os.tmpdir(), `jarvis_apps_test_${Date.now()}`);
  fs.mkdirSync(testTempDir, { recursive: true });
  setUserDataPathForTesting(testTempDir);

  try {
    // 1. Inicialização segura com apps padrão
    console.log('--- 1. Inicialização do Registro com Padrões Seguros ---');
    const apps = loadAppRegistry();
    assert(Array.isArray(apps), 'Registro deve retornar um array');
    assert(apps.length >= 10, 'Deve conter pelo menos 10 aplicativos padrão');

    const chromeEntry = findAppByAlias('chrome', apps);
    assert(chromeEntry !== null, 'Chrome deve existir no registro padrão');
    assert.strictEqual(chromeEntry?.kind, 'exe');
    assert.strictEqual(chromeEntry?.enabled, true);

    const lolEntry = findAppByAlias('league of legends', apps);
    assert(lolEntry !== null, 'League of Legends deve existir no registro pré-cadastrado');
    assert.strictEqual(lolEntry?.enabled, false, 'League of Legends deve estar DESABILITADO por padrão');
    assert(lolEntry?.args && lolEntry.args.length > 0, 'League of Legends deve ter argumentos configurados');

    const appsFilePath = path.join(testTempDir, 'apps.json');
    assert(fs.existsSync(appsFilePath), 'apps.json deve ser persistido em disco');

    // 2. Busca por Alias (case-insensitive e variações)
    console.log('\n--- 2. Busca por Aliases ---');
    assert.strictEqual(findAppByAlias('GOOGLE CHROME', apps)?.target, 'chrome');
    assert.strictEqual(findAppByAlias('msedge', apps)?.displayName, 'Microsoft Edge');
    assert.strictEqual(findAppByAlias('calculadora', apps)?.target, 'calc');
    assert.strictEqual(findAppByAlias('vscode', apps)?.target, 'code');
    assert.strictEqual(findAppByAlias('explorador de arquivos', apps)?.target, 'explorer');
    assert.strictEqual(findAppByAlias('gerenciador de tarefas', apps)?.target, 'taskmgr');
    assert.strictEqual(findAppByAlias('lol', apps)?.displayName, 'League of Legends');
    assert.strictEqual(findAppByAlias('app_inexistente_123', apps), null);

    // 3. Rejeição de Injeção de Comandos
    console.log('\n--- 3. Validação Anti-Injeção Estrita ---');
    const dangerousInputs = [
      'calc & notepad',
      'calc; rm -rf /',
      'chrome | dir',
      'calc > out.txt',
      'calc`touch pwn`',
      'calc$(whoami)',
      'calc\r\nnotepad',
      'calc" or "1"="1',
    ];

    for (const dangerous of dangerousInputs) {
      const res = await launchRegisteredApp(dangerous, 'user');
      assert.strictEqual(res.success, false, `Deve rejeitar: ${dangerous}`);
      assert(res.error?.includes('caracteres perigosos'), `Mensagem de injeção para: ${dangerous}`);
    }

    // 4. Execução Estrita sem Shell (shell: false)
    console.log('\n--- 4. Execução Estrita com shell: false ---');
    let lastSpawnOptions: any = null;
    let mockExitCode: number | null = 0;

    const mockSpawn = (command: string, args: string[], options: any) => {
      lastSpawnOptions = { command, args, options };
      return {
        pid: 9999,
        unref: () => {},
        on: (ev: string, cb: any) => {
          if (ev === 'exit') setTimeout(() => cb(mockExitCode), 10);
        },
      };
    };

    const calcRes = await launchRegisteredApp('calc', 'user', mockSpawn as any);
    assert.strictEqual(calcRes.success, true);
    assert.strictEqual(lastSpawnOptions.options.shell, false, 'CRÍTICO: options.shell DEVE ser false');
    assert.strictEqual(lastSpawnOptions.command, 'calc.exe', 'Target de calc resolvido para calc.exe');

    // 5. Suporte a Exit Code 1 para Explorer e Rejeição para outros apps
    console.log('\n--- 5. Tratamento de Exit Codes (Explorer vs Outros) ---');
    mockExitCode = 1;
    const explorerRes = await launchRegisteredApp('explorer', 'user', mockSpawn as any);
    assert.strictEqual(explorerRes.success, true, 'Explorer aceita exit code 1');

    mockExitCode = 1;
    const notepadRes = await launchRegisteredApp('notepad', 'user', mockSpawn as any);
    assert.strictEqual(notepadRes.success, false, 'Notepad rejeita exit code 1');
    assert(notepadRes.error?.includes('código de erro 1'));

    // 6. Confirmação Nativa no Processo Principal para App Desabilitado (League of Legends)
    console.log('\n--- 6. Confirmação Nativa para App Desabilitado ---');
    mockExitCode = 0;
    // Caso 6a: Usuário recusa
    setDialogConfirmImplForTesting(() => false);
    const lolCancelRes = await launchRegisteredApp('league of legends', 'user', mockSpawn as any);
    assert.strictEqual(lolCancelRes.success, false);
    assert(lolCancelRes.error?.includes('cancelada pelo senhor'), 'Deve informar cancelamento');

    // Caso 6b: Usuário aceita
    setDialogConfirmImplForTesting(() => true);
    const lolAcceptRes = await launchRegisteredApp('league of legends', 'user', mockSpawn as any);
    assert.strictEqual(lolAcceptRes.success, true);
    assert(lastSpawnOptions.args.includes('--launch-product=league_of_legends'));

    // Verifica se persistiu como habilitado em disco
    const updatedApps = loadAppRegistry();
    const updatedLol = findAppByAlias('league of legends', updatedApps);
    assert.strictEqual(updatedLol?.enabled, true, 'App deve agora estar habilitado e salvo em apps.json');

    // 7. Confirmação Nativa para App Novo (não cadastrado)
    console.log('\n--- 7. Confirmação Nativa para Novo Aplicativo ---');
    // Caso 7a: Novo app recusado
    setDialogConfirmImplForTesting(() => false);
    const unknownCancelRes = await launchRegisteredApp('blender', 'user', mockSpawn as any);
    assert.strictEqual(unknownCancelRes.success, false);
    assert(unknownCancelRes.error?.includes('não permitido ou não reconhecido'), 'Deve barrar novo app não autorizado');

    // Caso 7b: Novo app autorizado
    setDialogConfirmImplForTesting(() => true);
    const unknownAcceptRes = await launchRegisteredApp('blender', 'user', mockSpawn as any);
    assert.strictEqual(unknownAcceptRes.success, true);
    assert.strictEqual(lastSpawnOptions.command, 'blender');

    const reloadedApps = loadAppRegistry();
    assert(findAppByAlias('blender', reloadedApps) !== null, 'Novo app deve ter sido cadastrado em apps.json');

    // 8. Intenções Locais de Abertura de Apps em geminiStream (detectLocalToolIntent)
    console.log('\n--- 8. Roteamento de Intenção Local "abra/abrir/inicie X" ---');
    const testCases: [string, string, string][] = [
      ['abra o chrome', 'launch_app', 'chrome'],
      ['abrir calculadora', 'launch_app', 'calc'],
      ['inicie league of legends', 'launch_app', 'league of legends'],
      ['abra o spotify', 'launch_app', 'spotify'],
      ['inicie o vscode', 'launch_app', 'code'],
      ['abra o gerenciador de tarefas', 'launch_app', 'gerenciador de tarefas'],
      ['abrir paint', 'launch_app', 'paint'],
      ['inicie o edge', 'launch_app', 'edge'],
      ['abra mspaint', 'launch_app', 'mspaint'],
    ];

    for (const [query, expectedTool, expectedApp] of testCases) {
      const intent = await jarvisStreamService.detectLocalToolIntent(query);
      assert(intent !== null, `Consulta "${query}" deve detectar intenção`);
      assert.strictEqual(intent.toolName, expectedTool, `Tool para "${query}"`);
      assert.strictEqual(intent.args.appName, expectedApp, `appName para "${query}"`);
    }

    // Garante que rotas de notas não foram quebradas
    const notesIntent1 = await jarvisStreamService.detectLocalToolIntent('abra as minhas notas');
    assert.strictEqual(notesIntent1?.toolName, 'show_notes');

    const notesIntent2 = await jarvisStreamService.detectLocalToolIntent('abra o bloco de notas');
    assert.strictEqual(notesIntent2?.toolName, 'show_notes');

    console.log('\nTODOS OS 28 TESTES DE REGISTRO DE APLICATIVOS (D7) PASSARAM COM SUCESSO!');
  } finally {
    setUserDataPathForTesting(null);
    setDialogConfirmImplForTesting(null);
    try {
      fs.rmSync(testTempDir, { recursive: true, force: true });
    } catch {}
  }
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE APPS:', err);
  process.exit(1);
});
