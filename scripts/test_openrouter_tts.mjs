import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const require = createRequire(import.meta.url);

function detectAudioFormat(filePath) {
  const ext = path.extname(filePath || '').toLowerCase().replace(/^\./, '');
  if (ext === 'mp3' || ext === 'wav' || ext === 'ogg' || ext === 'flac' || ext === 'm4a') {
    return ext;
  }
  return 'wav';
}

async function runWithStandaloneFetch(apiKey) {
  const endpoint = (process.env.OPENROUTER_TTS_URL || 'https://openrouter.ai/api/v1/audio/speech').trim();
  const model = (process.env.OPENROUTER_TTS_MODEL || 'fish-audio/s2.1-pro-free:free').trim();
  const format = (process.env.OPENROUTER_TTS_FORMAT || 'mp3').trim().toLowerCase();
  const instructions = (process.env.OPENROUTER_TTS_INSTRUCTIONS || 'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.').trim();
  const refCandidates = [
    process.env.OPENROUTER_VOICE_REF_PATH,
    'resources/voice/jarvis_prompt.wav',
    'resources/voice/jarvis_prompt.mp3',
  ]
    .filter(Boolean)
    .map((p) => path.resolve(process.cwd(), p));
  const refPath = refCandidates.find((p) => fs.existsSync(p)) || null;
  const phrase = 'Pois não, senhor. Todos os subsistemas de voz e audição estão operacionais.';

  let refAudioRawBase64 = null;
  let refAudioFormat = 'wav';
  if (refPath && fs.existsSync(refPath)) {
    const buf = fs.readFileSync(refPath);
    refAudioRawBase64 = buf.toString('base64');
    refAudioFormat = detectAudioFormat(refPath);
  }

  console.log(`🔑 OPENROUTER_API_KEY detectada (${apiKey.length} chars)`);
  console.log(
    `🎙️ Amostra de clonagem: ${refPath ? `${refPath} (format=${refAudioFormat}, ${refAudioRawBase64?.length ?? 0} chars base64 puro)` : 'NÃO ENCONTRADA'}`
  );
  console.log(`🌐 Endpoint: ${endpoint}`);
  console.log(`🤖 Modelo: ${model}`);
  console.log(`🎭 Instruções: "${instructions}"\n`);

  const basePayload = {
    model,
    input: phrase,
    response_format: format,
    instructions,
  };

  const payload = refAudioRawBase64
    ? {
        model,
        input: phrase,
        response_format: format,
        instructions,
        input_references: [
          {
            type: 'input_audio',
            input_audio: {
              data: refAudioRawBase64,
              format: refAudioFormat,
            },
          },
        ],
      }
    : basePayload;

  const t0 = Date.now();
  let res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://jarvis.local',
      'X-Title': 'JARVIS Desktop Assistant',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok && refAudioRawBase64 && (res.status === 400 || res.status === 422)) {
    const firstGenId = res.headers.get('x-generation-id') || 'n/a';
    const firstErr = await res.text().catch(() => '');
    console.warn(`⚠️ HTTP ${res.status} para input_references (x-generation-id: ${firstGenId}): ${firstErr}`);
    console.log('🔄 Retentando com payload limpo...\n');
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://jarvis.local',
        'X-Title': 'JARVIS Desktop Assistant',
      },
      body: JSON.stringify(basePayload),
    });
  }

  const elapsed = Date.now() - t0;
  const genId = res.headers.get('x-generation-id') || 'n/a';
  console.log('--- RESULTADO ---');
  console.log(`HTTP Status: ${res.status}`);
  console.log(`X-Generation-Id: ${genId}`);
  console.log(`Latência total: ${elapsed} ms`);

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`❌ Falha OpenRouter TTS: ${errText}`);
    process.exit(1);
  }

  const ab = await res.arrayBuffer();
  const outPath = path.resolve(process.cwd(), 'temp_openrouter_test.mp3');
  fs.writeFileSync(outPath, Buffer.from(ab));
  console.log(`✅ Áudio salvo com sucesso em: ${outPath} (${ab.byteLength} bytes)`);
}

async function main() {
  console.log('=== DIAGNÓSTICO REAL: OpenRouter Fish Audio S2.1 Pro Free (TTS) ===\n');

  const apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) {
    console.error('❌ OPENROUTER_API_KEY não encontrada ou vazia no .env.');
    console.error('   Preencha OPENROUTER_API_KEY no arquivo .env e execute novamente: node scripts/test_openrouter_tts.mjs');
    process.exit(1);
  }

  const compiledModPath = path.resolve(process.cwd(), 'dist-electron/openRouterTts.js');
  if (fs.existsSync(compiledModPath)) {
    const { openRouterTts } = require(compiledModPath);
    const refPath = openRouterTts.resolveVoiceReferencePath();
    const refAudio = openRouterTts.loadVoiceReferenceAudio();
    const refBase64Len =
      typeof refAudio === 'string'
        ? refAudio.length
        : refAudio?.base64?.length ?? 0;
    const refFormat =
      typeof refAudio === 'object' && refAudio?.format
        ? refAudio.format
        : detectAudioFormat(refPath || '');
    console.log(`🔑 OPENROUTER_API_KEY detectada (${apiKey.length} chars)`);
    console.log(
      `🎙️ Amostra de clonagem: ${refPath || 'NÃO ENCONTRADA'} (${refBase64Len > 0 ? `format=${refFormat}, ${refBase64Len} chars base64 puro` : 'sem áudio base64'})`
    );
    console.log(`🌐 Endpoint: ${process.env.OPENROUTER_TTS_URL || 'https://openrouter.ai/api/v1/audio/speech'}`);
    console.log(`🤖 Modelo: ${process.env.OPENROUTER_TTS_MODEL || 'fish-audio/s2.1-pro-free:free'}`);
    console.log(`🎭 Instruções: "${process.env.OPENROUTER_TTS_INSTRUCTIONS || 'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.'}"\n`);

    const phrase = 'Pois não, senhor. Todos os subsistemas de voz e audição estão operacionais.';
    console.log(`📢 Sintetizando frase de teste: "${phrase}"\n`);

    const t0 = Date.now();
    const res = await openRouterTts.speak(phrase);
    const elapsed = Date.now() - t0;

    console.log('--- RESULTADO ---');
    console.log(`HTTP Status: ${res.status}`);
    console.log(`X-Generation-Id: ${res.generationId || 'n/a'}`);
    console.log(`Clonagem enviada: ${Boolean(res.voiceCloneUsed)}`);
    console.log(`Latência total: ${res.durationMs ?? elapsed} ms`);

    if (!res.success || !res.audioBase64) {
      console.error(`❌ Falha na síntese OpenRouter: ${res.error}`);
      process.exit(1);
    }

    const audioBuffer = Buffer.from(res.audioBase64, 'base64');
    const outPath = path.resolve(process.cwd(), 'temp_openrouter_test.mp3');
    fs.writeFileSync(outPath, audioBuffer);
    console.log(`✅ Áudio salvo com sucesso em: ${outPath} (${audioBuffer.byteLength} bytes, ${res.mimeType})`);
    return;
  }

  await runWithStandaloneFetch(apiKey);
}

main().catch((err) => {
  console.error('Erro inesperado no teste OpenRouter TTS:', err);
  process.exit(1);
});
