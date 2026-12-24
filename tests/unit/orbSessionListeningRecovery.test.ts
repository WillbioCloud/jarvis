import assert from 'node:assert/strict';
import * as http from 'node:http';
import { VoiceRecorder, downsampleAndEncodeWav } from '../../src/services/voiceRecorder';
import { OrbSessionController } from '../../src/services/orbSessionController';
import { OrbAudioGate, computePcmSegmentMetrics } from '../../src/services/orbAudioGate';
import { LocalSttService } from '../../electron/localStt';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import type { StreamCallbacks } from '../../src/services/geminiStream';

function makeSpeechFloat48k(samplesCount: number, amplitude: number, offset = 0): Float32Array {
  const out = new Float32Array(samplesCount);
  for (let i = 0; i < samplesCount; i++) {
    const t = (offset + i) / 48000;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4.5 * t);
    out[i] =
      amplitude *
      env *
      (0.55 * Math.sin(2 * Math.PI * 165 * t) +
        0.30 * Math.sin(2 * Math.PI * 330 * t) +
        0.25 * Math.sin(2 * Math.PI * 2650 * t));
  }
  return out;
}

function createSilentWav16k(durationMs = 600): ArrayBuffer {
  const numSamples = Math.floor((16000 * durationMs) / 1000);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

async function run() {
  console.log('=== TESTES DE RECUPERAÇÃO DE ESCUTA, ESTADO HONESTO E DIAGNÓSTICO DO ORB ===\n');

  const savedDescriptors = Object.getOwnPropertyDescriptors(globalThis);
  const globals = globalThis as any;

  let simNow = 0;
  let currentAmp = 0;
  let vocalSpectrum = false;
  let tickFn: (() => void) | null = null;
  let scriptNode: any = null;
  const createdTracks: Array<{ id: number; readyState: string; stop: () => void; triggerEnded: () => void }> = [];

  const dummyNode = { connect() {}, disconnect() {} };
  class MockAudioContext {
    sampleRate = 48000;
    state = 'running';
    createMediaStreamSource() { return dummyNode; }
    createGain() { return { ...dummyNode, gain: { value: 0 } }; }
    createScriptProcessor() {
      scriptNode = { ...dummyNode, onaudioprocess: null };
      return scriptNode;
    }
    createAnalyser() {
      return {
        ...dummyNode,
        fftSize: 1024,
        frequencyBinCount: 512,
        minDecibels: -100,
        maxDecibels: -30,
        getFloatTimeDomainData(buf: Float32Array) {
          const sig = currentAmp > 0 ? makeSpeechFloat48k(buf.length, currentAmp) : new Float32Array(buf.length);
          buf.set(sig);
        },
        getByteTimeDomainData(buf: Uint8Array) {
          buf.fill(Math.min(255, Math.max(0, Math.round(128 + currentAmp * 127))));
        },
        getByteFrequencyData(buf: Uint8Array) {
          buf.fill(0);
          if (vocalSpectrum && currentAmp > 0) {
            // Harmônicos vocais (180–3500 Hz) proporcionais à amplitude real, 0 nos bins silenciosos > 4kHz
            const binVal = Math.max(40, Math.min(250, Math.round(255 * ((20 * Math.log10(Math.max(currentAmp, 1e-4)) + 100) / 70))));
            buf.fill(binVal, 3, 18);
            buf.fill(Math.max(25, binVal - 25), 50, 75);
          }
        },
      };
    }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
  }

  let secretPhraseCounter = 0;
  let visualizerOutputLevel = 0;
  let activeCallbacks = null as StreamCallbacks | null;
  const invokeAudioEnd = () => activeCallbacks?.onAudioEnd?.();
  const completedQueries: string[] = [];
  let interruptedCount = 0;

  const gate = new OrbAudioGate();
  const recorder = new VoiceRecorder();
  const mockStreamService = {
    turnNumber: 0,
    isTurnInFlight: false,
    getCurrentQuery: () => '',
    getOutputLevel: () => visualizerOutputLevel,
    stopCurrent() {
      this.turnNumber += 1;
      this.isTurnInFlight = false;
      visualizerOutputLevel = 0;
    },
    async checkOverlap() {return 'incisiva'},
    registerInterruption() {
      interruptedCount += 1;
      this.stopCurrent();
    },
    async streamQuery(q: string, cb: StreamCallbacks) {
      this.turnNumber += 1;
      cb.onComplete?.('Pois não, senhor.', q);
      cb.onAudioStart?.();
      cb.onAudioEnd?.();
    },
    async streamAudioQuery(blob: Blob | null, cb: StreamCallbacks, wake?: any) {
      this.turnNumber += 1;
      this.isTurnInFlight = true;
      activeCallbacks = cb;
      if (!blob) {
        this.isTurnInFlight = false;
        cb.onAudioEnd?.();
        return;
      }
      secretPhraseCounter += 1;
      const secretText = `FRASE_PRIVADA_SECRETA_${secretPhraseCounter}`;
      const post = gate.evaluatePostStt({
        transcript: secretText,
        metrics: wake?.metrics,
        isEcho: false,
        passiveSpeaker: {
          verified: false,
          ownerEnrolled: true,
          score: 0.62,
          threshold: 0.80,
          role: 'unknown',
        },
      });
      if (!post.accept) {
        this.isTurnInFlight = false;
        cb.onAudioEnd?.();
        return;
      }
      completedQueries.push(secretText);
      cb.onTranscriptDetected?.(secretText);
      cb.onComplete?.('Entendido, senhor.', secretText);
      cb.onAudioStart?.();
      visualizerOutputLevel = 0.88; // Simula nível alto real do visualizador (0..1 dB bins)
      this.isTurnInFlight = false;
    },
  };

  const ctrl = new OrbSessionController({
    recorder,
    audioGate: gate,
    wakeWord: { setManualSessionActive() {}, setOrbModeSuspended() {}, isCapturingMicrophone: false },
    streamService: mockStreamService,
  });

  try {
    Object.defineProperty(globals, 'performance', { configurable: true, value: { now: () => simNow } });
    Object.defineProperty(globals, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => {
            const endedListeners: Array<() => void> = [];
            const tr = {
              id: createdTracks.length + 1,
              readyState: 'live',
              muted: false,
              addEventListener(ev: string, fn: () => void) {
                if (ev === 'ended') endedListeners.push(fn);
              },
              stop() { this.readyState = 'ended'; },
              triggerEnded() {
                this.readyState = 'ended';
                endedListeners.forEach((fn) => fn());
              },
            };
            createdTracks.push(tr);
            return { getTracks: () => [tr], getAudioTracks: () => [tr] };
          },
        },
      },
    });
    globals.window = {
      AudioContext: MockAudioContext,
      dispatchEvent: () => {},
      electronAPI: {
        cancelOrbStt: () => {},
        previewOrbSpeech: async () => 'TEXTO_PARCIAL_PRIVADO',
      },
    };
    globals.setInterval = (fn: () => void) => { tickFn = fn; return 101; };
    globals.clearInterval = () => { tickFn = null; };

    let stationary = false;
    const advance = async (ticks: number, amp: number, vocal = amp > 0, deliverPcm = true) => {
      currentAmp = amp;
      vocalSpectrum = vocal;
      for (let i = 0; i < ticks; i++) {
        simNow += 40;
        if (deliverPcm && i % 2 === 0 && scriptNode?.onaudioprocess) {
          const pcm = stationary ? Float32Array.from({length:4096}, (_,n) => amp*Math.sin(2*Math.PI*n/120)) : amp > 0 ? makeSpeechFloat48k(4096, amp, i * 2048) : new Float32Array(4096);
          scriptNode.onaudioprocess({ inputBuffer: { getChannelData: () => pcm } });
        }
        tickFn?.();
        await Promise.resolve();
        await Promise.resolve();
      }
    };

    // 1. Ligar -> Desligar -> Ligar: não deixa captura antiga ativa
    await ctrl.startSession();
    ctrl.stopSession();
    await ctrl.startSession();
    assert.equal(createdTracks[0].readyState, 'ended', '1ª track deve estar encerrada');
    assert.equal(createdTracks[1].readyState, 'live', 'Apenas a track atual deve estar viva');
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 1, 'Exatamente 1 captura física ativa');
    console.log('  ✅ [PASS] Ligar -> desligar -> ligar mantém apenas 1 captura física ativa');

    // 2. Frase curta -> silêncio -> nova frase
    await advance(20, 0);
    let seed = 21;
    const noise = Float32Array.from({length:48000}, (_,i) => {
      seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
      return (seed/2147483648 - 1) * (i % 9600 < 4800 ? .014 : .028);
    });
    const noisy = computePcmSegmentMetrics([noise],48000,{quietFloorDb:-80,ambientSourceDb:-70,
      speechMs:1000,startedAtEpochMs:0,endedAtEpochMs:1000,startedDuringTts:false});
    assert.equal(gate.evaluatePreStt(noisy,false).acceptForStt,false);
    stationary = true;
    await advance(34, .011, true);
    assert.equal(ctrl.getSnapshot().transcript, '');
    await advance(32, 0);
    await advance(28, .08, true, false);
    await advance(30, 0);
    assert.equal(completedQueries.length, 0);
    assert.equal(ctrl.getDiagnosticSummary().whisperFinalEntered, 0);
    assert.equal(interruptedCount, 0);
    stationary = false;
    console.log('PASS silêncio, tom contínuo e leitura sem PCM não iniciam turno');
    await advance(26, 0.08); // ~1.04s de fala normal sem AGC
    assert.equal(ctrl.getSnapshot().transcript, '', 'Uma hipótese parcial não é uma legenda confirmada');
    await advance(28, 0);    // pausa finaliza turno 1
    assert.equal(completedQueries.length, 1, 'Turno 1 curto deve ser aceito');
    assert.equal(ctrl.phase, 'speaking');

    // Finaliza TTS do Turno 1 após vazar som de alto-falante no microfone
    await advance(45, 0.03, true); // 1.8s de bleed do TTS durante speaking com visualizerOutputLevel=0.88!
    visualizerOutputLevel = 0;
    invokeAudioEnd();
    assert.equal(ctrl.phase, 'awaiting_speech');

    // 3. Fala imediata após resposta de voz (voz suave em sala silenciosa, sem esperar 5s!)
    await advance(5, 0);
    await advance(28, 0.021, true); // fala suave pós-TTS
    await advance(28, 0);
    assert.equal(completedQueries.length, 2, 'Fala logo após resposta de voz NÃO pode sumir por piso envenenado');
    console.log('  ✅ [PASS] Fala após silêncio e logo após resposta de voz transcreve sem espera de 5s');

    // 4. Barge-in durante TTS mesmo com getOutputLevel() = 0.88!
    assert.equal(ctrl.phase, 'speaking');
    visualizerOutputLevel = 0.88;
    stationary = true;
    await advance(26, .10, true);
    await advance(32, 0);
    assert.equal(interruptedCount, 0);
    assert.equal(ctrl.phase, 'speaking');
    stationary = false;
    await advance(14, 0.14, true); // 560ms de fala de primeiro plano interrompendo TTS
    assert.equal(interruptedCount, 0, 'O VAD sozinho não interrompe');
    assert.equal(ctrl.phase, 'speaking');
    await advance(28, 0);
    assert.equal(interruptedCount, 1, 'Barge-in confirmado interrompe TTS mesmo com getOutputLevel() alto');
    assert.equal(completedQueries.length, 3, 'Turno de barge-in deve ser transcrito e aceito');
    console.log('  ✅ [PASS] Interrupção de TTS (barge-in) corta áudio e transcreve turno seguinte');

    // 5. Fala iniciada nos últimos 200ms do TTS e continuada após fim do TTS (promoted_post_tts)
    assert.equal(ctrl.phase, 'speaking');
    await advance(6, 0.12, true); // 240ms ainda em speaking (< 400ms de barge-in)
    visualizerOutputLevel = 0;
    invokeAudioEnd(); // TTS acaba no meio da frase do usuário!
    await advance(20, 0.12, true); // Usuário continua falando por mais 800ms
    await advance(28, 0);
    assert.equal(completedQueries.length, 4, 'Fala iniciada no fim do TTS e continuada após o término NÃO pode sumir');
    visualizerOutputLevel = 0;
    invokeAudioEnd();

    // 6. Troca de foco pro HUD e retorno ao Orb
    ctrl.syncAppMode('hud');
    await advance(10, 0);
    ctrl.syncAppMode('orb');
    await advance(25, 0.09, true);
    await advance(28, 0);
    assert.equal(completedQueries.length, 5, 'Fala após troca de foco HUD <-> Orb deve continuar transcrevendo');
    visualizerOutputLevel = 0;
    invokeAudioEnd();
    console.log('  ✅ [PASS] Fala na transição de fim do TTS e após troca de foco pro HUD preservadas');

    // 7. Privacidade do diagnóstico por sessão: NENHUM texto ou áudio gravado
    const diag = ctrl.getDiagnosticSummary();
    const diagJson = JSON.stringify(diag);
    assert.ok(!diagJson.includes('FRASE_PRIVADA_SECRETA'), 'Diagnóstico JAMAIS pode gravar texto transcrito final');
    assert.ok(!diagJson.includes('TEXTO_PARCIAL_PRIVADO'), 'Diagnóstico JAMAIS pode gravar texto de parcial');
    assert.ok(diag.micOpenedCount >= 1);
    assert.ok(diag.pcmHeartbeats >= 1);
    assert.ok(diag.whisperPartialDelivered >= 1);
    assert.ok(diag.whisperFinalDelivered >= 5);
    console.log('  ✅ [PASS] Diagnóstico de sessão completo sem armazenar nenhum áudio ou texto');

    // 8. Parada real da captura (sem blocos PCM / track encerrada): estado honesto + retomada sem 2º microfone
    createdTracks[createdTracks.length - 1].triggerEnded();
    assert.equal(ctrl.sessionActive, false, 'Quando a captura para de verdade, sessionActive deve refletir false honestamente');
    assert.equal(ctrl.phase, 'off', 'Fase deve sair de Escutando para off');
    assert.match(ctrl.getSnapshot().statusHint || '', /Captura pausada/i, 'Deve exibir dica honesta de retomada');
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 0, 'Track morta deve ser liberada imediatamente');

    // Retomar com 1 clique abre exatamente 1 novo microfone
    await ctrl.toggleSession();
    assert.equal(ctrl.sessionActive, true);
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 1, 'Retomar captura não pode abrir segundo microfone');
    ctrl.stopSession();
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 0);
    console.log('  ✅ [PASS] Parada real de captura exibe estado honesto e retoma com dono único do microfone');
  } finally {
    ctrl.stopSession();
    ctrl.dispose();
    for (const k of ['performance', 'navigator', 'window', 'setInterval', 'clearInterval']) {
      if (savedDescriptors[k]) Object.defineProperty(globals, k, savedDescriptors[k]);
      else delete globals[k];
    }
  }

  // 9. cancelOrb() em transcrição final NÃO reinicia whisper-server.exe saudável, nem chamada não-Orb mata o Small
  let serverStops = 0;
  const stubServer = http.createServer((req, res) => {
    if (req.url !== '/inference') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    req.resume();
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'Olá, Jarvis.' }));
    }, 120);
  });
  await new Promise<void>((r) => stubServer.listen(0, '127.0.0.1', r));
  const port = (stubServer.address() as any).port;
  const prevPort = process.env.LOCAL_WHISPER_PORT;
  const prevMinLarge = process.env.LOCAL_STT_MIN_FREE_RAM_MB;
  process.env.LOCAL_WHISPER_PORT = String(port);
  process.env.LOCAL_STT_MIN_FREE_RAM_MB = '999999';

  const stt = new LocalSttService();
  const origStop = stt.stopServer.bind(stt);
  stt.stopServer = () => {
    serverStops += 1;
    origStop();
  };
  (stt as any).serverProcess = {
    pid: 888888,
    killed: false,
    exitCode: null,
    signalCode: null,
    once: (_ev: string, cb: () => void) => setTimeout(cb, 5),
    kill() { this.killed = true; this.exitCode = 0; },
  };
  (stt as any).serverReady = true;
  (stt as any).orbProfile = true;

  try {
    const wav = createSilentWav16k(600);
    const inFlightFinal = stt.transcribeBuffer(wav, { orb: true, partial: false });
    await new Promise((r) => setTimeout(r, 25));
    stt.cancelOrb();
    const cancelledRes = await inFlightFinal;
    assert.equal(cancelledRes.skipped, true, 'Chamador cancelado deve ser liberado imediatamente');
    assert.equal(serverStops, 0, 'cancelOrb() NÃO deve matar whisper-server.exe saudável');

    // Chamada não-Orb (ex: HUD/WakeWord) quando RAM não comporta Large reutiliza o Small residente sem matá-lo
    const nonOrbRes = await stt.transcribeBuffer(wav, { orb: false });
    assert.equal(nonOrbRes.success, true);
    assert.equal(serverStops, 0, 'Chamada não-Orb com RAM restrita não deve derrubar o Small residente');

    // Política localOnly segue sem chamar Groq
    let groqInvoked = false;
    const strictRes = await executeModeAwareStt(wav, {
      mode: 'active',
      localOnly: true,
      allowCloudSttFallback: false,
      hasGroqKey: true,
      whisperLocalReady: true,
      tryWhisperLocal: async () => ({ success: false, reason: 'timeout', error: 'timeout' }),
      tryGroq: async () => { groqInvoked = true; return { ok: true, text: 'Groq', reason: 'vazio' }; },
    });
    assert.equal(groqInvoked, false, 'Groq permanece desativado como fallback automático');
    assert.equal(strictRes.sttRes.ok, false);
    console.log('  ✅ [PASS] cancelOrb e chamadas não-Orb preservam servidor Small saudável; Groq permanece desativado');
  } finally {
    if (prevPort === undefined) delete process.env.LOCAL_WHISPER_PORT;
    else process.env.LOCAL_WHISPER_PORT = prevPort;
    if (prevMinLarge === undefined) delete process.env.LOCAL_STT_MIN_FREE_RAM_MB;
    else process.env.LOCAL_STT_MIN_FREE_RAM_MB = prevMinLarge;
    (stt as any).serverProcess = null;
    await new Promise<void>((r) => stubServer.close(() => r()));
  }

  // 10. TV sozinha e eco de TTS sozinho continuam barrados
  const checkGate = new OrbAudioGate();
  const tvPcm = makeSpeechFloat48k(48000, 0.032);
  const tvMetrics = computePcmSegmentMetrics([tvPcm], 48000, {
    quietFloorDb: -60,
    ambientSourceDb: -34.5,
    speechMs: 1000,
    startedAtEpochMs: Date.now() - 1000,
    endedAtEpochMs: Date.now(),
    startedDuringTts: false,
  });
  assert.equal(checkGate.evaluatePreStt(tvMetrics, false).acceptForStt, false, 'TV sozinha barrada no pré-portão');

  const ttsEchoMetrics = computePcmSegmentMetrics([makeSpeechFloat48k(48000, 0.12)], 48000, {
    quietFloorDb: -60,
    ambientSourceDb: -58,
    speechMs: 900,
    startedAtEpochMs: Date.now() - 900,
    endedAtEpochMs: Date.now(),
    startedDuringTts: true,
    ttsOutputRms: 0.5,
  });
  assert.equal(checkGate.evaluatePreStt(ttsEchoMetrics, false).acceptForStt, false, 'TTS sozinho barrado no pré-portão');
  assert.equal(
    checkGate.evaluatePostStt({ transcript: 'Claro, senhor.', metrics: ttsEchoMetrics, isEcho: true }).accept,
    false,
    'Eco lexical do TTS barrado no pós-portão'
  );
  console.log('  ✅ [PASS] TV sozinha e TTS sozinho nunca abrem turnos\n');
  console.log('🎉 TODOS OS TESTES DE RECUPERAÇÃO DE ESCUTA DO ORB PASSARAM COM 100% DE SUCESSO!');
}

run().catch((err) => {
  console.error('❌ Falha em orbSessionListeningRecovery.test.ts:', err);
  process.exit(1);
});
