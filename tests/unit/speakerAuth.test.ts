/**
 * Testes Unitários do Motor de Biometria Vocal (SpeakerAuth) e Proteção no ToolRegistry
 * Valida extração espectral 192d L2, similaridade de cosseno, cadastro, verificação de locutor,
 * bloqueio de impostor, quarentena de arquivo corrompido e bloqueio BIOMETRIC_MISMATCH.
 */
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
import { toolRegistry, ToolOutcome } from '../../src/services/toolRegistry';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`FAIL: ${msg}`);
  }
  console.log(`  ✓ ${msg}`);
}

function createSyntheticWav(frequencyHz: number, durationMs: number = 600, sampleRate: number = 16000): Buffer {
  const sampleCount = Math.floor((durationMs / 1000) * sampleRate);
  const dataSize = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataSize);

  // WAV Header canônico 16kHz Mono 16-bit
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // Linear PCM
  buf.writeUInt16LE(1, 22); // Mono (1 canal)
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  // Senoide acústica com harmônicos vocais para simular formantes F0, F1 e F2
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

async function runSpeakerAuthTests() {
  console.log('\n--- INICIANDO TESTES UNITÁRIOS DE BIOMETRIA VOCAL (SpeakerAuth) ---');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-test-'));
  const testVoiceFilePath = path.join(tmpDir, 'jarvis_voiceprints.json');
  setVoiceprintsPathForTesting(testVoiceFilePath);

  try {
    // 1. Testes de Primitivos Matemáticos (L2 Normalize & Cosine Similarity)
    console.log('[1] Primitivos Matemáticos (L2 & Cosine Similarity)');
    const v1 = [1, 2, 3, 4];
    const norm1 = l2Normalize(v1);
    const magnitude = Math.sqrt(norm1.reduce((sum, x) => sum + x * x, 0));
    assert(Math.abs(magnitude - 1.0) < 1e-6, 'Vetor normalizado possui norma L2 unitária');

    const vSame = l2Normalize([1, 2, 3, 4]);
    const simSame = cosineSimilarity(norm1, vSame);
    assert(Math.abs(simSame - 1.0) < 1e-4, 'Vetores idênticos têm similaridade de cosseno 1.0');

    const vDiff = l2Normalize([-1, -2, -3, -4]);
    const simOpp = cosineSimilarity(norm1, vDiff);
    assert(Math.abs(simOpp - (-1.0)) < 1e-4, 'Vetores opostos têm similaridade de cosseno -1.0');

    // 2. Extração Espectral Determinística de 192 Dimensões
    console.log('[2] Extração Acústica e Embedding 192d');
    const wavSenhorA = createSyntheticWav(150, 600); // 150Hz tom Senhor
    const samples = extractPcmSamples(wavSenhorA);
    assert(samples.length > 5000, `Amostras PCM extraídas corretamente (${samples.length} amostras)`);

    const embA = extractDeterministicSpectralEmbedding(samples);
    assert(embA.length === 192, `Embedding possui exatamente 192 dimensões (obtido: ${embA.length})`);
    const embNorm = Math.sqrt(embA.reduce((sum, x) => sum + x * x, 0));
    assert(Math.abs(embNorm - 1.0) < 1e-4, 'Embedding espectral gerado é L2-normalizado');

    // 3. Similaridade Acústica: Amostras semelhantes vs Locutor distinto
    console.log('[3] Comparação Acústica (Senhor vs Outro)');
    const wavSenhorB = createSyntheticWav(152, 600); // Variação do mesmo tom
    const wavImpostor = createSyntheticWav(500, 600); // Tom agudo totalmente diferente

    const embB = extractDeterministicSpectralEmbedding(extractPcmSamples(wavSenhorB));
    const embImpostor = extractDeterministicSpectralEmbedding(extractPcmSamples(wavImpostor));

    const simLegitimo = cosineSimilarity(embA, embB);
    const simImpostor = cosineSimilarity(embA, embImpostor);

    console.log(`    Score Senhor (amostra 1 x 2): ${simLegitimo.toFixed(3)}`);
    console.log(`    Score Impostor (Senhor x Outro): ${simImpostor.toFixed(3)}`);

    assert(simLegitimo >= 0.80, `Duas amostras do mesmo locutor têm similaridade >= 0.80 (obtido: ${simLegitimo.toFixed(3)})`);
    assert(simImpostor < 0.60, `Amostras de locutores distintos têm similaridade < 0.60 (obtido: ${simImpostor.toFixed(3)})`);

    // 4. Ciclo de Vida do Motor (Engine), Cadastro e Verificação
    console.log('[4] Motor SpeakerAuth: Enrollment e Verification');
    const engine = new SpeakerAuthEngine(tmpDir);
    const silent=Buffer.from(wavSenhorA);
    silent.fill(0,44);
    assert((await engine.verifySpeaker(silent)).issue==='silence','Silêncio não identifica visitante');
    assert((await engine.verifySpeaker(createSyntheticWav(150,50))).issue==='insufficient','Trecho curto é inconclusivo');

    // Modo bootstrap (antes do cadastro)
    const statusBefore = engine.getVoiceStatus();
    assert(statusBefore.ownerEnrolled === false, 'ownerEnrolled é false antes de cadastrar');
    const verifyBootstrap = await engine.verifySpeaker(wavSenhorA);
    assert(verifyBootstrap.ownerEnrolled === false, 'verifySpeaker reporta ownerEnrolled false em bootstrap');
    assert(!verifyBootstrap.verified && !verifyBootstrap.vault_id, 'Sem cadastro a voz permanece visitante');

    const batch = [150,151,152].map(hz=>createSyntheticWav(hz,1800));
    const saved = await engine.enrollMultipleSamples(batch,'Teste','owner',undefined,'owner');
    assert(saved.success, saved.error || 'Três amostras aceitas');
    const restarted = new SpeakerAuthEngine(tmpDir);
    const status = restarted.getVoiceStatus();
    assert(status.ownerEnrolled && status.profilesCount===1 && status.profiles[0].samplesCount===3, 'Assinatura com três amostras persiste após reinício');
    const original = fs.readFileSync(testVoiceFilePath);
    assert((await restarted.verifySpeaker(batch[0])).verified,'Reconhece o proprietário após reinício');
    assert(!(await restarted.enrollMultipleSamples(batch,'Outro','owner',undefined,'owner')).success,'Sem substituição do proprietário');
    assert(!(await restarted.enrollMultipleSamples(batch,'Homônimo','guest',undefined,'outro')).success,'Sem duplicação da mesma voz');
    assert(!(await restarted.enrollMultipleSamples([batch[0],wavImpostor,batch[1]],'Teste','guest',undefined,'novo')).success,'Troca de locutor interrompe cadastro');
    assert(original.equals(fs.readFileSync(testVoiceFilePath)),'A assinatura original permanece idêntica');
    const read=fs.readFileSync;
    let reads=0;
    try {
      fs.readFileSync=((file:any,...args:any[])=>{
        if(file===testVoiceFilePath && ++reads===2) throw Error('Falha de releitura simulada');
        return (read as any)(file,...args);
      }) as typeof read;
      const rejected=await restarted.enrollMultipleSamples([wavImpostor,wavImpostor,wavImpostor],'Outro','guest',undefined,'teste');
      assert(!rejected.success && reads===2,'Falha na confirmação não produz sucesso');
    } finally { fs.readFileSync=read; }
    assert(original.equals(fs.readFileSync(testVoiceFilePath)) && restarted.getVoiceStatus().profilesCount===1,'Releitura inválida preserva estado e arquivo anterior');
    engine.resetVoiceprints();

    // Cadastro do Senhor
    const enrollRes = await engine.enrollVoiceSample(wavSenhorA, 'Senhor', 'owner');
    assert(enrollRes.success === true, 'Cadastro da amostra biométrica do Senhor bem-sucedido');
    assert(enrollRes.profile?.samplesCount === 1, 'samplesCount do perfil é 1');

    // Segundo cadastro (fusão no centroide)
    const enrollRes2 = await engine.enrollVoiceSample(wavSenhorB, 'Senhor', 'owner');
    assert(enrollRes2.success === true, 'Segundo cadastro do Senhor funde no centroide');
    assert(enrollRes2.profile?.samplesCount === 2, 'samplesCount do perfil atualizado para 2');

    // Verificação de locutor legítimo
    const verifySenhor = await engine.verifySpeaker(wavSenhorB);
    assert(verifySenhor.vault_id === 'owner', 'Perfil principal vinculado');
    assert(verifySenhor.verified === true, `Locutor legítimo verificado com sucesso (score: ${verifySenhor.score})`);
    assert(verifySenhor.speaker === 'Senhor', 'Nome do locutor identificado é "Senhor"');
    assert(verifySenhor.score >= 0.78, 'Score de similaridade atende ao limiar padrão de 0.78');

    // Verificação de impostor
    const verifyImpostor = await engine.verifySpeaker(wavImpostor);
    assert(verifyImpostor.verified === false, `Impostor bloqueado com sucesso (score: ${verifyImpostor.score})`);
    assert(verifyImpostor.score < 0.78, 'Score do impostor é inferior ao limiar');

    const id = 'f4bd83a0-b773-418c-b175-49a16a74fccc';
    const second = await engine.enrollMultipleSamples([wavImpostor,wavImpostor,wavImpostor],'Outro','guest',undefined,id);
    assert(second.success && second.profile?.samplesCount === 3, 'Cadastro de três amostras em Vault próprio');
    const match = await new SpeakerAuthEngine(tmpDir).verifySpeaker(wavImpostor);
    assert(match.vault_id === id && !match.verified, 'Vínculo persiste sem conceder privilégios de proprietário');
    const invalid = await engine.enrollMultipleSamples([wavSenhorA,wavImpostor],'Outro','guest',undefined,id);
    assert(!invalid.success, 'Amostra incompatível rejeitada');

    // 5. Quarentena de Arquivo Corrompido e Escrita Atômica
    console.log('[5] Quarentena e Persistência Atômica');
    fs.writeFileSync(testVoiceFilePath, '{"invalid_json": true, CORROMPIDO!!!', 'utf-8');

    const corruptEngine = new SpeakerAuthEngine(tmpDir);
    const corruptStatus = corruptEngine.getVoiceStatus();
    assert(corruptStatus.ownerEnrolled === false, 'Motor inicia limpo após quarentena');

    const filesInTmp = fs.readdirSync(tmpDir);
    const quarantineFile = filesInTmp.find((f) => f.startsWith('jarvis_voiceprints.corrupt-'));
    assert(quarantineFile !== undefined, `Arquivo corrompido foi movido para quarentena (${quarantineFile})`);

    // 6. Blindagem Biométrica no ToolRegistry (BIOMETRIC_MISMATCH)
    console.log('[6] Proteção no ToolRegistry com BIOMETRIC_MISMATCH');

    // Caso A: ownerEnrolled = true e verified = false em ferramenta write_destructive (purge_memory)
    const blockedOutcome = await toolRegistry.execute('purge_memory', {}, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: false,
        speaker: 'Impostor',
        score: 0.42,
        ownerEnrolled: true,
      },
    });
    assert(blockedOutcome.ok === false, 'purge_memory bloqueada para locutor não verificado');
    assert(blockedOutcome.errorCode === 'BIOMETRIC_MISMATCH', `Código de erro é BIOMETRIC_MISMATCH (obtido: ${blockedOutcome.errorCode})`);
    assert(blockedOutcome.message.includes('biometria vocal não corresponde'), 'Mensagem informa recusa biométrica');

    // Caso B: ownerEnrolled = true e verified = false em write_file
    const blockedWrite = await toolRegistry.execute('write_file', { filePath: 'teste.txt', content: 'dados' }, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: false,
        speaker: 'Impostor',
        score: 0.35,
        ownerEnrolled: true,
      },
    });
    assert(blockedWrite.ok === false, 'write_file bloqueada para locutor não verificado');
    assert(blockedWrite.errorCode === 'BIOMETRIC_MISMATCH', 'write_file retorna BIOMETRIC_MISMATCH');

    // Caso C: ownerEnrolled = true e verified = true (autorizado)
    // purge_memory com confirmed: true e biometria autorizada
    const authorizedOutcome = await toolRegistry.execute('purge_memory', {}, {
      origin: 'user',
      confirmed: true,
      speakerVerification: {
        verified: true,
        speaker: 'Senhor',
        score: 0.92,
        ownerEnrolled: true,
      },
    });
    assert(authorizedOutcome.errorCode !== 'BIOMETRIC_MISMATCH', 'Locutor verificado não recebe BIOMETRIC_MISMATCH');

    // Caso D: Ferramenta de leitura (read) não é bloqueada por biometria
    const readOutcome = await toolRegistry.execute('verify_voice_status', {}, {
      origin: 'user',
      speakerVerification: {
        verified: false,
        speaker: 'Visitante',
        score: 0.50,
        ownerEnrolled: true,
      },
    });
    assert(readOutcome.errorCode !== 'BIOMETRIC_MISMATCH', 'Ferramenta de leitura (read) não sofre bloqueio biométrico');

    // 7. Teste das Novas Ferramentas de Voz
    console.log('[7] Novas Ferramentas no ToolRegistry (enroll_voice, verify_voice_status, reset_voiceprint)');
    assert(toolRegistry.has('enroll_voice'), 'enroll_voice está registrada no registry');
    assert(toolRegistry.has('verify_voice_status'), 'verify_voice_status está registrada no registry');
    assert(toolRegistry.has('reset_voiceprint'), 'reset_voiceprint está registrada no registry');

    const resetTool = toolRegistry.get('reset_voiceprint');
    assert(resetTool?.risk === 'write_destructive', 'reset_voiceprint classificada como write_destructive');
    assert(resetTool?.requiresConfirmation === 'voice', 'reset_voiceprint exige confirmação por voz');

    console.log('\n✅ TODOS OS TESTES UNITÁRIOS DE BIOMETRIA VOCAL FORAM APROVADOS!');
  } finally {
    setVoiceprintsPathForTesting(null);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runSpeakerAuthTests().catch((err) => {
  console.error('\n❌ ERRO NOS TESTES UNITÁRIOS DE BIOMETRIA VOCAL:', err);
  process.exit(1);
});
