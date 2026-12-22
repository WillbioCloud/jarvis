import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { SystemOneEngine } from '../../electron/systemOne';
import { ALLOWED_ACTION_TOOLS, extractActionTags, jarvisStreamService } from '../../src/services/geminiStream';
import { toolRegistry } from '../../src/services/toolRegistry';
import { resolveUserDirectoryPath } from '../../electron/tools';
import { projectAuditor } from '../../electron/projectAuditor';

console.log('=== TESTES UNITÁRIOS: Memória Autônoma, Grafo Hierárquico e Roteamento de IA (Etapa 5.6) ===\n');

async function runTests() {
  const engine = new SystemOneEngine();

  // --- 1. Roteamento Dinâmico MoE de Modelos via Sistema 1 (Etapa 12 — NVIDIA NIM) ---
  console.log('--- 1. Roteador de Modelos por Perfil de Tarefa (selectOptimalModel) ---');

  // 1.1 Código e Arquitetura Pesada
  const codeDecision = await engine.selectOptimalModel('Refatore a arquitetura de classes TypeScript e adicione decorators');
  assert.equal(codeDecision.taskProfile, 'code_architecture');
  assert.equal(codeDecision.primaryModel, 'moonshotai/kimi-k3.1-pro');
  assert.equal(codeDecision.recommendedMaxTokens, 4096);
  assert.equal(codeDecision.recommendedTemperature, 0.3);
  console.log('  ✅ [PASS] Perfil code_architecture roteado para moonshotai/kimi-k3.1-pro (temp=0.3)');

  // 1.2 Reflexão Cognitiva e Raciocínio
  const cogDecision = await engine.selectOptimalModel('Reflita criticamente sobre o dilema ético da inteligência artificial geral');
  assert.equal(cogDecision.taskProfile, 'cognitive_reflection');
  assert.equal(cogDecision.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(cogDecision.recommendedMaxTokens, 2560);
  console.log('  ✅ [PASS] Perfil cognitive_reflection roteado para nvidia/nemotron-3.5-super-vl-120b-a12b');

  // 1.3 Redação Criativa, Artes e Literatura
  const artDecision = await engine.selectOptimalModel('Explique as técnicas de pintura renascentista e iluminação');
  assert.equal(artDecision.taskProfile, 'creative_writing');
  assert.equal(artDecision.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(artDecision.recommendedMaxTokens, 2560);
  console.log('  ✅ [PASS] Perfil creative_writing roteado para nvidia/nemotron-3.5-super-vl-120b-a12b');

  // 1.4 Classificação Rápida
  const quickDecision = await engine.selectOptimalModel('Ok, confirmo.');
  assert.equal(quickDecision.taskProfile, 'quick_classification');
  assert.equal(quickDecision.primaryModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(quickDecision.recommendedMaxTokens, 1024);
  console.log('  ✅ [PASS] Perfil quick_classification roteado para nvidia/nemotron-3.5-lightning-30b-a3b');

  // 1.5 Conversa Rápida de Voz (Default — Etapa 12: nvidia/nemotron-3.5-lightning-30b-a3b)
  const voiceDecision = await engine.selectOptimalModel('Jarvis, qual é a previsão do tempo para amanhã?');
  assert.equal(voiceDecision.taskProfile, 'fast_voice_chat');
  assert.equal(voiceDecision.primaryModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(voiceDecision.fallbackModels.includes('nvidia/nemotron-3.5-super-vl-120b-a12b'), true);
  assert.equal(voiceDecision.recommendedMaxTokens, 1024);
  console.log('  ✅ [PASS] Perfil fast_voice_chat roteado para nvidia/nemotron-3.5-lightning-30b-a3b (fallback 120B VL)');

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

  // --- 5. Validações do Hotfix 5.6.1 (Tags de Ação, Roteamento Vocal e Calibração) ---
  console.log('\n--- 5. Validações do Hotfix 5.6.1 ---');

  // 5.1 ALLOWED_ACTION_TOOLS deve conter as novas ferramentas e excluir as destrutivas
  const requiredTools = [
    'enroll_voice',
    'verify_voice_status',
    'get_self_knowledge',
    'scan_workspace_projects',
    'update_project_status',
    'inspect_project_summary',
    'close_image_panel',
    'close_notes_panel',
    'close_reminders_panel',
  ];
  for (const t of requiredTools) {
    assert(ALLOWED_ACTION_TOOLS.has(t), `Ferramenta ${t} deve constar em ALLOWED_ACTION_TOOLS`);
  }
  assert(!ALLOWED_ACTION_TOOLS.has('write_file'), 'write_file NÃO deve estar em ALLOWED_ACTION_TOOLS');
  assert(!ALLOWED_ACTION_TOOLS.has('purge_memory'), 'purge_memory NÃO deve estar em ALLOWED_ACTION_TOOLS');
  assert(!ALLOWED_ACTION_TOOLS.has('reset_voiceprint'), 'reset_voiceprint NÃO deve estar em ALLOWED_ACTION_TOOLS');
  console.log('  ✅ [PASS] ALLOWED_ACTION_TOOLS contém as 9 ferramentas autorizadas e protege ações destrutivas');

  // 5.2 Extração limpa de tags <tool> sem vazamento no cleanText
  const sampleWithTool = '<tool name="verify_voice_status">{"profileId": "default"}</tool>';
  const extracted = extractActionTags(sampleWithTool);
  assert.equal(extracted.actions.length, 1);
  assert.equal(extracted.actions[0].toolName, 'verify_voice_status');
  assert.equal(extracted.cleanText.trim(), '', 'cleanText deve ser vazio quando só houver tag tool');
  console.log('  ✅ [PASS] extractActionTags processa <tool name="verify_voice_status"> e limpa o texto');

  // 5.3 Higienização de speaker em syncBiometricProfileAtom
  memoryCompressor.deleteAtom('bio_perfil_vocal_senhor');
  memoryCompressor.syncBiometricProfileAtom({
    enrolled: false,
    speaker: 'Não cadastrado',
  });
  const uncalibratedAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'bio_perfil_vocal_senhor');
  assert(uncalibratedAtom, 'bio_perfil_vocal_senhor deve existir');
  assert(
    !uncalibratedAtom.v.includes('Não cadastrado ainda não cadastrado'),
    'Não deve gerar frase redundante "Não cadastrado ainda não cadastrado"'
  );
  assert(
    uncalibratedAtom.v.includes('Perfil vocal do Senhor ainda não calibrado'),
    'Deve higienizar para "Perfil vocal do Senhor ainda não calibrado"'
  );

  // Não deve sobrescrever perfil já calibrado de volta para não calibrado
  memoryCompressor.syncBiometricProfileAtom({
    enrolled: true,
    speaker: 'Senhor',
    score: 0.98,
    samplesCount: 5,
    engine: 'ECAPA-TDNN',
  });
  const calibratedBefore = memoryCompressor.getAllAtoms().find((a) => a.k === 'bio_perfil_vocal_senhor')!.v;
  assert(calibratedBefore.includes('Perfil vocal cadastrado'), 'Deve estar cadastrado');

  memoryCompressor.syncBiometricProfileAtom({
    enrolled: false,
    speaker: 'Desconhecido',
  });
  const calibratedAfter = memoryCompressor.getAllAtoms().find((a) => a.k === 'bio_perfil_vocal_senhor')!.v;
  assert.equal(calibratedAfter, calibratedBefore, 'Perfil já calibrado NÃO deve ser revertido para descalibrado');
  console.log('  ✅ [PASS] syncBiometricProfileAtom higieniza speaker e protege perfil calibrado contra reversão');

  // 5.4 detectLocalToolIntent para comandos de biometria vocal e fechamento de imagem
  const statusIntent1 = await jarvisStreamService.detectLocalToolIntent('Verifica se minha voz está guardada na memória do JARVIS.');
  assert.equal(statusIntent1?.toolName, 'verify_voice_status', 'Deve detectar verify_voice_status');

  const statusIntent2 = await jarvisStreamService.detectLocalToolIntent('Como está a calibração atual da minha voz?');
  assert.equal(statusIntent2?.toolName, 'verify_voice_status', 'Deve detectar verify_voice_status');

  const enrollIntent = await jarvisStreamService.detectLocalToolIntent('Calibre minha voz para me reconhecer.');
  assert.equal(enrollIntent?.toolName, 'enroll_voice', 'Deve detectar enroll_voice');

  const closeImgIntent = await jarvisStreamService.detectLocalToolIntent('feche o painel de fotos');
  assert.equal(closeImgIntent?.toolName, 'close_image_panel', 'Deve detectar close_image_panel');
  console.log('  ✅ [PASS] detectLocalToolIntent mapeia comandos de voz e fechamento de painel corretamente');

  // --- 6. Validações do Hotfix 5.6.2 ---
  console.log('\n--- 6. Validações do Hotfix 5.6.2 (Notas Rápidas, Resolução de Caminhos e Auditor) ---');

  // 6.1 Normalização de kind em save_note
  const saveNoteTool = toolRegistry.get('save_note');
  assert(saveNoteTool?.argsSchema, 'save_note deve possuir argsSchema');

  const argsReceita = {
    title: 'Bolo de Cenoura',
    content: 'Ingredientes: cenoura, ovos, açúcar...',
    kind: 'receita',
  };
  const kindReceitaValidation = toolRegistry.validateArgs(saveNoteTool.argsSchema, argsReceita);
  assert.equal(kindReceitaValidation.valid, true, 'kind: "receita" deve ser válido');
  assert.equal(argsReceita.kind, 'recipe', 'kind: "receita" deve ser normalizado para "recipe"');

  const argsNota = {
    title: 'Minhas Anotações',
    content: 'Texto qualquer',
    kind: 'nota',
  };
  const kindNotaValidation = toolRegistry.validateArgs(saveNoteTool.argsSchema, argsNota);
  assert.equal(kindNotaValidation.valid, true, 'kind: "nota" deve ser válido');
  assert.equal(argsNota.kind, 'note', 'kind: "nota" deve ser normalizado para "note"');

  const argsDoc = {
    title: 'Documento Técnico',
    content: 'Conteúdo...',
    kind: 'Document',
  };
  const kindCaseValidation = toolRegistry.validateArgs(saveNoteTool.argsSchema, argsDoc);
  assert.equal(kindCaseValidation.valid, true, 'kind: "Document" deve ser válido');
  assert.equal(argsDoc.kind, 'document', 'kind: "Document" case-insensitive deve ser normalizado para "document"');
  console.log('  ✅ [PASS] save_note normaliza kind em português e case-insensitive');

  // 6.2 detectLocalToolIntent com pedido composto de receita
  const compoundIntent1 = await jarvisStreamService.detectLocalToolIntent(
    'Quero que você produza para mim uma receita de bolo de cenoura e guarde essa receita nas notas rápidas'
  );
  assert.equal(compoundIntent1?.toolName, 'save_note');
  assert.equal(compoundIntent1?.args?.kind, 'recipe');
  assert.equal(compoundIntent1?.args?.title, 'Receita de Bolo de cenoura');

  const compoundIntent2 = await jarvisStreamService.detectLocalToolIntent(
    'guarde nas notas rápidas a receita de bolo de cenoura'
  );
  assert.equal(compoundIntent2?.toolName, 'save_note');
  assert.equal(compoundIntent2?.args?.kind, 'recipe');
  assert.equal(compoundIntent2?.args?.title, 'Receita de Bolo de cenoura');
  console.log('  ✅ [PASS] detectLocalToolIntent detecta pedidos compostos e invertidos de salvar receita nas notas');

  // 6.3 formatFriendlyToolError amigável e sem pontos duplos
  const friendlyErr1 = jarvisStreamService.formatFriendlyToolError('list_directory', 'Acesso bloqueado: diretório não autorizado..');
  assert.equal(friendlyErr1, 'Senhor, não consegui listar o diretório: Acesso bloqueado: diretório não autorizado.');

  const friendlyErr2 = jarvisStreamService.formatFriendlyToolError('inspect_project_summary', 'Erro: Projeto não encontrado..');
  assert.equal(friendlyErr2, 'Senhor, não consegui inspecionar o projeto: Projeto não encontrado.');
  console.log('  ✅ [PASS] formatFriendlyToolError mapeia nomes técnicos e remove pontuação duplicada');

  // 6.4 Resolução de diretórios em resolveUserDirectoryPath
  const desktopResolved = resolveUserDirectoryPath('Desktop');
  assert(desktopResolved.toLowerCase().includes('desktop'), 'Desktop deve resolver para caminho do Desktop');

  const tildeDesktopResolved = resolveUserDirectoryPath('~/Desktop');
  assert(tildeDesktopResolved.toLowerCase().includes('desktop'), '~/Desktop deve resolver para caminho do Desktop');

  const linksPageResolved = resolveUserDirectoryPath('linksPage');
  assert(linksPageResolved.toLowerCase().includes('linkspage'), 'linksPage deve ser resolvido mesmo sem barra inicial');
  console.log('  ✅ [PASS] resolveUserDirectoryPath resolve Desktop, tilde e subpastas fuzzy');

  // 6.5 Auditor de projetos: fuzzy match de linksPage
  const linksPagePath = path.join(os.homedir(), 'Desktop', 'linksPage');
  if (fs.existsSync(linksPagePath)) {
    const audited = (projectAuditor as any).auditSingleProject(linksPagePath);
    if (audited) {
      projectAuditor['projects'].set(audited.id, audited);
    }
  } else {
    projectAuditor['projects'].set('proj-linkspage', {
      id: 'proj-linkspage',
      name: 'linksPage',
      folderName: 'linksPage',
      path: 'C:\\Users\\willbio\\Desktop\\linksPage',
      stack: ['HTML', 'JavaScript'],
      codeFilesCount: 5,
      daysSpan: 3,
      estimatedHoursInvested: 8,
      aiAgentAcceleratedDays: 1,
      status: 'desconhecido',
      lastScannedAt: Date.now(),
    });
  }

  const projectMatch = projectAuditor.findProject('Linkspage') || projectAuditor.findProject('links-page');
  assert(projectMatch !== undefined, 'Auditor de projetos deve encontrar linksPage mesmo com case/hífen diferente');
  assert.equal(projectMatch?.folderName.toLowerCase(), 'linkspage');
  console.log('  ✅ [PASS] projectAuditor.findProject realiza fuzzy match por folderName e id');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE MEMÓRIA E ROTEAMENTO PASSARAM COM SUCESSO!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error('❌ Falha nos testes de autonomousMemoryAndRouting:', err);
  process.exit(1);
});

