import assert from 'node:assert/strict';
import {
  OrbAudioGate,
  computePcmSegmentMetrics,
  orbAudioGate,
} from '../../src/services/orbAudioGate';
import { OrbSessionController } from '../../src/services/orbSessionController';
import { JarvisStreamService } from '../../src/services/geminiStream';
import { downsampleAndEncodeWav } from '../../src/services/voiceRecorder';
import type { ContinuousSessionCallbacks } from '../../src/services/voiceRecorder';

const SAMPLE_RATE = 16000;
const PHRASE = 'Hoje o dia está tranquilo por aqui';

function synthesizeSpeechLikeSignal(
  durationMs: number,
  options: { amplitude: number; presenceGain: number; roomCompression?: boolean }
): Float32Array {
  const len = Math.round((SAMPLE_RATE * durationMs) / 1000);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    // Envelope silábico realista com pausas curtas entre sílabas
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 4.2 * t));
    const wordPause = (Math.floor(t * 2) % 4 === 3) ? 0.08 : 1.0;
    const env = Math.pow(syllable, 0.55) * wordPause;
    // Corpo vocal (fundamental + harmônicos baixos) + energia de presença/consoantes (2.3k–3.8kHz)
    const body =
      0.58 * Math.sin(2 * Math.PI * 165 * t) +
      0.34 * Math.sin(2 * Math.PI * 330 * t) +
      0.22 * Math.sin(2 * Math.PI * 520 * t);
    const presence =
      options.presenceGain *
      (0.55 * Math.sin(2 * Math.PI * 2450 * t) + 0.45 * Math.sin(2 * Math.PI * 3550 * t));
    let sample = (body + presence) * env * options.amplitude;
    if (options.roomCompression) {
      // Simula leve compressão e reflexão de sala vinda de alto-falante distante (TV)
      sample = Math.tanh(sample * 2.2) * 0.65;
    }
    out[i] = sample;
  }
  return out;
}

