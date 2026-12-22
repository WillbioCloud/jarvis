import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';

// Mock mínimo de electron para testar electron/reminders.ts diretamente em Node
const origRequire = (Module.prototype as any).require;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rem-test-'));
const tmpRemindersFile = path.join(tmpDir, 'jarvis_reminders.json');

(Module.prototype as any).require = function (id: string) {
  if (id === 'electron') {
    return {
      app: { getPath: () => tmpDir },
      ipcMain: { handle: () => {}, on: () => {} },
      BrowserWindow: class {},
    };
  }
  return origRequire.apply(this, arguments);
};

async function runTests() {
  console.log('=== TESTES ETAPA 2: LEMBRETE MULTI-TURNO, dueAt NUMÉRICO E SALVAMENTO ÚNICO ===\n');

  const storageMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    },
  });

  const {
    loadReminders,
    scheduleReminder,
    setRemindersPathForTesting,
    setSaveFailureForTesting,
    validateReminderDueAt,
  } = await import('../../electron/reminders');
  const {
    extractTimeFromPortuguese,
    parseFlexibleDueAt,
    parseReminderRequest,
  } = await import('../../src/services/reminderParser');
  const { toolRegistry } = await import('../../src/services/toolRegistry');
  const { JarvisStreamService } = await import('../../src/services/geminiStream');

  setRemindersPathForTesting(tmpRemindersFile);
  setSaveFailureForTesting(null);

  // 1. Parser de horário e assunto sem truncar após "amanhã"
  const fixedNow = new Date(2026, 11, 20, 21, 59, 0, 0); // 20/12/2026 21:59 local
  assert.deepEqual(extractTimeFromPortuguese('às 10h30'), { hour: 10, minute: 30, hasTime: true, matchedSpan: 'às 10h30' });
  assert.deepEqual(extractTimeFromPortuguese('10 e meia'), { hour: 10, minute: 30, hasTime: true, matchedSpan: '10 e meia' });
  assert.deepEqual(extractTimeFromPortuguese('8h'), { hour: 8, minute: 0, hasTime: true, matchedSpan: '8h' });
  assert.equal(extractTimeFromPortuguese('falar com a 1 pizzaria').hasTime, false, 'Artigo "a" solto não deve virar horário');

  const reqNoTime = parseReminderRequest('me lembra amanhã de falar com as pizzarias', fixedNow);
  assert.ok(reqNoTime);
  assert.equal(reqNoTime.message, 'falar com as pizzarias', 'Deve preservar o assunto após "amanhã"');
  assert.equal(reqNoTime.dateLabel, 'amanhã');
  assert.equal(reqNoTime.needsTime, true);
  assert.equal(reqNoTime.dueAt, null);

  const reqWithTime = parseReminderRequest('me lembra amanhã às 10h30 de falar com as pizzarias', fixedNow);
  assert.ok(reqWithTime);
  assert.equal(reqWithTime.message, 'falar com as pizzarias');
  assert.equal(reqWithTime.needsTime, false);
  const expectedTomorrow1030 = new Date(2026, 11, 21, 10, 30, 0, 0).getTime();
  assert.equal(reqWithTime.dueAt, expectedTomorrow1030, 'Timestamp deve respeitar fuso local exato');

  // ISO sem offset deve ser interpretado no fuso local, nunca UTC meia-noite
  assert.equal(parseFlexibleDueAt('2026-12-21T10:30:00', fixedNow), expectedTomorrow1030);
  assert.equal(parseFlexibleDueAt('invalido', fixedNow), null);

  // Validação estrita em electron/reminders.ts
  assert.equal(validateReminderDueAt('2026-12-21T10:30:00').ok, false);
  const badRes = scheduleReminder('Teste', 'Teste', NaN, () => null, 'reminder', 'nao-numerico');
  assert.equal(badRes.success, false);
  assert.match(badRes.error || '', /dueAt deve ser numérico/i);
  console.log('  ✅ [PASS] Parser PT-BR, fuso local e validação numérica estrita de dueAt OK');

  // Configura mock window com persistência real no tmpRemindersFile
  const dispatchedEvents: Array<{ name: string; detail: any }> = [];
  let setReminderCalls = 0;
  (globalThis as any).window = {
    dispatchEvent: (ev: any) => {
      dispatchedEvents.push({ name: ev.type, detail: ev.detail });
    },
    electronAPI: {
      voiceStatus: async () => ({ ownerEnrolled: false }),
      listReminders: async () => loadReminders(),
      setReminder: async (title: string, msg: string, delayMs: number, type?: 'reminder' | 'appointment', dueAt?: unknown) => {
        setReminderCalls += 1;
        return scheduleReminder(title, msg, delayMs, () => null, type, dueAt);
      },
    },
  };

  const jarvis = new JarvisStreamService();
  const internal = jarvis as any;
  internal.hasNvidia = true;
  internal.loadKeys = async () => {};
  internal.speakTextFallback = async () => true;
  let llmCalls = 0;
  internal.getStreamResponse = async function* () {
    llmCalls += 1;
    yield { text: 'Não deveria chamar LLM para lembrete determinístico.' };
  };

  // 2. Fluxo multi-turno: voz no Orb -> pergunta só horário -> completa via HUD "às 10h30"
  const replies: string[] = [];
  await jarvis.streamAudioQuery(
    null,
    { onComplete: (txt) => replies.push(txt) },
    { manualSession: true, text: 'me lembra amanhã de falar com as pizzarias' }
  );

  assert.equal(setReminderCalls, 0, 'Não deve gravar sem horário definido');
  assert.equal(llmCalls, 0, 'Não deve chamar o LLM quando pediu lembrete');
  assert.match(replies.at(-1) || '', /falar com as pizzarias/i);
  assert.match(replies.at(-1) || '', /amanh[aã]/i);
  assert.match(replies.at(-1) || '', /horas?/i);
  const pendingEvent = dispatchedEvents.filter((e) => e.name === 'jarvis:pending-reminder').at(-1);
  assert.ok(pendingEvent?.detail, 'Deve emitir evento para o HUD exibir 8h/12h/14h/Outro horário');
  assert.equal(pendingEvent!.detail.message, 'falar com as pizzarias');

  // Usuário responde só "às 10h30" pelo HUD enquanto o mesmo pedido está pendente
  await jarvis.streamQuery('às 10h30', { onComplete: (txt) => replies.push(txt) }, undefined, 'hud');
  assert.equal(setReminderCalls, 1, 'Deve gravar exatamente uma única vez');
  assert.equal(llmCalls, 0, 'Complemento de horário não deve iniciar novo fluxo de LLM');
  assert.equal(jarvis.getPendingReminderDraft(), null, 'Rascunho pendente deve ser limpo após salvar');
  assert.match(replies.at(-1) || '', /salvo/i);
  assert.match(replies.at(-1) || '', /10h30/);

  const savedList = loadReminders();
  assert.equal(savedList.length, 1, 'Deve existir exatamente 1 lembrete no arquivo JSON');
  assert.equal(savedList[0].content, 'falar com as pizzarias');
  const dSaved = new Date(savedList[0].dueAt);
  assert.equal(dSaved.getHours(), 10);
  assert.equal(dSaved.getMinutes(), 30);
  console.log('  ✅ [PASS] Fluxo Orb -> HUD "às 10h30" gravou exatamente 1 lembrete no fuso local');

  // 3. Pedido já completo com data e hora + chamada direta com ISO e valor inválido
  await jarvis.streamQuery(
    'me lembra amanhã às 14h de confirmar a entrega',
    { onComplete: (txt) => replies.push(txt) },
    undefined,
    'hud'
  );
  assert.equal(setReminderCalls, 2);
  assert.equal(llmCalls, 0);
  assert.equal(loadReminders().length, 2);
  assert.equal(new Date(loadReminders()[1].dueAt).getHours(), 14);

  const isoOutcome = await toolRegistry.execute(
    'set_reminder',
    { title: 'ISO Teste', message: 'Validar ISO', dueAt: '2026-12-22T08:00:00' },
    { electronAPI: (globalThis as any).window.electronAPI }
  );
  assert.equal(isoOutcome.ok, true, 'ToolRegistry deve converter ISO local para dueAt numérico');
  assert.equal(new Date(isoOutcome.data.dueAt).getHours(), 8);

  const invalidOutcome = await toolRegistry.execute(
    'set_reminder',
    { title: 'Inválido', message: 'Teste', dueAt: 'amanhã-talvez' },
    { electronAPI: (globalThis as any).window.electronAPI }
  );
  assert.equal(invalidOutcome.ok, false);
  assert.equal(invalidOutcome.errorCode, 'INVALID_PARAM');
  console.log('  ✅ [PASS] Pedido completo único, conversão ISO local e rejeição de dueAt inválido OK');

  // 4. Falha simulada de gravação -> informa que NÃO salvou, preserva rascunho e permite retomar
  setSaveFailureForTesting('Disco somente leitura');
  await jarvis.streamQuery(
    'me lembra amanhã de ligar para o contador',
    { onComplete: (txt) => replies.push(txt) },
    undefined,
    'hud'
  );
  await jarvis.streamQuery('às 12h', { onComplete: (txt) => replies.push(txt) }, undefined, 'hud');
  assert.match(replies.at(-1) || '', /n[aã]o salvei/i, 'Em erro deve dizer explicitamente que não salvou');
  assert.ok(jarvis.getPendingReminderDraft()?.lastError, 'Deve manter o rascunho pendente para retomada');
  assert.equal(loadReminders().length, 3, 'Não deve ter criado registro indevido na falha');

  // Libera disco e retoma com "tentar de novo" sem refazer o pedido inteiro
  setSaveFailureForTesting(null);
  await jarvis.streamQuery('tentar de novo', { onComplete: (txt) => replies.push(txt) }, undefined, 'hud');
  assert.match(replies.at(-1) || '', /salvo/i);
  assert.match(replies.at(-1) || '', /12h/);
  assert.equal(jarvis.getPendingReminderDraft(), null);
  assert.equal(loadReminders().length, 4);
  assert.equal(loadReminders()[3].content, 'ligar para o contador');
  console.log('  ✅ [PASS] Falha simulada informou não salvo e retomou sem refazer pedido inteiro');

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}

  console.log('\n🎉 ETAPA 2 VALIDADA: TODOS OS CENÁRIOS DE LEMBRETE PASSARAM!');
}

runTests().catch((err) => {
  console.error('❌ FALHA NA ETAPA 2:', err);
  process.exit(1);
});
