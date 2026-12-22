import { voiceChoice } from '../../src/services/voiceChoice';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  OpenRouterTtsService,
  setOpenRouterFetchForTesting,
} from '../../electron/openRouterTts';
import { TtsSink } from '../../src/services/ttsSink';

async function runTests() {
  console.log('=== TESTES PROBLEMA 1: CONTRATO DE VOZ OPENROUTER vs FALLBACK CHEAPERINFERENCE (429 STUB) ===\n');

  // Cria um clipe MP3 sintético mínimo em tmpdir (NUNCA usa nem envia a amostra real do usuário)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tts-stub-'));
  const syntheticRefPath = path.join(tmpDir, 'synthetic_ref.mp3');
  const fakeMp3Bytes = Buffer.alloc(1536, 0);
  fakeMp3Bytes.write('ID3', 0, 'ascii');
  fs.writeFileSync(syntheticRefPath, fakeMp3Bytes);

  // Salva e substitui env apenas com valores sintéticos de bancada
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'OPENROUTER_API_KEY',
    'CHEAPER_INFERENCE_API_KEY',
    'CHEAPER_TTS_ENABLED',
    'CHEAPER_TTS_VOICE',
    'OPENROUTER_TTS_MODEL',
    'OPENROUTER_TTS_FORMAT',
    'OPENROUTER_TTS_PCM_SAMPLE_RATE',
    'OPENROUTER_VOICE_REF_PATH',
    'OPENROUTER_TTS_REF_TEXT',
  ];
  for (const k of envKeys) savedEnv[k] = process.env[k];

  process.env.OPENROUTER_API_KEY = 'stub_openrouter_key_for_unit_test';
  process.env.CHEAPER_INFERENCE_API_KEY = 'stub_cheaper_key_for_unit_test';
  process.env.CHEAPER_TTS_ENABLED = 'true';
  process.env.CHEAPER_TTS_VOICE = 'alloy';
  process.env.OPENROUTER_TTS_MODEL = 'fish-audio/s3-pro:free';
  process.env.OPENROUTER_TTS_FORMAT = 'pcm';
  process.env.OPENROUTER_TTS_PCM_SAMPLE_RATE = '44100';
  process.env.OPENROUTER_VOICE_REF_PATH = syntheticRefPath;
  process.env.OPENROUTER_TTS_REF_TEXT = 'Amostra sintética de referência para validação de contrato.';

  let openRouterShould429 = false;
  const outboundCalls: Array<{ url: string; keys: string[]; parsedBody: Record<string, any> }> = [];

  try {
    const stub = (async (input: any, init?: any) => {
      const url = String(input);
      const parsedBody = JSON.parse(String(init?.body || '{}'));
      outboundCalls.push({
        url,
        keys: Object.keys(parsedBody).sort(),
        parsedBody,
      });

      if (url.includes('openrouter.ai')) {
        if (openRouterShould429) {
          return new Response(JSON.stringify({ error: { message: 'Free model daily limit exceeded', code: 429 } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'x-generation-id': 'gen_429_stub' },
          });
        }
        // Retorna PCM sintético válido (> 256 bytes)
        const pcm = Buffer.alloc(2048, 0);
        return new Response(pcm, {
          status: 200,
          headers: { 'content-type': 'audio/pcm; rate=44100; channels=1', 'x-generation-id': 'gen_200_stub' },
        });
      }

      if (url.includes('cheaperinference.com')) {
        const mp3 = Buffer.alloc(2048, 0);
        mp3.write('ID3', 0, 'ascii');
        return new Response(mp3, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        });
      }

      throw new Error(`Endpoint inesperado no stub: ${url}`);
    }) as any;
    setOpenRouterFetchForTesting(stub);

    const svc = new OpenRouterTtsService();

    // 1. Rota primária OpenRouter (200 OK): envia input_audio + texto de referência em input_references
    const primaryRes = await svc.speak('Teste sintético um.');
    assert.equal(primaryRes.success, true);
    assert.equal(primaryRes.provider, 'openrouter_s2_pro');
    assert.equal(primaryRes.model, 'fish-audio/s3-pro:free');
    assert.equal(primaryRes.voiceCloneUsed, true);
    assert.equal(primaryRes.voiceMode, 'cloned');
    assert.equal(primaryRes.voiceId, 'clone:synthetic_ref.mp3');
    assert.equal(primaryRes.refTextUsed, true);
    assert.equal(primaryRes.fallbackFrom, undefined);

    assert.equal(outboundCalls.length, 1);
    const orPayload = outboundCalls[0].parsedBody;
    assert.equal(orPayload.model, 'fish-audio/s3-pro:free');
    assert.equal(orPayload.response_format, 'pcm');
    assert.ok(Array.isArray(orPayload.input_references));
    assert.equal(orPayload.input_references.length, 2, 'input_references deve incluir áudio e transcrição de referência');
    assert.equal(orPayload.input_references[0].type, 'input_audio');
    assert.equal(orPayload.input_references[0].input_audio.format, 'mp3');
    assert.equal(typeof orPayload.input_references[0].input_audio.data, 'string');
    assert.equal(orPayload.input_references[1].type, 'text');
    assert.equal(orPayload.input_references[1].text, 'Amostra sintética de referência para validação de contrato.');
    assert.equal('voice' in orPayload, false, 'Quando há input_references, não mistura voice preset');
    console.log('  ✅ [PASS] OpenRouter envia input_references completo (input_audio + text) e aplica clone:synthetic_ref.mp3');

    for (const status of [400, 422]) {
      const calls: number = outboundCalls.length;
      setOpenRouterFetchForTesting(async () => {
        outboundCalls.push({url:'stub',keys:[],parsedBody:{}});
        return new Response(null, {status});
      });
      const rejected = await new OpenRouterTtsService().speak('Referencia recusada.');
      assert.equal(rejected.success, false);
      assert.equal(outboundCalls.length, calls + 1);
    }
    setOpenRouterFetchForTesting(stub);
    // 2. Simula HTTP 429 no OpenRouter -> fallback explícito para CheaperInference s3-pro com voz preset
    outboundCalls.length = 0;
    openRouterShould429 = true;
    const blocked = await svc.speak('Teste bloqueado.');
    assert.equal(blocked.success, false);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.presetAvailable, true);
    assert.equal(outboundCalls.length, 1);
    const fallbackRes = await svc.speak('Teste consentido.', {allowPreset:true});
    assert.equal(fallbackRes.success, true);
    assert.equal(fallbackRes.provider, 'cheaper_s3_pro');
    assert.equal(fallbackRes.model, 's3-pro');
    assert.equal(fallbackRes.voiceCloneUsed, false, 'Fallback NÃO deve fingir que clonou a voz');
    assert.equal(fallbackRes.voiceMode, 'preset');
    assert.equal(fallbackRes.voiceId, 'preset:alloy');
    assert.equal(fallbackRes.refTextUsed, false);
    assert.deepEqual(fallbackRes.fallbackFrom, {
      provider: 'openrouter_s2_pro',
      status: 429,
      reason: 'rate_limit_429',
    });

    assert.equal(outboundCalls.length, 2);
    assert.match(outboundCalls[0].url, /openrouter\.ai\/api\/v1\/audio\/speech/);
    assert.match(outboundCalls[1].url, /api\.cheaperinference\.com\/v1\/audio\/speech/);
    const ciPayload = outboundCalls[1].parsedBody;
    assert.deepEqual(Object.keys(ciPayload).sort(), ['input', 'model', 'response_format', 'voice']);
    assert.equal(ciPayload.model, 's3-pro');
    assert.equal(ciPayload.voice, 'alloy');
    assert.equal(ciPayload.response_format, 'mp3');
    assert.equal('input_references' in ciPayload, false);
    console.log('  ✅ [PASS] HTTP 429 cai para CheaperInference s3-pro marcando explicitamente voiceMode=preset e voiceId=preset:alloy');

    // 3. Verifica propagação até o TtsSink e emissão do evento explícito jarvis:tts-voice-fallback
    const fallbackEvents: any[] = [];
    (globalThis as any).window = {
      electronAPI: {
        speakOpenRouterTts: (t: string, opts?: any) => svc.speak(t, opts),
      },
      dispatchEvent: (evt: any) => {
        if (evt?.type === 'jarvis:tts-voice-fallback') {
          fallbackEvents.push(evt.detail);
        }
        return true;
      },
    };
    (globalThis as any).CustomEvent = class {
      public type: string;
      public detail: any;
      constructor(type: string, init?: { detail?: any }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };

    const sink = new TtsSink({
      hasOpenRouterTts: true,
      audioPlayer: {
        init: () => {},
        beginStream: () => {},
        playAudioBlob: async () => true,
        waitForCurrentPlaybackEnd: async () => {},
        setOnEnd: () => {},
        markStreamFinished: () => {},
        playing: false,
      },
    });
    const silent = await sink.speak('Sem consentimento.');
    assert.equal(silent.success, false);
    assert.equal(voiceChoice.snapshot().unavailable, true);
    assert.equal(outboundCalls.length, 2);
    voiceChoice.update({allowPreset:true});
    const sinkRes = await sink.speak('Terceira frase em cooldown.');
    assert.equal(sinkRes.success, true);
    assert.equal(sinkRes.provider, 'cheaper_s3_pro');
    assert.equal(sinkRes.voiceUsed, 'preset:alloy');
    assert.equal(sinkRes.voiceMode, 'preset');
    assert.equal(sinkRes.fallbackUsed, true);
    assert.equal(fallbackEvents.length, 1);
    assert.equal(fallbackEvents[0].voiceUsed, 'preset:alloy');
    assert.equal(fallbackEvents[0].voiceMode, 'preset');
    assert.equal(fallbackEvents[0].fallbackFrom?.status, 429);
    console.log('  ✅ [PASS] TtsSink propaga voiceMode=preset, voiceUsed=preset:alloy, fallbackUsed=true e evento explícito');

    console.log('\n🎉 TODOS OS TESTES DO PROBLEMA 1 PASSARAM COM 100% DE SUCESSO!');
  } finally {
    setOpenRouterFetchForTesting(null);
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES DO PROBLEMA 1:', err?.message || err);
  process.exit(1);
});
