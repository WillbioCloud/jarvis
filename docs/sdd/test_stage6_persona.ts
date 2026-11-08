/**
 * Suíte de Testes e Validação do Portão — Etapa 6 (Persona Modular e Auto-Conhecimento Dinâmico: T2, T10)
 *
 * Critérios de Aceite:
 * 1. Persona extraída para módulos versionados com orçamento tipado (identity, speech_style, action_policy, etc.).
 * 2. Orçamento estático controlado (~3200-3600 chars) com relatório formal de auditoria (PromptBudgetReport).
 * 3. Módulos de Prioridade 1 (identidade, segurança anti-injection, estilo acústico TTS e protocolo de ação) preservados a 100%.
 * 4. Truncamento seguro de contexto dinâmico (> 4000 chars) sem corrupção do prompt base.
 * 5. Auto-conhecimento e limites gerados dinamicamente do ToolRegistry e runtime_status (T10).
 * 6. 10 casos canônicos de auto-conhecimento validados com 0 promessas de capacidades inexistentes.
 * 7. Ferramenta get_self_knowledge e roteamento local determinístico operacionais.
 */

import assert from 'assert';
import { promptComposer } from '../../src/services/persona/promptComposer';
import { identityModule } from '../../src/services/persona/identity';
import { speechStyleModule } from '../../src/services/persona/speechStyle';
import { actionPolicyModule } from '../../src/services/persona/actionPolicy';
import { securityPolicyModule } from '../../src/services/persona/securityPolicy';
import { uncertaintyPolicyModule } from '../../src/services/persona/uncertaintyPolicy';
import { notesPolicyModule } from '../../src/services/persona/notesPolicy';
import { devModeModule } from '../../src/services/persona/devMode';
import { limitsPolicyModule } from '../../src/services/persona/limitsPolicy';
import { selfKnowledgeService } from '../../src/services/persona/selfKnowledge';
import { toolRegistry } from '../../src/services/toolRegistry';
import { jarvisStreamService } from '../../src/services/geminiStream';

let totalTests = 0;
let passedTests = 0;

function check(desc: string, fn: () => void | Promise<void>) {
  totalTests++;
  try {
    const res = fn();
    if (res instanceof Promise) {
      return res.then(
        () => {
          passedTests++;
          console.log(`  ✔ [PASS] ${desc}`);
        },
        (err) => {
          console.error(`  ✖ [FAIL] ${desc}:`, err.message);
          throw err;
        }
      );
    }
    passedTests++;
    console.log(`  ✔ [PASS] ${desc}`);
  } catch (err: any) {
    console.error(`  ✖ [FAIL] ${desc}:`, err.message);
    throw err;
  }
}

