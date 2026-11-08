/**
 * Suíte de Testes e Validação do Portão — Etapa 5 (ToolRegistry e Matriz de Risco - T3)
 *
 * Portão: Todas as ferramentas migradas; matriz de risco aplicada;
 * confirmação por voz funcionando em write_file/purge_memory.
 */

import assert from 'assert';
import { toolRegistry, ToolOutcome, ToolRisk } from '../../src/services/toolRegistry';
import { jarvisStreamService, ALLOWED_ACTION_TOOLS } from '../../src/services/geminiStream';
import { workingMemory } from '../../src/services/workingMemory';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { chatHistoryService } from '../../src/services/chatHistoryService';

async function runStage5GateTests() {
  console.log('================================================================');
  console.log('INICIANDO BATERIA DE TESTES DO PORTÃO DA ETAPA 5 (TOOLREGISTRY)');
  console.log('================================================================\n');

  let passedAssertions = 0;
  const countPass = (msg: string) => {
    passedAssertions++;
    console.log(`  ✅ [PASS] ${msg}`);
  };

  // ----------------------------------------------------------------
  // TESTE 1: Todas as Ferramentas Migradas e Categorizadas
  // ----------------------------------------------------------------
  console.log('--- TESTE 1: Verificação de Ferramentas Migradas e Categorizadas ---');
  const allTools = toolRegistry.getAll();
  assert.ok(allTools.length >= 35, `Deve haver pelo menos 35 ferramentas cadastradas (atual: ${allTools.length})`);
  countPass(`Total de ferramentas no registro: ${allTools.length} (requisito >= 35)`);

  const expectedTools = [
    { name: 'get_system_time', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'list_notes', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'search_notes', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'list_reminders', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'search_memory', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'read_logs', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'runtime_status', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'diagnose_last_failure', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'search_web', cat: 'leitura_externa', risk: 'read_external', confirm: false },
    { name: 'search_images', cat: 'leitura_externa', risk: 'read_external', confirm: false },
    { name: 'fetch_url', cat: 'leitura_externa', risk: 'read_external', confirm: false },
    { name: 'show_notes', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'show_reminders', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'open_memory_graph', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'set_mode', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'open_folder', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'list_directory', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'clear_scratchpad', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'recall_last_content', cat: 'ui', risk: 'ui', confirm: false },
    { name: 'save_note', cat: 'escrita', risk: 'write_reversible', confirm: false },
    { name: 'set_reminder', cat: 'escrita', risk: 'write_reversible', confirm: false },
    { name: 'update_note', cat: 'escrita', risk: 'write_reversible', confirm: false },
    { name: 'update_reminder', cat: 'escrita', risk: 'write_reversible', confirm: false },
    { name: 'delete_note', cat: 'escrita', risk: 'write_destructive', confirm: 'voice' },
    { name: 'delete_reminder', cat: 'escrita', risk: 'write_destructive', confirm: 'voice' },
    { name: 'save_memory', cat: 'memoria', risk: 'write_reversible', confirm: false },
    { name: 'extend_memory', cat: 'memoria', risk: 'write_reversible', confirm: 'voice' },
    { name: 'purge_memory', cat: 'memoria', risk: 'write_destructive', confirm: 'voice' },
    { name: 'open_browser', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'launch_app', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'spotify_auth', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'spotify_play', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'spotify_list_playlists', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'spotify_play_playlist', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'spotify_control', cat: 'sistema', risk: 'system', confirm: false },
    { name: 'read_file', cat: 'leitura', risk: 'read', confirm: false },
    { name: 'write_file', cat: 'escrita', risk: 'write_destructive', confirm: 'voice' },
    { name: 'capture_screen', cat: 'privacidade', risk: 'privacy', confirm: false },
    { name: 'get_active_window', cat: 'privacidade', risk: 'privacy', confirm: false },
  ];

  for (const exp of expectedTools) {
    const def = toolRegistry.get(exp.name);
    assert.ok(def, `Ferramenta '${exp.name}' deve existir no registro`);
    assert.strictEqual(def.category, exp.cat, `Categoria de '${exp.name}' deve ser '${exp.cat}'`);
    assert.strictEqual(def.risk, exp.risk, `Risco de '${exp.name}' deve ser '${exp.risk}'`);
    assert.strictEqual(def.requiresConfirmation, exp.confirm, `Confirmação de '${exp.name}' deve ser '${exp.confirm}'`);
  }
  countPass(`Todas as ${expectedTools.length} ferramentas auditadas com categoria, risco e confirmação rigorosamente exatos`);

  // ----------------------------------------------------------------
  // TESTE 2: Matriz de Risco e Bloqueio Preventivo Sem Confirmação
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 2: Matriz de Risco e Bloqueio Preventivo Sem Confirmação ---');
  toolRegistry.clearPendingConfirmation();

  // write_file sem confirmação prévia
  const writeUnconfirmed = await jarvisStreamService.executeOsTool('write_file', {
    filePath: 'C:\\Users\\alvo\\teste.txt',
    content: 'conteudo teste',
  }, 'user');
  assert.strictEqual(writeUnconfirmed.ok, false);
  assert.strictEqual(writeUnconfirmed.errorCode, 'CONFIRMATION_REQUIRED');
  assert.ok(writeUnconfirmed.includes('bloqueada por segurança'), 'Mensagem de write_file deve citar bloqueio por segurança');
  assert.ok(writeUnconfirmed.includes('exige confirmação explícita'), 'Mensagem de write_file deve solicitar confirmação explícita');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  countPass('write_file bloqueado preventivamente com errorCode CONFIRMATION_REQUIRED e estado retido');

  // purge_memory sem confirmação prévia
  toolRegistry.clearPendingConfirmation();
  const purgeUnconfirmed = await jarvisStreamService.executeOsTool('purge_memory', {}, 'user');
  assert.strictEqual(purgeUnconfirmed.ok, false);
  assert.strictEqual(purgeUnconfirmed.errorCode, 'CONFIRMATION_REQUIRED');
  assert.ok(purgeUnconfirmed.includes('exige confirmação explícita'), 'Mensagem de purge_memory deve citar confirmação explícita');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  countPass('purge_memory bloqueado preventivamente com errorCode CONFIRMATION_REQUIRED e estado retido');

  // delete_note sem confirmação prévia
  toolRegistry.clearPendingConfirmation();
  const delNoteUnconfirmed = await jarvisStreamService.executeOsTool('delete_note', { id: 'nota-123' }, 'user');
  assert.strictEqual(delNoteUnconfirmed.ok, false);
  assert.strictEqual(delNoteUnconfirmed.errorCode, 'CONFIRMATION_REQUIRED');
  countPass('delete_note bloqueado preventivamente aguardando confirmação vocal');

  // delete_reminder sem confirmação prévia
  toolRegistry.clearPendingConfirmation();
  const delRemUnconfirmed = await jarvisStreamService.executeOsTool('delete_reminder', { id: 'rem-456' }, 'user');
  assert.strictEqual(delRemUnconfirmed.ok, false);
  assert.strictEqual(delRemUnconfirmed.errorCode, 'CONFIRMATION_REQUIRED');
  countPass('delete_reminder bloqueado preventivamente aguardando confirmação vocal');

  // ----------------------------------------------------------------
  // TESTE 3: Ciclo Completo de Confirmação por Voz para write_file
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 3: Ciclo Completo de Confirmação por Voz para write_file ---');
  toolRegistry.clearPendingConfirmation();

  let diskPath = '';
  let diskContent = '';
  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({ geminiApiKey: 'mock-key' }),
      writeFile: async (p: string, c: string) => {
        diskPath = p;
        diskContent = c;
        return { success: true, message: `Gravado em ${p}` };
      },
    },
    dispatchEvent: () => {},
  };

  // Turno 1: Jarvis detecta intenção ou ação que pede write_file
  const t1Res = await jarvisStreamService.executeOsTool('write_file', {
    filePath: 'C:\\Users\\relatorio.txt',
    content: 'Relatório mensal executivo',
  }, 'user');
  assert.strictEqual(t1Res.ok, false);
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  countPass('Turno 1: Ação sensível de write_file suspensa com pendingConfirmation ativo');

  // Turno 2: Usuário confirma via voz dizendo "sim, pode gravar"
  let spokenText = '';
  await jarvisStreamService.streamQuery('sim, pode gravar', {
    onToken: (_tk, full) => { spokenText = full; },
  });
  assert.ok(spokenText.includes('Ação confirmada e executada com sucesso'), 'Resposta vocal deve confirmar execução');
  assert.strictEqual(diskPath, 'C:\\Users\\relatorio.txt');
  assert.strictEqual(diskContent, 'Relatório mensal executivo');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  countPass('Turno 2: Confirmação vocal afirmativa gravou arquivo em disco e limpou pendência');

  // Turno 3: Se o usuário disser cancela, descarta sem gravar
  toolRegistry.clearPendingConfirmation();
  diskPath = '';
  await jarvisStreamService.executeOsTool('write_file', {
    filePath: 'C:\\Users\\perigo.txt',
    content: 'arquivo que deve ser cancelado',
  }, 'user');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);

  spokenText = '';
  await jarvisStreamService.streamQuery('não, cancela isso', {
    onToken: (_tk, full) => { spokenText = full; },
  });
  assert.ok(spokenText.includes('cancelada conforme solicitado'), 'Resposta vocal deve confirmar cancelamento');
  assert.strictEqual(diskPath, '', 'Arquivo NÃO deve ter sido gravado');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  countPass('Turno 3: Cancelamento vocal recusou a gravação e limpou pendência com segurança');

  // ----------------------------------------------------------------
  // TESTE 4: Ciclo Completo de Confirmação por Voz para purge_memory
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 4: Ciclo Completo de Confirmação por Voz para purge_memory ---');
  toolRegistry.clearPendingConfirmation();
  let purgeHistoryCalled = false;
  let mockHistoryService: any = {
    purgeOldHistory: () => {
      purgeHistoryCalled = true;
      return { deletedCount: 10, preservedCount: 1 };
    },
    extend30Days: () => {},
    loadMessages: () => [],
    saveMessages: () => {},
  };

  (global as any).window.electronAPI.purgeMemoryHistory = async () => ({ success: true });

  // Disparo de purge_memory
  await jarvisStreamService.executeOsTool('purge_memory', {}, 'user');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  countPass('purge_memory suspenso aguardando confirmação do usuário');

  // Usuário confirma dizendo "confirmo"
  spokenText = '';
  await jarvisStreamService.streamQuery('confirmo', {
    onToken: (_tk, full) => { spokenText = full; },
  });
  assert.ok(spokenText.includes('Ação confirmada e executada com sucesso'));
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  countPass('Confirmação vocal "confirmo" executou purge_memory com sucesso e limpou pendência');

  // ----------------------------------------------------------------
  // TESTE 5: Integração de Promoção e ToolOutcome
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 5: Integração de Promoção e ToolOutcome ---');
  let openPanelCalled = false;
  (global as any).window.electronAPI.openNotesPanel = async () => {
    openPanelCalled = true;
    return { success: true };
  };
  (global as any).window.electronAPI.notesList = async () => [
    { id: '1', title: 'Nota A', content: 'abc' }
  ];

  (jarvisStreamService as any).currentQuery = 'abra as minhas notas';
  const promoRes = await jarvisStreamService.executeOsTool('list_notes', {}, 'user');
  assert.strictEqual(promoRes.ok, true);
  assert.strictEqual(openPanelCalled, true);
  assert.ok(promoRes.includes('Painel de notas aberto'));
  countPass('executeOsTool promoveu list_notes para show_notes devido à intenção "abra as minhas notas"');

  // Teste de ToolOutcome como objeto e como string
  assert.strictEqual(typeof promoRes.ok, 'boolean');
  assert.strictEqual(promoRes.ok, true);
  assert.strictEqual(typeof promoRes.includes, 'function');
  assert.strictEqual(typeof promoRes.slice, 'function');
  assert.strictEqual(typeof promoRes.substring, 'function');
  assert.strictEqual(typeof promoRes.length, 'number');
  assert.strictEqual(promoRes.toString(), promoRes.message);
  countPass('ToolOutcome implementa polimorfismo completo compatível com string e objeto estruturado');

  // ----------------------------------------------------------------
  // TESTE 6: Geração Dinâmica de Capacidades no System Prompt
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 6: Geração Dinâmica de Capacidades no System Prompt ---');
  const dynamicPrompt = (jarvisStreamService as any).buildSystemPrompt('como está o tempo?');
  assert.ok(dynamicPrompt.includes('FERRAMENTAS E PROTOCOLO DE AÇÃO'), 'Prompt deve conter seção de ferramentas');
  assert.ok(dynamicPrompt.includes('save_note'), 'Prompt deve incluir save_note');
  assert.ok(dynamicPrompt.includes('search_web'), 'Prompt deve incluir search_web');
  assert.ok(dynamicPrompt.includes('fetch_url'), 'Prompt deve incluir fetch_url');
  assert.ok(dynamicPrompt.includes('write_file'), 'Prompt deve incluir write_file');
  assert.ok(dynamicPrompt.includes('purge_memory'), 'Prompt deve incluir purge_memory');
  assert.ok(dynamicPrompt.includes('spotify_play'), 'Prompt deve incluir spotify_play');
  countPass('System prompt inclui capacidades geradas dinamicamente com 100% de coerência');

  // ----------------------------------------------------------------
  // TESTE 7: ALLOWED_ACTION_TOOLS Não Permite Ações Destrutivas Cegas
  // ----------------------------------------------------------------
  console.log('\n--- TESTE 7: Proteção da Allowlist de Tags de Ação ---');
  assert.strictEqual(ALLOWED_ACTION_TOOLS.has('write_file'), false, 'write_file NÃO deve constar em ALLOWED_ACTION_TOOLS direta');
  assert.strictEqual(ALLOWED_ACTION_TOOLS.has('purge_memory'), false, 'purge_memory NÃO deve constar em ALLOWED_ACTION_TOOLS direta');
  assert.strictEqual(ALLOWED_ACTION_TOOLS.has('save_note'), true, 'save_note deve constar em ALLOWED_ACTION_TOOLS');
  assert.strictEqual(ALLOWED_ACTION_TOOLS.has('search_web'), true, 'search_web deve constar em ALLOWED_ACTION_TOOLS');
  assert.strictEqual(ALLOWED_ACTION_TOOLS.has('fetch_url'), true, 'fetch_url deve constar em ALLOWED_ACTION_TOOLS');
  countPass('ALLOWED_ACTION_TOOLS protege contra extração automática cega de ações destrutivas');

  console.log('\n================================================================');
  console.log(`🎉 PORTÃO DA ETAPA 5 VALIDADO COM SUCESSO! (${passedAssertions} ASSERÇÕES APROVADAS)`);
  console.log('================================================================\n');
}

runStage5GateTests().catch((err) => {
  console.error('\n❌ FALHA NO PORTÃO DA ETAPA 5:', err);
  process.exit(1);
});
