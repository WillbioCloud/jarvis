/**
 * Suíte de Testes e Validação do Portão — Etapa 8
 * (Inteligência de Agenda, Notas e Memória — SDD T6 com Blindagem Backend H1 a H5)
 */

import path from 'path';
import assert from 'assert';
import fs from 'fs';
import Module from 'module';

// -------------------------------------------------------------
// 1. MOCK DE ELECTRON PARA AMBIENTE NODE / TSX
// -------------------------------------------------------------
const originalRequire = (Module.prototype as any).require;
const projectRoot = path.resolve(__dirname, '../..');
const mockUserData = path.resolve(projectRoot, 'temp_mock_userData_stage8');
const mockDesktop = path.join(mockUserData, 'desktop');

for (const dir of [mockUserData, mockDesktop]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

let mockDialogChoice = 0; // 0 = Confirmar (OK), 1 = Cancelar

(Module.prototype as any).require = function (id: string) {
  if (id === 'electron') {
    return {
      shell: {
        openExternal: async (_url: string) => true,
      },
      app: {
        getAppPath: () => projectRoot,
        getPath: (name: string) => {
          if (name === 'userData') return mockUserData;
          if (name === 'desktop') return mockDesktop;
          return mockUserData;
        },
      },
      dialog: {
        showMessageBoxSync: () => mockDialogChoice,
      },
      BrowserWindow: class {
        isDestroyed() { return false; }
        webContents = { send: () => {} };
      },
      ipcMain: { on: () => {}, handle: () => {} },
    };
  }
  return originalRequire.apply(this, arguments);
};

if (typeof (globalThis as any).CustomEvent === 'undefined') {
  (globalThis as any).CustomEvent = class CustomEvent {
    type: string;
    detail: any;
    constructor(type: string, params: any = {}) {
      this.type = type;
      this.detail = params.detail;
    }
  };
}

// Mock de ElectronAPI no global window para ToolRegistry e GeminiStream
let scheduledRemindersList: any[] = [];
let savedNotesList: any[] = [];

if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {};
}

(globalThis as any).window = {
  dispatchEvent: () => {},
  electronAPI: {
    scheduleReminder: async (args: any) => {
      scheduledRemindersList.push(args);
      return { success: true };
    },
    notesCreate: async (args: any) => {
      const created = { id: `note-${Date.now()}`, ...args };
      savedNotesList.push(created);
      return { success: true, note: created };
    },
    notesList: async () => savedNotesList,
    openNotesPanel: async () => ({ ok: true }),
    openRemindersPanel: async () => ({ ok: true }),
  },
};

// Importa serviços após o mock do Electron
import { workingMemory } from '../../src/services/workingMemory';
import { toolRegistry } from '../../src/services/toolRegistry';
import { jarvisStreamService } from '../../src/services/geminiStream';
import {
  DESTRUCTIVE_TOOLS,
  authorizeDestructiveActionFromVoice,
  isActionAuthorized,
  consumeAuthorization,
  clearAuthorizations,
  setDialogConfirmForTesting,
  checkDestructiveToolPermission,
} from '../../electron/toolPolicy';
import {
  isPrivateIp,
  isPrivateHost,
  setDnsLookupForTesting,
  fetch_url,
} from '../../electron/tools';
import {
  setRemindersPathForTesting,
  loadReminders,
  saveReminders,
  scheduleReminder,
  registerRemindersIPC,
  Reminder,
} from '../../electron/reminders';

console.log('======================================================================');
console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 8 (AGENDA, NOTAS & BLINDAGEM)');
console.log('======================================================================\n');