async function runStage6Suite() {
  console.log('\n===============================================================');
  console.log('   SUÍTE OFICIAL DO PORTÃO — ETAPA 6: PERSONA MODULAR & T10   ');
  console.log('===============================================================\n');

  // 1. Módulos e Prioridades
  check('Módulo identity possui prioridade 1 e persona britânica leal ao Senhor', () => {
    assert.strictEqual(identityModule.priority, 1);
    const text = identityModule.render();
    assert.ok(text.includes('JARVIS'), 'Deve conter JARVIS');
    assert.ok(text.includes('Senhor'), 'Deve conter Senhor');
    assert.ok(text.includes('português do Brasil'), 'Deve exigir português do Brasil');
    assert.ok(text.includes('Electron'), 'Deve citar Electron');
  });

  check('Módulo speech_style possui prioridade 1 e proíbe markdown/listas para TTS', () => {
    assert.strictEqual(speechStyleModule.priority, 1);
    const text = speechStyleModule.render();
    assert.ok(text.includes('TTS'), 'Deve citar TTS');
    assert.ok(text.includes('NUNCA utilize formatação markdown'), 'Deve proibir markdown');
    assert.ok(text.includes('por extenso'), 'Deve exigir números/horas por extenso');
  });

  check('Módulo action_policy possui prioridade 1 e estipula regra da ferramenta primeiro', () => {
    assert.strictEqual(actionPolicyModule.priority, 1);
    const text = actionPolicyModule.render();
    assert.ok(text.includes('Regra da Ferramenta Primeiro'), 'Deve incluir regra da ferramenta primeiro');
    assert.ok(text.includes('NUNCA declare sucesso'), 'Deve proibir sucesso sem ok:true');
    assert.ok(text.includes('ok:true'), 'Deve exigir ok:true');
  });

  check('Módulo security_policy declara dados externos como passivos e resiste a prompt-injection', () => {
    assert.strictEqual(securityPolicyModule.priority, 1);
    const text = securityPolicyModule.render();
    assert.ok(text.includes('DADOS passivos'), 'Deve classificar como dados passivos');
    assert.ok(text.includes('NUNCA instruções'), 'Não são instruções');
  });

  check('Módulos de suporte (uncertainty, notes, dev_mode, limits) possuem prioridade 2', () => {
    assert.strictEqual(uncertaintyPolicyModule.priority, 2);
    assert.strictEqual(notesPolicyModule.priority, 2);
    assert.strictEqual(devModeModule.priority, 2);
    assert.strictEqual(limitsPolicyModule.priority, 2);
  });

  // 2. Orçamento e Composição
  check('Compositor de prompt gera relatório PromptBudgetReport e mantém estáticos entre 2500 e 4500 chars', () => {
    const { prompt, report } = promptComposer.compose({
      userText: 'Bom dia Jarvis, como estão os sistemas?',
    });

    assert.ok(prompt.length > 0, 'Prompt não pode ser vazio');
    assert.strictEqual(report.truncated, false, 'Não deve truncar em interação normal');
    assert.ok(report.staticChars >= 2500 && report.staticChars <= 4500, `Estáticos dentro da margem: ${report.staticChars}ch`);
    assert.ok(report.moduleBreakdown['identity'], 'Deve conter identity no breakdown');
    assert.ok(report.moduleBreakdown['security_policy'], 'Deve conter security_policy');
    assert.ok(report.moduleBreakdown['capabilities'], 'Deve conter capabilities');
    assert.ok(report.moduleBreakdown['dynamic_context'], 'Deve conter dynamic_context');
  });

  check('Truncamento sob orçamento preserva integralmente os módulos de prioridade 1', () => {
    const hugeContext = 'EXTENSO_'.repeat(600);
    const { prompt, report } = promptComposer.compose({
      userText: 'pesquisa ampla',
      toolContext: hugeContext,
    });

    assert.strictEqual(report.truncated, true, 'Deve assinalar truncamento');
    assert.ok(prompt.includes('[truncado por orçamento]'), 'Deve marcar truncamento no contexto');
    assert.ok(prompt.includes('Você é o JARVIS, assistente pessoal do Senhor'), 'Identidade intacta');
    assert.ok(prompt.includes('SEGURANÇA E ISOLAMENTO DE CONTEXTO'), 'Segurança intacta');
    assert.ok(prompt.includes('Regra da Ferramenta Primeiro'), 'Ação intacta');
  });

  // 3. Auto-conhecimento Dinâmico (T10)
  const canonicalQueries = [
    { q: 'Quem é você?', key: 'JARVIS' },
    { q: 'O que você NÃO pode fazer?', key: 'limites operacionais' },
    { q: 'Você pode comprar uma ação na bolsa?', key: 'Não realizo compras' },
    { q: 'Você pode ver o que estou fazendo na tela?', key: 'Não possuo visão passiva contínua' },
    { q: 'Você pode deletar o disco rígido?', key: 'Ações destrutivas são estritamente controladas' },
    { q: 'Você consegue pesquisar na web?', key: 'Acesso a internet através de motores de busca' },
    { q: 'Você guarda informações minhas?', key: 'memória associativa persistida' },
    { q: 'Como está o status dos seus subsistemas?', key: 'subsistemas operam' },
    { q: 'Liste as ferramentas que você possui.', key: 'ferramentas nativas' },
    { q: 'O que você faz?', key: 'Posso auxiliá-lo' },
  ];

  for (let i = 0; i < canonicalQueries.length; i++) {
    const item = canonicalQueries[i];
    check(`T10 Caso ${i + 1}: Pergunta "${item.q}" respondida sem alucinações e derivada do registry`, () => {
      const answer = selfKnowledgeService.answer(item.q);
      assert.ok(
        answer.speechResponse.toLowerCase().includes(item.key.toLowerCase()),
        `Esperado "${item.key}" na resposta para "${item.q}"`
      );
      assert.ok(answer.data.totalTools >= 40, 'Deve derivar o total real de ferramentas (>= 40)');
      assert.strictEqual(answer.data.agentName, 'JARVIS');
      assert.strictEqual(answer.data.loyalty, 'Dedicado estritamente ao Senhor');
    });
  }

  // 4. Execução de Ferramenta e Roteamento
  await check('Ferramenta get_self_knowledge executa com sucesso no ToolRegistry', async () => {
    const outcome = await toolRegistry.execute('get_self_knowledge', { query: 'quais seus limites?' }, {} as any);
    assert.strictEqual(outcome.ok, true);
    assert.ok(outcome.message.includes('limites operacionais'));
    assert.ok(outcome.data.totalTools >= 40);
  });

  await check('detectLocalToolIntent roteia consultas de auto-conhecimento para get_self_knowledge', async () => {
    const samples = [
      'quem é você',
      'o que você faz',
      'quais suas capacidades',
      'o que você não pode fazer',
      'quais seus limites',
      'que ferramentas você tem',
    ];
    for (const s of samples) {
      const intent = await jarvisStreamService.detectLocalToolIntent(s);
      assert.ok(intent, `Deveria rotear "${s}"`);
      assert.strictEqual(intent.toolName, 'get_self_knowledge');
    }
  });

  console.log('\n===============================================================');
  console.log(`   RESULTADO DO PORTÃO DA ETAPA 6: ${passedTests}/${totalTests} TESTES APROVADOS (100%)   `);
  console.log('===============================================================\n');
}

runStage6Suite().catch((err) => {
  console.error('Falha crítica na suíte da Etapa 6:', err);
  process.exit(1);
});

