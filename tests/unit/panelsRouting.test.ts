/**
 * Testes Unitários: Roteamento de Painéis de Notas e Agenda/Lembretes e ACK (Etapa 4.3 - A4)
 */
import { JarvisStreamService } from '../../src/services/geminiStream';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: ROTEAMENTO DE PAINÉIS E CONFIRMAÇÃO ACK (A4) ===\n');

  const jarvis = new JarvisStreamService();

  // 1. Roteamento em executeQuickTriggers para Notas
  console.log('--- 1. Roteamento de Notas: abrir/mostrar/ver vs ler/dizer/falar ---');
  const showNotesCases = [
    'abra as minhas notas',
    'mostre as minhas notas',
    'abrir as minhas notas',
    'mostre minhas notas',
    'ver minhas notas',
    'listar minhas notas',
    'abra o bloco de notas',
    'mostre o painel de notas rápidas',
  ];

  for (const text of showNotesCases) {
    const trigger = await jarvis.detectLocalToolIntent(text);
    assert(trigger?.toolName === 'show_notes', `"${text}" acionou show_notes com sucesso`);
  }

  const listNotesCases = [
    'leia as minhas notas',
    'diga minhas notas',
    'fale as notas',
    'leia o bloco de notas',
  ];

  for (const text of listNotesCases) {
    const trigger = await jarvis.detectLocalToolIntent(text);
    assert(trigger?.toolName === 'list_notes', `"${text}" acionou list_notes com sucesso`);
  }

  // 2. Roteamento em detectLocalToolIntent para Lembretes e Agenda
  console.log('\n--- 2. Roteamento de Lembretes/Agenda: abrir/mostrar vs ler/dizer/falar ---');
  const showRemindersCases = [
    'mostre os lembretes',
    'abra a agenda',
    'abrir os lembretes',
    'mostre os meus compromissos',
    'quais são os meus lembretes',
    'ver a agenda',
    'abrir o painel da agenda',
  ];

  for (const text of showRemindersCases) {
    const trigger = await jarvis.detectLocalToolIntent(text);
    assert(trigger?.toolName === 'show_reminders', `"${text}" acionou show_reminders com sucesso`);
  }

  const listRemindersCases = [
    'leia os lembretes',
    'diga os meus compromissos',
    'fale a agenda',
    'tem algum lembrete',
  ];

  for (const text of listRemindersCases) {
    const trigger = await jarvis.detectLocalToolIntent(text);
    assert(trigger?.toolName === 'list_reminders', `"${text}" acionou list_reminders com sucesso`);
  }

  // 3. Promoção de list_* para show_* no executeOsTool se a frase tiver abrir/mostrar/ver
  console.log('\n--- 3. Promoção automática de list_* para show_* no executeOsTool ---');
  let openNotesPanelCalled: boolean = false;
  let openRemindersPanelCalled: boolean = false;

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      setWindowMode: async () => ({ success: true }),
      openNotesPanel: async () => {
        openNotesPanelCalled = true;
        return { success: true };
      },
      onNotesPanelOpen: (cb: (open: boolean) => void) => {
        setTimeout(() => cb(true), 20);
        return () => {};
      },
      notesList: async () => [{ title: 'Nota Teste', kind: 'note', content: '123' }],
      openRemindersPanel: async () => {
        openRemindersPanelCalled = true;
        return { success: true };
      },
      onRemindersPanelOpen: (cb: (open: boolean) => void) => {
        setTimeout(() => cb(true), 20);
        return () => {};
      },
      listReminders: async () => [{ title: 'Lembrete Teste', status: 'pending', type: 'reminder' }],
    },
  };

  // Simula que a query original do usuário foi "abra as minhas notas", mas o LLM gerou "list_notes"
  (jarvis as any).currentQuery = 'abra as minhas notas';
  const promotedNotesOutcome = await jarvis.executeOsTool('list_notes', {});
  assert(Boolean(openNotesPanelCalled), 'list_notes promovido para show_notes executou openNotesPanel');
  assert(promotedNotesOutcome.ok === true, 'Retornou ok: true');
  assert(promotedNotesOutcome.message.includes('Painel de notas aberto'), 'Mensagem confirma abertura do painel');

  // Simula que a query original foi "mostre a agenda", mas o LLM gerou "list_reminders"
  (jarvis as any).currentQuery = 'mostre a agenda';
  const promotedRemindersOutcome = await jarvis.executeOsTool('list_reminders', {});
  assert(Boolean(openRemindersPanelCalled), 'list_reminders promovido para show_reminders executou openRemindersPanel');
  assert(promotedRemindersOutcome.ok === true, 'Retornou ok: true');
  assert(promotedRemindersOutcome.message.includes('Painel aberto'), 'Mensagem confirma abertura do painel de agenda');

  // 4. Verificação de falha se o painel NÃO confirmar (sem ACK e sem success)
  console.log('\n--- 4. Falha quando o painel não confirma abertura ---');
  (globalThis as any).window.electronAPI.openNotesPanel = async () => ({ success: false });
  (globalThis as any).window.electronAPI.onNotesPanelOpen = () => () => {}; // Nunca confirma
  (jarvis as any).currentQuery = 'abrir o bloco de notas';

  const failedOutcome = await jarvis.executeOsTool('show_notes', {});
  assert(failedOutcome.ok === false, 'Sem confirmação ACK do painel, retorna ok: false');
  assert(failedOutcome.errorCode === 'PANEL_OPEN_FAILED', 'errorCode é PANEL_OPEN_FAILED');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE ROTEAMENTO DE PAINÉIS (A4) PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

