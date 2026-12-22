import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  speakLocalTts,
  speakPocketTts,
  resetPocketTtsCacheForTesting,
  setLocalTtsMockForTesting,
  setPocketTtsMockForTesting,
} from '../../electron/localTts';
import { LoggerService, formatTurnTelemetryLine, TurnTelemetry } from '../../electron/log';
import {
  SpeakerAuthEngine,
  estimateVoiceCharacteristics,
  extractPcmSamples,
  setVoiceprintsPathForTesting,
} from '../../electron/speakerAuth';
import {
  evaluateSpeakerToolPermission,
  resolveSpeakerRole,
} from '../../electron/toolPolicy';
import {
  setHardwareMonitorMockForTesting,
  shouldPausePassiveListening,
  resetPassiveListeningGuardForTesting,
} from '../../electron/hardwareMonitor';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import { saveMemoryToDisk, loadMemoryFromDisk, setMemoryPathForTesting, HARD_MAX_TOTAL_ATOMS } from '../../electron/memory';
import { TtsSink } from '../../src/services/ttsSink';
import { MemoryCompressorService, AmbientObservationBuffer } from '../../src/services/memoryCompressor';
import { WakeWordService } from '../../src/services/wakeWordService';
import { toolRegistry } from '../../src/services/toolRegistry';
import {
  JarvisStreamService,
  extractCleanPersonName,
  classifySpeakerRelation,
} from '../../src/services/geminiStream';

/**
 * Gera WAV PCM 16-bit mono sintético com frequência fundamental F0 e formantes vocais distintos em memória (0 gravações em disco).
 * Usar múltiplos inteiros de F0 mantém o período fundamental T0 exato para autocorrelação, enquanto varia o envelope Mel 192d por locutor.
 */
function createHarmonicWavBuffer(
  f0Hz: number,
  durationMs = 600,
  formantHarmonics: Array<[number, number]> = [
    [2, 0.45],
    [3, 0.22],
  ],
  sampleRate = 16000
): Buffer {
  const sampleCount = Math.floor((durationMs / 1000) * sampleRate);
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  const normDenom = 1 + formantHarmonics.reduce((acc, [, amp]) => acc + Math.abs(amp), 0);

  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleRate;
    let sum = Math.sin(2 * Math.PI * f0Hz * t);
    for (const [mult, amp] of formantHarmonics) {
      sum += amp * Math.sin(2 * Math.PI * (mult * f0Hz) * t);
    }
    const val = sum / normDenom;
    const int16 = Math.max(-32768, Math.min(32767, Math.round(val * 26000)));
    buf.writeInt16LE(int16, 44 + i * 2);
  }
  return buf;
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/**
 * Inicia servidor HTTP mock do Kyutai Pocket TTS v2.0 tentando primeiro a porta 8030
 */
async function startMockPocketServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; port: number; url: string }> {
  const tryListen = (port: number) =>
    new Promise<{ server: http.Server; port: number }>((resolve, reject) => {
      const srv = http.createServer(handler);
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        const addr = srv.address() as { port: number };
        resolve({ server: srv, port: addr.port });
      });
    });

  try {
    const res8030 = await tryListen(8030);
    return { ...res8030, url: `http://127.0.0.1:${res8030.port}/v1/audio/speech` };
  } catch {
    const resDynamic = await tryListen(0);
    return { ...resDynamic, url: `http://127.0.0.1:${resDynamic.port}/v1/audio/speech` };
  }
}

