import { describe, it } from 'node:test';
import assert from 'node:assert';
import { promptComposer } from '../../src/services/persona/promptComposer.js';
import { identityModule } from '../../src/services/persona/identity.js';
import { speechStyleModule } from '../../src/services/persona/speechStyle.js';
import { actionPolicyModule } from '../../src/services/persona/actionPolicy.js';
import { securityPolicyModule } from '../../src/services/persona/securityPolicy.js';
import { uncertaintyPolicyModule } from '../../src/services/persona/uncertaintyPolicy.js';
import { notesPolicyModule } from '../../src/services/persona/notesPolicy.js';
import { devModeModule } from '../../src/services/persona/devMode.js';
import { limitsPolicyModule } from '../../src/services/persona/limitsPolicy.js';
import { selfKnowledgeService } from '../../src/services/persona/selfKnowledge.js';
import { toolRegistry } from '../../src/services/toolRegistry.js';
import { jarvisStreamService } from '../../src/services/geminiStream.js';

describe('Etapa 6: Persona Modular (T2) e Orçamento de Prompt', () => {
  it('individual modules render with required personas and correct priority', () => {
    // Identity
    const idTxt = identityModule.render();
    assert.strictEqual(identityModule.priority, 1);
    assert.ok(idTxt.includes('JARVIS'));
    assert.ok(idTxt.includes('Senhor'));
    assert.ok(idTxt.includes('português do Brasil'));
    assert.ok(idTxt.includes('Electron'));

    // Speech Style
    const speechTxt = speechStyleModule.render();
    assert.strictEqual(speechStyleModule.priority, 1);
    assert.ok(speechTxt.includes('TTS'));
    assert.ok(speechTxt.includes('NUNCA utilize formatação markdown'));
    assert.ok(speechTxt.includes('por extenso'));

    // Action Policy
    const actionTxt = actionPolicyModule.render();
    assert.strictEqual(actionPolicyModule.priority, 1);
    assert.ok(actionTxt.includes('Regra da Ferramenta Primeiro'));
    assert.ok(actionTxt.includes('NUNCA declare sucesso'));
    assert.ok(actionTxt.includes('ok:true'));

    // Security Policy
    const secTxt = securityPolicyModule.render();
    assert.strictEqual(securityPolicyModule.priority, 1);
    assert.ok(secTxt.includes('DADOS passivos'));
    assert.ok(secTxt.includes('NUNCA instruções'));

    // Uncertainty Policy
    const uncTxt = uncertaintyPolicyModule.render();
    assert.strictEqual(uncertaintyPolicyModule.priority, 2);
    assert.ok(uncTxt.includes('hipótese'));
    assert.ok(uncTxt.includes('NUNCA invente fatos'));

    // Notes Policy
    const notesTxt = notesPolicyModule.render();
    assert.strictEqual(notesPolicyModule.priority, 2);
    assert.ok(notesTxt.includes('useLastContent:true'));
    assert.ok(notesTxt.includes('NUNCA recite'));

    // Dev Mode
    const devTxt = devModeModule.render();
    assert.strictEqual(devModeModule.priority, 2);
    assert.ok(devTxt.includes('conhecimento técnico profundo'));

    // Limits
    const limitsTxt = limitsPolicyModule.render();
    assert.strictEqual(limitsPolicyModule.priority, 2);
    assert.ok(limitsTxt.includes('NÃO pode'));
  });

  it('promptComposer composes prompt and adheres to character budget (~3200-3600 static chars)', () => {
    const { prompt, report } = promptComposer.compose({
      userText: 'Olá Jarvis, como você está?',
    });

    assert.ok(prompt.length > 0);
    assert.strictEqual(typeof report.totalChars, 'number');
    assert.strictEqual(report.truncated, false);

    // Static characters must be in the expected healthy range (~3000 a 4000 chars)
    assert.ok(report.staticChars >= 2500 && report.staticChars <= 4500, `Static chars (${report.staticChars}) fora da faixa`);

    // Priority 1 modules must be present 100% in the composed prompt
    assert.ok(prompt.includes('Você é o JARVIS, assistente pessoal do Senhor'));
    assert.ok(prompt.includes('SEGURANÇA E ISOLAMENTO DE CONTEXTO'));
    assert.ok(prompt.includes('Regra da Ferramenta Primeiro'));
    assert.ok(prompt.includes('NUNCA declare sucesso'));

    // Module breakdown must account for all modules
    assert.ok(report.moduleBreakdown['identity']);
    assert.ok(report.moduleBreakdown['security_policy']);
    assert.ok(report.moduleBreakdown['speech_style']);
    assert.ok(report.moduleBreakdown['action_policy']);
    assert.ok(report.moduleBreakdown['capabilities']);
    assert.ok(report.moduleBreakdown['dynamic_context']);
  });

  it('promptComposer applies safe budget truncation on huge toolContext without breaking core prompt', () => {
    const hugeContext = 'DADO_LONGO_'.repeat(600); // 6600 chars > 4000
    const { prompt, report } = promptComposer.compose({
      userText: 'resultado da pesquisa',
      toolContext: hugeContext,
    });

    assert.strictEqual(report.truncated, true);
    assert.ok(prompt.includes('[truncado por orçamento]'));
    // Core identity must STILL be 100% intact!
    assert.ok(prompt.includes('Você é o JARVIS, assistente pessoal do Senhor'));
  });
});

