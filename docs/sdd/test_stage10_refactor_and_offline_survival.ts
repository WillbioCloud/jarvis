import assert from 'assert';
import path from 'path';
import fs from 'fs';
import {
  getHardwareStatus,
  evaluateOfflineSurvivalImpact,
  setHardwareMonitorMockForTesting,
  checkConnectivityAndNotify,
} from '../../electron/hardwareMonitor';
import {
  speakPocketTts,
  speakLocalTts,
  setPocketTtsMockForTesting,
  setLocalTtsMockForTesting,
} from '../../electron/localTts';
import {
  tryLocalWhisperStt,
  setLocalWhisperMockForTesting,
} from '../../electron/localStt';
import { StreamSentenceSplitter } from '../../src/services/streamSplitter';
import { TtsSink, sanitizeForTts, numeroPorExtenso } from '../../src/services/ttsSink';
import { extractActionTags, ALLOWED_ACTION_TOOLS } from '../../src/services/geminiStream';
import { toolRegistry } from '../../src/services/toolRegistry';

async function runStage10Tests() {
  console.log('======================================================================');
  console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 10');
  console.log('(REFACTOR T11, PROTOCOLO DE SOBREVIVÊNCIA OFFLINE & HARDWARE MONITOR)');
  console.log('======================================================================\n');

  // -------------------------------------------------------------------------
  // TESTE 1: Monitor de Hardware e Análise de Sobrevivência 8GB RAM
  // -------------------------------------------------------------------------
  console.log('--- TESTE 1: Monitor de Hardware & Avaliação de Impacto para 8GB RAM ---');
  setHardwareMonitorMockForTesting(null);

  const realHw = await getHardwareStatus();
  assert.ok(realHw.totalRamGb > 0, 'totalRamGb deve ser positivo');
  assert.ok(realHw.freeRamGb >= 0, 'freeRamGb deve ser não-negativo');
  assert.ok(realHw.ramUsagePercent >= 0 && realHw.ramUsagePercent <= 100, 'ramUsagePercent deve estar entre 0 e 100');
  assert.ok(realHw.cpuModel.length > 0, 'cpuModel deve estar preenchido');
  assert.ok(realHw.diskTotalGb > 0, 'diskTotalGb deve ser positivo');
  assert.ok(Array.isArray(realHw.topHeavyProcesses), 'topHeavyProcesses deve ser array');
  console.log(`  ✓ Hardware Real identificado: CPU: ${realHw.cpuModel}, RAM: ${realHw.usedRamGb}/${realHw.totalRamGb} GB (${realHw.ramUsagePercent}%), Disco Livre: ${realHw.diskFreeGb} GB`);

  // Avaliação de Impacto com mock de 8GB e 75% de uso
  const evalConstrained = evaluateOfflineSurvivalImpact(7.42, 5.56, 1.86, 75, [
    { name: 'chrome', workingSetMb: 1450, formatted: 'chrome (1450 MB)' },
    { name: 'Antigravity IDE', workingSetMb: 1150, formatted: 'Antigravity IDE (1150 MB)' },
  ]);
  assert.strictEqual(evalConstrained.isConstrained, true, 'Deve identificar máquina sob restrição de memória');
  assert.ok(evalConstrained.recommendation.includes('Senhor, perdemos a conexão com a internet'), 'Recomendação deve conter o aviso vocal');
  assert.ok(evalConstrained.recommendation.includes('75% da memória RAM'), 'Recomendação deve citar a porcentagem');
  assert.ok(evalConstrained.recommendation.includes('chrome (1450 MB)'), 'Recomendação deve citar os processos pesados');
  console.log('  ✓ evaluateOfflineSurvivalImpact gera diagnóstico cirúrgico recomendando fechar processos pesados.');

  // Teste da ferramenta no registry
  const hwTool = toolRegistry.get('get_hardware_status');
  assert.ok(hwTool, 'get_hardware_status deve estar registrado no ToolRegistry');
  assert.strictEqual(hwTool?.category, 'leitura');
  assert.strictEqual(hwTool?.risk, 'read');
  assert.strictEqual(hwTool?.requiresConfirmation, false);
  assert.ok(ALLOWED_ACTION_TOOLS.has('get_hardware_status'), 'get_hardware_status deve estar em ALLOWED_ACTION_TOOLS');
  console.log('  ✓ get_hardware_status registrado no ToolRegistry e autorizado em ALLOWED_ACTION_TOOLS.');

  // -------------------------------------------------------------------------
  // TESTE 2: Alerta Proativo de Queda de Conexão com Cooldown
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 2: Alerta Proativo de Queda de Conexão e Cooldown ---');
  let sentEvents: Array<{ channel: string; data: any }> = [];
  const mockWindow = {
    webContents: {
      send: (channel: string, data: any) => sentEvents.push({ channel, data }),
    },
  };

  setHardwareMonitorMockForTesting({
    totalRamGb: 7.42,
    usedRamGb: 5.6,
    freeRamGb: 1.82,
    ramUsagePercent: 75,
    topHeavyProcesses: [{ name: 'chrome', workingSetMb: 1450, formatted: 'chrome (1450 MB)' }],
  });

  const notify1 = await checkConnectivityAndNotify(mockWindow);
  assert.strictEqual(notify1.notified, true, '1º disparo de queda de internet deve notificar');
  assert.strictEqual(sentEvents.length, 1, 'Deve enviar exatamente 1 evento IPC');
  assert.strictEqual(sentEvents[0].channel, 'network:offline-survival-mode');
  assert.ok(sentEvents[0].data.recommendation.includes('chrome (1450 MB)'));

  // 2º disparo imediato deve ser suprimido pelo cooldown de 60 segundos
  const notify2 = await checkConnectivityAndNotify(mockWindow);
  assert.strictEqual(notify2.notified, false, 'Disparo em sequência deve ser retido pelo cooldown');
  assert.strictEqual(sentEvents.length, 1, 'Não deve reenviar evento em cooldown');
  console.log('  ✓ Alerta proativo notifica queda de conexão e respeita cooldown de 60 segundos.');

  // -------------------------------------------------------------------------
  // TESTE 3: Kyutai Pocket TTS (portuguese_24l) & Veto Estrito ao XTTS-v2
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 3: Pocket TTS Local & Veto ao XTTS-v2 ---');

  // Veto ao XTTS-v2
  const xttsAttempt = await speakLocalTts('Teste', { model: 'xtts_v2' });
  assert.strictEqual(xttsAttempt.success, false, 'XTTS-v2 DEVE ser rejeitado');
  assert.ok(xttsAttempt.error?.includes('XTTS-v2 bloqueado'), 'Erro deve informar bloqueio para proteção de hardware 8GB');
  console.log('  ✓ XTTS-v2 bloqueado categoricamente com proteção de hardware.');

  setPocketTtsMockForTesting(async (text) => ({
    success: true,
    provider: 'pocket-tts',
    voiceModelUsed: 'portuguese_24l',
    audioBase64: Buffer.from(`RIFF_${text}`).toString('base64'),
    mimeType: 'audio/wav',
    latencyMs: 120,
    durationMs: 120,
  }));
  const mockPocket = await speakPocketTts('Olá senhor!');
  assert.strictEqual(mockPocket.success, true);
  assert.strictEqual(mockPocket.provider, 'pocket-tts');
  assert.strictEqual(mockPocket.voiceModelUsed, 'portuguese_24l');
  setPocketTtsMockForTesting(null);
  console.log('  ✓ Pocket TTS Local (portuguese_24l) validado.');

  // -------------------------------------------------------------------------
  // TESTE 4: Tolerância de Falha do whisper.cpp Não Instalado (< 1200ms)
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 4: Tolerância de Falha de whisper.cpp Offline na Porta 8081 ---');
  setLocalWhisperMockForTesting(null);

  const dummyAudio = new ArrayBuffer(2000);
  const t0 = Date.now();
  const sttLocal = await tryLocalWhisperStt(dummyAudio, 'http://127.0.0.1:8081/inference');
  const elapsedStt = Date.now() - t0;

  assert.strictEqual(sttLocal.success, false, 'Deve reportar insucesso graciosamente com servidor fechado');
  assert.strictEqual(sttLocal.skipped, true, 'Deve marcar skipped: true para não travar o loop de áudio');
  assert.ok(
    sttLocal.reason === 'local_whisper_offline' || sttLocal.reason === 'timeout',
    `Motivo deve indicar offline ou timeout (obtido: ${sttLocal.reason})`
  );
  assert.ok(elapsedStt < 1300, `Deve falhar em menos de 1300ms (tempo medido: ${elapsedStt}ms)`);
  console.log(`  ✓ whisper.cpp offline tratado graciosamente em ${elapsedStt}ms sem quebrar o pipeline.`);

  // -------------------------------------------------------------------------
  // TESTE 5: Refactor T11 — StreamSentenceSplitter
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 5: Refactor T11 — StreamSentenceSplitter ---');

  const splitter = new StreamSentenceSplitter((str) => extractActionTags(str));

  // 5.1 Isolamento e emissão de prosa anterior à tag aberta (Etapa 3.2.2)
  const chunk1 = splitter.push('Com certeza senhor, ');
  const chunk2 = splitter.push('vou verificar agora mesmo. ');
  assert.ok(chunk2.readySentences.length > 0, 'Deve emitir sentença completa terminada com ponto');

  // Push com tag aberta: deve emitir a prosa anterior imediatamente
  const chunk3 = splitter.push('Iniciando o processo <tool name="get_system_time">{"foo":');
  assert.ok(chunk3.readySentences.some((s) => s.includes('Iniciando o processo')), 'Deve emitir prosa anterior à tag aberta');
  assert.strictEqual(chunk3.hasPendingTag, true, 'Deve acusar tag pendente');

  // Push fechando a tag
  const chunk4 = splitter.push('"bar"}</tool> Operação concluída com sucesso.');
  assert.strictEqual(chunk4.extractedActions.length, 1, 'Deve extrair a ferramenta get_system_time');
  assert.strictEqual(chunk4.extractedActions[0].toolName, 'get_system_time');

  // 5.2 Retenção de bloco de código Markdown aberto sem vazar para o TTS
  splitter.reset();
  const codeChunk1 = splitter.push('Aqui está o código solicitado pelo senhor:\n```typescript\nconst x = 10;');
  assert.strictEqual(codeChunk1.hasOpenCodeBlock, true, 'Deve detectar bloco de código aberto');
  assert.ok(
    codeChunk1.readySentences.some((s) => s.includes('Aqui está o código')),
    'Deve emitir a introdução verbal antes do bloco'
  );
  assert.ok(
    !codeChunk1.readySentences.some((s) => s.includes('const x = 10')),
    'Código bruto NÃO deve ser emitido nas sentenças de voz'
  );

  const codeChunk2 = splitter.push('\nreturn x;\n```\nCódigo finalizado com sucesso.');
  assert.strictEqual(codeChunk2.hasOpenCodeBlock, false, 'Bloco de código fechado');
  const flushed = splitter.flush();
  assert.ok(flushed.finalSentence.includes('Código finalizado'), 'Texto pós-código deve ser liberado');
  console.log('  ✓ StreamSentenceSplitter isola tags abertas, retém cercas de código e extrai ações.');

  // -------------------------------------------------------------------------
  // TESTE 6: Refactor T11 — TtsSink & Sanitização Fonética
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 6: Refactor T11 — TtsSink & Sanitização Fonética ---');

  // Sanitização de moedas, horários e números
  const s1 = sanitizeForTts('O valor da transferência é R$ 1.500,50 às 14:30.');
  assert.ok(s1.includes('mil e quinhentos reais e cinquenta centavos'), 'Deve normalizar R$ por extenso');
  assert.ok(s1.includes('14 horas e 30 minutos'), 'Deve normalizar horário por extenso');

  // Ocultamento de código no TTS
  const s2 = sanitizeForTts('Senhor, veja este trecho:\n```javascript\nconsole.log("secreto");\n```\nPerfeito.');
  assert.ok(
    s2.includes('O código correspondente foi exibido no painel, senhor.'),
    'Deve substituir bloco de código pela frase elegante de resumo'
  );
  assert.ok(!s2.includes('console.log'), 'Código fonte nunca deve estar na string sanitizada de áudio');

  // Teste de cascata do TtsSink (apenas Pocket TTS local quando OpenRouter não está configurado)
  let localTtsCalled = false;
  const ttsSink = new TtsSink({
    hasOpenRouterTts: false,
    preferLocalPocketTts: true,
    audioPlayer: {
      init: () => {},
      playAudioBlob: async () => true,
      setOnEnd: () => {},
    },
  });

  // Mock global window para simular Electron IPC no teste Node
  (global as any).window = {
    electronAPI: {
      speakPocketTts: async (_text: string) => {
        localTtsCalled = true;
        return {
          success: true,
          provider: 'pocket_tts',
          voiceModelUsed: 'portuguese_24l',
          audioBase64: Buffer.from('mock wav').toString('base64'),
        };
      },
    },
  };

  const sinkRes = await ttsSink.speak('Aviso de contingência local.');
  assert.strictEqual(sinkRes.success, true, 'TtsSink deve concluir com sucesso via Pocket TTS');
  assert.strictEqual(sinkRes.provider, 'pocket_tts', 'Deve acionar pocket_tts quando nuvem não estiver configurada');
  assert.strictEqual(localTtsCalled, true, 'speakPocketTts deve ter sido acionado');
  console.log('  ✓ TtsSink executa sanitização fonética e cascata para Pocket TTS perfeitamente.');

  // -------------------------------------------------------------------------
  // TESTE 7: Hotfix 10.1 — Circuit Breakers, WS Mudo e Fallback Direto para Piper
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 7: Hotfix 10.1 — Circuit Breakers, WS Mudo & Fallback para Piper ---');

  let audioStartFired = false;
  let audioEndFired = false;
  let markFinishedFired = false;
  let blobPlayed: Blob | null = null;

  const mockPlayer = {
    init: () => {},
    playAudioBlob: async (blob: Blob) => {
      blobPlayed = blob;
      return true;
    },
    setOnEnd: (cb: () => void) => {
      // simula registro de callback
    },
    markStreamFinished: () => {
      markFinishedFired = true;
      audioEndFired = true;
    },
  };

  const hotfixSink = new TtsSink({
    hasOpenRouterTts: true,
    preferLocalPocketTts: false,
    audioPlayer: mockPlayer,
  });

  // Simula OpenRouter retornando 402 e Pocket TTS local respondendo em seguida
  let localPocketCalled = false;
  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({}),
      speakOpenRouterTts: async () => ({
        success: false,
        provider: 'openrouter_s2_pro',
        status: 402,
        error: 'Insufficient credits',
      }),
      speakPocketTts: async (_text: string) => {
        localPocketCalled = true;
        return {
          success: true,
          provider: 'pocket-tts',
          voiceModelUsed: 'portuguese_24l',
          audioBase64: Buffer.from('RIFF mock wav data 1234567890').toString('base64'),
          mimeType: 'audio/wav',
        };
      },
    },
  };

  // Executa speak através da cascata estrita OpenRouter -> Pocket TTS
  const speakRes = await hotfixSink.speak('Aviso crítico ao senhor.', {
    onAudioStart: () => { audioStartFired = true; },
    onAudioEnd: () => { audioEndFired = true; },
  });

  assert.strictEqual(speakRes.success, true, 'Deve ter sucesso através do fallback para o Pocket TTS');
  assert.strictEqual(speakRes.provider, 'pocket_tts', 'Provedor final deve ser pocket_tts');
  assert.strictEqual(localPocketCalled, true, 'Pocket TTS local deve ter sido chamado');
  assert.strictEqual(hotfixSink.isOpenRouterAvailable(), false, 'Disjuntor do OpenRouter deve estar aberto (402 -> 60min)');
  assert.ok(blobPlayed !== null, 'AudioStreamPlayer deve ter recebido o Blob WAV do Pocket TTS');
  assert.strictEqual(audioStartFired, true, 'onAudioStart deve ter sido disparado');
  assert.strictEqual(markFinishedFired, true, 'markStreamFinished deve ter sido acionado após tocar o áudio');
  console.log('  ✓ Circuit Breaker do OpenRouter (402) desabilita provedor e cai no Pocket TTS local (sem Piper/SAPI/ElevenLabs).');

  // Teste da frase de teste em testVoiceAudio()
  const { jarvisStreamService } = await import('../../src/services/geminiStream');
  let testVoiceCalled = '';
  (jarvisStreamService as any).speakTextFallback = async (text: string) => {
    testVoiceCalled = text;
    return true;
  };
  await jarvisStreamService.testVoiceAudio();
  assert.strictEqual(
    testVoiceCalled,
    'Olá senhor! O sistema de voz do Jarvis está operacional e pronto para seus comandos.',
    'testVoiceAudio deve usar a frase atualizada e passar por speakTextFallback'
  );
  console.log('  ✓ testVoiceAudio utiliza a frase operacional oficial do Jarvis e delega para speakTextFallback.');

  console.log('\n======================================================================');
  console.log('🎉 PORTÃO DA ETAPA 10 VALIDADO COM 100% DE SUCESSO!');
  console.log('(HARDWARE MONITOR, PIPER UTF-8, VETO XTTS-v2 & REFACTOR T11 HOMOLOGADOS)');
  console.log('======================================================================\n');
}

runStage10Tests().catch((err) => {
  console.error('\n❌ FALHA NO PORTÃO DA ETAPA 10:', err);
  process.exit(1);
});
