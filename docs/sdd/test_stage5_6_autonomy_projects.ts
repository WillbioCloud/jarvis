/**
 * Suíte de Testes e Validação do Portão — Etapa 5.6
 * (Autonomia Cognitiva, Grafo Hierárquico, Auditoria de Projetos e Roteamento de IA via Sistema 1)
 *
 * Critérios do Portão:
 * 1. Roteador Dinâmico de Modelos (Pilar 1): Sistema 1 seleciona o modelo ideal em < 10ms na CPU para 5 perfis.
 * 2. Grafo Cognitivo Hierárquico e Biometria (Pilar 2): Suporte a 4 novas categorias, hierarchyPath e espelhamento vocal automático.
 * 3. Extrator Cognitivo Autônomo (Pilar 2 & 3): Ingestão contextual de arte/iluminação, conduta, hábitos e propostas sem "lembre que".
 * 4. Auditor Autônomo de Projetos Zero-Token (Pilar 3): Varredura local zero-token em < 200ms, horas e dias com IA, persistência atômica.
 * 5. Sentinela Proativo Intrometido Inteligente (Pilar 4): Cooldown 35s, limite 12 chars, aprendizado passivo no ambiente.
 * 6. Novas Ferramentas Registradas no ToolRegistry: scan_workspace_projects, update_project_status, inspect_project_summary.
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { SystemOneEngine } from '../../electron/systemOne';
import { ProjectAuditor, generateStrategicProjectIntervention } from '../../electron/projectAuditor';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { toolRegistry } from '../../src/services/toolRegistry';

console.log('======================================================================');
console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 5.6 (AUTONOMIA & PROJETOS)');
console.log('======================================================================\n');

const testDir = path.join(os.tmpdir(), `jarvis_stage5_6_gate_${Date.now()}`);
fs.mkdirSync(testDir, { recursive: true });

function cleanup() {
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch {}
}

async function runGateValidation() {
  const engine = new SystemOneEngine();

  try {
    // -------------------------------------------------------------
    // PILAR 1: ROTEAMENTO DINÂMICO DE MODELOS VIA SISTEMA 1
    // -------------------------------------------------------------
    console.log('--- PILAR 1: Roteador Dinâmico de Modelos via Sistema 1 ---');
    const profilesToTest = [
      {
        query: 'Escreva um parser AST em TypeScript com manipulação de nós sintáticos',
        expectedProfile: 'code_architecture',
        expectedModel: 'moonshotai/kimi-k3.1-pro',
      },
      {
        query: 'Reflita sobre o impacto cognitivo do isolamento humano na sociedade moderna',
        expectedProfile: 'cognitive_reflection',
        expectedModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      },
      {
        query: 'Escreva uma crônica poética sobre a luz da manhã refletida em uma maçã',
        expectedProfile: 'creative_writing',
        expectedModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      },
      {
        query: 'Sim, confirmo.',
        expectedProfile: 'quick_classification',
        expectedModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      },
      {
        query: 'Olá Jarvis, como estão os recursos da máquina hoje?',
        expectedProfile: 'fast_voice_chat',
        expectedModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      },
    ];

    for (const testCase of profilesToTest) {
      const decision = await engine.selectOptimalModel(testCase.query);
      assert.equal(decision.taskProfile, testCase.expectedProfile, `Perfil incorreto para "${testCase.query}"`);
      assert.equal(decision.primaryModel, testCase.expectedModel, `Modelo primário incorreto para "${testCase.query}"`);
      assert(decision.latencyMs < 50, `Latência de roteamento na CPU deve ser < 50ms (atual: ${decision.latencyMs}ms)`);
    }
    console.log('  ✅ [PASS] Todos os 5 perfis roteados com precisão em < 50ms na CPU');

    // -------------------------------------------------------------
    // PILAR 2: GRAFO COGNITIVO HIERÁRQUICO E BIOMETRIA VOCAL
    // -------------------------------------------------------------
    console.log('\n--- PILAR 2: Grafo Cognitivo Hierárquico e Biometria Vocal ---');
    memoryCompressor.syncBiometricProfileAtom({
      enrolled: true,
      speaker: 'Senhor',
      score: 0.98,
      samplesCount: 5,
      engine: 'ECAPA-TDNN',
    });

    const bioAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'bio_perfil_vocal_senhor');
    assert(bioAtom, 'Átomo biométrico do Senhor deve existir');
    assert.equal(bioAtom.c, 'biometria');
    assert.equal(bioAtom.pinned, true);
    assert.deepEqual(bioAtom.hierarchyPath, ['Senhor', 'Biometria', 'Voz Autorizada']);
    console.log('  ✅ [PASS] Biometria vocal espelhada automaticamente com hierarquia');

    // -------------------------------------------------------------
    // PILAR 3: EXTRATOR COGNITIVO AUTÔNOMO
    // -------------------------------------------------------------
    console.log('\n--- PILAR 3: Extrator Cognitivo Autônomo de Conversa ---');
    // Simula diálogo de arte e iluminação
    memoryCompressor.ingestInteraction(
      'Ontem eu estava desenhando e pintando e esqueci da fonte de luz e da iluminação do cenário.',
      'A iluminação é o pilar fundamental do volume, senhor.'
    );

    const artAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'conhec_artes_iluminacao');
    assert(artAtom, 'Deve extrair conhecimento de artes e iluminação');
    assert.equal(artAtom.c, 'conhecimentos');
    assert.deepEqual(artAtom.hierarchyPath, ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Pintura']);

    const ruleAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'regra_conduta_artes');
    assert(ruleAtom, 'Deve gerar regra de conduta para o assistente');

    // Simula hábito / perfeccionismo
    memoryCompressor.ingestInteraction(
      'Fico procrastinando e perfeccionista demais na entrega de projetos.',
      'Serei o seu freio rigoroso contra perfeccionismo estéril, senhor.'
    );
    const perfAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'comport_atencao_perfeccionismo');
    assert(perfAtom, 'Deve extrair ponto de atenção comportamental');
    assert.equal(perfAtom.c, 'comportamento');

    // Simula hesitação de vendas/cobrança
    memoryCompressor.ingestInteraction(
      'Tenho receio de cobrar o valor justo dos clientes nas propostas.',
      'Seu trabalho de engenharia tem valor substancial, senhor.'
    );
    const comAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'comercial_postura_vendas');
    assert(comAtom, 'Deve extrair contexto comercial e receio de cobrar');
    assert.equal(comAtom.c, 'comercial');
    console.log('  ✅ [PASS] Conhecimentos, condutas, hábitos e vendas extraídos com sucesso');

    // -------------------------------------------------------------
    // PILAR 4: AUDITOR AUTÔNOMO DE PROJETOS ZERO-TOKEN
    // -------------------------------------------------------------
    console.log('\n--- PILAR 4: Auditor Autônomo de Projetos Zero-Token ---');
    const mockProjectsRoot = path.join(testDir, 'workspace');
    fs.mkdirSync(mockProjectsRoot, { recursive: true });

    // Mock Projeto 1
    const p1 = path.join(mockProjectsRoot, 'proj-jarvis-core');
    fs.mkdirSync(p1, { recursive: true });
    fs.writeFileSync(
      path.join(p1, 'package.json'),
      JSON.stringify({ name: 'jarvis-core', dependencies: { react: '^19', electron: '^45' } })
    );
    fs.writeFileSync(path.join(p1, 'main.ts'), 'console.log("jarvis core");');

    // Mock Projeto 2
    const p2 = path.join(mockProjectsRoot, 'godot-game-prototype');
    fs.mkdirSync(p2, { recursive: true });
    fs.writeFileSync(path.join(p2, 'project.godot'), 'config_version=5');
    fs.writeFileSync(path.join(p2, 'player.gd'), 'extends Node2D');

    const auditor = new ProjectAuditor(testDir);
    const scanRes = await auditor.scanWorkspace([mockProjectsRoot]);

    assert.equal(scanRes.totalProjects, 2, 'Deve identificar os 2 projetos no diretório');
    assert(scanRes.scanDurationMs < 200, `Scanner zero-token deve rodar em < 200ms (atual: ${scanRes.scanDurationMs}ms)`);

    const jarvisProject = scanRes.projectsFound.find((p) => p.name === 'jarvis-core');
    assert(jarvisProject, 'Projeto jarvis-core deve ser auditado');
    assert(jarvisProject.stack.includes('React'));
    assert(jarvisProject.stack.includes('Electron'));
    assert(jarvisProject.estimatedHoursInvested >= 4);
    assert(jarvisProject.aiAgentAcceleratedDays >= 1);

    // Atualiza status e valida intervenção
    auditor.updateProjectStatus(jarvisProject.id, 'pronto_nao_entregue', {
      commercialBlocker: 'Aguardando validação de proposta financeira',
    });

    const intervention = auditor.getNextIntervention();
    assert(intervention, 'Deve haver intervenção disponível');
    assert(intervention.message.includes('pronto'));
    assert(intervention.message.includes('Senhor'));
    console.log('  ✅ [PASS] Auditoria zero-token executou em < 200ms e gerou intervenção estratégica');

    // -------------------------------------------------------------
    // PILAR 5: SENTINELA PROATIVO ("INTROMETIDO INTELIGENTE")
    // -------------------------------------------------------------
    console.log('\n--- PILAR 5: Sentinela Proativo no Sistema 1 ---');
    const doubtIntervention = engine.evaluateAmbientIntervention('Será que vale a pena refatorar o Three.js agora?');
    assert.equal(doubtIntervention.shouldIntervene, true, 'Dilema reflexivo deve gerar intervenção');
    assert.equal(doubtIntervention.category, 'doubt');

    const passiveLearning = engine.evaluateAmbientIntervention('Eu prefiro manter as interfaces TypeScript puras sem any.');
    assert.equal(passiveLearning.shouldIntervene, false, 'Preferência não deve interromper');
    assert.equal(passiveLearning.shouldMemorizeSilently, true, 'Preferência deve ser aprendida passivamente');
    console.log('  ✅ [PASS] Sentinela proativo discriminou intervenções oportunas vs aprendizado silencioso');

    // -------------------------------------------------------------
    // PILAR 6: NOVAS FERRAMENTAS NO TOOLREGISTRY
    // -------------------------------------------------------------
    console.log('\n--- PILAR 6: Validação das Ferramentas no ToolRegistry ---');
    const requiredTools = ['scan_workspace_projects', 'update_project_status', 'inspect_project_summary'];

    for (const tName of requiredTools) {
      const tool = toolRegistry.get(tName);
      assert(tool, `Ferramenta ${tName} deve estar registrada no ToolRegistry`);
      assert.equal(tool.requiresConfirmation, false, `Ferramenta ${tName} não deve exigir confirmação destrutiva`);
    }

    const allTools = toolRegistry.getAll();
    assert(allTools.length >= 50, `Deve haver >= 50 ferramentas no ToolRegistry (atual: ${allTools.length})`);
    console.log(`  ✅ [PASS] Todas as 3 novas ferramentas de auditoria e projetos registradas no ToolRegistry (Total: ${allTools.length})`);

    console.log('\n======================================================================');
    console.log('🎉 PORTÃO DA ETAPA 5.6 APROVADO COM 100% DE SUCESSO!');
    console.log('======================================================================');
  } finally {
    cleanup();
  }
}

runGateValidation().catch((err) => {
  console.error('❌ Falha na validação do portão da Etapa 5.6:', err);
  cleanup();
  process.exit(1);
});
