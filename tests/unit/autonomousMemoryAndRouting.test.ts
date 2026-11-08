import { strict as assert } from 'assert';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { SystemOneEngine } from '../../electron/systemOne';

console.log('=== TESTES UNITÁRIOS: Memória Autônoma, Grafo Hierárquico e Roteamento de IA (Etapa 5.6) ===\n');

async function runTests() {
  const engine = new SystemOneEngine();

  // --- 1. Roteamento Dinâmico de Modelos via Sistema 1 (Pilar 1) ---
  console.log('--- 1. Roteador de Modelos por Perfil de Tarefa (selectOptimalModel) ---');

  // 1.1 Código e Arquitetura
  const codeDecision = await engine.selectOptimalModel('Refatore a arquitetura de classes TypeScript e adicione decorators');
  assert.equal(codeDecision.taskProfile, 'code_architecture');
  assert.equal(codeDecision.primaryModel, 'free/qwen-3.8-max');
  assert.equal(codeDecision.recommendedMaxTokens, 4096);
  assert.equal(codeDecision.recommendedTemperature, 0.3);
  console.log('  ✅ [PASS] Perfil code_architecture roteado para free/qwen-3.8-max (temp=0.3)');

  // 1.2 Reflexão Cognitiva e Raciocínio
  const cogDecision = await engine.selectOptimalModel('Reflita criticamente sobre o dilema ético da inteligência artificial geral');
  assert.equal(cogDecision.taskProfile, 'cognitive_reflection');
  assert.equal(cogDecision.primaryModel, 'free/deepseek-v4.1-flash');
  assert.equal(codeDecision.recommendedMaxTokens > 1000, true);
  console.log('  ✅ [PASS] Perfil cognitive_reflection roteado para free/deepseek-v4.1-flash');

  // 1.3 Redação Criativa, Artes e Literatura
  const artDecision = await engine.selectOptimalModel('Explique as técnicas de pintura renascentista e iluminação');
  assert.equal(artDecision.taskProfile, 'creative_writing');
  assert.equal(artDecision.primaryModel, 'free/glm-5.3');
  assert.equal(artDecision.recommendedMaxTokens, 3072);
  console.log('  ✅ [PASS] Perfil creative_writing roteado para free/glm-5.3');

  // 1.4 Classificação Rápida
  const quickDecision = await engine.selectOptimalModel('Ok, confirmo.');
  assert.equal(quickDecision.taskProfile, 'quick_classification');
  assert.equal(quickDecision.primaryModel, 'free/jev-1.13');
  assert.equal(quickDecision.recommendedMaxTokens, 512);
  console.log('  ✅ [PASS] Perfil quick_classification roteado para free/jev-1.13');

  // 1.5 Conversa Rápida de Voz (Default)
  const voiceDecision = await engine.selectOptimalModel('Jarvis, qual é a previsão do tempo para amanhã?');
  assert.equal(voiceDecision.taskProfile, 'fast_voice_chat');
  assert.equal(voiceDecision.primaryModel, 'free/gemini-3.8-flash');
  assert.equal(voiceDecision.recommendedMaxTokens, 1024);
  console.log('  ✅ [PASS] Perfil fast_voice_chat roteado para free/gemini-3.8-flash');

  // --- 2. Espelhamento da Biometria Vocal no Grafo Cognitivo (Pilar 2) ---
  console.log('\n--- 2. Espelhamento Automático da Biometria Vocal no Grafo ---');
  memoryCompressor.syncBiometricProfileAtom({
    enrolled: true,
    speaker: 'Senhor',
    score: 0.95,
    samplesCount: 4,
    engine: 'ECAPA-TDNN',
  });

  const bioAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'bio_perfil_vocal_senhor');
  assert(bioAtom, 'Átomo bio_perfil_vocal_senhor deve ser criado');
  assert.equal(bioAtom.c, 'biometria', 'Categoria deve ser biometria');
  assert.equal(bioAtom.pinned, true, 'Perfil biométrico deve ser fixado (pinned: true)');
  assert.equal(bioAtom.source, 'biometric', 'Origem deve ser biometric');
  assert(bioAtom.hierarchyPath && bioAtom.hierarchyPath.length === 3, 'Deve conter hierarchyPath multi-nível');
  assert.deepEqual(bioAtom.hierarchyPath, ['Senhor', 'Biometria', 'Voz Autorizada']);
  console.log('  ✅ [PASS] Perfil biométrico sincronizado com hierarchyPath e pinned: true');

  // --- 3. Extrator Cognitivo Autônomo (Pilar 2 & 3) ---
  console.log('\n--- 3. Extrator Cognitivo Autônomo de Conversa ---');

  // 3.1 Arte e Iluminação
  memoryCompressor.ingestInteraction(
    'Estava pintando uma maçã ontem à noite e esqueci completamente da iluminação e da luz direta.',
    'Compreendo perfeitamente, senhor. A direção da luz define o volume.'
  );

  const artAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'conhec_artes_iluminacao');
  assert(artAtom, 'Átomo de conhecimento artístico deve ser inferido');
  assert.equal(artAtom.c, 'conhecimentos');
  assert.deepEqual(artAtom.hierarchyPath, ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Pintura']);

  const ruleAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'regra_conduta_artes');
  assert(ruleAtom, 'Regra de conduta derivada para o Jarvis deve ser criada');
  console.log('  ✅ [PASS] Conhecimento artístico e regra de conduta de iluminação extraídos autonomamente');

  // 3.2 Ponto de Atenção Comportamental (Defeitos / Hábitos)
  memoryCompressor.ingestInteraction(
    'Percebi que sou perfeccionista demais e fico enrolando pra terminar o projeto por causa disso.',
    'Estarei atento para cobrar o fechamento das etapas sem delongas, senhor.'
  );

  const perfAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'comport_atencao_perfeccionismo');
  assert(perfAtom, 'Ponto de atenção sobre perfeccionismo deve ser gravado');
  assert.equal(perfAtom.c, 'comportamento');
  assert.deepEqual(perfAtom.hierarchyPath, ['Senhor', 'Comportamento', 'Pontos de Atenção']);
  console.log('  ✅ [PASS] Ponto de atenção de comportamento gravado com sucesso');

  // 3.3 Comercial e Vendas
  memoryCompressor.ingestInteraction(
    'Tenho um certo receio de cobrar honorários mais altos ou passar o preço para novos clientes.',
    'Seu trabalho possui alto valor agregado, senhor. Cuidarei para que formalizemos com firmeza.'
  );

  const comAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'comercial_postura_vendas');
  assert(comAtom, 'Postura comercial de vendas deve ser gravada');
  assert.equal(comAtom.c, 'comercial');
  console.log('  ✅ [PASS] Contexto comercial e hesitação de preços capturados com sucesso');

  // --- 4. Sentinela Proativo no Sistema 1 (Pilar 4) ---
  console.log('\n--- 4. Avaliação de Intervenção Ambiente no Sistema 1 ---');

  // Dúvida ou dilema em voz alta
  const doubtRes = engine.evaluateAmbientIntervention('Será que dá para usar shaders glsl com Three.js sem travar?');
  assert.equal(doubtRes.shouldIntervene, true, 'Dúvida com "será que" deve acionar intervenção');
  assert.equal(doubtRes.category, 'doubt');
  assert(doubtRes.confidence >= 0.7, 'Confiança deve ser >= 0.7');

  // Preferência dita em voz alta (deve memorizar silenciosamente sem intervir)
  const prefRes = engine.evaluateAmbientIntervention('Eu prefiro usar TypeScript com strict mode ativado sempre.');
  assert.equal(prefRes.shouldIntervene, false, 'Preferência não deve interromper');
  assert.equal(prefRes.shouldMemorizeSilently, true, 'Preferência deve ser ingerida silenciosamente');

  // Ruído ou fala genérica irrelevante
  const noiseRes = engine.evaluateAmbientIntervention('Passa o sal por favor.');
  assert.equal(noiseRes.shouldIntervene, false);
  assert.equal(noiseRes.shouldMemorizeSilently, false);
  console.log('  ✅ [PASS] Sentinela discriminou dúvidas ativas vs aprendizado silencioso vs descarte');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE MEMÓRIA E ROTEAMENTO PASSARAM COM SUCESSO!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error('❌ Falha nos testes de autonomousMemoryAndRouting:', err);
  process.exit(1);
});
