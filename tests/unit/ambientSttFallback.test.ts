import assert from 'assert';
import { dispatchAmbientStt, updateAmbientSttStatus, createInitialAmbientSttState, SttResult } from '../../electron/ambientSttTracker';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: STT Ambient Fallback Cloudflare -> Groq (Etapa 4.5 - E3) ===\n');

  const dummyBuffer = new ArrayBuffer(1024);

  // 1. Caso CF ok + vazio -> Groq DEVE ser chamado e log deve registrar a tentativa
  console.log('--- 1. CF ok + vazio -> Groq é chamado com log específico ---');
  let groqCalled = false;
  const capturedLogs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: any[]) => {
    capturedLogs.push(args.join(' '));
    originalLog(...args);
  };

  try {
    const mockCfEmpty = async (_ab: ArrayBuffer): Promise<SttResult> => {
      return { ok: true, text: '', reason: 'vazio' };
    };

    const mockGroqSuccess = async (_ab: ArrayBuffer): Promise<SttResult> => {
      groqCalled = true;
      return { ok: true, text: 'Jarvis', reason: 'vazio' };
    };

    const res1 = await dispatchAmbientStt(dummyBuffer, mockCfEmpty, mockGroqSuccess);
    assert.strictEqual(groqCalled, true, 'Groq DEVE ser chamado quando CF retornar ok com texto vazio');
    assert.strictEqual(res1.respondingProvider, 'groq', 'respondingProvider deve ser groq');
    assert.strictEqual(res1.sttRes.text, 'Jarvis', 'Texto transcrito por Groq deve ser retornado');
    assert(
      capturedLogs.some((l) => l.includes('[STT Ambient] Cloudflare vazio, tentando Groq')),
      'Deve emitir log exato "[STT Ambient] Cloudflare vazio, tentando Groq"'
    );
    console.log('  ✅ [PASS] CF ok + vazio aciona Groq e emite log esperado');

    // 2. Caso CF ok + apenas espaços em branco -> Groq DEVE ser chamado
    console.log('\n--- 2. CF ok + whitespace -> Groq é chamado ---');
    groqCalled = false;
    const mockCfWhitespace = async (_ab: ArrayBuffer): Promise<SttResult> => {
      return { ok: true, text: '   \n\t  ', reason: 'vazio' };
    };

    const res2 = await dispatchAmbientStt(dummyBuffer, mockCfWhitespace, mockGroqSuccess);
    assert.strictEqual(groqCalled, true, 'Groq DEVE ser chamado quando CF retornar apenas whitespace');
    assert.strictEqual(res2.respondingProvider, 'groq');
    console.log('  ✅ [PASS] CF ok + whitespace aciona Groq');

    // 3. Caso CF ok + texto legítimo -> Groq NÃO deve ser chamado
    console.log('\n--- 3. CF ok + texto -> Groq NÃO é chamado ---');
    groqCalled = false;
    const mockCfWithText = async (_ab: ArrayBuffer): Promise<SttResult> => {
      return { ok: true, text: 'Olá Jarvis', reason: 'vazio' };
    };

    const mockGroqShouldNotBeCalled = async (_ab: ArrayBuffer): Promise<SttResult> => {
      groqCalled = true;
      return { ok: true, text: 'Texto do Groq', reason: 'vazio' };
    };

    const res3 = await dispatchAmbientStt(dummyBuffer, mockCfWithText, mockGroqShouldNotBeCalled);
    assert.strictEqual(groqCalled, false, 'CRÍTICO: Groq NÃO deve ser chamado se CF já retornou texto!');
    assert.strictEqual(res3.respondingProvider, 'cloudflare', 'respondingProvider deve ser cloudflare');
    assert.strictEqual(res3.sttRes.text, 'Olá Jarvis');
    console.log('  ✅ [PASS] CF ok + texto conclui diretamente sem chamar Groq');

    // 4. Caso CF falhou (ex: cooldown) -> Groq é chamado
    console.log('\n--- 4. CF falhou (cooldown) -> Groq é chamado ---');
    groqCalled = false;
    const mockCfFail = async (_ab: ArrayBuffer): Promise<SttResult> => {
      return { ok: false, text: '', reason: 'cooldown' };
    };

    const res4 = await dispatchAmbientStt(dummyBuffer, mockCfFail, mockGroqSuccess);
    assert.strictEqual(groqCalled, true, 'Groq chamado quando CF falhar');
    assert.strictEqual(res4.respondingProvider, 'groq');
    console.log('  ✅ [PASS] CF falha aciona fallback para Groq');

    // 5. Caso CF ok+vazio e Groq falhar (http_429) -> retorna CF (ok: true, vazio) e não incrementa falhas (F3)
    console.log('\n--- 5. CF ok + vazio, Groq http_429 -> sttRes.ok === true e não incrementa falhas (F3) ---');
    const mockGroq429 = async (_ab: ArrayBuffer): Promise<SttResult> => {
      return { ok: false, text: '', reason: 'http_429', httpStatus: 429 };
    };

    const res5 = await dispatchAmbientStt(dummyBuffer, mockCfEmpty, mockGroq429);
    assert.strictEqual(res5.sttRes.ok, true, 'sttRes.ok deve ser true (silêncio legítimo da CF)');
    assert.strictEqual(res5.sttRes.text, '', 'sttRes.text deve ser vazio');
    assert.strictEqual(res5.sttRes.reason, 'vazio', 'sttRes.reason deve ser vazio');
    assert.strictEqual(res5.respondingProvider, 'cloudflare', 'respondingProvider deve ser cloudflare');

    const initialState = createInitialAmbientSttState();
    const nextState = updateAmbientSttStatus(initialState, res5.sttRes, res5.respondingProvider);
    assert.strictEqual(nextState.ok, true, 'nextState.ok deve ser true');
    assert.strictEqual(nextState.consecutiveFailures, 0, 'consecutiveFailures não deve incrementar (permanece 0)');
    console.log('  ✅ [PASS] CF ok + vazio e Groq falha mantém ok: true e consecutiveFailures === 0');
  } finally {
    console.log = originalLog;
  }

  console.log('\nTODOS OS TESTES DE STT AMBIENT FALLBACK (E3) PASSARAM COM SUCESSO!');
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE STT AMBIENT FALLBACK:', err);
  process.exit(1);
});