async function runStage14Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 14: ESCUTA CONTÍNUA 24/7, CONSCIÊNCIA SOCIAL DA CASA,');
  console.log('   IDENTIFICAÇÃO EM 2 PERGUNTAS, POCKET TTS LOCAL & TELEMETRIA LIMPA POR TURNO');
  console.log('================================================================================\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stage14-'));
  const origPocketUrl = process.env.LOCAL_POCKET_TTS_URL;
  const origPreferPocket = process.env.PREFER_LOCAL_POCKET_TTS;
  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;

  const memStorage: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
    setItem: (k: string, v: string) => {
      memStorage[k] = String(v);
    },
    removeItem: (k: string) => {
      delete memStorage[k];
    },
    clear: () => {
      for (const k of Object.keys(memStorage)) delete memStorage[k];
    },
  };

  try {
    // =========================================================================
    // TESTE 1: Pocket TTS Local (Porta 8030) + Fallback Piper + Telemetria Limpa
    // =========================================================================
    console.log('--- TESTE 1: Kyutai Pocket TTS v2.0 Local (Porta 8030), Fallback Piper & Telemetria Limpa ---');
    setLocalTtsMockForTesting(null);
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();

    let receivedPocketPayloads: any[] = [];
    const syntheticPocketWav = createHarmonicWavBuffer(180, 120);

    const mockPocket = await startMockPocketServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', engine: 'kyutai-pocket-tts-v2-onnx' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/audio/speech') {
        let body = '';
        req.on('data', (c) => {
          body += c.toString('utf8');
        });
        req.on('end', () => {
          try {
            receivedPocketPayloads.push(JSON.parse(body));
          } catch {}
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          res.end(syntheticPocketWav);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    process.env.LOCAL_POCKET_TTS_URL = mockPocket.url;
    delete process.env.PREFER_LOCAL_POCKET_TTS;

    let openRouterCalled = false;
    (globalThis as any).window = {
      electronAPI: {
        speakPocketTts: (txt: string, opts?: any) => speakPocketTts(txt, opts),
        speakOpenRouterTts: async () => {
          openRouterCalled = true;
          return {
            success: true,
            provider: 'openrouter_s2_pro',
            status: 200,
            audioBase64: syntheticPocketWav.toString('base64'),
            mimeType: 'audio/wav',
            durationMs: 250,
          };
        },
        speakLocalTts: (txt: string, opts?: any) => speakLocalTts(txt, opts),
      },
    };

    const mockAudioPlayer = {
      init: () => {},
      playAudioBlob: async () => true,
      setOnEnd: (cb: () => void) => cb(),
      markStreamFinished: () => {},
      playing: false,
    };

    const ttsSink = new TtsSink({
      hasOpenRouterTts: true,
      preferLocalPocketTts: true,
      audioPlayer: mockAudioPlayer,
    });
    ttsSink.resetCircuitBreakers();

    // 1.1 Pocket TTS online na porta 8030 -> 1º provedor absoluto (antes mesmo do OpenRouter!)
    const pocketPlay = await ttsSink.speak('Sistemas prontos em baixa latência, senhor.');
    assert.strictEqual(pocketPlay.success, true, 'TtsSink deve sintetizar com sucesso via Pocket TTS local');
    assert.strictEqual(pocketPlay.provider, 'pocket_tts', 'Provedor selecionado deve ser pocket_tts');
    assert.strictEqual(typeof pocketPlay.latencyMs, 'number', 'Deve expor latencyMs exata no retorno');
    assert.strictEqual(openRouterCalled, false, 'OpenRouter NÃO deve ser chamado quando Pocket TTS local está ativo');
    assert.strictEqual(receivedPocketPayloads.length, 1, 'Servidor Pocket TTS deve ter recebido 1 requisição');
    assert.ok(
      String(receivedPocketPayloads[0].voice || '').includes('jarvis_prompt.wav'),
      `Referência vocal deve apontar para jarvis_prompt.wav (recebido: ${receivedPocketPayloads[0].voice})`
    );
    console.log(
      `  ✅ [PASS] Pocket TTS Local (porta ${mockPocket.port}) acionado como 1º provedor em ${pocketPlay.latencyMs}ms com jarvis_prompt.wav`
    );

    // 1.2 Desliga o servidor Pocket TTS -> Sem fallback oculto (sem Piper/SAPI): erro explícito quando ambos falham
    await new Promise<void>((resolve) => mockPocket.server.close(() => resolve()));
    resetPocketTtsCacheForTesting();

    const ttsSinkOffline = new TtsSink({
      hasOpenRouterTts: false,
      preferLocalPocketTts: true,
      audioPlayer: mockAudioPlayer,
    });
    const tFallback0 = Date.now();
    const fallbackPlay = await ttsSinkOffline.speak('Teste sem motores disponíveis, senhor.');
    const fallbackElapsed = Date.now() - tFallback0;
    assert.strictEqual(fallbackPlay.success, false, 'Deve falhar explicitamente quando Pocket TTS e OpenRouter estão indisponíveis (sem Piper/SAPI)');
    assert.ok(
      String(fallbackPlay.error || '').includes('Nenhum fallback oculto acionado') ||
        String(fallbackPlay.error || '').includes('Pocket TTS'),
      `Erro deve explicitar falha real sem fallback oculto (recebido: ${fallbackPlay.error})`
    );
    console.log(
      `  ✅ [PASS] Pocket TTS offline + OpenRouter desabilitado -> falha explícita em ${fallbackElapsed}ms sem fallbacks ocultos`
    );

    // 1.3 XTTS-v2 permanece categoricamente bloqueado
    const xttsBlocked = await speakPocketTts('Teste XTTS', { model: 'xtts_v2' });
    assert.strictEqual(xttsBlocked.success, false, 'XTTS-v2 deve permanecer bloqueado em speakPocketTts');

    // 1.4 Formatação exata da linha única de Telemetria de Turno
    const sampleTelemetry: TurnTelemetry = {
      turnNumber: 14,
      sttProvider: 'groq-whisper',
      sttMs: 390,
      llmProvider: 'nvidia',
      llmModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      llmFirstTokenMs: 640,
      ttsProvider: 'pocket_tts',
      ttsMs: 95,
      firstSpeechMs: 1120,
      speaker: 'Ricardo',
      speakerRole: 'owner',
    };
    const formattedLine = formatTurnTelemetryLine(sampleTelemetry);
    assert.strictEqual(
      formattedLine,
      '[TURN #14] STT: groq-whisper (390ms) → LLM: nvidia/nemotron-3.5-super-vl-120b-a12b (640ms) → TTS: pocket-tts (95ms) | 1ª fala: 1.12s | Locutor: Ricardo (owner)',
      `Formato da linha de telemetria divergiu: ${formattedLine}`
    );

    const testLogger = new LoggerService({ maxEntries: 50 });
    const recordedLine = testLogger.recordTurnTelemetry(sampleTelemetry);
    assert.strictEqual(recordedLine, formattedLine);
    assert.ok(
      testLogger.getTail({ module: 'TURN', limit: 5 }).some((e) => e.message === formattedLine),
      'LoggerService deve registrar a linha única no módulo TURN'
    );
    console.log(`  ✅ [PASS] Telemetria em 1 linha validada: ${formattedLine}`);

    // =========================================================================
    // TESTE 2: Filtro Anti-TV e Hipóteses Acústicas de Vozes na Casa (Zero WAV no SSD)
    // =========================================================================
    console.log('\n--- TESTE 2: Estimativa Acústica F0, Filtro Anti-TV em RAM & Hipótese Consolidada ---');
    const voiceprintsFile = path.join(tmpDir, 'jarvis_voiceprints.json');
    const memoryFile = path.join(tmpDir, 'jarvis_memory.json');
    setVoiceprintsPathForTesting(voiceprintsFile);
    setMemoryPathForTesting(memoryFile);

    const wavMaleOwner = createHarmonicWavBuffer(120, 600, [[2, 0.45], [4, 0.30]]); // ~120 Hz -> adulta_masculina (formantes graves)
    const wavFemaleHousehold = createHarmonicWavBuffer(205, 600, [[4, 0.42], [9, 0.38]]); // ~205 Hz -> adulta_feminina
    const wavChild1 = createHarmonicWavBuffer(300, 600, [[3, 0.48], [6, 0.32]]); // ~300 Hz -> aguda_infantil_ou_jovem (timbre A)
    const wavChild2 = createHarmonicWavBuffer(355, 600, [[11, 0.52], [17, 0.44]]); // ~355 Hz -> aguda_infantil_ou_jovem (timbre B distinto)
    const wavTvAnchor = createHarmonicWavBuffer(148, 600, [[16, 0.55], [27, 0.48], [35, 0.35]]); // Voz pontual de TV (equalização aguda distinta do owner)

    const charsMale = estimateVoiceCharacteristics(extractPcmSamples(wavMaleOwner));
    const charsFemale = estimateVoiceCharacteristics(extractPcmSamples(wavFemaleHousehold));
    const charsChild = estimateVoiceCharacteristics(extractPcmSamples(wavChild1));

    assert.strictEqual(charsMale.voiceHint, 'adulta_masculina', `120Hz esperado adulta_masculina, obtido ${charsMale.voiceHint} (F0=${charsMale.f0Hz})`);
    assert.strictEqual(charsFemale.voiceHint, 'adulta_feminina', `205Hz esperado adulta_feminina, obtido ${charsFemale.voiceHint} (F0=${charsFemale.f0Hz})`);
    assert.strictEqual(charsChild.voiceHint, 'aguda_infantil_ou_jovem', `300Hz esperado aguda_infantil_ou_jovem, obtido ${charsChild.voiceHint} (F0=${charsChild.f0Hz})`);
    console.log(
      `  ✅ [PASS] Hipóteses acústicas F0 sem LLM: ${charsMale.f0Hz}Hz (${charsMale.voiceHint}), ${charsFemale.f0Hz}Hz (${charsFemale.voiceHint}), ${charsChild.f0Hz}Hz (${charsChild.voiceHint})`
    );

    const authEngine = new SpeakerAuthEngine(tmpDir);
    authEngine.configureClusterOptions({
      maxClusters: 10,
      clusterTtlMs: 24 * 60 * 60 * 1000,
      clusterMatchThreshold: 0.78,
      minOccurrencesForRecurring: 5,
      minSpanMsForRecurring: 30 * 60 * 1000, // 30 minutos reais na escala simulada de timestamps
    });

    // Cadastra Ricardo (owner)
    await authEngine.enrollVoiceSample(wavMaleOwner, 'Ricardo', 'owner');

    const memService = new MemoryCompressorService();
    memService.clearAll();

    const baseNow = Date.now();

    // 2.1 Voz pontual de TV/YouTube (apenas 2 ocorrências em 2 minutos) -> fica só em RAM, NÃO vira hipótese no Grafo!
    const tv1 = await authEngine.verifySpeaker(wavTvAnchor, { now: baseNow });
    const tv2 = await authEngine.verifySpeaker(wavTvAnchor, { now: baseNow + 2 * 60 * 1000 });
    assert.strictEqual(tv1.verified, false);
    assert.strictEqual(tv2.isRecurringHouseholdVoice, false, 'Voz pontual (2 ocorrências) NÃO pode ser promovida a morador');
    assert.strictEqual(tv2.householdVoiceSummary, null, 'Não deve emitir resumo doméstico para voz de TV');
    memService.syncHouseholdVoicesHypothesis(tv2.householdVoiceSummary);
    assert.strictEqual(
      memService.getAllAtoms().some((a) => a.k === 'bio_hipotese_vozes_casa'),
      false,
      'Vozes pontuais de TV/YouTube NÃO podem criar nós no Grafo Cognitivo'
    );

    // 2.2 Vozes recorrentes da casa (5 ocorrências espaçadas ao longo de 40 minutos > 30 min):
    // 1 voz adulta feminina + 2 vozes mais agudas/jovens
    let lastHouseholdVerify = tv2;
    for (let i = 0; i < 5; i++) {
      const stepTime = baseNow + i * 10 * 60 * 1000; // 0, 10, 20, 30, 40 min (span = 40 min > 30 min)
      await authEngine.verifySpeaker(wavFemaleHousehold, { now: stepTime });
      await authEngine.verifySpeaker(wavChild1, { now: stepTime + 1000 });
      lastHouseholdVerify = await authEngine.verifySpeaker(wavChild2, { now: stepTime + 2000 });
    }

    assert.strictEqual(lastHouseholdVerify.isRecurringHouseholdVoice, true, '5ª ocorrência após >30min deve promover hipótese doméstica');
    assert.ok(
      lastHouseholdVerify.householdVoiceSummary &&
        lastHouseholdVerify.householdVoiceSummary.includes('Detectadas 3 vozes recorrentes no ambiente doméstico') &&
        lastHouseholdVerify.householdVoiceSummary.includes('1 voz adulta feminina') &&
        lastHouseholdVerify.householdVoiceSummary.includes('2 vozes mais agudas/jovens'),
      `Resumo doméstico inesperado: ${lastHouseholdVerify.householdVoiceSummary}`
    );

    memService.syncHouseholdVoicesHypothesis(lastHouseholdVerify.householdVoiceSummary);
    const householdAtom = memService.getAllAtoms().find((a) => a.k === 'bio_hipotese_vozes_casa');
    assert.ok(householdAtom, 'Deve criar único nó consolidado bio_hipotese_vozes_casa após recorrência comprovada');

    // Garante que NENHUM arquivo .wav foi gravado em disco e unknownVoiceClusters NÃO foi salvo no SSD
    const tmpFiles = fs.readdirSync(tmpDir);
    assert.strictEqual(
      tmpFiles.some((f) => f.endsWith('.wav') || f.endsWith('.pcm')),
      false,
      'PROIBIDO gravar arquivos .wav/.pcm no SSD'
    );
    const savedVoiceprintsRaw = fs.readFileSync(voiceprintsFile, 'utf8');
    assert.ok(
      !savedVoiceprintsRaw.includes('unknownVoiceClusters') && !savedVoiceprintsRaw.includes('unknown_'),
      'Clusters desconhecidos temporários nunca devem ser persistidos em jarvis_voiceprints.json'
    );
    console.log(`  ✅ [PASS] Filtro Anti-TV e Hipótese Consolidada aprovados: "${lastHouseholdVerify.householdVoiceSummary}"`);

    // =========================================================================
    // TESTE 3: Diálogo Social em 2 Perguntas + Fusão de 3 Amostras + Timeout 25s
    // =========================================================================
    console.log('\n--- TESTE 3: Diálogo de Identificação em 2 Perguntas, Fusão de 3 Amostras & Timeout 25s ---');
    assert.strictEqual(extractCleanPersonName('Oi, sou a Patrícia!'), 'Patrícia');
    assert.deepStrictEqual(classifySpeakerRelation('Sou a mãe dele'), { relation: 'Mãe', role: 'family' });
    assert.deepStrictEqual(classifySpeakerRelation('Amigo da faculdade'), { relation: 'Amigo', role: 'guest' });

    const patriciaFormants: Array<[number, number]> = [[6, 0.46], [13, 0.42], [20, 0.30]];
    const patriciaSample1 = toArrayBuffer(createHarmonicWavBuffer(212, 600, patriciaFormants));
    const patriciaSample2 = toArrayBuffer(createHarmonicWavBuffer(214, 600, patriciaFormants));
    const patriciaSample3 = toArrayBuffer(createHarmonicWavBuffer(210, 600, patriciaFormants));

    (globalThis as any).window = {
      dispatchEvent: () => {},
      electronAPI: {
        getConfig: async () => ({}),
        voiceEnrollMultiple: (bufs: ArrayBuffer[], name: string, role: 'owner' | 'family' | 'guest', relation?: string) =>
          authEngine.enrollMultipleSamples(bufs, name, role, relation),
        memorySave: async (data: any) => saveMemoryToDisk(data, tmpDir),
        memoryLoad: async () => loadMemoryFromDisk(tmpDir),
      },
    };

    const socialStream = new JarvisStreamService();
    const tTurn0 = Date.now();

    // Verifica amostra #1 de Patrícia (ainda desconhecida)
    const svUnknown = await authEngine.verifySpeaker(patriciaSample1, { now: tTurn0 });
    assert.strictEqual(svUnknown.verified, false);
    assert.strictEqual(svUnknown.speaker, 'Desconhecido');

    // Turno 1: Patrícia chama o Jarvis pedindo as horas -> Estado 1 (AWAITING_NAME)
    const step1 = await socialStream.processSpeakerOnboardingTurn(
      'Jarvis, que horas são?',
      patriciaSample1,
      svUnknown,
      { now: tTurn0, speak: false }
    );
    assert.strictEqual(step1.handled, true);
    assert.strictEqual(step1.reply, 'Ainda não reconheço a sua voz. Com quem estou falando?');
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding()?.state, 'AWAITING_NAME');
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding()?.samples.length, 1);

    // Turno 2: Patrícia responde "Sou a Patrícia" -> Estado 2 (AWAITING_RELATION)
    const step2 = await socialStream.processSpeakerOnboardingTurn(
      'Sou a Patrícia',
      patriciaSample2,
      svUnknown,
      { now: tTurn0 + 4000, speak: false }
    );
    assert.strictEqual(step2.handled, true);
    assert.strictEqual(step2.reply, 'Prazer, Patrícia. E Patrícia seria o quê do Ricardo?');
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding()?.state, 'AWAITING_RELATION');
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding()?.samples.length, 2);

    // Turno 3: Patrícia responde "Mãe" -> Funde 3 amostras, salva perfil 'family', cria nó e responde horas!
    const { memoryCompressor } = await import('../../src/services/memoryCompressor');
    memoryCompressor.isLoaded = true;

    const step3 = await socialStream.processSpeakerOnboardingTurn(
      'Mãe',
      patriciaSample3,
      svUnknown,
      { now: tTurn0 + 8000, speak: false }
    );
    assert.strictEqual(step3.handled, true);
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding(), null, 'Estado temporário de onboarding deve ser limpo após concluir');
    assert.ok(
      step3.reply?.includes('Perfeito, Patrícia, já salvei a sua voz aqui.'),
      `Confirmação esperada na resposta: "${step3.reply}"`
    );
    assert.ok(
      /horas?|meio-dia|meia-noite/i.test(step3.reply || ''),
      `Deve atender o pedido original ("que horas são?") permitido para family: "${step3.reply}"`
    );

    // Valida perfil persistido com 3 amostras fundidas em jarvis_voiceprints.json
    const patriciaVerifyAfter = await authEngine.verifySpeaker(patriciaSample2);
    assert.strictEqual(patriciaVerifyAfter.speaker, 'Patrícia', 'Voz da Patrícia deve ser reconhecida imediatamente após cadastro');
    assert.strictEqual(patriciaVerifyAfter.role, 'family', 'Perfil da Patrícia deve ter role="family"');
    assert.strictEqual(patriciaVerifyAfter.relation, 'Mãe', 'Perfil da Patrícia deve ter relation="Mãe"');
    assert.strictEqual(step3.completedProfile?.samplesCount, 3, 'Centroide deve fundir exatamente as 3 amostras coletadas');

    // Valida nó criado no Grafo em ['Senhor', 'Relações', 'Família', 'Patrícia (Mãe)'] com pinned: true
    const patriciaAtom = memoryCompressor
      .getAllAtoms()
      .find((a) => a.title === 'Patrícia (Mãe)');
    assert.ok(patriciaAtom, 'Nó Patrícia (Mãe) deve existir no memoryCompressor');
    assert.strictEqual(patriciaAtom?.pinned, true, 'Nó de relação familiar deve ter pinned: true');
    assert.deepStrictEqual(
      patriciaAtom?.hierarchyPath,
      ['Senhor', 'Relações', 'Família', 'Patrícia (Mãe)'],
      `hierarchyPath incorreto: ${JSON.stringify(patriciaAtom?.hierarchyPath)}`
    );

    // 3.2 Valida Timeout de 25 segundos em abandono (sem sujar o disco)
    const profilesBeforeAbandon = authEngine.getVoiceStatus().profilesCount;
    const strangerSample = toArrayBuffer(createHarmonicWavBuffer(275, 600, [[13, 0.52], [21, 0.45]]));
    const svStranger = await authEngine.verifySpeaker(strangerSample);
    await socialStream.processSpeakerOnboardingTurn('Jarvis, olá', strangerSample, svStranger, {
      now: tTurn0 + 20000,
      speak: false,
    });
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding()?.state, 'AWAITING_NAME');

    // Passam-se 26 segundos (> 25s) e o próprio Ricardo (owner) fala -> cancela e limpa amostras sem salvar estranho
    const svOwner = await authEngine.verifySpeaker(wavMaleOwner);
    const ownerInterrupt = await socialStream.processSpeakerOnboardingTurn(
      'Jarvis, status',
      toArrayBuffer(wavMaleOwner),
      svOwner,
      { now: tTurn0 + 46500, speak: false }
    );
    assert.strictEqual(ownerInterrupt.handled, false, 'Fala do owner após timeout deve seguir fluxo normal');
    assert.strictEqual(socialStream.getPendingSpeakerOnboarding(), null, 'Onboarding abandonado (>25s) deve ser descartado');
    assert.strictEqual(
      authEngine.getVoiceStatus().profilesCount,
      profilesBeforeAbandon,
      'Onboarding abandonado não pode gravar perfil incompleto no disco'
    );
    console.log('  ✅ [PASS] Diálogo em 2 perguntas, fusão de 3 amostras, nó Senhor->Relações->Família e escape 25s validados');

    // =========================================================================
    // TESTE 4: Hierarquia de Permissões (owner vs family vs guest)
    // =========================================================================
    console.log('\n--- TESTE 4: Hierarquia de Permissões por Locutor (owner vs family vs guest) ---');
    assert.strictEqual(resolveSpeakerRole({ verified: true, speaker: 'Ricardo', ownerEnrolled: true }), 'owner');
    assert.strictEqual(resolveSpeakerRole({ verified: false, speaker: 'Patrícia', role: 'family', ownerEnrolled: true }), 'family');
    assert.strictEqual(resolveSpeakerRole({ verified: false, speaker: 'Carlos', role: 'guest', ownerEnrolled: true }), 'guest');

    // 4.1 Family (Patrícia) no ToolRegistry: permitido consultar horas e pesquisar na web
    const familyCtx = {
      origin: 'user' as const,
      confirmed: true,
      speakerVerification: {
        verified: false,
        speaker: 'Patrícia',
        role: 'family' as const,
        relation: 'Mãe',
        score: 0.94,
        ownerEnrolled: true,
      },
      electronAPI: {
        getSystemTime: async () => ({ success: true, message: '16:30' }),
        searchWeb: async (q: string) => ({ success: true, message: `Clima pesquisado para ${q}: 24°C` }),
      },
    };

    const famTime = await toolRegistry.execute('get_system_time', {}, familyCtx);
    assert.strictEqual(famTime.ok, true, 'Perfil family deve poder consultar get_system_time');

    const famSearch = await toolRegistry.execute('search_web', { query: 'clima hoje em São Paulo' }, familyCtx);
    assert.strictEqual(famSearch.ok, true, 'Perfil family deve poder usar search_web');

    // 4.2 Family bloqueado em Tato/arquivos, auditoria de projetos e exclusões
    const blockedForFamily = [
      { name: 'read_file', args: { filePath: 'teste.txt' } },
      { name: 'write_file', args: { filePath: 'teste.txt', content: 'abc' } },
      { name: 'create_folder', args: { folderPath: 'desktop/nova' } },
      { name: 'move_or_rename_item', args: { sourcePath: 'a', destinationPath: 'b' } },
      { name: 'copy_item', args: { sourcePath: 'a', destinationPath: 'b' } },
      { name: 'edit_file', args: { filePath: 'teste.txt', mode: 'append', content: 'x' } },
      { name: 'delete_file_or_folder', args: { targetPath: 'desktop/nova' } },
      { name: 'scan_workspace_projects', args: {} },
      { name: 'inspect_project_summary', args: { projectName: 'jarvis' } },
      { name: 'update_project_status', args: { projectName: 'jarvis', status: 'paused' } },
      { name: 'purge_memory', args: {} },
      { name: 'reset_voiceprint', args: {} },
      { name: 'delete_note', args: { id: '1' } },
      { name: 'delete_reminder', args: { id: '1' } },
    ];

    for (const item of blockedForFamily) {
      const out = await toolRegistry.execute(item.name, item.args, familyCtx);
      assert.strictEqual(out.ok, false, `Ferramenta '${item.name}' DEVE ser bloqueada para role='family'`);
    }

    // 4.3 Guest restrito apenas a conversa, horas e deixar recados
    assert.strictEqual(evaluateSpeakerToolPermission('guest', 'get_system_time').allowed, true);
    assert.strictEqual(evaluateSpeakerToolPermission('guest', 'set_reminder').allowed, true);
    assert.strictEqual(evaluateSpeakerToolPermission('guest', 'search_web').allowed, false);
    assert.strictEqual(evaluateSpeakerToolPermission('guest', 'spotify_play').allowed, false);
    assert.strictEqual(evaluateSpeakerToolPermission('guest', 'read_file').allowed, false);
    console.log('  ✅ [PASS] Permissões owner vs family vs guest validadas em todas as categorias críticas');

    // =========================================================================
    // TESTE 5: Funil Anti-Bloat (50 Falas Banais, Teto 150 Átomos) & Guarda de RAM >= 88%
    // =========================================================================
    console.log('\n--- TESTE 5: Funil Anti-Bloat (50 Falas Banais, Teto 150 Átomos), STT Split & Guarda de RAM ---');
    const bloatMem = new MemoryCompressorService();
    bloatMem.isLoaded = true;
    bloatMem.clearAll();
    const customAmbBuffer = new AmbientObservationBuffer(bloatMem, {
      maxEntries: 30,
      ttlMs: 3600 * 1000,
      batchThreshold: 8,
      autoStartTimer: false,
    });
    bloatMem.ambientBuffer.stopTimer();
    bloatMem.ambientBuffer = customAmbBuffer;

    const banalPhrases = [
      'Passa o sal por favor',
      'Fecha a porta',
      'Vou beber água',
      'Bom dia',
      'Tudo bem?',
      'Haha verdade',
      'Está chovendo lá fora',
      'Cadê o controle da sala',
      'Aumenta o volume',
      'Já vou indo ali',
    ];

    for (let i = 0; i < 50; i++) {
      const phrase = banalPhrases[i % banalPhrases.length];
      bloatMem.ingestAmbientObservation(phrase, { verified: true, speaker: 'Ricardo', role: 'owner' }, baseNow + i * 1000);
    }

    assert.strictEqual(
      bloatMem.getAllAtoms().length,
      0,
      `50 falas cotidianas banais não podem criar nenhum átomo no Grafo (atual: ${bloatMem.getAllAtoms().length})`
    );
    assert.strictEqual(customAmbBuffer.getStats().rejectedBanalCount, 50, 'Todas as 50 falas banais devem ser filtradas em RAM');

    // 5.2 Consolidação em lote a cada 8 observações relevantes (fundindo em vez de duplicar 8 átomos)
    for (let i = 1; i <= 8; i++) {
      bloatMem.ingestAmbientObservation(
        `O prazo do meu projeto Jarvis Desktop está apertado para a entrega da versão ${i}`,
        { verified: true, speaker: 'Ricardo', role: 'owner' },
        baseNow + i * 5000
      );
    }
    assert.ok(
      bloatMem.getAllAtoms().length >= 1 && bloatMem.getAllAtoms().length <= 2,
      `8 observações do mesmo tema devem fundir em 1 átomo consolidado e não 8 duplicatas (atual: ${bloatMem.getAllAtoms().length})`
    );

    // 5.3 Teto rígido absoluto de 150 átomos em jarvis_memory.json no SSD (< 2 MB)
    const oversizedAtoms = Array.from({ length: 195 }, (_, idx) => ({
      k: `atom_bulk_${idx}`,
      title: `Átomo ${idx}`,
      v: `Informação consolidada número ${idx} armazenada para teste de limite rígido no SSD.`,
      w: idx < 90 ? 9 : 5,
      t: baseNow + idx,
      c: 'projetos',
      pinned: idx < 90,
      source: idx < 90 ? 'biometric' : 'heuristic',
    }));

    const saveRes = saveMemoryToDisk({ atoms: oversizedAtoms, episodicDigest: [] }, tmpDir);
    assert.strictEqual(saveRes.success, true);
    const loadedDisk = loadMemoryFromDisk(tmpDir);
    assert.strictEqual(
      loadedDisk.data.atoms.length,
      HARD_MAX_TOTAL_ATOMS,
      `jarvis_memory.json deve respeitar estritamente o teto máximo de ${HARD_MAX_TOTAL_ATOMS} átomos (atual: ${loadedDisk.data.atoms.length})`
    );
    const memoryFileSizeBytes = fs.statSync(memoryFile).size;
    assert.ok(
      memoryFileSizeBytes < 2 * 1024 * 1024,
      `jarvis_memory.json deve permanecer leve (< 2 MB, atual: ${memoryFileSizeBytes} bytes)`
    );

    // 5.4 STT Whisper Local Prioritário + Fallback Automático Groq Whisper
    const dummyAudio = new ArrayBuffer(2048);
    let groqCalls = 0;
    let whisperLocalCalls = 0;
    let cfCalls = 0;

    const activeRoute = await executeModeAwareStt(dummyAudio, {
      mode: 'active',
      allowCloudSttFallback: true,
      hasGroqKey: true,
      whisperLocalReady: true,
      tryWhisperLocal: async () => {
        whisperLocalCalls++;
        return { success: true, text: 'Whisper local texto ativo' };
      },
      tryGroq: async () => {
        groqCalls++;
        return { ok: true, text: 'Olá Jarvis comando ativo', reason: 'vazio' };
      },
      tryCloudflare: async () => {
        cfCalls++;
        return { ok: true, text: 'CF texto', reason: 'vazio' };
      },
    });
    assert.strictEqual(activeRoute.respondingProvider, 'whisper-local', 'Modo active deve priorizar Whisper Local');
    assert.strictEqual(whisperLocalCalls, 1);
    assert.strictEqual(groqCalls, 0, 'Groq poupado no active quando Whisper Local responde');

    groqCalls = 0;
    const ambientRoute = await executeModeAwareStt(dummyAudio, {
      mode: 'ambient',
      allowCloudSttFallback: false,
      hasGroqKey: true,
      whisperLocalReady: false,
      allowAmbientCloudFallback: false,
      tryWhisperLocal: async () => {
        whisperLocalCalls++;
        return { success: false, reason: 'model_missing' };
      },
      tryGroq: async () => {
        groqCalls++;
        return { ok: true, text: 'Groq ambient', reason: 'vazio' };
      },
      tryCloudflare: async () => {
        cfCalls++;
        return { ok: true, text: 'CF ambient', reason: 'vazio' };
      },
    });
    assert.strictEqual(ambientRoute.skippedCloudByPolicy, true, 'Modo ambient respeita bloqueio explícito de nuvem quando configurado');
    assert.strictEqual(groqCalls, 0, 'Zero chamadas Groq quando nuvem está bloqueada por política');
    assert.strictEqual(cfCalls, 0, 'Zero chamadas Cloudflare quando nuvem está bloqueada por política');

    // 5.5 Guarda Automático de RAM (Etapa 14.8: >= 94% pausa escuta passiva; 90% mantém pausado por histerese; < 88% retoma)
    resetPassiveListeningGuardForTesting();
    setHardwareMonitorMockForTesting({ ramUsagePercent: 72 });
    assert.strictEqual(shouldPausePassiveListening(), false, '72% de RAM deve manter escuta passiva ativa');

    setHardwareMonitorMockForTesting({ ramUsagePercent: 95 });
    assert.strictEqual(shouldPausePassiveListening(), true, '95% de RAM (>= 94%) deve pausar escuta passiva imediatamente');

    setHardwareMonitorMockForTesting({ ramUsagePercent: 90 });
    assert.strictEqual(shouldPausePassiveListening(), true, '90% de RAM deve continuar pausada por histerese até baixar de 88%');

    setHardwareMonitorMockForTesting({ ramUsagePercent: 85 });
    assert.strictEqual(shouldPausePassiveListening(), false, '85% de RAM (< 88%) deve retomar escuta passiva automaticamente');

    // Valida integração com WakeWordService
    const ww = new WakeWordService();
    setHardwareMonitorMockForTesting({ ramUsagePercent: 96 });
    (globalThis as any).window = {
      electronAPI: {
        shouldPausePassiveListening: async () => ({ paused: shouldPausePassiveListening(), ramUsagePercent: 96 }),
      },
    };
    const passiveUnderHighRam = await ww.handleAmbientTranscript(
      'Meu projeto novo precisa de refatoração urgente hoje',
      { verified: true, speaker: 'Ricardo', role: 'owner' }
    );
    assert.strictEqual(ww.isPassiveListeningPaused(), true, 'WakeWordService deve marcar escuta passiva pausada em 96% RAM');
    assert.strictEqual(passiveUnderHighRam.ingestedPassively, false, 'Não deve ingerir fala ambiente sob RAM >= 94%');

    console.log(
      `  ✅ [PASS] 50 falas banais filtradas, teto SSD de ${HARD_MAX_TOTAL_ATOMS} átomos (${(memoryFileSizeBytes / 1024).toFixed(1)} KB) e Guarda de RAM (>=94% / <88%) homologados`
    );

    console.log('\n================================================================================');
    console.log('🎉 TODOS OS 5 BLOCOS DO PORTÃO DA ETAPA 14 PASSARAM COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    setVoiceprintsPathForTesting(null);
    setMemoryPathForTesting(null);
    setHardwareMonitorMockForTesting(null);
    resetPassiveListeningGuardForTesting();
    setLocalTtsMockForTesting(null);
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();
    if (origPocketUrl === undefined) delete process.env.LOCAL_POCKET_TTS_URL;
    else process.env.LOCAL_POCKET_TTS_URL = origPocketUrl;
    if (origPreferPocket === undefined) delete process.env.PREFER_LOCAL_POCKET_TTS;
    else process.env.PREFER_LOCAL_POCKET_TTS = origPreferPocket;
    (globalThis as any).window = origWindow;
    (globalThis as any).localStorage = origLocalStorage;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runStage14Tests().catch((err) => {
  console.error('\n❌ FALHA NA SUÍTE DA ETAPA 14:', err);
  process.exit(1);
});