async function runStage8Validation() {
  try {
    // =========================================================================
    // PARTE A: BLINDAGEM BACKEND (AUDITORIA 5.1 / H1, H3, H4)
    // =========================================================================

    // -------------------------------------------------------------------------
    // H1: Matriz de Risco e Enforcement no Processo Principal (toolPolicy.ts)
    // -------------------------------------------------------------------------
    console.log('--- TESTE H1: Enforcement de Políticas Destrutivas no Main Process ---');
    assert.ok(DESTRUCTIVE_TOOLS.has('delete_note'), 'delete_note deve ser destrutiva');
    assert.ok(DESTRUCTIVE_TOOLS.has('delete_reminder'), 'delete_reminder deve ser destrutiva');
    assert.ok(DESTRUCTIVE_TOOLS.has('write_file'), 'write_file deve ser destrutiva');
    assert.ok(DESTRUCTIVE_TOOLS.has('purge_memory'), 'purge_memory deve ser destrutiva');
    assert.ok(DESTRUCTIVE_TOOLS.has('reset_voiceprint'), 'reset_voiceprint deve ser destrutiva');
    console.log('  ✓ DESTRUCTIVE_TOOLS contém todas as 5 operações sensíveis.');

    // Autorização vocal temporária
    clearAuthorizations();
    assert.strictEqual(isActionAuthorized('delete_note', 'n1'), false, 'Não deve estar autorizada inicialmente');
    authorizeDestructiveActionFromVoice('delete_note', 'n1', 30000);
    assert.strictEqual(isActionAuthorized('delete_note', 'n1'), true, 'Deve estar autorizada após comando vocal');
    assert.strictEqual(consumeAuthorization('delete_note', 'n1'), true, 'Deve consumir a autorização');
    assert.strictEqual(isActionAuthorized('delete_note', 'n1'), false, 'Deve expirar após consumo (single-use)');
    console.log('  ✓ Token de voz efêmero (single-use) funciona com exatidão.');

    // Mock de diálogo nativo: rejeição
    setDialogConfirmForTesting(() => false);
    const permDenied = await checkDestructiveToolPermission('delete_note', { target: 'n-sensitive' }, () => null);
    assert.strictEqual(permDenied.allowed, false, 'Diálogo rejeitado deve negar permissão');
    assert.ok(permDenied.reason?.includes('cancelada'), 'Deve conter mensagem de cancelamento');

    // Mock de diálogo nativo: confirmação
    setDialogConfirmForTesting(() => true);
    const permAllowed = await checkDestructiveToolPermission('delete_note', { target: 'n-sensitive' }, () => null);
    assert.strictEqual(permAllowed.allowed, true, 'Diálogo confirmado deve conceder permissão');
    setDialogConfirmForTesting(null);
    console.log('  ✓ Confirmação nativa protege ações destrutivas contra bypass.');

    // -------------------------------------------------------------------------
    // H3: Proteção Anti-SSRF Completa em fetch_url (tools.ts)
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE H3: Proteção Anti-SSRF Completa em fetch_url ---');
    
    // Testes de IP privado (IPv4, IPv6, CGNAT, IPv4-mapped)
    assert.strictEqual(isPrivateIp('127.0.0.1'), true, '127.0.0.1 é loopback');
    assert.strictEqual(isPrivateIp('127.0.0.2'), true, '127.0.0.2 é loopback');
    assert.strictEqual(isPrivateIp('10.0.0.1'), true, '10.0.0.1 é rede privada classe A');
    assert.strictEqual(isPrivateIp('172.16.5.1'), true, '172.16.5.1 é rede privada classe B');
    assert.strictEqual(isPrivateIp('192.168.1.1'), true, '192.168.1.1 é rede privada classe C');
    assert.strictEqual(isPrivateIp('169.254.1.1'), true, '169.254.1.1 é link-local');
    assert.strictEqual(isPrivateIp('100.64.0.1'), true, '100.64.0.1 é CGNAT (100.64.0.0/10)');
    assert.strictEqual(isPrivateIp('100.127.255.254'), true, '100.127.255.254 é limite de CGNAT');
    assert.strictEqual(isPrivateIp('0.0.0.0'), true, '0.0.0.0 é rede corrente');
    assert.strictEqual(isPrivateIp('::1'), true, '::1 é loopback IPv6');
    assert.strictEqual(isPrivateIp('::'), true, ':: é não-especificado IPv6');
    assert.strictEqual(isPrivateIp('fe80::1'), true, 'fe80::1 é link-local IPv6');
    assert.strictEqual(isPrivateIp('fc00::1'), true, 'fc00::1 é ULA IPv6');
    assert.strictEqual(isPrivateIp('::ffff:127.0.0.1'), true, 'IPv4-mapped IPv6 para loopback é bloqueado');
    assert.strictEqual(isPrivateIp('::ffff:192.168.0.5'), true, 'IPv4-mapped IPv6 para rede privada é bloqueado');
    assert.strictEqual(isPrivateIp('8.8.8.8'), false, '8.8.8.8 é IP público legítimo');
    assert.strictEqual(isPrivateIp('1.1.1.1'), false, '1.1.1.1 é IP público legítimo');
    console.log('  ✓ isPrivateIp bloqueia todas as faixas restritas e aceita IPs públicos.');

    // Teste de Host e DNS Rebinding Anti-SSRF
    assert.strictEqual(await isPrivateHost('localhost'), true, 'localhost deve ser bloqueado');
    assert.strictEqual(await isPrivateHost('[::1]'), true, '[::1] com colchetes deve ser bloqueado');
    assert.strictEqual(await isPrivateHost('service.local'), true, '.local deve ser bloqueado');

    // DNS Mock que resolve domínio para IP privado (DNS rebinding)
    setDnsLookupForTesting(async () => [{ address: '10.0.0.5', family: 4 }]);
    const dnsBlocked = await isPrivateHost('evil-rebinding.com');
    assert.strictEqual(dnsBlocked, true, 'Domínio resolvendo para 10.0.0.5 deve ser bloqueado');
    setDnsLookupForTesting(null);
    console.log('  ✓ isPrivateHost detecta e bloqueia tentativas de DNS rebinding.');

    // Chamada de fetch_url em IP loopback
    const loopbackRes = await fetch_url('http://127.0.0.2:8080/secret');
    assert.strictEqual(loopbackRes.success, false);
    assert.ok(/bloqueado por seguran[cç]a/i.test(loopbackRes.error || ''), 'fetch_url deve bloquear loopback explicitamente');
    console.log('  ✓ fetch_url bloqueia conexão a endereços privados com proteção anti-SSRF.');

    // -------------------------------------------------------------------------
    // H4: Persistência Atômica, Quarentena e Reset de Status de Lembretes (reminders.ts)
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE H4: Persistência Atômica, Quarentena e Atualizações de Lembretes ---');
    const testRemindersFile = path.join(mockUserData, `test_reminders_${Date.now()}.json`);
    setRemindersPathForTesting(testRemindersFile);

    // Teste de Quarentena de Arquivo Corrompido
    fs.writeFileSync(testRemindersFile, '{ bad_json: invalid content [');
    const loadedAfterCorrupt = loadReminders();
    assert.deepStrictEqual(loadedAfterCorrupt, [], 'Arquivo corrompido deve resultar em lista vazia');
    const corruptBackups = fs.readdirSync(mockUserData).filter(f => f.includes('jarvis_reminders.corrupt-'));
    assert.ok(corruptBackups.length > 0, 'Deve ter criado arquivo de backup em quarentena');
    console.log('  ✓ Arquivo corrompido isolado em quarentena sem corrupção ou travamento.');

    // Limpa backups de quarentena
    for (const b of corruptBackups) {
      try { fs.unlinkSync(path.join(mockUserData, b)); } catch {}
    }

    // Gravação Atômica e Registro de Lembrete
    const futureDue = Date.now() + 3600 * 1000;
    scheduleReminder('Reunião de Alinhamento', 'Alinhar Etapa 8', 3600000, () => null, 'appointment', futureDue);
    const savedRems = loadReminders();
    assert.strictEqual(savedRems.length, 1);
    assert.strictEqual(savedRems[0].title, 'Reunião de Alinhamento');
    assert.strictEqual(savedRems[0].type, 'appointment');
    assert.strictEqual(savedRems[0].status, 'pending');
    console.log('  ✓ Lembrete persistido atomicamente com status pending.');

    // Teste de IPC reminders:update e Reset para status 'pending' ao alterar dueAt futuro
    const ipcHandlers: Record<string, Function> = {};
    const mockIpc = {
      handle: (channel: string, fn: Function) => {
        ipcHandlers[channel] = fn;
      },
      on: () => {},
    };
    registerRemindersIPC(mockIpc as any, () => null);

    // Força status dismissed
    savedRems[0].status = 'dismissed';
    saveReminders(savedRems);

    // Atualiza com data no passado (deve falhar)
    const updatePast = await ipcHandlers['reminders:update'](null, {
      id: savedRems[0].id,
      dueAt: Date.now() - 5000,
    });
    assert.strictEqual(updatePast.success, false, 'dueAt no passado deve ser rejeitado');

    // Atualiza com data no futuro (deve resetar status para pending)
    const newFutureDue = Date.now() + 7200 * 1000;
    const updateFuture = await ipcHandlers['reminders:update'](null, {
      id: savedRems[0].id,
      dueAt: newFutureDue,
      title: 'Reunião Reagendada',
    });
    assert.strictEqual(updateFuture.success, true);
    assert.strictEqual(updateFuture.data.status, 'pending', 'Status deve resetar para pending quando dueAt for futuro');
    assert.strictEqual(updateFuture.data.title, 'Reunião Reagendada');
    console.log('  ✓ reminders:update revalida campos e reseta status para pending com sucesso.');

    // Limpa arquivo temporário de lembretes
    setRemindersPathForTesting(null);
    try { if (fs.existsSync(testRemindersFile)) fs.unlinkSync(testRemindersFile); } catch {}

    // =========================================================================
    // PARTE B: INTELIGÊNCIA CONVERSACIONAL T6 & CASOS CANÔNICOS T13
    // =========================================================================

    // -------------------------------------------------------------------------
    // Caso 1 e 2: Cenário Canônico de Receita/Guia ("gostei, vou fazer sábado")
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 1 & 2: Cenário Canônico de Receita ("gostei, vou fazer sábado") ---');
    workingMemory.clear();
    scheduledRemindersList = [];
    savedNotesList = [];

    // Alimenta workingMemory com conteúdo rico de receita simulando turno anterior
    const recipeText = `
## Ingredientes
- 3 cenouras médias picadas
- 4 ovos
- 1 xícara de óleo
- 2 xícaras de açúcar
- 2 xícaras de farinha de trigo
- 1 colher de sopa de fermento

## Modo de Preparo
Bata no liquidificador as cenouras, ovos e óleo. Misture com a farinha e açúcar. Asse por 40 min a 180°C.
`;
    workingMemory.setLastContent(recipeText, {
      title: 'Bolo de Cenoura com Chocolate',
      kind: 'recipe',
      type: 'generated_content',
    });

    const userPromptCanonical = 'Jarvis gostei dessa receita, vou fazer sábado.';
    const detectedCanonical = await jarvisStreamService.detectLocalToolIntent(userPromptCanonical);

    assert.ok(detectedCanonical, 'Deve detectar intenção de salvar e agendar');
    assert.strictEqual(detectedCanonical?.toolName, 'save_and_schedule_recipe', 'Deve rotear para save_and_schedule_recipe');
    assert.ok(detectedCanonical?.args?.title.includes('Bolo de Cenoura'), 'Título deve ser herdado da memória de trabalho');
    assert.strictEqual(detectedCanonical?.args?.kind, 'recipe');
    assert.ok(detectedCanonical?.args?.dueAt, 'dueAt deve estar preenchido');

    // Executa a ferramenta save_and_schedule_recipe
    const recipeOutcome = await toolRegistry.execute('save_and_schedule_recipe', detectedCanonical.args, {
      electronAPI: (globalThis as any).window.electronAPI,
      workingMemory,
    });

    assert.strictEqual(recipeOutcome.ok, true);
    assert.ok(savedNotesList.length >= 1, 'Nota deve ter sido criada nas Notas Rápidas');
    assert.ok(scheduledRemindersList.length >= 1, 'Lembrete/compromisso deve ter sido agendado');
    assert.ok(recipeOutcome.message.includes('Notas Rápidas'), 'Mensagem falada deve citar Notas Rápidas');
    assert.ok(recipeOutcome.message.includes('agendei um lembrete'), 'Mensagem falada deve citar o agendamento');
    console.log('  ✓ Cenário canônico executado com sucesso: nota salva e lembrete agendado em 1 turno.');

    // -------------------------------------------------------------------------
    // Caso 4: "anota: código do cofre 4821" (Salvamento Direto sem Pesquisa Web)
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 4: "anota: código do cofre 4821" (Salvamento Direto) ---');
    const directNotePrompt = 'anota: código do cofre 4821';
    const detectedDirect = await jarvisStreamService.detectLocalToolIntent(directNotePrompt);

    assert.ok(detectedDirect, 'Deve detectar intenção de anotação direta');
    assert.strictEqual(detectedDirect?.toolName, 'save_note', 'Deve rotear direto para save_note sem busca web');
    assert.strictEqual(detectedDirect?.args?.content, 'código do cofre 4821');
    assert.strictEqual(detectedDirect?.args?.title, 'Código do cofre 4821');
    console.log('  ✓ Anotação direta reconhecida e roteada para save_note sem acionar search_web.');

    // -------------------------------------------------------------------------
    // Caso 5: "me lembra de ligar pro João amanhã às 9"
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 5: "me lembra de ligar pro João amanhã às 9" ---');
    const reminderPrompt = 'me lembra de ligar pro João amanhã às 9';
    const detectedReminder = await jarvisStreamService.detectLocalToolIntent(reminderPrompt);

    assert.ok(detectedReminder, 'Deve detectar intenção de lembrete');
    assert.strictEqual(detectedReminder?.toolName, 'set_reminder');
    assert.ok(/ligar pro jo[aã]o/i.test(detectedReminder?.args?.title));
    const dueAtDate = new Date(detectedReminder?.args?.dueAt);
    assert.strictEqual(dueAtDate.getHours(), 9, 'Horário agendado deve ser exatamente 9h');
    assert.strictEqual(dueAtDate.getMinutes(), 0, 'Minutos devem ser 00');
    console.log('  ✓ Lembrete com horário natural "amanhã às 9" configurado perfeitamente.');

    // -------------------------------------------------------------------------
    // Caso 7: Guardião contra Falsos Lembretes em Desabafos e Narrativas
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 7: Guardião contra Falsos Lembretes em Desabafos ---');
    const narrativePrompt1 = 'estou cansado hoje';
    const narrativeIntent1 = jarvisStreamService.parseReminderIntent(narrativePrompt1);
    assert.strictEqual(narrativeIntent1, null, '"estou cansado hoje" NÃO deve acionar lembrete');

    const narrativePrompt2 = 'hoje o dia foi corrido';
    const narrativeIntent2 = jarvisStreamService.parseReminderIntent(narrativePrompt2);
    assert.strictEqual(narrativeIntent2, null, '"hoje o dia foi corrido" NÃO deve acionar lembrete');

    const pastPrompt = 'já fiz a reunião hoje cedo com a equipe';
    const pastIntent = jarvisStreamService.parseReminderIntent(pastPrompt);
    assert.strictEqual(pastIntent, null, 'Relato de reunião já concluída no passado NÃO deve acionar lembrete');
    console.log('  ✓ Guardião isNarrativeOrComplaint protegeu a agenda contra 3 falsos disparos.');

    // -------------------------------------------------------------------------
    // Caso 11: "lembre que eu prefiro respostas curtas" -> save_memory pinned: true
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 11: "lembre que eu prefiro respostas curtas" (Pinned Memory) ---');
    const memoryPrompt = 'lembre que eu prefiro respostas curtas';
    const detectedMemory = await jarvisStreamService.detectLocalToolIntent(memoryPrompt);

    assert.ok(detectedMemory, 'Deve detectar intenção de gravação em memória');
    assert.strictEqual(detectedMemory?.toolName, 'save_memory');
    assert.strictEqual(detectedMemory?.args?.pinned, true, 'Deve marcar como pinned: true');
    assert.ok(detectedMemory?.args?.value.includes('eu prefiro respostas curtas'));
    console.log('  ✓ Memória perene registrada com pinned: true.');

    // -------------------------------------------------------------------------
    // Caso 12: "esquece isso" / "deixa pra lá" -> clear_scratchpad
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE CASO 12: "esquece isso" / "deixa pra lá" (Clear Scratchpad) ---');
    workingMemory.setLastContent('Conteúdo temporário', { title: 'Temporário' });
    assert.ok(workingMemory.getLastContent() !== null, 'Deve haver conteúdo antes de limpar');

    const forgetPrompt1 = 'esquece isso';
    const detectedForget1 = await jarvisStreamService.detectLocalToolIntent(forgetPrompt1);
    assert.strictEqual(detectedForget1?.toolName, 'clear_scratchpad');

    const forgetPrompt2 = 'deixa pra lá';
    const detectedForget2 = await jarvisStreamService.detectLocalToolIntent(forgetPrompt2);
    assert.strictEqual(detectedForget2?.toolName, 'clear_scratchpad');

    const forgetPrompt3 = 'não precisa mais salvar';
    const detectedForget3 = await jarvisStreamService.detectLocalToolIntent(forgetPrompt3);
    assert.strictEqual(detectedForget3?.toolName, 'clear_scratchpad');

    // Executa a limpeza
    jarvisStreamService.clearScratchpad();
    assert.strictEqual(workingMemory.getLastContent(), null, 'workingMemory deve ser limpa após clearScratchpad');
    console.log('  ✓ Comandos de descarte reconhecidos e memória temporária zerada.');

    // -------------------------------------------------------------------------
    // Parser Temporal Natural Avançado (extractTimeFromText)
    // -------------------------------------------------------------------------
    console.log('\n--- TESTE EXTRA: Parser Temporal Natural com Períodos ---');
    const tMorning = jarvisStreamService.extractTimeFromText('reunião amanhã às 9 da manhã');
    assert.strictEqual(tMorning.hour, 9);
    assert.strictEqual(tMorning.minute, 0);

    const tNight = jarvisStreamService.extractTimeFromText('jantar às 9 da noite');
    assert.strictEqual(tNight.hour, 21);
    assert.strictEqual(tNight.minute, 0);

    const tAfternoon = jarvisStreamService.extractTimeFromText('médico às 3 da tarde');
    assert.strictEqual(tAfternoon.hour, 15);
    assert.strictEqual(tAfternoon.minute, 0);

    const tNoon = jarvisStreamService.extractTimeFromText('almoço ao meio-dia');
    assert.strictEqual(tNoon.hour, 12);
    assert.strictEqual(tNoon.minute, 0);

    const tMidnight = jarvisStreamService.extractTimeFromText('evento à meia-noite');
    assert.strictEqual(tMidnight.hour, 0);
    assert.strictEqual(tMidnight.minute, 0);

    const tNightPeriod = jarvisStreamService.extractTimeFromText('compromisso sexta à noite');
    assert.strictEqual(tNightPeriod.hour, 19);

    const tMorningPeriod = jarvisStreamService.extractTimeFromText('caminhada amanhã de manhã');
    assert.strictEqual(tMorningPeriod.hour, 9);

    const tAfternoonPeriod = jarvisStreamService.extractTimeFromText('reunião amanhã à tarde');
    assert.strictEqual(tAfternoonPeriod.hour, 14);

    console.log('  ✓ extractTimeFromText resolveu todos os períodos do dia com 100% de precisão.');

    // Limpa mock de pasta temporária
    try {
      if (fs.existsSync(mockDesktop)) fs.rmSync(mockDesktop, { recursive: true, force: true });
      if (fs.existsSync(mockUserData)) fs.rmSync(mockUserData, { recursive: true, force: true });
    } catch {}

    console.log('\n======================================================================');
    console.log('🎉 TODOS OS TESTES DA ETAPA 8 PASSARAM COM 100% DE SUCESSO!');
    console.log('======================================================================\n');
  } catch (err: any) {
    console.error('\n❌ FALHA NA VALIDAÇÃO DA ETAPA 8:', err);
    process.exit(1);
  }
}

runStage8Validation();
