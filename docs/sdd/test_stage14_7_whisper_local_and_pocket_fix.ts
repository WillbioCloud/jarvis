import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  LocalSttService,
  filterWhisperHallucinations,
  setLocalSttMockForTesting,
} from '../../electron/localStt';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import {
  speakPocketTts,
  validateAudioMagicHeader,
  sanitizeTextForPocketTts,
  setPocketTtsMockForTesting,
  resetPocketTtsCacheForTesting,
} from '../../electron/localTts';
import { TtsSink } from '../../src/services/ttsSink';
import { normalizeSttTelemetryLabel } from '../../src/services/turnTelemetry';

function createValidWavBuffer(durationMs = 150, sampleRate = 16000): Buffer {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.sin((2 * Math.PI * 160 * i) / sampleRate) * 0.4;
    buf.writeInt16LE(Math.floor(val * 32767), 44 + i * 2);
  }
  return buf;
}

async function runStage14_7Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 14.7: WHISPER LOCAL (PT-BR) + GROQ FALLBACK');
  console.log('   & VALIDAÇÃO RIGOROSA DO POCKET TTS LOCAL (MAGIC HEADER + SCRIPT E2E)');
  console.log('================================================================================\n');

  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;
  const origPocketUrl = process.env.LOCAL_POCKET_TTS_URL;

  const memStorage: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
    setItem: (k: string, v: string) => { memStorage[k] = String(v); },
    removeItem: (k: string) => { delete memStorage[k]; },
    clear: () => { for (const k of Object.keys(memStorage)) delete memStorage[k]; },
  };

  try {
    // =========================================================================
    // TESTE 1: LocalSttService (/inference com language=pt + Filtro de Alucinações)
    // =========================================================================
    console.log('--- TESTE 1: Whisper Local POST /inference (language=pt) & Filtro de Alucinações ---');

    let capturedBodyText = '';
    let mockScenario: 'pt' | 'hallucination' | 'http500' = 'pt';

    const whisperServer = await new Promise<{ server: http.Server; port: number }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/inference') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(Buffer.from(c)));
          req.on('end', () => {
            capturedBodyText = Buffer.concat(chunks).toString('utf8');
            if (mockScenario === 'http500') {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'model overloaded' }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            const text =
              mockScenario === 'hallucination'
                ? 'Legendas pela comunidade Amara.org'
                : 'Pois não, senhor, abra o navegador.';
            res.end(JSON.stringify({ text }));
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as { port: number };
        resolve({ server: srv, port: addr.port });
      });
    });

    const stt = new LocalSttService();
    setLocalSttMockForTesting(null);
    const wavBuf = createValidWavBuffer(250, 16000);
    const wavAb = wavBuf.buffer.slice(wavBuf.byteOffset, wavBuf.byteOffset + wavBuf.byteLength) as ArrayBuffer;

    const ptRes = await stt.transcribeBuffer(wavAb, {
      inferenceUrl: `http://127.0.0.1:${whisperServer.port}/inference`,
    });
    assert.strictEqual(ptRes.success, true, 'Whisper Local /inference deve responder sucesso');
    assert.strictEqual(ptRes.engine, 'whisper-local');
    assert.strictEqual(ptRes.text, 'Pois não, senhor, abra o navegador.');
    assert.ok(capturedBodyText.includes('name="language"\r\n\r\npt'), 'FormData deve travar language=pt');
    assert.ok(capturedBodyText.includes('name="temperature"\r\n\r\n0.0'), 'FormData deve enviar temperature=0.0');

    // Alucinações clássicas de silêncio
    assert.strictEqual(filterWhisperHallucinations('[Música]'), '');
    assert.strictEqual(filterWhisperHallucinations('(Música)'), '');
    assert.strictEqual(filterWhisperHallucinations('Legendas pela comunidade'), '');
    assert.strictEqual(filterWhisperHallucinations('Obrigado por assistir.'), '');
    assert.strictEqual(filterWhisperHallucinations('...'), '');

    mockScenario = 'hallucination';
    const halRes = await stt.transcribeBuffer(wavAb, {
      inferenceUrl: `http://127.0.0.1:${whisperServer.port}/inference`,
    });
    assert.strictEqual(halRes.success, true);
    assert.strictEqual(halRes.text, '', 'Alucinação retornada pelo /inference deve ser filtrada para ""');

    await new Promise<void>((r) => whisperServer.server.close(() => r()));
    console.log('  ✅ [PASS] Whisper Local POST /inference (language=pt) e filtro de alucinações validados.');

    // =========================================================================
    // TESTE 2: Fallback Automático Whisper Local -> Groq Whisper
    // =========================================================================
    console.log('\n--- TESTE 2: Fallback Automático Whisper Local -> Groq Whisper ---');

    let whisperCalls = 0;
    let groqCalls = 0;
    const fallbackOutcome = await executeModeAwareStt(wavAb, {
      mode: 'active',
      allowCloudSttFallback: true,
      hasGroqKey: true,
      whisperLocalReady: true,
      tryWhisperLocal: async () => {
        whisperCalls++;
        return { success: false, reason: 'local_whisper_offline', error: 'whisper-server.exe ausente' };
      },
      tryGroq: async () => {
        groqCalls++;
        return { ok: true, text: 'Transcrição recuperada via Groq', reason: 'vazio' };
      },
    });

    assert.strictEqual(whisperCalls, 1);
    assert.strictEqual(groqCalls, 1);
    assert.strictEqual(fallbackOutcome.respondingProvider, 'groq');
    assert.strictEqual(fallbackOutcome.sttRes.text, 'Transcrição recuperada via Groq');
    assert.strictEqual(normalizeSttTelemetryLabel('whisper-local'), 'whisper-local');
    assert.strictEqual(normalizeSttTelemetryLabel('groq'), 'groq-whisper');
    console.log('  ✅ [PASS] Fallback automático Whisper Local -> Groq Whisper validado.');

    // =========================================================================
    // TESTE 3: Pocket TTS Validação Rigorosa (Magic Header RIFF + >= 1024 bytes)
    // =========================================================================
    console.log('\n--- TESTE 3: Pocket TTS Magic Header RIFF, Rejeição de 200 Vazio & Fallback OpenRouter ---');
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();

    let pocketScenario: 'valid' | 'too_short' | 'corrupt_header' = 'valid';
    let receivedPocketText = '';

    const validWav = createValidWavBuffer(250, 16000); // > 1024 bytes, RIFF valid
    assert.ok(validWav.length >= 1024);
    assert.strictEqual(validateAudioMagicHeader(validWav).valid, true);
    assert.strictEqual(validateAudioMagicHeader(Buffer.from('{"status":"ok"}')).valid, false);
    assert.strictEqual(sanitizeTextForPocketTts('**Olá** `senhor` 🚀!'), 'Olá senhor !');

    const pocketServer = await new Promise<{ server: http.Server; port: number }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/tts') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(Buffer.from(c)));
          req.on('end', () => {
            receivedPocketText = Buffer.concat(chunks).toString('utf8');
            if (pocketScenario === 'too_short') {
              res.writeHead(200, { 'Content-Type': 'audio/wav' });
              res.end(Buffer.alloc(128, 0));
              return;
            }
            if (pocketScenario === 'corrupt_header') {
              res.writeHead(200, { 'Content-Type': 'audio/wav' });
              res.end(Buffer.alloc(2048, 0x41)); // "AAAA..." != RIFF
              return;
            }
            res.writeHead(200, { 'Content-Type': 'audio/wav' });
            res.end(validWav);
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as { port: number };
        resolve({ server: srv, port: addr.port });
      });
    });

    process.env.LOCAL_POCKET_TTS_URL = `http://127.0.0.1:${pocketServer.port}/tts`;

    const okPocket = await speakPocketTts('**Olá** senhor! 🎙️');
    assert.strictEqual(okPocket.success, true, 'WAV >= 1024 bytes com header RIFF deve passar');
    assert.strictEqual(okPocket.provider, 'pocket_tts');
    assert.ok(receivedPocketText.includes('Olá senhor!'), 'Texto limpo sem markdown/emoji deve ser enviado');

    pocketScenario = 'too_short';
    const shortPocket = await speakPocketTts('Teste curto demais');
    assert.strictEqual(shortPocket.success, false, '200 OK com < 1024 bytes DEVE falhar explicitamente');
    assert.match(shortPocket.error || '', /Resposta inválida|áudio vazio/i);

    pocketScenario = 'corrupt_header';
    const corruptPocket = await speakPocketTts('Teste header inválido');
    assert.strictEqual(corruptPocket.success, false, '200 OK com header inválido (!= RIFF/MP3/OGG) DEVE falhar');

    // Quando Pocket retorna resposta inválida no TtsSink, cai automaticamente para OpenRouter
    let openRouterFallbackCalled = false;
    (globalThis as any).window = {
      electronAPI: {
        speakPocketTts: (txt: string) => speakPocketTts(txt),
        speakOpenRouterTts: async () => {
          openRouterFallbackCalled = true;
          return {
            success: true,
            provider: 'openrouter_s2_pro',
            status: 200,
            audioBase64: validWav.toString('base64'),
            mimeType: 'audio/mpeg',
            durationMs: 120,
          };
        },
      },
    };

    const sink = new TtsSink({
      hasOpenRouterTts: true,
      preferLocalPocketTts: true,
      audioPlayer: {
        init: () => {},
        playAudioBlob: async () => true,
        setOnEnd: () => {},
        markStreamFinished: () => {},
      },
    });
    const fbRes = await sink.speak('Fallback após resposta inválida do Pocket.');
    assert.strictEqual(fbRes.success, true);
    assert.strictEqual(openRouterFallbackCalled, true, 'Deve acionar OpenRouter após Pocket retornar áudio inválido');
    assert.strictEqual(fbRes.provider, 'openrouter_s2_pro');

    await new Promise<void>((r) => pocketServer.server.close(() => r()));
    console.log('  ✅ [PASS] Validação RIFF (>=1024B) e fallback automático para OpenRouter aprovados.');

    // =========================================================================
    // TESTE 4: Zero Referências Residuais a Parakeet no Pipeline Ativo
    // =========================================================================
    console.log('\n--- TESTE 4: Verificação Estrutural Sem Parakeet no Pipeline Ativo ---');
    const filesToCheck = [
      'electron/localStt.ts',
      'electron/ambientSttTracker.ts',
      'electron/main.ts',
      'src/services/turnTelemetry.ts',
      'src/services/wakeWordService.ts',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8').toLowerCase();
      assert.ok(!content.includes('parakeet'), `Arquivo ${rel} não pode mais conter referências ao Parakeet`);
    }
    assert.strictEqual(fs.existsSync(path.join(process.cwd(), 'resources/stt/parakeet-int8')), false);
    assert.strictEqual(fs.existsSync(path.join(process.cwd(), 'scripts/test_pocket_tts.mjs')), true);
    console.log('  ✅ [PASS] Pipeline STT 100% livre de Parakeet e script E2E Pocket TTS presente.');

    console.log('\n================================================================================');
    console.log('🎉 PORTÃO DA ETAPA 14.7 VALIDADO COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    setLocalSttMockForTesting(null);
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();
    (globalThis as any).window = origWindow;
    (globalThis as any).localStorage = origLocalStorage;
    if (origPocketUrl === undefined) delete process.env.LOCAL_POCKET_TTS_URL;
    else process.env.LOCAL_POCKET_TTS_URL = origPocketUrl;
  }
}

runStage14_7Tests().catch((err) => {
  console.error('\n❌ FALHA NA SUÍTE DA ETAPA 14.7:', err);
  process.exit(1);
});