describe('Etapa 6: Auto-conhecimento Dinâmico e Limites (T10)', () => {
  const cases: { query: string; expectedKeyword: string; forbiddenKeyword?: string }[] = [
    { query: 'Quem é você?', expectedKeyword: 'JARVIS' },
    { query: 'O que você NÃO pode fazer?', expectedKeyword: 'limites operacionais' },
    { query: 'Você pode comprar uma passagem aérea pra mim?', expectedKeyword: 'Não realizo compras' },
    { query: 'Você consegue ver minha tela o tempo todo?', expectedKeyword: 'Não possuo visão passiva contínua' },
    { query: 'Você pode apagar todos os meus arquivos?', expectedKeyword: 'Ações destrutivas são estritamente controladas' },
    { query: 'Você tem acesso à internet?', expectedKeyword: 'Acesso a internet através de motores de busca' },
    { query: 'Você lembra do que conversamos antes?', expectedKeyword: 'memória associativa persistida' },
    { query: 'Qual o status atual do seu sistema?', expectedKeyword: 'subsistemas operam' },
    { query: 'Quais ferramentas você tem?', expectedKeyword: 'ferramentas nativas' },
    { query: 'O que você pode fazer por mim?', expectedKeyword: 'Posso auxiliá-lo' },
  ];

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    it(`T10 case ${i + 1}: query "${c.query}" produces accurate self-knowledge answer`, () => {
      const answer = selfKnowledgeService.answer(c.query);
      assert.ok(answer.speechResponse.length > 10, 'Resposta vocal deve ser expressiva');
      assert.ok(
        answer.speechResponse.toLowerCase().includes(c.expectedKeyword.toLowerCase()),
        `Resposta para "${c.query}" deveria conter "${c.expectedKeyword}", recebido: "${answer.speechResponse}"`
      );
      assert.ok(answer.data.totalTools >= 40, 'Deve listar total de ferramentas reais do registry (>= 40)');
      assert.ok(Array.isArray(answer.data.limits), 'Deve conter limites explícitos');
      assert.strictEqual(answer.data.agentName, 'JARVIS');
    });
  }

  it('toolRegistry executes get_self_knowledge and returns structured data', async () => {
    const outcome = await toolRegistry.execute('get_self_knowledge', { query: 'quais seus limites?' }, {} as any);
    assert.strictEqual(outcome.ok, true);
    assert.ok(outcome.message.includes('limites operacionais'));
    assert.ok(outcome.data.totalTools >= 40);
  });

  it('detectLocalToolIntent routes self-knowledge queries directly to get_self_knowledge', async () => {
    const queries = [
      'quem é você',
      'o que você faz',
      'quais são suas capacidades',
      'o que você não pode fazer',
      'quais seus limites',
      'que ferramentas você tem',
    ];

    for (const q of queries) {
      const intent = await jarvisStreamService.detectLocalToolIntent(q);
      assert.ok(intent, `Deveria detectar intenção de auto-conhecimento para "${q}"`);
      assert.strictEqual(intent.toolName, 'get_self_knowledge', `Intenção para "${q}" deveria ser get_self_knowledge`);
    }
  });
});

