import assert from 'node:assert/strict';
import { OrbSessionController } from '../../src/services/orbSessionController';
import { JarvisStreamService, StreamCallbacks } from '../../src/services/geminiStream';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import { vaults } from '../../src/services/vaults';
import { chatHistoryService } from '../../src/services/chatHistoryService';
import type { ContinuousSessionCallbacks } from '../../src/services/voiceRecorder';

async function runTests() {
  console.log('=== TESTES AUTOMATIZADOS: SESSÃO CONTÍNUA DO ORB, BARGE-IN, CONTEXTO PROGRESSIVO E STT LOCAL ===\n');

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

  // =========================================================================
  // 1. Controlador de Sessão, Dono Único do Microfone e Rapid Toggle
  // =========================================================================
  console.log('--- 1. Controlador de Sessão: Dono Único, Fases, Invalidação e Rapid Toggle ---');
  let liveRecStreams = 0;
  let liveWakeStreams = 1;
  let capturedRecCallbacks: ContinuousSessionCallbacks | null = null;
  let mockTurnNumber = 10;
  let mockInFlight = false;
  let stopCurrentCalls = 0;
  let registerInterruptionCalls = 0;

  let pendingAudioCallbacks = null as StreamCallbacks | null;
  let resolveStreamAudio = null as (() => void) | null;

  const mockRecorder = {
    get hasLiveMicrophoneTrack() {
      return liveRecStreams > 0;
    },
    startContinuousSession: async (cb: ContinuousSessionCallbacks) => {
      capturedRecCallbacks = cb;
      await new Promise((r) => setTimeout(r, 15));
      liveRecStreams += 1;
      return true;
    },
    stopContinuousSession: () => {
      liveRecStreams = 0;
      capturedRecCallbacks = null;
    },
    cancel: () => {
      liveRecStreams = 0;
    },
  };

  const mockWake = {
    get isCapturingMicrophone() {
      return liveWakeStreams > 0;
    },
    setManualSessionActive: (active: boolean) => {
      if (active) liveWakeStreams = 0;
    },
    setOrbModeSuspended: (suspended: boolean) => {
      if (suspended) liveWakeStreams = 0;
    },
  };

  const completedTurns: Array<{ text: string; query: string }> = [];
  const mockStream = {
    get turnNumber() {
      return mockTurnNumber;
    },
    get isTurnInFlight() {
      return mockInFlight;
    },
    getCurrentQuery: () => 'Pedido atual',
    registerInterruption: () => {
      registerInterruptionCalls += 1;
      mockTurnNumber += 1;
      mockInFlight = false;
    },
    stopCurrent: () => {
      stopCurrentCalls += 1;
      mockTurnNumber += 1;
      mockInFlight = false;
    },
    streamQuery: async (prompt: string, cb: StreamCallbacks) => {
      mockTurnNumber += 1;
      mockInFlight = true;
      cb.onToken?.('Claro', 'Claro, senhor.');
      cb.onComplete?.('Claro, senhor.', prompt);
      cb.onAudioStart?.();
      cb.onAudioEnd?.();
      mockInFlight = false;
    },
    streamAudioQuery: async (_blob: Blob | null, cb: StreamCallbacks) => {
      mockTurnNumber += 1;
      mockInFlight = true;
      pendingAudioCallbacks = cb;
      await new Promise<void>((resolve) => {
        resolveStreamAudio = resolve;
      });
      mockInFlight = false;
    },
  };

  const ctrl = new OrbSessionController({
    recorder: mockRecorder,
    wakeWord: mockWake,
    streamService: mockStream,
  });
  ctrl.setEventCallbacks({
    onTurnComplete: (finalText, userQuery) => {
      completedTurns.push({ text: finalText, query: userQuery });
    },
  });

  ctrl.syncAppMode('orb');
  assert.equal(ctrl.sessionActive, false);
  assert.equal(ctrl.phase, 'off');
  assert.equal(ctrl.getActivePhysicalCaptureCount(), 0, 'Com Orb desligado, zero capturas físicas ativas');

  // Digitar / enviar texto com sessão desligada NÃO ativa o microfone
  await ctrl.submitText('Que horas são?');
  assert.equal(ctrl.sessionActive, false, 'Enviar texto não deve ligar a sessão de voz');
  assert.equal(ctrl.getActivePhysicalCaptureCount(), 0, 'Enviar texto não deve abrir o microfone');
  assert.equal(completedTurns.length, 1);

  // Ligar sessão -> exatamente 1 proprietário físico do microfone
  await ctrl.startSession();
  assert.equal(ctrl.sessionActive, true);
  assert.equal(ctrl.phase, 'awaiting_speech');
  assert.equal(ctrl.getActivePhysicalCaptureCount(), 1, 'Deve existir exatamente 1 captura física ativa');

  // Simula início de fala -> captura -> envio ao STT -> thinking
  capturedRecCallbacks!.onSpeechStart?.();
  assert.equal(ctrl.phase, 'capturing_speech');

  const dummyBlob = new Blob([new Uint8Array(16000)], { type: 'audio/wav' });
  capturedRecCallbacks!.onSegmentReady(dummyBlob, 800, false);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ctrl.phase, 'transcribing');
  pendingAudioCallbacks!.onTranscriptDetected?.('Primeiro pedido');
  assert.equal(ctrl.phase, 'thinking');
  assert.equal(ctrl.sessionActive, true, 'sessionActive permanece true durante thinking');

  // Resposta antiga atrasada após desligar sessão NÃO pode aparecer
  const staleCallbacks = pendingAudioCallbacks!;
  ctrl.stopSession();
  assert.equal(ctrl.sessionActive, false);
  assert.equal(ctrl.phase, 'off');
  assert.equal(ctrl.getActivePhysicalCaptureCount(), 0, 'Desligar sessão libera imediatamente a track física');

  staleCallbacks.onComplete?.('Resposta atrasada fantasma', 'Primeiro pedido');
  staleCallbacks.onAudioStart?.();
  resolveStreamAudio?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(completedTurns.length, 1, 'Resposta obsoleta após stopSession jamais deve ser entregue');
  assert.equal(ctrl.phase, 'off');

  // Alternância rápida (rapid toggle) não duplica streams
  const startPromise = ctrl.toggleSession();
  await ctrl.toggleSession(); // desliga imediatamente enquanto start ainda aguarda getUserMedia
  await startPromise;
  assert.equal(ctrl.sessionActive, false);
  assert.equal(ctrl.getActivePhysicalCaptureCount(), 0, 'Rapid toggle não pode vazar nem duplicar MediaStream');
  console.log('  ✅ [PASS] Sessão contínua, dono único, invalidação de resposta atrasada e rapid toggle OK');

  // =========================================================================
  // 2. Política Estrita de Whisper Local (Sem Fallback Silencioso para Nuvem)
  // =========================================================================
  console.log('\n--- 2. Política Estrita de Whisper Local na Sessão Manual ---');
  let groqCalled = false;
  let cfCalled = false;
  const localOnlyOutcome = await executeModeAwareStt(new ArrayBuffer(2048), {
    mode: 'active',
    localOnly: true,
    preferCloud: true,
    allowCloudSttFallback: true,
    hasGroqKey: true,
    whisperLocalReady: true,
    tryWhisperLocal: async () => ({
      success: false,
      reason: 'local_whisper_offline',
      error: 'whisper-server offline',
    }),
    tryGroq: async () => {
      groqCalled = true;
      return { ok: true, text: 'Nuvem Groq', reason: 'vazio' };
    },
    tryCloudflare: async () => {
      cfCalled = true;
      return { ok: true, text: 'Nuvem CF', reason: 'vazio' };
    },
  });

  assert.equal(groqCalled, false, 'Groq NUNCA pode ser chamado quando localOnly=true');
  assert.equal(cfCalled, false, 'Cloudflare NUNCA pode ser chamado quando localOnly=true');
  assert.equal(localOnlyOutcome.sttRes.ok, false);
  assert.equal(localOnlyOutcome.skippedCloudByPolicy, true);
  console.log('  ✅ [PASS] Falha do Whisper local em sessão manual bloqueia 100% envio de áudio à nuvem');

  // =========================================================================
  // 3. Barge-in durante THINKING e SPEAKING + Exemplo Obrigatório Sexta -> Sábado
  // =========================================================================
  console.log('\n--- 3. Interrupção durante Thinking/Speaking & Exemplo Visita Sexta -> Sábado à Tarde ---');
  const jarvis = new JarvisStreamService();
  let unblockFirstLlm = null as (() => void) | null;
  const capturedPromptsToLlm: string[] = [];

  (jarvis as any).hasNvidia = true;
  (jarvis as any).loadKeys = async () => {};
  (jarvis as any).speakTextFallback = async (txt: string, cb?: StreamCallbacks, isCurrent?: () => boolean) => {
    if (isCurrent && !isCurrent()) return false;
    cb?.onAudioStart?.();
    cb?.onAudioEnd?.();
    return true;
  };

  (jarvis as any).getStreamResponse = async function* (
    _ai: any,
    contents: any[],
    fallbackTextPrompt?: string
  ) {
    const promptSent =
      fallbackTextPrompt ||
      contents?.map((c: any) => c.parts?.map((p: any) => p.text).join(' ')).join('\n') ||
      '';
    capturedPromptsToLlm.push(promptSent);

    if (capturedPromptsToLlm.length === 1) {
      // Simula estado THINKING ainda sem nenhum token nem áudio emitido!
      await new Promise<void>((r) => {
        unblockFirstLlm = r;
      });
      yield { text: 'Claro, senhor. Olá, confirmo nossa visita para sexta-feira.' };
      return;
    }

    // 2º turno após barge-in ("Na verdade, sábado à tarde."):
    // Verifica que o prompt enviado ao modelo contém o pedido original preservado!
    assert.ok(
      promptSent.includes('Escreve uma mensagem pro cliente sobre a visita de sexta'),
      'O pedido interrompido durante thinking DEVE estar preservado no contexto da correção'
    );
    assert.ok(
      promptSent.includes('Na verdade, sábado à tarde'),
      'A nova fala de correção deve constar no prompt'
    );
    yield {
      text: 'Claro, senhor. Olá, gostaria de confirmar nossa visita para sábado à tarde. Esse horário funciona para você?',
    };
  };

  const deliveredOutputs: string[] = [];
  const firstTurnPromise = jarvis.streamQuery(
    'Escreve uma mensagem pro cliente sobre a visita de sexta.',
    {
      onComplete: (txt) => deliveredOutputs.push(txt),
    }
  );

  // Aguarda entrar em thinking (antes de qualquer resposta parcial ou áudio)
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(jarvis.isTurnInFlight, true, '1º turno deve estar em processamento (thinking)');

  // Usuário interrompe durante THINKING!
  jarvis.registerInterruption();
  const savedCtx = jarvis.getLastInterruptionContext();
  assert.ok(savedCtx, 'registerInterruption() DEVE preservar o contexto mesmo durante thinking sem áudio parcial');
  assert.equal(
    savedCtx!.previousQuery,
    'Escreve uma mensagem pro cliente sobre a visita de sexta.'
  );

  // Libera a promise atrasada do 1º turno e dispara a correção
  unblockFirstLlm?.();
  await firstTurnPromise;
  assert.equal(deliveredOutputs.length, 0, 'Turno de sexta-feira interrompido NÃO pode aparecer nem finalizar');

  await jarvis.streamQuery('Na verdade, sábado à tarde.', {
    onComplete: (txt) => deliveredOutputs.push(txt),
  });

  assert.equal(deliveredOutputs.length, 1, 'Apenas a resposta corrigida deve ser entregue');
  assert.ok(
    deliveredOutputs[0].includes('sábado à tarde') && !deliveredOutputs[0].includes('sexta'),
    `Resposta final deve confirmar sábado à tarde sem retomar sexta: "${deliveredOutputs[0]}"`
  );
  console.log('  ✅ [PASS] Interrupção durante thinking + exemplo visita sexta -> sábado à tarde validados');

  // =========================================================================
  // 4. Anti-Eco Semântico & Recuperação Progressiva de Contexto + Isolamento Guest
  // =========================================================================
  console.log('\n--- 4. Rejeição de Eco do TTS, Contexto Progressivo (3 -> 9 falas) e Isolamento de Perfis ---');
  (jarvis as any).ttsSink.audibleText =
    'Claro, senhor. Olá, gostaria de confirmar nossa visita para sábado à tarde.';
  assert.equal(
    jarvis.isLikelyEchoOfRecentOutput('gostaria de confirmar nossa visita para sábado à tarde'),
    true,
    'Trecho idêntico ao TTS recente deve ser classificado como eco'
  );
  assert.equal(
    jarvis.isLikelyEchoOfRecentOutput('Na verdade, mude para domingo de manhã'),
    false,
    'Correção humana real não pode ser classificada como eco'
  );

  // Popula 10 turnos do usuário no perfil owner
  vaults.active = vaults.items[0];
  const baseNow = Date.now() - 60_000;
  const ownerMsgs: any[] = [];
  for (let i = 1; i <= 10; i++) {
    ownerMsgs.push({
      id: `u-${i}`,
      sender: 'user',
      text: `Fala do proprietário número ${i}`,
      timestamp: '10:00',
      createdAt: baseNow + i * 1000,
    });
    ownerMsgs.push({
      id: `j-${i}`,
      sender: 'jarvis',
      text: `Resposta do Jarvis número ${i}`,
      timestamp: '10:00',
      createdAt: baseNow + i * 1000 + 500,
    });
  }
  chatHistoryService.saveMessages(ownerMsgs);

  const compactHist = jarvis.getProgressiveHistory('Qual é a previsão do tempo em São Paulo?');
  const compactUserTurns = compactHist.filter((m) => m.role === 'user');
  assert.ok(
    compactUserTurns.length >= 2 && compactUserTurns.length <= 4,
    `Contexto padrão deve conter 2 a 4 falas do usuário (atual: ${compactUserTurns.length})`
  );

  const expandedHist = jarvis.getProgressiveHistory('E quanto àquele item anterior?');
  const expandedUserTurns = expandedHist.filter((m) => m.role === 'user');
  assert.ok(
    expandedUserTurns.length >= 8 && expandedUserTurns.length <= 10,
    `Contexto expandido em referência ambígua deve conter 8 a 10 falas do usuário (atual: ${expandedUserTurns.length})`
  );

  // Isolamento rigoroso ao trocar para Guest
  jarvis.activateVault(vaults.guest, 'Manual');
  const guestInitialHist = jarvis.getProgressiveHistory('Oi');
  assert.equal(guestInitialHist.length, 0, 'Perfil guest NÃO pode enxergar nenhuma mensagem privada do owner');

  jarvis.recordEphemeralExchange('Meu nome temporário é Visitante Alfa', 'Olá, Visitante Alfa.');
  const guestEphHist = jarvis.getProgressiveHistory('O que eu acabei de dizer?');
  assert.equal(guestEphHist.length, 2, 'Guest mantém contexto temporário em RAM durante a conversa atual');
  assert.ok(!guestEphHist.some((m) => m.content.includes('proprietário')));

  // Voltar para owner invalida o contexto temporário do guest
  jarvis.activateVault(vaults.items[0], 'Manual');
  const ownerBackHist = jarvis.getProgressiveHistory('Resumo');
  assert.ok(
    !ownerBackHist.some((m) => m.content.includes('Visitante Alfa')),
    'Contexto temporário do guest deve ser invalidado ao trocar de perfil'
  );
  console.log('  ✅ [PASS] Rejeição de eco, contexto progressivo (3 -> 9 falas) e isolamento de perfil OK');

  console.log('\n🎉 TODOS OS TESTES DE SESSÃO CONTÍNUA DO ORB PASSARAM COM 100% DE SUCESSO!');
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES DE SESSÃO DO ORB:', err);
  process.exit(1);
});
