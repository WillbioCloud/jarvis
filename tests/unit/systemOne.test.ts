/**
 * Testes Unitários do Motor Sistema 1 Local (LAYA / Jev Architecture)
 * Valida os operadores tipados Noul, Choice e Score, latência (< 50ms na CPU),
 * e a resolução definitiva do diagnóstico D7 (conceitos de programação não acionam search_web).
 */
import { SystemOneEngine } from '../../electron/systemOne';
import { JarvisStreamService } from '../../src/services/geminiStream';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`FAIL: ${msg}`);
  }
  console.log(`  ✓ ${msg}`);
}

async function runSystemOneTests() {
  console.log('\n--- INICIANDO TESTES UNITÁRIOS DO SISTEMA 1 (LAYA) ---');
  const engine = new SystemOneEngine();

  // 1. Operador Noul() — Decisões Booleanas Calibradas
  console.log('[1] Operador Noul(state, question)');
  const noulAffirmative = await engine.noul('sim, com certeza pode fazer isso', 'is_affirmative');
  assert(noulAffirmative.verdict === true, 'Noul detecta afirmação como true');
  assert(noulAffirmative.yes >= 0.85, `Probabilidade afirmativa alta (obtido: ${noulAffirmative.yes})`);
  assert(noulAffirmative.latencyMs < 50, `Latência do Noul < 50ms (obtido: ${noulAffirmative.latencyMs}ms)`);

  const noulNegative = await engine.noul('não, cancela por favor', 'is_affirmative');
  assert(noulNegative.verdict === false, 'Noul detecta negação como false');
  assert(noulNegative.no >= 0.85, `Probabilidade negativa alta (obtido: ${noulNegative.no})`);

  const noulRealtime = await engine.noul('qual a cotação do dólar hoje?', 'requires_realtime_web');
  assert(noulRealtime.verdict === true, 'Noul detecta necessidade de busca em tempo real');
  assert(noulRealtime.yes >= 0.70, `Probabilidade de tempo real alta (obtido: ${noulRealtime.yes})`);

  const noulStaticConcept = await engine.noul('o que é um closure em javascript?', 'requires_realtime_web');
  assert(noulStaticConcept.verdict === false, 'Noul detecta que conceito estável não necessita de busca na web');
  assert(noulStaticConcept.no >= 0.75, `Probabilidade de não-busca alta (obtido: ${noulStaticConcept.no})`);

  // 2. Operador Choice() — Distribuição de Probabilidade sobre Ações
  console.log('[2] Operador Choice(state, choices)');
  const choices = ['chat_llm', 'search_web', 'save_note', 'show_reminders'];
  const choiceClosure = await engine.choice('o que é um closure e como funciona hoisting em JS?', choices);
  assert(choiceClosure.topChoice === 'chat_llm', `Choice seleciona chat_llm para pergunta técnica (obtido: ${choiceClosure.topChoice})`);
  assert(choiceClosure.confidence >= 0.50, `Confiança de chat_llm calibrada (obtido: ${choiceClosure.confidence})`);
  assert(choiceClosure.latencyMs < 50, `Latência do Choice < 50ms (obtido: ${choiceClosure.latencyMs}ms)`);

  const choiceSearch = await engine.choice('pesquise as notícias de hoje no google', choices);
  assert(choiceSearch.topChoice === 'search_web', `Choice seleciona search_web para busca explícita (obtido: ${choiceSearch.topChoice})`);

  // 3. Operador Score() — Avaliação Escalar
  console.log('[3] Operador Score(state, rubric)');
  const scoreResult = await engine.score('como implementar debounce em typescript', 'programação javascript debounce typescript');
  assert(scoreResult.score >= 0.50, `Score de relevância adequado (obtido: ${scoreResult.score})`);
  assert(scoreResult.latencyMs < 50, `Latência do Score < 50ms (obtido: ${scoreResult.latencyMs}ms)`);

  // 4. Resolução Definitiva do Diagnóstico D7 em decideToolRoute()
  console.log('[4] Resolução do Diagnóstico D7 em decideToolRoute()');
  const technicalQueries = [
    'o que é um closure em JS?',
    'como funciona recursão?',
    'o que é hoisting em javascript?',
    'qual o conceito de debounce e throttle?',
    'quem foi Alan Turing?',
    'explique o que é polimorfismo em orientação a objetos',
    'o que é uma promise em typescript?',
  ];

  for (const q of technicalQueries) {
    const decision = await engine.decideToolRoute(q);
    assert(
      decision.route === 'chat_llm',
      `Query "${q}" roteada para 'chat_llm' (obtido: ${decision.route})`
    );
    assert(
      decision.needsWebSearch === false,
      `Query "${q}" tem needsWebSearch = false`
    );
    assert(decision.latencyMs < 50, `Latência de decisão < 50ms (${decision.latencyMs}ms)`);
  }

  // Consultas que REALMENTE devem acionar search_web
  const realtimeQueries = [
    'cotação do dólar hoje',
    'qual a previsão do tempo para amanhã?',
    'notícias de agora sobre tecnologia',
    'quem ganhou o jogo de ontem?',
    'pesquise na internet o resultado do jogo',
  ];

  for (const q of realtimeQueries) {
    const decision = await engine.decideToolRoute(q);
    assert(
      decision.route === 'search_web',
      `Query "${q}" roteada para 'search_web' (obtido: ${decision.route})`
    );
    assert(
      decision.needsWebSearch === true,
      `Query "${q}" tem needsWebSearch = true`
    );
  }

  // 5. Integração com detectLocalToolIntent (geminiStream.ts)
  console.log('[5] Integração com detectLocalToolIntent sem Regressões');
  const service = new JarvisStreamService();

  // D7 Verificação: pergunta de conceito NÃO vira search_web no detector local
  const intentClosure = await service.detectLocalToolIntent('o que é um closure em JS?');
  assert(
    intentClosure === null,
    'D7 Corrigido: "o que é um closure em JS?" não vira search_web no detectLocalToolIntent (retorna null para ir ao LLM)'
  );

  const intentRecursion = await service.detectLocalToolIntent('como funciona recursão?');
  assert(
    intentRecursion === null,
    'D7 Corrigido: "como funciona recursão?" não vira search_web'
  );

  // Busca real legítima AINDA vira search_web
  const intentRealSearch = await service.detectLocalToolIntent('pesquise na internet a cotação do dólar hoje');
  assert(
    intentRealSearch !== null && intentRealSearch.toolName === 'search_web',
    'Busca legítima em tempo real aciona search_web normalmente'
  );

  // Fast-paths anteriores intactos
  const intentTime = await service.detectLocalToolIntent('que horas são?');
  assert(intentTime?.toolName === 'get_system_time', 'Fast-path get_system_time intacto');

  const intentNotes = await service.detectLocalToolIntent('abra o bloco de notas');
  assert(intentNotes?.toolName === 'show_notes', 'Fast-path show_notes intacto');

  const intentHud = await service.detectLocalToolIntent('modo hud');
  assert(intentHud?.toolName === 'set_mode', 'Fast-path set_mode intacto');

  // Status do Motor
  console.log('[6] Status do Motor Sistema 1');
  const status = engine.getStatus();
  assert(status.totalCalls > 0, `Total de chamadas computadas (${status.totalCalls})`);
  assert(status.avgLatencyMs < 50, `Média de latência < 50ms (obtido: ${status.avgLatencyMs}ms)`);
  console.log(`    Total de chamadas: ${status.totalCalls}, Latência média: ${status.avgLatencyMs}ms`);

  console.log('\n✅ TODOS OS TESTES UNITÁRIOS DO SISTEMA 1 FORAM APROVADOS!');
}

runSystemOneTests().catch((err) => {
  console.error('\n❌ ERRO NOS TESTES UNITÁRIOS DO SISTEMA 1:', err);
  process.exit(1);
});
