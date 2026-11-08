/**
 * Suíte de Testes e Validação do Portão — Etapa 5.5 (Biometria Vocal ECAPA-TDNN & Motor Sistema 1 LAYA)
 *
 * Portão:
 * 1. Motor de biometria vocal extrai embeddings 192d L2 consistentes (cosseno >= 0.80 mesmo locutor, < 0.60 impostor).
 * 2. Quarentena de jarvis_voiceprints.json corrompido e persistência atômica funcionais.
 * 3. Ferramentas write_destructive no ToolRegistry bloqueadas com BIOMETRIC_MISMATCH para locutor não autorizado.
 * 4. Primitivos Sistema 1 (Noul, Choice, Score) executando em < 50ms na CPU.
 * 5. Diagnóstico D7 resolvido: conceitos estáveis de programação não disparam search_web; consultas em tempo real disparam search_web.
 * 6. Novas ferramentas de voz registradas no ToolRegistry.
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  SpeakerAuthEngine,
  setVoiceprintsPathForTesting,
  cosineSimilarity,
  l2Normalize,
  extractPcmSamples,
  extractDeterministicSpectralEmbedding,
} from '../../electron/speakerAuth';
import { SystemOneEngine } from '../../electron/systemOne';
import { toolRegistry, ToolOutcome } from '../../src/services/toolRegistry';
import { jarvisStreamService } from '../../src/services/geminiStream';
import { logger } from '../../electron/log';

function createSyntheticWav(frequencyHz: number, durationMs: number = 600, sampleRate: number = 16000): Buffer {
  const sampleCount = Math.floor((durationMs / 1000) * sampleRate);
  const dataSize = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // Linear PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleRate;
    const f0 = Math.sin(2 * Math.PI * frequencyHz * t);
    const f1 = 0.5 * Math.sin(2 * Math.PI * (frequencyHz * 2.2) * t);
    const f2 = 0.25 * Math.sin(2 * Math.PI * (frequencyHz * 3.4) * t);
    const combined = (f0 + f1 + f2) / 1.75;
    const int16 = Math.max(-32768, Math.min(32767, Math.floor(combined * 28000)));
    buf.writeInt16LE(int16, 44 + i * 2);
  }

  return buf;
}

async function runStage5_5GateTests() {
  console.log('================================================================');
  console.log('INICIANDO BATERIA DE TESTES DO PORTÃO DA ETAPA 5.5');
  console.log('(BIOMETRIA VOCAL ECAPA-TDNN & MOTOR SISTEMA 1 LAYA)');
  console.log('================================================================\n');

  let passedAssertions = 0;
  const countPass = (msg: string) => {
    passedAssertions++;
    console.log(`  ✅ [PASS] ${msg}`);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-gate5_5-'));
  const testVoiceFilePath = path.join(tmpDir, 'jarvis_voiceprints.json');
  setVoiceprintsPathForTesting(testVoiceFilePath);

  try {
    // ----------------------------------------------------------------
    // TESTE 1: Extração Espectral e Verificação Geométrica de Cosseno
    // ----------------------------------------------------------------
    console.log('--- TESTE 1: Extração de Embedding 192d e Similaridade de Cosseno ---');
    const wavSenhor1 = createSyntheticWav(160, 600);
    const wavSenhor2 = createSyntheticWav(162, 600);
    const wavImpostor = createSyntheticWav(600, 600);

    const emb1 = extractDeterministicSpectralEmbedding(extractPcmSamples(wavSenhor1));
    const emb2 = extractDeterministicSpectralEmbedding(extractPcmSamples(wavSenhor2));
    const embImp = extractDeterministicSpectralEmbedding(extractPcmSamples(wavImpostor));

    assert.strictEqual(emb1.length, 192, 'Embedding deve ter exatamente 192 dimensões');
    countPass('Dimensão exata do embedding: 192 floats');

    const norm1 = Math.sqrt(emb1.reduce((s, x) => s + x * x, 0));
    assert.ok(Math.abs(norm1 - 1.0) < 1e-4, 'Embedding gerado deve possuir norma L2 unitária');
    countPass('Normalização Euclidiana L2 unitária comprovada');

    const scoreSame = cosineSimilarity(emb1, emb2);
    const scoreDiff = cosineSimilarity(emb1, embImp);

    assert.ok(scoreSame >= 0.80, `Similaridade do mesmo locutor deve ser >= 0.80 (obtido: ${scoreSame.toFixed(3)})`);
    countPass(`Similaridade entre amostras do mesmo locutor: ${scoreSame.toFixed(3)} >= 0.80`);

    assert.ok(scoreDiff < 0.60, `Similaridade com impostor deve ser < 0.60 (obtido: ${scoreDiff.toFixed(3)})`);
    countPass(`Rejeição acústica de impostor: ${scoreDiff.toFixed(3)} < 0.60`);

    // ----------------------------------------------------------------
    // TESTE 2: Enrollment, Verificação e Quarentena de Arquivo
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 2: Cadastro Vocal, Persistência Atômica e Quarentena ---');
    const engine = new SpeakerAuthEngine(tmpDir);

    const enrollRes = await engine.enrollVoiceSample(wavSenhor1, 'Senhor', 'owner');
    assert.strictEqual(enrollRes.success, true, 'Cadastro da amostra biométrica deve ser bem-sucedido');
    assert.strictEqual(enrollRes.profile?.role, 'owner', 'Perfil deve ter papel de owner');
    countPass('Amostra biométrica do Senhor cadastrada com sucesso');

    const verifySuccess = await engine.verifySpeaker(wavSenhor2);
    assert.strictEqual(verifySuccess.verified, true, 'Voz do Senhor deve ser verificada com sucesso');
    assert.strictEqual(verifySuccess.speaker, 'Senhor', 'Locutor identificado deve ser "Senhor"');
    countPass(`Locutor verificado: ${verifySuccess.speaker} com score ${(verifySuccess.score * 100).toFixed(0)}%`);

    const verifyBlocked = await engine.verifySpeaker(wavImpostor);
    assert.strictEqual(verifyBlocked.verified, false, 'Impostor não deve ser verificado');
    countPass('Voz de terceiro/impostor rejeitada com verified: false');

    // Quarentena de arquivo corrompido
    fs.writeFileSync(testVoiceFilePath, '{ "profiles": "invalido"CORRUPT', 'utf-8');
    const quarantineEngine = new SpeakerAuthEngine(tmpDir);
    const qStatus = quarantineEngine.getVoiceStatus();
    assert.strictEqual(qStatus.ownerEnrolled, false, 'Engine inicia base limpa após corrupção');

    const filesInTmp = fs.readdirSync(tmpDir);
    const hasCorruptBackup = filesInTmp.some((f) => f.startsWith('jarvis_voiceprints.corrupt-'));
    assert.ok(hasCorruptBackup, 'Arquivo corrompido deve ser movido para quarentena');
    countPass('Quarentena automática de arquivo corrompido validada');

    // ----------------------------------------------------------------
    // TESTE 3: Blindagem Biométrica no ToolRegistry (BIOMETRIC_MISMATCH)
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 3: Blindagem Biométrica Vocal no ToolRegistry ---');
    // Caso 1: Ferramenta write_destructive (purge_memory) por locutor não verificado
    const blockedPurge = await toolRegistry.execute('purge_memory', {}, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: false,
        speaker: 'Desconhecido',
        score: 0.38,
        ownerEnrolled: true,
      },
    });
    assert.strictEqual(blockedPurge.ok, false, 'purge_memory deve falhar para locutor não verificado');
    assert.strictEqual(blockedPurge.errorCode, 'BIOMETRIC_MISMATCH', 'Erro deve ser BIOMETRIC_MISMATCH');
    countPass('Bloqueio biométrico imediato em purge_memory (BIOMETRIC_MISMATCH)');

    // Caso 2: Ferramenta write_destructive (write_file) por locutor não verificado
    const blockedWrite = await toolRegistry.execute('write_file', { filePath: 'alvo.txt', content: 'hack' }, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: false,
        speaker: 'Impostor',
        score: 0.25,
        ownerEnrolled: true,
      },
    });
    assert.strictEqual(blockedWrite.errorCode, 'BIOMETRIC_MISMATCH', 'write_file deve retornar BIOMETRIC_MISMATCH');
    countPass('Bloqueio biométrico imediato em write_file (BIOMETRIC_MISMATCH)');

    // Caso 3: Ferramenta autorizada quando speakerVerification.verified = true
    const allowedOutcome = await toolRegistry.execute('purge_memory', {}, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: true,
        speaker: 'Senhor',
        score: 0.94,
        ownerEnrolled: true,
      },
    });
    assert.notStrictEqual(allowedOutcome.errorCode, 'BIOMETRIC_MISMATCH', 'Locutor verificado não deve receber BIOMETRIC_MISMATCH');
    countPass('Execução autorizada para o perfil do Senhor verificado');

    // ----------------------------------------------------------------
    // TESTE 4: Primitivos do Motor Sistema 1 LAYA
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 4: Primitivos Sistema 1 LAYA (Noul, Choice, Score) ---');
    const systemOne = new SystemOneEngine();

    const noulRes = await systemOne.noul('sim, confirmo a execução', 'confirm_action');
    assert.strictEqual(noulRes.verdict, true, 'Noul deve retornar verdict true para confirmação');
    assert.ok(noulRes.latencyMs < 50, `Latência do Noul deve ser < 50ms (obtido: ${noulRes.latencyMs}ms)`);
    countPass(`Operador Noul() validado com latência de ${noulRes.latencyMs}ms`);

    const choiceRes = await systemOne.choice('o que é recursão em typescript?', ['chat_llm', 'search_web', 'save_note']);
    assert.strictEqual(choiceRes.topChoice, 'chat_llm', 'Choice deve escolher chat_llm para pergunta técnica');
    assert.ok(choiceRes.latencyMs < 50, `Latência do Choice deve ser < 50ms (obtido: ${choiceRes.latencyMs}ms)`);
    countPass(`Operador Choice() validado (${choiceRes.topChoice}) com latência de ${choiceRes.latencyMs}ms`);

    const scoreRes = await systemOne.score('como configurar docker no windows', 'docker windows container setup');
    assert.ok(scoreRes.score >= 0.50, `Score deve ser >= 0.50 (obtido: ${scoreRes.score})`);
    assert.ok(scoreRes.latencyMs < 50, `Latência do Score deve ser < 50ms (obtido: ${scoreRes.latencyMs}ms)`);
    countPass(`Operador Score() validado (${scoreRes.score}) com latência de ${scoreRes.latencyMs}ms`);

    // ----------------------------------------------------------------
    // TESTE 5: Resolução Definitiva do Diagnóstico D7
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 5: Resolução do Diagnóstico D7 (Roteamento Neural) ---');
    // Perguntas técnicas conceituais -> NUNCA devem acionar search_web
    const d7Questions = [
      'o que é um closure em JS?',
      'como funciona recursão?',
      'o que é hoisting em javascript?',
      'quem foi Alan Turing?',
    ];

    for (const q of d7Questions) {
      const decision = await systemOne.decideToolRoute(q);
      assert.strictEqual(decision.route, 'chat_llm', `Decisão para "${q}" deve ser chat_llm`);
      assert.strictEqual(decision.needsWebSearch, false, `"${q}" não deve exigir busca na web`);

      const localIntent = await jarvisStreamService.detectLocalToolIntent(q);
      assert.strictEqual(localIntent, null, `detectLocalToolIntent("${q}") não deve interceptar search_web (deve retornar null para o LLM)`);
    }
    countPass('Diagnóstico D7 resolvido: 4 perguntas conceituais fluem diretamente para o LLM sem busca indevida');

    // Consultas legítimas em tempo real -> DEVEM acionar search_web
    const realtimeQuestions = [
      'cotação do dólar hoje',
      'qual a previsão do tempo para amanhã?',
      'pesquise na internet as notícias de hoje',
    ];

    for (const q of realtimeQuestions) {
      const decision = await systemOne.decideToolRoute(q);
      assert.strictEqual(decision.route, 'search_web', `Decisão para "${q}" deve ser search_web`);
      assert.strictEqual(decision.needsWebSearch, true, `"${q}" deve exigir busca na web`);
    }
    countPass('Consultas em tempo real ativam search_web com alta precisão');

    // ----------------------------------------------------------------
    // TESTE 6: Novas Ferramentas Registradas no ToolRegistry
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 6: Verificação de Ferramentas de Biometria no Registry ---');
    assert.ok(toolRegistry.has('enroll_voice'), 'enroll_voice deve estar registrada');
    assert.ok(toolRegistry.has('verify_voice_status'), 'verify_voice_status deve estar registrada');
    assert.ok(toolRegistry.has('reset_voiceprint'), 'reset_voiceprint deve estar registrada');

    const resetDef = toolRegistry.get('reset_voiceprint');
    assert.strictEqual(resetDef?.risk, 'write_destructive', 'reset_voiceprint deve ter risco write_destructive');
    assert.strictEqual(resetDef?.requiresConfirmation, 'voice', 'reset_voiceprint deve exigir confirmação por voz');
    countPass('As 3 novas ferramentas de voz estão registradas com metadados e matriz de risco estrita');

    // ----------------------------------------------------------------
    // TESTE 7: Observabilidade e Diagnóstico
    // ----------------------------------------------------------------
    console.log('\n--- TESTE 7: Observabilidade de Biometria e Sistema 1 ---');
    logger.clearBuffer();
    logger.appendEntry('error', 'main', 'Falha biométrica: biometric_mismatch detectado no locutor');
    const diag = logger.diagnoseLastFailure();
    assert.strictEqual(diag.hasFailure, true, 'Diagnóstico deve detectar falha biométrica');
    assert.ok(diag.probableCause.includes('biometria vocal'), 'Causa provável deve citar biometria vocal');
    countPass('Diagnóstico de falha biométrica operacional em diagnoseLastFailure');

    console.log('\n================================================================');
    console.log(`🎉 PORTÃO DA ETAPA 5.5 VALIDADO COM SUCESSO! (${passedAssertions} ASSERÇÕES APROVADAS)`);
    console.log('================================================================\n');
  } finally {
    setVoiceprintsPathForTesting(null);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runStage5_5GateTests().catch((err) => {
  console.error('\n❌ ERRO NO TESTE DO PORTÃO DA ETAPA 5.5:', err);
  process.exit(1);
});
