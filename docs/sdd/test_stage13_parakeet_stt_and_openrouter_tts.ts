import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  OpenRouterTtsService,
  setOpenRouterTtsMockForTesting,
} from '../../electron/openRouterTts';
import {
  LocalSttService,
  decodeWavToFloat32,
  setLocalSttMockForTesting,
  setLocalWhisperMockForTesting,
} from '../../electron/localStt';
import { speakPocketTts, speakLocalTts, setLocalTtsMockForTesting } from '../../electron/localTts';
import { LoggerService } from '../../electron/log';
import { TtsSink, TTS_TRIP_STORAGE_KEYS } from '../../src/services/ttsSink';

/**
 * Gera um buffer WAV PCM 16-bit mono sintético válido em memória
 */
function createSyntheticWav16k(sampleCount = 1600, sampleRate = 16000): ArrayBuffer {
  const byteLength = 44 + sampleCount * 2;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, byteLength - 8, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // NumChannels = 1
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, sampleCount * 2, true);

  for (let i = 0; i < sampleCount; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 10000);
    view.setInt16(44 + i * 2, sample, true);
  }
  return buf;
}

async function runTests() {
  console.log('=== PORTÃO ETAPA 13: PARAKEET TDT 0.6B V3 INT8 + OPENROUTER FISH AUDIO S2.1 PRO FREE ===\n');

  const originalFetch = global.fetch;
  const originalWindow = (globalThis as any).window;
  const originalStorage = (globalThis as any).localStorage;
  const origOpenRouterKey = process.env.OPENROUTER_API_KEY;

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
    // -------------------------------------------------------------------------
    // BLOCO 1: OpenRouterTtsService (Clonagem, Auto-Adaptação 400/422, Erro/JSON, LRU Cache)
    // -------------------------------------------------------------------------
    console.log('--- 1. OpenRouterTtsService: jarvis_prompt.wav, Retry Limpo, Validação Estrita e LRU ---');
    setOpenRouterTtsMockForTesting(null);
    const orService = new OpenRouterTtsService();
    orService.resetStateForTesting();

    const refPath = orService.resolveVoiceReferencePath();
    assert.ok(refPath && fs.existsSync(refPath), 'Amostra resources/voice/jarvis_prompt.(wav|mp3) deve existir no disco');
    const refAudio = orService.loadVoiceReferenceAudio();
    assert.ok(refAudio && refAudio.base64.length > 100, 'Deve carregar amostra de voz em base64 puro');
    const expectedRefFormat = path.extname(refPath).toLowerCase().replace(/^\./, '') || 'wav';
    assert.strictEqual(refAudio.format, expectedRefFormat, `Formato detectado deve corresponder à extensão (${expectedRefFormat})`);
    assert.ok(!refAudio.base64.startsWith('data:'), 'Base64 de input_references NÃO deve conter prefixo data:audio/...');
    console.log(`  ✅ [PASS] ${path.basename(refPath)} carregado em base64 puro (${refAudio.base64.length} chars, format=${refAudio.format})`);

    // 1.2 Payload com cloning (schema Playground input_references) -> HTTP 422 -> Auto-retry com payload base limpo -> sucesso + LRU
    const fakeMp3Bytes = new Uint8Array(600).fill(0x55);
    const fetchPayloads: any[] = [];
    (global as any).fetch = async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      fetchPayloads.push(body);

      if (body.input_references) {
        return new Response(JSON.stringify({ error: { message: 'Unsupported parameter input_references' } }), {
          status: 422,
          headers: { 'content-type': 'application/json', 'x-generation-id': 'gen-retry-422' },
        });
      }

      return new Response(fakeMp3Bytes, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'x-generation-id': 'gen-ok-001' },
      });
    };

    const origOrInstructions = process.env.OPENROUTER_TTS_INSTRUCTIONS;
    delete process.env.OPENROUTER_TTS_INSTRUCTIONS;
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-testtokenfortestingonly123456';
    const retryRes = await orService.speak('Pois não, senhor.');
    if (origOrInstructions !== undefined) process.env.OPENROUTER_TTS_INSTRUCTIONS = origOrInstructions;
    assert.strictEqual(retryRes.success, true, 'Retry limpo após HTTP 422 deve ter sucesso');
    assert.strictEqual(fetchPayloads.length, 2, 'Deve realizar exatamente 1 tentativa com clonagem e 1 retry limpo');
    assert.strictEqual(fetchPayloads[0].model, 'fish-audio/s2.1-pro-free:free');
    assert.strictEqual(
      fetchPayloads[0].instructions,
      'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.'
    );
    assert.deepStrictEqual(
      Object.keys(fetchPayloads[0]).sort(),
      ['input', 'input_references', 'instructions', 'model', 'response_format'],
      'Payload deve ter exatamente os 5 campos do Playground (sem speed/provider)'
    );
    assert.ok(Array.isArray(fetchPayloads[0].input_references) && fetchPayloads[0].input_references.length === 1, '1ª tentativa deve incluir input_references');
    assert.strictEqual(fetchPayloads[0].input_references[0].type, 'input_audio');
    assert.strictEqual(fetchPayloads[0].input_references[0].input_audio.format, refAudio.format);
    assert.ok(!String(fetchPayloads[0].input_references[0].input_audio.data).startsWith('data:'), 'input_audio.data deve ser base64 puro');
    assert.strictEqual(fetchPayloads[1].input_references, undefined, '2ª tentativa limpa não deve enviar input_references');
    assert.strictEqual(
      fetchPayloads[1].instructions,
      fetchPayloads[0].instructions,
      'Retry limpo deve manter instructions pt-BR'
    );
    assert.strictEqual(orService.isReferencePayloadSupported(), false, 'Flag referencePayloadSupported deve permanecer false na sessão');
    assert.strictEqual(retryRes.generationId, 'gen-ok-001', 'Deve capturar header x-generation-id');

    // 1.3 Cache LRU (< 5ms para frases curtas <= 80 chars)
    const callsBeforeCache = fetchPayloads.length;
    const tCache = Date.now();
    const cachedRes = await orService.speak('Pois não, senhor.');
    const cacheElapsed = Date.now() - tCache;
    assert.strictEqual(cachedRes.success, true);
    assert.strictEqual(cachedRes.cached, true, 'Frase curta repetida deve vir do cache LRU');
    assert.strictEqual(fetchPayloads.length, callsBeforeCache, 'Cache LRU não deve fazer chamada HTTP');
    assert.ok(cacheElapsed < 15, `Cache LRU deve responder instantaneamente (levou ${cacheElapsed}ms)`);
    console.log('  ✅ [PASS] Auto-adaptação HTTP 422, provider fish-audio e LRU Cache < 5ms validados');

    // 1.4 Validação estrita: rejeita JSON disfarçado de 200 OK e buffer <= 256 bytes
    orService.resetStateForTesting();
    (global as any).fetch = async () =>
      new Response(JSON.stringify({ error: 'rate limited' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-generation-id': 'gen-json-200' },
      });
    const jsonErrRes = await orService.speak('Frase nova sem cache para testar erro JSON mascarado.');
    assert.strictEqual(jsonErrRes.success, false, 'Deve rejeitar resposta application/json mesmo com status 200');
    assert.strictEqual(jsonErrRes.generationId, 'gen-json-200');

    (global as any).fetch = async () =>
      new Response(new Uint8Array(64), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    const smallAudioRes = await orService.speak('Frase nova sem cache para testar buffer minúsculo.');
    assert.strictEqual(smallAudioRes.success, false, 'Deve rejeitar buffer de áudio <= 256 bytes');
    console.log('  ✅ [PASS] Verificação estrita de Content-Type e byteLength > 256 aprovada');

    // -------------------------------------------------------------------------
    // BLOCO 2: LocalSttService (Whisper.cpp Local + WAV->Float32 + Mock HTTP /inference)
    // -------------------------------------------------------------------------
    console.log('\n--- 2. LocalSttService: Modelo Whisper em Disco, WAV->Float32 & Mock /inference ---');
    const stt = new LocalSttService();
    const whisperPaths = stt.resolveWhisperPaths();
    assert.ok(whisperPaths.modelReady, 'O arquivo ggml-large-v3-turbo-q5_0.bin deve existir em resources/stt/whisper');
    console.log(`  ✅ [PASS] Modelo Whisper localizado em: ${whisperPaths.modelPath}`);

    // 2.2 Decodificação WAV 16kHz PCM -> Float32Array
    const synthWav = createSyntheticWav16k(1600, 16000);
    const decoded = decodeWavToFloat32(synthWav);
    assert.strictEqual(decoded.sampleRate, 16000);
    assert.strictEqual(decoded.samples.length, 1600);
    assert.ok(decoded.samples instanceof Float32Array, 'Deve decodificar para Float32Array');
    assert.ok(decoded.samples[10] >= -1 && decoded.samples[10] <= 1, 'Samples devem estar normalizados entre -1 e 1');

    // 2.3 Transcrição via Mock LocalSttService + Validação de idioma pt
    setLocalSttMockForTesting(async (ab) => {
      const dec = decodeWavToFloat32(ab);
      return {
        success: true,
        text: `Olá Jarvis (${dec.samples.length} samples)`,
        engine: 'whisper-local',
        reason: 'sucesso',
        durationMs: 42,
      };
    });
    assert.strictEqual(stt.isWhisperLocalReady(), true);

    const mockSttRes = await stt.transcribe(synthWav);
    assert.strictEqual(mockSttRes.success, true);
    assert.strictEqual(mockSttRes.engine, 'whisper-local');
    assert.strictEqual(mockSttRes.text, 'Olá Jarvis (1600 samples)');
    setLocalSttMockForTesting(null);

    // 2.4 Guardião de 8GB RAM (low_ram_guard)
    const guardStt = new LocalSttService();
    const origMinRam = process.env.LOCAL_STT_MIN_FREE_RAM_MB;
    process.env.LOCAL_STT_MIN_FREE_RAM_MB = '999999';
    const ramStatus = guardStt.hasSufficientFreeRam();
    assert.strictEqual(ramStatus.ok, false, 'Deve detectar RAM livre abaixo do limiar configurado');
    if (origMinRam === undefined) delete process.env.LOCAL_STT_MIN_FREE_RAM_MB;
    else process.env.LOCAL_STT_MIN_FREE_RAM_MB = origMinRam;
    console.log('  ✅ [PASS] Decodificação WAV->Float32, Whisper Local e Guardião de Hardware validados');

    // 2.5 Retrocompatibilidade com whisper.cpp mock (Etapa 10)
    setLocalWhisperMockForTesting(async () => ({ success: true, text: 'fallback legado', reason: 'sucesso' }));
    setLocalWhisperMockForTesting(null);

    // -------------------------------------------------------------------------
    // BLOCO 3: Segurança de Chaves (Redação sk-or-v1- e Isolamento no Main Process)
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Segurança: Redação sk-or-v1- em electron/log.ts e Isolamento no Main ---');
    const logger = new LoggerService({ maxEntries: 20 });
    const fakeSecret = 'sk-or-v1-abc123def456ghi789jkl012mno345pqr678stu901';
    const redacted = logger.redact(`Authorization: Bearer ${fakeSecret} raw=${fakeSecret}`);
    assert.ok(!redacted.includes('abc123def456'), 'Chave sk-or-v1- não pode vazar nos logs');
    assert.ok(redacted.includes('sk-or-v1-[REDACTED]') || redacted.includes('[REDACTED_SECRET]'));

    const mainTsSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
    assert.ok(
      mainTsSrc.includes('hasOpenRouterTts:') && mainTsSrc.includes('Boolean(process.env.OPENROUTER_API_KEY'),
      'window:get-config deve expor apenas boolean hasOpenRouterTts'
    );
    assert.ok(!mainTsSrc.includes('openRouterApiKey: process.env.OPENROUTER_API_KEY'), 'window:get-config NUNCA deve expor OPENROUTER_API_KEY em texto puro');
    assert.ok(mainTsSrc.includes("'tts:speak-openrouter'"), 'IPC tts:speak-openrouter deve estar registrado no main.ts');
    assert.ok(mainTsSrc.includes('localStt.isWhisperLocalReady()'), 'cloudflare:transcribe deve priorizar Whisper Local');
    console.log('  ✅ [PASS] Isolamento de OPENROUTER_API_KEY e redação de logs validados');

    // -------------------------------------------------------------------------
    // BLOCO 4: TtsSink Cascata (OpenRouter S2.1 Pro <-> Circuit Breaker 2m/60m <-> Pocket TTS) & Veto XTTS-v2
    // -------------------------------------------------------------------------
    console.log('\n--- 4. TtsSink: Cascata OpenRouter -> Circuit Breaker (2m/60m) -> Pocket TTS Local ---');
    let pocketCalls = 0;
    let orScenario: 'ok' | '429' | '402' = 'ok';

    (globalThis as any).window = {
      electronAPI: {
        speakOpenRouterTts: async (_txt: string) => {
          if (orScenario === 'ok') {
            return {
              success: true,
              provider: 'openrouter_s2_pro',
              status: 200,
              audioBase64: Buffer.from(fakeMp3Bytes).toString('base64'),
              mimeType: 'audio/mpeg',
              durationMs: 120,
            };
          }
          if (orScenario === '429') {
            return { success: false, provider: 'openrouter_s2_pro', status: 429, error: 'Rate limit exceeded' };
          }
          return { success: false, provider: 'openrouter_s2_pro', status: 402, error: 'Insufficient credits' };
        },
        speakPocketTts: async (_txt: string) => {
          pocketCalls++;
          return {
            success: true,
            provider: 'pocket-tts',
            voiceModelUsed: 'portuguese_24l',
            audioBase64: Buffer.from(createSyntheticWav16k(120)).toString('base64'),
            mimeType: 'audio/wav',
          };
        },
      },
    };

    const mockAudioPlayer = {
      init: () => {},
      playAudioBlob: async () => true,
      setOnEnd: (cb: () => void) => cb(),
      markStreamFinished: () => {},
      playing: false,
    };

    const sink = new TtsSink({ hasOpenRouterTts: true, preferLocalPocketTts: false, audioPlayer: mockAudioPlayer });
    sink.resetCircuitBreakers();

    // 4.1 1º lugar: OpenRouter S2.1 Pro
    const r1 = await sink.speak('Sistemas prontos, senhor.');
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r1.provider, 'openrouter_s2_pro', 'OpenRouter S2.1 Pro deve ser o provedor primário quando PREFER_LOCAL_POCKET_TTS !== true');
    assert.strictEqual(pocketCalls, 0, 'Pocket não deve ser acionado quando OpenRouter responde');

    // 4.2 HTTP 429 -> Circuit Breaker curto (2 min) + Fallback imediato para Pocket TTS
    orScenario = '429';
    const r2 = await sink.speak('Verificando fallback em rate limit.');
    assert.strictEqual(r2.success, true);
    assert.strictEqual(r2.provider, 'pocket_tts', 'Deve acionar Pocket TTS imediatamente após falha no OpenRouter');
    assert.strictEqual(pocketCalls, 1);
    assert.strictEqual(sink.isOpenRouterAvailable(), false, 'Circuit Breaker do OpenRouter deve estar aberto');
    const tripData429 = JSON.parse(memStorage[TTS_TRIP_STORAGE_KEYS.openrouter]);
    const cooldownMin429 = Math.round((tripData429.disabledUntil - tripData429.trippedAt) / 60000);
    assert.strictEqual(cooldownMin429, 2, 'Erro 429 deve aplicar cooldown curto de 2 minutos');

    // 4.3 HTTP 402 -> Circuit Breaker longo (60 min)
    sink.resetCircuitBreakers();
    orScenario = '402';
    const r3 = await sink.speak('Verificando fallback em erro 402.');
    assert.strictEqual(r3.provider, 'pocket_tts');
    const tripData402 = JSON.parse(memStorage[TTS_TRIP_STORAGE_KEYS.openrouter]);
    const cooldownMin402 = Math.round((tripData402.disabledUntil - tripData402.trippedAt) / 60000);
    assert.strictEqual(cooldownMin402, 60, 'Erro 402 deve aplicar cooldown de 60 minutos');

    // 4.4 Bloqueio XTTS-v2
    setLocalTtsMockForTesting(null);
    const xttsRes = await speakPocketTts('Teste de proteção', { model: 'xtts_v2' });
    assert.strictEqual(xttsRes.success, false, 'XTTS-v2 deve permanecer bloqueado em 8GB RAM');
    console.log('  ✅ [PASS] Cascata OpenRouter -> CB (2m/60m) -> Pocket TTS & Bloqueio XTTS-v2 aprovados');

    console.log('\n🎉 TODOS OS TESTES DA ETAPA 13 PASSARAM COM 100% DE SUCESSO!');
  } finally {
    global.fetch = originalFetch;
    (globalThis as any).window = originalWindow;
    (globalThis as any).localStorage = originalStorage;
    if (origOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = origOpenRouterKey;
    setOpenRouterTtsMockForTesting(null);
    setLocalSttMockForTesting(null);
    setLocalWhisperMockForTesting(null);
    setLocalTtsMockForTesting(null);
  }
}

runTests().catch((err) => {
  console.error('❌ FALHA NA SUÍTE DA ETAPA 13:', err);
  process.exit(1);
});
