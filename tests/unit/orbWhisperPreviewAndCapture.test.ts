import assert from 'node:assert/strict';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  LocalSttService,
  filterWhisperHallucinations,
} from '../../electron/localStt';
import { turnSilenceMs } from '../../src/services/voiceRecorder';

function createSilentWav16k(durationMs = 500): ArrayBuffer {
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

async function runTests() {
  console.log('=== TESTES PROBLEMA 2: PRÉVIAS ATRASADAS SEM REINÍCIO, SEM ACÚMULO E SEGMENTAÇÃO DO ORB ===\n');

  // 1. Segmentação de silêncio por turno (vocativo "Jarvis", pausas e parciais com interrogação)
  assert.equal(turnSilenceMs('Jarvis,'), 1450, 'Vírgula mantém janela longa para continuação');
  assert.equal(turnSilenceMs('Jarvis'), 1350, 'Vocativo isolado "Jarvis" aguarda continuação natural');
  assert.equal(turnSilenceMs('Olá Jarvis.'), 1350, 'Saudação + Jarvis aguarda continuação');
  assert.equal(turnSilenceMs('', 600), 1350, 'Abertura curta antes da 1ª parcial não fecha cedo');
  assert.equal(
    turnSilenceMs('Qual é o próximo?'),
    1000,
    'Parcial terminada em "?" não deve cortar turno precocemente em 680ms'
  );
  assert.equal(turnSilenceMs('Confira os compromissos da semana.'), 1000);
  console.log('  ✅ [PASS] turnSilenceMs preserva pausa pós-vocativo "Jarvis" e evita corte precoce em "?"');

  // 2. Filtro de alucinações não-verbais sem suprimir "Olá, Jarvis." real e sem reescrita fonética forçada
  assert.equal(filterWhisperHallucinations('[Som de alvo]'), '');
  assert.equal(filterWhisperHallucinations('[Som de almoço]'), '');
  assert.equal(filterWhisperHallucinations('(Ruído de fundo)'), '');
  assert.equal(filterWhisperHallucinations('Português do Brasil. Olá, Jarvis.'), '');
  assert.equal(filterWhisperHallucinations('Olá, Jarvis.'), 'Olá, Jarvis.');
  assert.equal(filterWhisperHallucinations('Peguei as chaves na mesa.'), 'Peguei as chaves na mesa.');

  const mainSource = fs.readFileSync(path.resolve(__dirname, '../../electron/main.ts'), 'utf8');
  const streamSource = fs.readFileSync(path.resolve(__dirname, '../../src/services/geminiStream.ts'), 'utf8');
  assert.equal(
    /replace\([^)]*(?:jervis|jarviz|charvis|djarvis)/i.test(mainSource),
    false,
    'electron/main.ts não deve substituir palavras parecidas à força'
  );
  assert.equal(
    /replace\([^)]*(?:jervis|jarviz|iarvis|yarvis)/i.test(streamSource),
    false,
    'src/services/geminiStream.ts não deve substituir palavras parecidas à força'
  );
  console.log('  ✅ [PASS] Alucinações de ruído filtradas e substituição forçada de palavras ausente');

  // 3. Descarte de prévia atrasada SEM reiniciar servidor saudável e SEM acumular inferências
  let currentInFlight = 0;
  let maxConcurrentInFlight = 0;
  let totalServerRequests = 0;
  let nextDelayMs = 220;
  let nextResponseText = 'Jarvis, abra a agenda.';

  const stubServer = http.createServer((req, res) => {
    if (req.url !== '/inference') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    totalServerRequests += 1;
    currentInFlight += 1;
    if (currentInFlight > maxConcurrentInFlight) {
      maxConcurrentInFlight = currentInFlight;
    }
    const delay = nextDelayMs;
    const replyText = nextResponseText;
    req.resume();
    const timer = setTimeout(() => {
      currentInFlight -= 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: replyText }));
    }, delay);
    res.on('close', () => {
      if (!res.writableEnded) {
        clearTimeout(timer);
        currentInFlight -= 1;
      }
    });
  });

  await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
  const addr = stubServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const stt = new LocalSttService();
  const origEnvPort = process.env.LOCAL_WHISPER_PORT;
  process.env.LOCAL_WHISPER_PORT = String(port);
  // Vincula processo fictício saudável para rastrear qualquer tentativa de stopServer()
  let stopServerCalls = 0;
  const origStop = stt.stopServer.bind(stt);
  stt.stopServer = () => {
    stopServerCalls += 1;
    origStop();
  };
  const makeFakeServerProcess = () => ({
    pid: 999999,
    killed: false,
    exitCode: null as number | null,
    signalCode: null as string | null,
    once: (_ev: string, cb: () => void) => {
      setTimeout(cb, 5);
    },
    kill: function () {
      this.killed = true;
      this.exitCode = 0;
    },
  });
  (stt as any).serverProcess = makeFakeServerProcess();
  (stt as any).serverReady = true;
  (stt as any).orbProfile = true;

  try {
    const sampleWav = createSilentWav16k(600);

    // 3a. Prévia atrasada (220ms > prazo de 60ms, mas < watchdog rígido de 2000ms)
    const t0 = Date.now();
    const latePreview = await stt.transcribeBuffer(sampleWav, {
      orb: true,
      partial: true,
      timeoutMs: 60,
      hardTimeoutMs: 2000,
    });
    const callerElapsed = Date.now() - t0;

    assert.equal(latePreview.success, false);
    assert.equal(latePreview.skipped, true);
    assert.equal(latePreview.reason, 'timeout');
    assert.ok(callerElapsed < 170, `Prévia atrasada deve liberar o chamador rápido (${callerElapsed}ms)`);
    assert.equal(stopServerCalls, 0, 'Prévia atrasada NÃO deve reiniciar whisper-server.exe saudável');

    // Enquanto a 1ª prévia ainda drena no servidor (~150ms restantes):
    // - nova prévia deve ser descartada imediatamente (sem empilhar no servidor)
    // - pedido final deve aguardar na fila única e rodar logo após a drenagem
    nextDelayMs = 40;
    nextResponseText = 'Jarvis, abra a agenda de amanhã por favor.';
    const droppedOverlappingPreview = await stt.transcribeBuffer(sampleWav, {
      orb: true,
      partial: true,
    });
    assert.equal(droppedOverlappingPreview.skipped, true, 'Prévia concorrente deve ser pulada enquanto servidor drena');

    const queuedFinal = await stt.transcribeBuffer(sampleWav, {
      orb: true,
      partial: false,
    });
    assert.equal(queuedFinal.success, true, 'Transcrição final em fila deve suceder no mesmo servidor aquecido');
    assert.equal(queuedFinal.text, 'Jarvis, abra a agenda de amanhã por favor.');
    assert.equal(maxConcurrentInFlight, 1, 'Nunca pode haver mais de 1 inferência simultânea no whisper-server');
    assert.equal(totalServerRequests, 2, 'Apenas a 1ª prévia e o final devem ter chegado ao servidor HTTP');
    assert.equal(stopServerCalls, 0, 'Zero reinícios do servidor após prévia atrasada + final bem-sucedido');
    console.log('  ✅ [PASS] Prévia atrasada descartada com 0 reinícios e concorrência máxima = 1');

    // 3b. Se o servidor realmente travar (exceder hardTimeoutMs), o watchdog deve reiniciar o processo
    nextDelayMs = 1500;
    const hungPreview = await stt.transcribeBuffer(sampleWav, {
      orb: true,
      partial: true,
      timeoutMs: 40,
      hardTimeoutMs: 130,
    });
    assert.equal(hungPreview.reason, 'timeout');
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(stopServerCalls, 1, 'Servidor genuinamente travado acima do hardTimeoutMs deve ser encerrado');
    console.log('  ✅ [PASS] Watchdog rígido reinicia o servidor apenas quando genuinamente travado');
  } finally {
    if (origEnvPort === undefined) delete process.env.LOCAL_WHISPER_PORT;
    else process.env.LOCAL_WHISPER_PORT = origEnvPort;
    (stt as any).serverProcess = null;
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  }

  console.log('\n🎉 TODOS OS TESTES DO PROBLEMA 2 PASSARAM COM 100% DE SUCESSO!');
}

runTests().catch((err) => {
  console.error('❌ Falha nos testes do Problema 2:', err);
  process.exit(1);
});