async function runTests() {
  console.log('=== TESTES ETAPA 1: PORTÃO DE ÁUDIO DO ORB (TV, FALA MISTA E ECO DO TTS) ===\n');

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

  // Garante que downsampleAndEncodeWav não infla murmúrio distante de TV em 8x (+18 dB)
  const quietTvSignal = synthesizeSpeechLikeSignal(1200, {
    amplitude: 0.011,
    presenceGain: 0.14,
    roomCompression: true,
  });
  let rawTvPeak = 0;
  for (let i = 0; i < quietTvSignal.length; i++) rawTvPeak = Math.max(rawTvPeak, Math.abs(quietTvSignal[i]));
  const tvWavBytes = new Uint8Array(downsampleAndEncodeWav([quietTvSignal], SAMPLE_RATE));
  const tvView = new DataView(tvWavBytes.buffer, 44);
  let tvWavPeak = 0;
  for (let i = 0; i < tvView.byteLength; i += 2) {
    tvWavPeak = Math.max(tvWavPeak, Math.abs(tvView.getInt16(i, true) / 32768));
  }
  assert.ok(
    tvWavPeak <= rawTvPeak * 3.51,
    `Ganho automático não deve exceder 3.5x em sinal distante de TV (raw=${rawTvPeak.toFixed(4)}, wav=${tvWavPeak.toFixed(4)})`
  );
  console.log(`  ✅ [PASS] Ganho automático limitado (raw=${rawTvPeak.toFixed(4)} -> wav=${tvWavPeak.toFixed(4)})`);

  // -------------------------------------------------------------------------
  // Cenário 1: Mesma frase falada PERTO do microfone -> aceita como pedido
  // -------------------------------------------------------------------------
  orbAudioGate.resetStats();
  const nearPcm = synthesizeSpeechLikeSignal(1600, { amplitude: 0.24, presenceGain: 0.42 });
  const nearMetrics = computePcmSegmentMetrics([nearPcm], SAMPLE_RATE, {
    quietFloorDb: -60,
    ambientSourceDb: -56,
    speechMs: 1400,
    startedAtEpochMs: Date.now() - 1600,
    endedAtEpochMs: Date.now(),
    startedDuringTts: false,
  });

  let modelCalls = 0;
  let memoryWrites = 0;
  let toolCalls = 0;
  let receivedTranscript = '';
  let receivedReply = '';

  const service = new JarvisStreamService();
  const internal = service as any;
  internal.hasNvidia = true;
  internal.loadKeys = async () => {};
  internal.speakTextFallback = async () => true;
  internal.orbMemory.remember = () => {
    memoryWrites += 1;
  };
  internal.getStreamResponse = async function* () {
    modelCalls += 1;
    yield { text: 'De fato, o ambiente está bastante calmo, senhor.' };
  };

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      voiceStatus: async () => ({ ownerEnrolled: true, verifyThreshold: 0.8 }),
      transcribeAudio: async (_buf: ArrayBuffer, _mode: string, hints: any) => {
        receivedTranscript = PHRASE;
        return {
          success: true,
          text: PHRASE,
          provider: 'whisper-local',
          latencyMs: 320,
          speakerVerification: hints?.passiveSpeakerCheck
            ? {
                verified: true,
                vault_id: 'owner',
                ownerEnrolled: true,
                score: 0.91,
                threshold: 0.8,
                role: 'owner',
                speaker: 'Ricardo',
              }
            : undefined,
        };
      },
    },
  };

  const preNear = orbAudioGate.evaluatePreStt(nearMetrics, false);
  assert.equal(preNear.acceptForStt, true, `Fala próxima deve passar no pré-portão (activeDb=${nearMetrics.activeDb}, presence=${nearMetrics.directPresenceRatio})`);

  await service.streamAudioQuery(
    new Blob([downsampleAndEncodeWav([nearPcm], SAMPLE_RATE)], { type: 'audio/wav' }),
    {
      onToolCall: () => { toolCalls += 1; },
      onComplete: (txt) => { receivedReply = txt; },
    },
    { manualSession: true, localOnly: true, text: '', metrics: nearMetrics }
  );

  assert.equal(receivedTranscript, PHRASE);
  assert.equal(modelCalls, 1, 'Fala próxima válida deve acionar o modelo 1 vez');
  assert.equal(orbAudioGate.getStats().speechDetectedCount, 1);
  assert.equal(orbAudioGate.getStats().acceptedRequestCount, 1);
  assert.ok(receivedReply.includes('calmo'));
  console.log('  ✅ [PASS] Cenário 1: Mesma frase perto do microfone foi aceita (1 pedido, 1 resposta)');

  // -------------------------------------------------------------------------
  // Cenário 2: Mesma frase reproduzida pela TV sozinha (far-field) -> rejeitada
  // -------------------------------------------------------------------------
  orbAudioGate.resetStats();
  modelCalls = 0;
  memoryWrites = 0;
  toolCalls = 0;
  receivedReply = '';
  let onboardingTriggered = false;
  internal.processSpeakerOnboardingTurn = async () => {
    onboardingTriggered = true;
    return { handled: false };
  };

  const tvFarPcm = synthesizeSpeechLikeSignal(1600, {
    amplitude: 0.036,
    presenceGain: 0.09,
    roomCompression: true,
  });
  // Simula fonte de TV contínua: ambientSourceDb próximo ao próprio nível médio ativo da TV
  const tvFarMetrics = computePcmSegmentMetrics([tvFarPcm], SAMPLE_RATE, {
    quietFloorDb: -60,
    ambientSourceDb: -36.5,
    speechMs: 1400,
    startedAtEpochMs: Date.now() - 1600,
    endedAtEpochMs: Date.now(),
    startedDuringTts: false,
  });

  // 2A. Pré-portão (mesmo sem biometria cadastrada) deve diferenciar som/fala de pedido
  const preTv = orbAudioGate.evaluatePreStt(tvFarMetrics, false);
  assert.equal(preTv.acceptForStt, false, `TV distante sozinha deve ser barrada no pré-portão (activeDb=${tvFarMetrics.activeDb}, snrAmb=${tvFarMetrics.snrOverAmbientDb}, presence=${tvFarMetrics.directPresenceRatio})`);
  assert.equal(preTv.reason, 'rejected_background');
  assert.equal(orbAudioGate.getStats().speechDetectedCount, 1);
  assert.equal(orbAudioGate.getStats().acceptedRequestCount, 0);
  assert.equal(orbAudioGate.getStats().rejectedBackgroundCount, 1);

  // 2B. Mesmo que TV mais alta passe do pré-portão, verificação passiva rejeita SEM pedir identificação nem chamar LLM/memória
  const loudTvMetrics = computePcmSegmentMetrics(
    [synthesizeSpeechLikeSignal(1600, { amplitude: 0.09, presenceGain: 0.14, roomCompression: true })],
    SAMPLE_RATE,
    {
      quietFloorDb: -60,
      ambientSourceDb: -39,
      speechMs: 1400,
      startedAtEpochMs: Date.now() - 1600,
      endedAtEpochMs: Date.now(),
      startedDuringTts: false,
    }
  );
  (globalThis as any).window.electronAPI.transcribeAudio = async () => ({
    success: true,
    text: PHRASE,
    provider: 'whisper-local',
    latencyMs: 300,
    speakerVerification: {
      verified: false,
      ownerEnrolled: true,
      score: 0.42,
      threshold: 0.8,
      role: 'unknown',
      speaker: 'Desconhecido',
    },
  });

  await service.streamAudioQuery(
    new Blob([downsampleAndEncodeWav([tvFarPcm], SAMPLE_RATE)], { type: 'audio/wav' }),
    {
      onToolCall: () => { toolCalls += 1; },
      onComplete: (txt) => { receivedReply = txt; },
    },
    { manualSession: true, localOnly: true, text: '', metrics: loudTvMetrics }
  );

  assert.equal(modelCalls, 0, 'TV sozinha NUNCA pode chamar o modelo');
  assert.equal(memoryWrites, 0, 'TV sozinha NUNCA pode gravar em memória');
  assert.equal(toolCalls, 0, 'TV sozinha NUNCA pode executar ferramentas');
  assert.equal(onboardingTriggered, false, 'TV sozinha NUNCA pode pedir identificação');
  assert.equal(receivedReply, '', 'TV sozinha não deve gerar pergunta nem resposta');
  assert.equal(orbAudioGate.getStats().acceptedRequestCount, 0);
  console.log('  ✅ [PASS] Cenário 2: Mesma frase pela TV foi rejeitada sem modelo, ação, memória ou identificação');

  // -------------------------------------------------------------------------
  // Cenário 3: TV ligada + fala do usuário juntas (e barge-in durante Jarvis falando)
  // -------------------------------------------------------------------------
  orbAudioGate.resetStats();
  modelCalls = 0;
  receivedReply = '';
  const tvBed = synthesizeSpeechLikeSignal(1600, {
    amplitude: 0.032,
    presenceGain: 0.09,
    roomCompression: true,
  });
  const userVoice = synthesizeSpeechLikeSignal(1600, {
    amplitude: 0.25,
    presenceGain: 0.42,
  });
  const mixed = new Float32Array(tvBed.length);
  for (let i = 0; i < tvBed.length; i++) mixed[i] = tvBed[i] + userVoice[i];

  const mixedMetrics = computePcmSegmentMetrics([mixed], SAMPLE_RATE, {
    quietFloorDb: -58,
    ambientSourceDb: -34,
    speechMs: 1450,
    startedAtEpochMs: Date.now() - 1600,
    endedAtEpochMs: Date.now(),
    startedDuringTts: true,
    ttsOutputRms: 0.08,
  });

  // Fala aceita sem reconhecimento usa a resposta restrita, sem histórico de proprietário.
  let restrictedCalls=0;
  (globalThis as any).window.electronAPI.completeModel = async (request:any)=>{
    restrictedCalls++;
    modelCalls++;
    assert.equal(request.messages.length,2);
    assert.match(request.messages[0].content,/Sem acesso a dados pessoais/);
    return {text:'Posso ajudar, senhor.'};
  };
  // Usuário falando com TV ligada e leve queda no score biométrico (0.71 vs 0.80) ainda é aceito pelo primeiro plano nítido!
  (globalThis as any).window.electronAPI.transcribeAudio = async () => ({
    success: true,
    text: 'Pare, na verdade quero o resumo de hoje.',
    provider: 'whisper-local',
    latencyMs: 310,
    speakerVerification: {
      verified: false,
      ownerEnrolled: true,
      score: 0.71,
      threshold: 0.8,
      role: 'unknown',
      speaker: 'Desconhecido',
    },
  });

  assert.equal(orbAudioGate.evaluatePreStt(mixedMetrics, true).acceptForStt, true);
  await service.streamAudioQuery(
    new Blob([downsampleAndEncodeWav([mixed], SAMPLE_RATE)], { type: 'audio/wav' }),
    {
      onComplete: (txt) => { receivedReply = txt; },
    },
    { manualSession: true, localOnly: true, wasBargeIn: true, text: '', metrics: mixedMetrics }
  );
  assert.equal(restrictedCalls,1);
  assert.equal(modelCalls, 1, 'Fala próxima do usuário com TV ligada e barge-in deve ser aceita');
  assert.equal(onboardingTriggered, false, 'Não deve forçar nova identificação');
  assert.equal(orbAudioGate.getStats().acceptedRequestCount, 1);
  console.log('  ✅ [PASS] Cenário 3: TV + fala próxima juntas e barge-in aceitos sem nova identificação');

  // -------------------------------------------------------------------------
  // Cenário 4: Áudio do próprio Jarvis (TTS) sozinho — frase curta e STT lento (>2.5s)
  // -------------------------------------------------------------------------
  orbAudioGate.resetStats();
  modelCalls = 0;
  memoryWrites = 0;
  receivedReply = '';
  const ttsStart = Date.now() - 5500;
  const ttsEnd = Date.now() - 3200; // Encerrou há mais de 2.4s (antes o anti-eco falhava!)
  internal.recordSpokenOutputForEcho('Claro, senhor. Está tudo pronto por aqui.', ttsStart, ttsEnd);

  const echoMetrics = computePcmSegmentMetrics([nearPcm], SAMPLE_RATE, {
    quietFloorDb: -58,
    ambientSourceDb: -52,
    speechMs: 900,
    startedAtEpochMs: ttsStart + 200,
    endedAtEpochMs: ttsEnd,
    startedDuringTts: true,
    ttsOutputRms: 0.16,
  });

  // 4A. Se não houve barge-in confirmado, o pré-portão barra eco durante TTS imediatamente
  const preEcho = orbAudioGate.evaluatePreStt(echoMetrics, false);
  assert.equal(preEcho.acceptForStt, false);
  assert.equal(preEcho.reason, 'rejected_tts_echo');

  // 4B. Mesmo que passasse pelo pré-portão com transcrição curta e STT lento (>2.4s), o pós-portão descarta eco
  (globalThis as any).window.electronAPI.transcribeAudio = async () => ({
    success: true,
    text: 'Claro, senhor.',
    provider: 'whisper-local',
    latencyMs: 2900,
    speakerVerification: {
      verified: true,
      ownerEnrolled: true,
      score: 0.9,
      threshold: 0.8,
      role: 'owner',
    },
  });
  await service.streamAudioQuery(
    new Blob([downsampleAndEncodeWav([nearPcm], SAMPLE_RATE)], { type: 'audio/wav' }),
    { onComplete: (txt) => { receivedReply = txt; } },
    { manualSession: true, localOnly: true, wasBargeIn: true, text: '', metrics: echoMetrics }
  );
  assert.equal(modelCalls, 0, 'Eco curto do próprio TTS jamais pode acionar o modelo');
  assert.equal(memoryWrites, 0, 'Eco curto do próprio TTS jamais pode gravar em memória');
  assert.equal(receivedReply, '');
  assert.ok(orbAudioGate.getStats().rejectedTtsEchoCount >= 2);
  console.log('  ✅ [PASS] Cenário 4: Eco do próprio TTS (curto e com STT > 2.5s) descartado');

  // -------------------------------------------------------------------------
  // Cenário 5: OrbSessionController bloqueia segmento de TV antes do STT
  // -------------------------------------------------------------------------
  const localGate = new OrbAudioGate();
  let streamAudioCalls = 0;
  let capturedCb: ContinuousSessionCallbacks | null = null;
  const ctrl = new OrbSessionController({
    audioGate: localGate,
    recorder: {
      startContinuousSession: async (cb) => {
        capturedCb = cb;
        return true;
      },
      stopContinuousSession: () => { capturedCb = null; },
      cancel: () => {},
      hasLiveMicrophoneTrack: true,
    },
    wakeWord: {
      setManualSessionActive: () => {},
      setOrbModeSuspended: () => {},
      isCapturingMicrophone: false,
    },
    streamService: {
      turnNumber: 1,
      isTurnInFlight: false,
      getCurrentQuery: () => '',
      registerInterruption: () => {},
      stopCurrent: () => {},
      streamQuery: async () => {},
      streamAudioQuery: async () => {
        streamAudioCalls += 1;
      },
    },
  });
  await ctrl.startSession();
  capturedCb!.onSoundDetected?.(-38);
  capturedCb!.onSpeechStart?.();
  capturedCb!.onSegmentReady(
    new Blob([new Uint8Array(14000)], { type: 'audio/wav' }),
    1000,
    false,
    performance.now(),
    tvFarMetrics
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(streamAudioCalls, 0, 'Segmento de TV não deve disparar streamAudioQuery no OrbSessionController');
  assert.equal(ctrl.phase, 'awaiting_speech', 'Após descartar TV, Orb continua aguardando fala em awaiting_speech');
  const stats = ctrl.getGateStats();
  assert.equal(stats.soundDetectedCount, 1);
  assert.equal(stats.speechDetectedCount, 1);
  assert.equal(stats.rejectedBackgroundCount, 1);
  assert.equal(stats.acceptedRequestCount, 0);
  ctrl.stopSession();
  ctrl.dispose();
  console.log('  ✅ [PASS] Cenário 5: OrbSessionController diferencia som/fala/pedido e volta para awaiting_speech');

  console.log('\n🎉 ETAPA 1 VALIDADA: TODOS OS CENÁRIOS DE TV, FALA MISTA E ECO DO TTS PASSARAM!');
}

runTests().catch((err) => {
  console.error('❌ FALHA NA ETAPA 1:', err);
  process.exit(1);
});
