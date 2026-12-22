/**
 * Testes Unitários: Avaliação e Filtro de Falsos Disparos de Wake Word (Etapa 4.3 - A2)
 */
import { evaluateWakeWordMatch } from '../../src/services/wakeWordService';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

console.log('=== TESTES UNITÁRIOS: FILTRO DE WAKE WORD E FALSOS DISPAROS (A2) ===\n');

// 1. Frases com Jarvis no meio do enunciado NÃO disparam
console.log('--- 1. Citações de Jarvis no meio do enunciado (NÃO disparam) ---');
assert(
  evaluateWakeWordMatch('ontem eu estava conversando com o meu amigo sobre o Jarvis').match === false,
  'Jarvis após 8 palavras não dispara'
);
assert(
  evaluateWakeWordMatch('achei o assistente Jarvis muito interessante para automação').match === false,
  'Jarvis após 3 palavras não dispara'
);
assert(
  evaluateWakeWordMatch('o projeto chamado Jarvis está no github').match === false,
  'Jarvis precedido por 3 palavras não dispara'
);

// 2. Disparos válidos no início do enunciado (até 2 palavras antes)
console.log('\n--- 2. Disparos válidos no início do enunciado ---');
const r1 = evaluateWakeWordMatch('Jarvis');
assert(r1.match === true && r1.remainder === '', '"Jarvis" dispara com resto vazio');

const r2 = evaluateWakeWordMatch('Jarvis.');
assert(r2.match === true && r2.remainder === '', '"Jarvis." (ponto final do Whisper) dispara com resto vazio');

const r3 = evaluateWakeWordMatch('ei Jarvis, que horas são?');
assert(r3.match === true && r3.remainder === 'que horas são', '"ei Jarvis, que horas são?" dispara com resto "que horas são"');

const r4 = evaluateWakeWordMatch('e ai Jarvis');
assert(r4.match === true && r4.remainder === '', '"e ai Jarvis" (2 palavras de prefixo permitido) dispara');

const r5 = evaluateWakeWordMatch('olá Jarvis, anote a receita');
assert(r5.match === true && r5.remainder === 'anote a receita', '"olá Jarvis, anote a receita" dispara com resto correto');

const r6 = evaluateWakeWordMatch('fala Jarvis');
assert(r6.match === true && r6.remainder === '', '"fala Jarvis" dispara');

// 3. Prefixos proibidos e remoção de "jarbas"
console.log('\n--- 3. Prefixos "o"/"ou" e "jarbas" rejeitados ---');
assert(evaluateWakeWordMatch('o jarbas').match === false, '"o jarbas" rejeitado (jarbas removido e prefixo "o" não aceito)');
assert(evaluateWakeWordMatch('ou jarvis').match === false, '"ou jarvis" rejeitado (prefixo "ou" proibido)');
assert(evaluateWakeWordMatch('o jarvis').match === false, '"o jarvis" rejeitado (prefixo "o" proibido)');
assert(evaluateWakeWordMatch('jarbas').match === false, '"jarbas" isolado rejeitado');

// 4. Exigência de resto curto
console.log('\n--- 4. Exigência de resto curto ---');
const longText = 'Jarvis nós precisamos discutir hoje sobre a arquitetura distribuída de microsserviços do backend e as novas regras de firewall para produção';
assert(evaluateWakeWordMatch(longText).match === false, 'Discurso longo de 18 palavras após Jarvis rejeitado localmente');

console.log('\n============================================================');
console.log('🎉 TODOS OS TESTES DE FILTRO DE WAKE WORD (A2) PASSARAM!');
console.log('============================================================');

const finalVariant = evaluateWakeWordMatch('Qual é a capital do Brasil, Djarvis?');
assert(finalVariant.match && finalVariant.remainder === 'Qual é a capital do Brasil', 'Preserva pergunta com variante final do Small');
for (const negative of ['Djarvis', 'Djarvis abriu o programa', 'fale sobre o Djarvis', 'projeto chamado Djarvis', 'o Djarvis', 'um programa de TV com o Djarvis']) {
  assert(!evaluateWakeWordMatch(negative).match, 'Sem ativação por citação ou variante isolada');
}
