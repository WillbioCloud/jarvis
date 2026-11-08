import assert from 'assert';
import { toolRegistry, ToolOutcome } from '../../src/services/toolRegistry';
import { workingMemory } from '../../src/services/workingMemory';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { chatHistoryService } from '../../src/services/chatHistoryService';

async function runToolRegistryUnitTests() {
  console.log('=== TESTES UNITÁRIOS: ToolRegistry e Matriz de Risco (Etapa 5 - T3) ===\n');

  // ----------------------------------------------------
  // 1. Registro e Consulta de Ferramentas
  // ----------------------------------------------------
  console.log('--- 1. Registro e Consulta de Ferramentas ---');
  const allTools = toolRegistry.getAll();
  assert.ok(allTools.length >= 35, `Deve haver pelo menos 35 ferramentas cadastradas (atual: ${allTools.length})`);
  console.log(`  ✅ [PASS] ${allTools.length} ferramentas cadastradas no ToolRegistry`);

  const requiredToolNames = [
    'get_system_time', 'list_notes', 'search_notes', 'show_notes', 'save_note',
    'update_note', 'delete_note', 'list_reminders', 'set_reminder', 'show_reminders',
    'update_reminder', 'delete_reminder', 'search_web', 'search_images', 'fetch_url',
    'search_memory', 'save_memory', 'extend_memory', 'purge_memory', 'clear_scratchpad',
    'recall_last_content', 'open_browser', 'launch_app', 'open_folder', 'list_directory',
    'read_file', 'write_file', 'capture_screen', 'get_active_window', 'read_logs',
    'runtime_status', 'diagnose_last_failure', 'spotify_play', 'spotify_auth'
  ];

  for (const name of requiredToolNames) {
    assert.strictEqual(toolRegistry.has(name), true, `Ferramenta '${name}' deve estar cadastrada`);
  }
  console.log('  ✅ [PASS] Todas as 34 ferramentas essenciais e novas cadastradas');

  // ----------------------------------------------------
  // 2. Validação por JSON Schema
  // ----------------------------------------------------
  console.log('\n--- 2. Validação de Argumentos por JSON Schema ---');
  // missing required param
  const missingValOutcome = await toolRegistry.execute('save_memory', { key: 'teste' });
  assert.strictEqual(missingValOutcome.ok, false);
  assert.strictEqual(missingValOutcome.errorCode, 'MISSING_PARAM');
  console.log('  ✅ [PASS] Parâmetro obrigatório ausente bloqueado com MISSING_PARAM');

  // enum validation
  const invalidModeOutcome = await toolRegistry.execute('set_mode', { mode: 'vr_headset' });
  assert.strictEqual(invalidModeOutcome.ok, false);
  assert.strictEqual(invalidModeOutcome.errorCode, 'INVALID_PARAM');
  console.log('  ✅ [PASS] Valor fora de enum rejeitado com INVALID_PARAM');

  // unknown tool
  const unknownOutcome = await toolRegistry.execute('non_existent_tool', {});
  assert.strictEqual(unknownOutcome.ok, false);
  assert.strictEqual(unknownOutcome.errorCode, 'UNKNOWN_TOOL');
  console.log('  ✅ [PASS] Ferramenta desconhecida rejeitada com UNKNOWN_TOOL');

  // ----------------------------------------------------
  // 3. Matriz de Risco e Confirmação por Voz
  // ----------------------------------------------------
  console.log('\n--- 3. Matriz de Risco e Confirmação por Voz ---');
  const writeFileDef = toolRegistry.get('write_file');
  assert.strictEqual(writeFileDef?.risk, 'write_destructive');
  assert.strictEqual(writeFileDef?.requiresConfirmation, 'voice');

  const purgeMemDef = toolRegistry.get('purge_memory');
  assert.strictEqual(purgeMemDef?.risk, 'write_destructive');
  assert.strictEqual(purgeMemDef?.requiresConfirmation, 'voice');

  const deleteNoteDef = toolRegistry.get('delete_note');
  assert.strictEqual(deleteNoteDef?.risk, 'write_destructive');
  assert.strictEqual(deleteNoteDef?.requiresConfirmation, 'voice');

  console.log('  ✅ [PASS] Matriz de risco atribuída corretamente às ferramentas destrutivas');

  // Invocação de write_file sem confirmação prévia gera estado pendingConfirmation
  toolRegistry.clearPendingConfirmation();
  const unconfirmedWrite = await toolRegistry.execute('write_file', {
    filePath: 'C:\\Users\\teste\\Desktop\\segredo.txt',
    content: 'dados confidenciais',
  });
  assert.strictEqual(unconfirmedWrite.ok, false);
  assert.strictEqual(unconfirmedWrite.errorCode, 'CONFIRMATION_REQUIRED');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  const pending = toolRegistry.getPendingConfirmation();
  assert.strictEqual(pending?.toolName, 'write_file');
  assert.strictEqual(pending?.args.filePath, 'C:\\Users\\teste\\Desktop\\segredo.txt');
  console.log('  ✅ [PASS] write_file não confirmado armazena pendingConfirmation e exige autorização');

  // Confirmação vocal afirmativa ("sim", "pode", "confirmo")
  assert.strictEqual(toolRegistry.isConfirmationAffirmative('sim, pode gravar'), true);
  assert.strictEqual(toolRegistry.isConfirmationAffirmative('confirmo'), true);
  assert.strictEqual(toolRegistry.isConfirmationAffirmative('faça isso'), true);
  assert.strictEqual(toolRegistry.isConfirmationAffirmative('autorizo'), true);
  assert.strictEqual(toolRegistry.isConfirmationAffirmative('qual a previsão do tempo?'), false);
  console.log('  ✅ [PASS] isConfirmationAffirmative detecta afirmações e ignora outras frases');

  // Cancelamento vocal ("não", "cancela", "esquece")
  assert.strictEqual(toolRegistry.isConfirmationNegative('não, cancela isso'), true);
  assert.strictEqual(toolRegistry.isConfirmationNegative('esquece'), true);
  assert.strictEqual(toolRegistry.isConfirmationNegative('aborta a operação'), true);
  assert.strictEqual(toolRegistry.isConfirmationNegative('sim'), false);
  console.log('  ✅ [PASS] isConfirmationNegative detecta recusas e cancelamentos');

  // Execução de confirmação com mock de electronAPI
  let writtenPath = '';
  let writtenData = '';
  const mockElectron: any = {
    writeFile: async (p: string, c: string) => {
      writtenPath = p;
      writtenData = c;
      return { success: true, message: 'Gravado com sucesso' };
    },
  };

  const confirmedResult = await toolRegistry.executePendingConfirmation({ electronAPI: mockElectron });
  assert.strictEqual(confirmedResult.ok, true);
  assert.strictEqual(writtenPath, 'C:\\Users\\teste\\Desktop\\segredo.txt');
  assert.strictEqual(writtenData, 'dados confidenciais');
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  console.log('  ✅ [PASS] executePendingConfirmation executou write_file após confirmação e limpou pendência');

  // ----------------------------------------------------
  // 4. purge_memory com Confirmação por Voz
  // ----------------------------------------------------
  console.log('\n--- 4. purge_memory com Confirmação por Voz ---');
  toolRegistry.clearPendingConfirmation();
  const unconfirmedPurge = await toolRegistry.execute('purge_memory', {});
  assert.strictEqual(unconfirmedPurge.ok, false);
  assert.strictEqual(unconfirmedPurge.errorCode, 'CONFIRMATION_REQUIRED');
  assert.ok(unconfirmedPurge.message.includes('exige confirmação explícita'));
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  console.log('  ✅ [PASS] purge_memory suspenso aguardando confirmação explícita');

  let purgeCalled = false;
  const mockChatHistory: any = {
    purgeOldHistory: () => {
      purgeCalled = true;
      return { deletedCount: 5, preservedCount: 1 };
    },
  };

  const confirmedPurge = await toolRegistry.executePendingConfirmation({ chatHistoryService: mockChatHistory });
  assert.strictEqual(confirmedPurge.ok, true);
  assert.strictEqual(purgeCalled, true);
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  console.log('  ✅ [PASS] purge_memory executado com sucesso após confirmação');

  // Cancelamento de ação pendente
  await toolRegistry.execute('purge_memory', {});
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), true);
  toolRegistry.clearPendingConfirmation();
  assert.strictEqual(toolRegistry.hasPendingConfirmation(), false);
  console.log('  ✅ [PASS] clearPendingConfirmation descarta ação pendente com sucesso');

  // ----------------------------------------------------
  // 5. Novas Ferramentas: search_notes, update_note, delete_note
  // ----------------------------------------------------
  console.log('\n--- 5. Novas Ferramentas de Notas (search, update, delete) ---');
  let mockNotes = [
    { id: 'n1', title: 'Receita de Bolo de Laranja', content: 'Use 3 laranjas frescas e 2 xícaras de farinha.', kind: 'recipe' },
    { id: 'n2', title: 'Lista de Compras', content: 'Comprar café, leite e pão.', kind: 'note' },
  ];

  const mockNotesApi: any = {
    notesList: async () => mockNotes,
    notesUpdate: async (id: string, patch: any) => {
      const idx = mockNotes.findIndex(n => n.id === id);
      if (idx > -1) {
        mockNotes[idx] = { ...mockNotes[idx], ...patch };
        return { success: true, data: mockNotes[idx] };
      }
      return { success: false, error: 'Not found' };
    },
    notesDelete: async (id: string) => {
      const idx = mockNotes.findIndex(n => n.id === id);
      if (idx > -1) {
        mockNotes.splice(idx, 1);
        return { success: true };
      }
      return { success: false, error: 'Not found' };
    },
  };

  // search_notes
  const searchNoteRes = await toolRegistry.execute('search_notes', { query: 'laranja' }, { electronAPI: mockNotesApi });
  assert.strictEqual(searchNoteRes.ok, true);
  assert.strictEqual(searchNoteRes.data.length, 1);
  assert.strictEqual(searchNoteRes.data[0].id, 'n1');
  console.log('  ✅ [PASS] search_notes localizou a receita de bolo de laranja');

  // update_note
  const updateNoteRes = await toolRegistry.execute('update_note', { id: 'n2', title: 'Lista de Supermercado' }, { electronAPI: mockNotesApi });
  assert.strictEqual(updateNoteRes.ok, true);
  assert.strictEqual(mockNotes.find(n => n.id === 'n2')?.title, 'Lista de Supermercado');
  console.log('  ✅ [PASS] update_note atualizou o título da nota');

  // delete_note (exige confirmação vocal)
  const delNoteUnconf = await toolRegistry.execute('delete_note', { id: 'n2' }, { electronAPI: mockNotesApi });
  assert.strictEqual(delNoteUnconf.ok, false);
  assert.strictEqual(delNoteUnconf.errorCode, 'CONFIRMATION_REQUIRED');
  const delNoteConf = await toolRegistry.executePendingConfirmation({ electronAPI: mockNotesApi });
  assert.strictEqual(delNoteConf.ok, true);
  assert.strictEqual(mockNotes.length, 1);
  assert.strictEqual(mockNotes.find(n => n.id === 'n2'), undefined);
  console.log('  ✅ [PASS] delete_note excluiu a nota n2 após confirmação vocal');

  // ----------------------------------------------------
  // 6. Novas Ferramentas: update_reminder e delete_reminder
  // ----------------------------------------------------
  console.log('\n--- 6. Novas Ferramentas de Agenda (update, delete) ---');
  let mockReminders = [
    { id: 'r1', title: 'Dentista', content: 'Consulta periódica', dueAt: Date.now() + 3600000, type: 'appointment', status: 'pending' },
    { id: 'r2', title: 'Beber água', content: 'Lembrete de hidratação', dueAt: Date.now() + 600000, type: 'reminder', status: 'pending' },
  ];

  const mockRemindersApi: any = {
    listReminders: async () => mockReminders,
    updateReminder: async (id: string, patch: any) => {
      const idx = mockReminders.findIndex(r => r.id === id);
      if (idx > -1) {
        mockReminders[idx] = { ...mockReminders[idx], ...patch };
        return { success: true, data: mockReminders[idx] };
      }
      return { success: false, error: 'Not found' };
    },
    deleteReminder: async (id: string) => {
      const idx = mockReminders.findIndex(r => r.id === id);
      if (idx > -1) {
        mockReminders.splice(idx, 1);
        return { success: true };
      }
      return { success: false, error: 'Not found' };
    },
  };

  const updateRemRes = await toolRegistry.execute('update_reminder', { id: 'r1', title: 'Dentista Dr. Marcos' }, { electronAPI: mockRemindersApi });
  assert.strictEqual(updateRemRes.ok, true);
  assert.strictEqual(mockReminders.find(r => r.id === 'r1')?.title, 'Dentista Dr. Marcos');
  console.log('  ✅ [PASS] update_reminder atualizou o compromisso');

  const delRemUnconf = await toolRegistry.execute('delete_reminder', { id: 'r2' }, { electronAPI: mockRemindersApi });
  assert.strictEqual(delRemUnconf.ok, false);
  assert.strictEqual(delRemUnconf.errorCode, 'CONFIRMATION_REQUIRED');
  const delRemConf = await toolRegistry.executePendingConfirmation({ electronAPI: mockRemindersApi });
  assert.strictEqual(delRemConf.ok, true);
  assert.strictEqual(mockReminders.length, 1);
  console.log('  ✅ [PASS] delete_reminder removeu o lembrete após confirmação');

  // ----------------------------------------------------
  // 7. recall_last_content
  // ----------------------------------------------------
  console.log('\n--- 7. recall_last_content ---');
  workingMemory.setLastContent('Receita de Pão de Queijo Mineiro Autêntico', {
    title: 'Pão de Queijo',
    kind: 'recipe',
    type: 'generated_content',
  });
  const recallRes = await toolRegistry.execute('recall_last_content', {}, { workingMemory });
  assert.strictEqual(recallRes.ok, true);
  assert.ok(recallRes.message.includes('Pão de Queijo Mineiro'));
  console.log('  ✅ [PASS] recall_last_content recuperou o conteúdo da workingMemory com sucesso');

  // ----------------------------------------------------
  // 8. fetch_url e Proteção Anti-SSRF
  // ----------------------------------------------------
  console.log('\n--- 8. fetch_url e Proteção Anti-SSRF ---');
  const mockFetchApi: any = {
    fetchUrl: async (url: string) => {
      if (url.includes('127.0.0.1') || url.includes('localhost') || url.includes('192.168.')) {
        return { success: false, error: 'Acesso bloqueado por segurança: anti-SSRF' };
      }
      return { success: true, message: 'Conteúdo legítimo da página web externa.' };
    },
  };

  const ssrfRes = await toolRegistry.execute('fetch_url', { url: 'http://127.0.0.1:8080/admin' }, { electronAPI: mockFetchApi });
  assert.strictEqual(ssrfRes.ok, false);
  assert.ok(ssrfRes.message.includes('anti-SSRF'));
  console.log('  ✅ [PASS] fetch_url bloqueou endereço IP privado local (anti-SSRF)');

  const legitWebRes = await toolRegistry.execute('fetch_url', { url: 'https://exemplo.com/artigo' }, { electronAPI: mockFetchApi });
  assert.strictEqual(legitWebRes.ok, true);
  assert.ok(legitWebRes.message.includes('Conteúdo legítimo'));
  console.log('  ✅ [PASS] fetch_url retornou texto de página web pública');

  // ----------------------------------------------------
  // 9. Geração Dinâmica de Capacidades para o Prompt
  // ----------------------------------------------------
  console.log('\n--- 9. Geração Dinâmica de Capacidades para o Prompt ---');
  const promptCapabilities = toolRegistry.generateCapabilitiesPrompt();
  assert.ok(promptCapabilities.includes('### CAPACIDADES E FERRAMENTAS DO SISTEMA'));
  assert.ok(promptCapabilities.includes('save_note'));
  assert.ok(promptCapabilities.includes('search_web'));
  assert.ok(promptCapabilities.includes('write_file'));
  assert.ok(promptCapabilities.includes('purge_memory'));
  assert.ok(promptCapabilities.includes('Exige confirmação prévia'));
  console.log('  ✅ [PASS] generateCapabilitiesPrompt gera documentação dinâmica de todas as ferramentas');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES UNITÁRIOS DO TOOLREGISTRY PASSARAM COM SUCESSO!');
  console.log('============================================================\n');
}

runToolRegistryUnitTests().catch((err) => {
  console.error('\n❌ ERRO NOS TESTES UNITÁRIOS DO TOOLREGISTRY:', err);
  process.exit(1);
});
