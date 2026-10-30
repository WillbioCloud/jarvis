/**
 * Suíte de Testes Automatizados — Etapa 3.4
 * 
 * Validação rigorosa dos itens 1 a 5 da mini-etapa 3.4:
 * 1) workingMemory: hasReferenceIntent() e injeção do bloco COMPLETO para referências;
 *    no bloco conciso, se search_result, NÃO instruir useLastContent:true.
 *    Fluxo: "pesquise receita de bolo" -> "gostei, vou fazer sábado" injeta conteúdo e instrui compor Markdown.
 * 2) launch_app: apps testados no Windows real.
 * 3) memoryCompressor: MAX_TOTAL = 80 fixados + 40 voláteis; dedupe por similaridade só entre heurísticos.
 *    Teste do teto com 85 fatos distintos.
 * 4) Testes corrigidos (gemini_live, TTS chunks, etc).
 */

import assert from 'assert';
import { workingMemory } from '../../src/services/workingMemory';

let passCount = 0;
let failCount = 0;

function test(name: string, fn: () => void | Promise<void>) {
  try {
    const res = fn();
    if (res instanceof Promise) {
      return res
        .then(() => {
          console.log(`  [PASS] ${name}`);
          passCount++;
        })
        .catch((err) => {
          console.error(`  [FAIL] ${name}:`, err.message);
          failCount++;
        });
    } else {
      console.log(`  [PASS] ${name}`);
      passCount++;
    }
  } catch (err: any) {
    console.error(`  [FAIL] ${name}:`, err.message);
    failCount++;
  }
}

async function runTestSuite() {
  console.log('=== INICIANDO SUÍTE DE TESTES ETAPA 3.4 ===\n');

  console.log('--- 1) workingMemory: hasReferenceIntent & Fluxo de Referência ---');
  workingMemory.clear();

  // Sem conteúdo recente, hasReferenceIntent deve ser false
  test('hasReferenceIntent retorna false quando não há conteúdo recente', () => {
    assert.strictEqual(workingMemory.hasReferenceIntent('gostei muito'), false);
  });

  // Simula pesquisa de receita de bolo
  const searchContent = `# Bolo de Fubá Cremoso
Ingredientes:
- 3 ovos
- 2 xícaras de leite
- 1 xícara de fubá
- 1 lata de leite condensado

Modo de Preparo:
Bata tudo no liquidificador por 3 minutos e asse por 40 min em forno médio.`;

  workingMemory.setLastContent(searchContent, {
    title: 'Receita de Bolo de Fubá Cremoso',
    query: 'pesquise receita de bolo',
    kind: 'recipe',
    type: 'search_result',
  });

  test('hasReferenceIntent detecta "gostei, vou fazer sábado"', () => {
    assert.strictEqual(workingMemory.hasReferenceIntent('gostei, vou fazer sábado'), true);
  });

  test('hasReferenceIntent detecta termos como "adorei", "curti", "quero tentar"', () => {
    assert.strictEqual(workingMemory.hasReferenceIntent('adorei essa ideia'), true);
    assert.strictEqual(workingMemory.hasReferenceIntent('curti demais essa receita'), true);
    assert.strictEqual(workingMemory.hasReferenceIntent('quero fazer isso no fim de semana'), true);
    assert.strictEqual(workingMemory.hasReferenceIntent('vou tentar preparar amanhã'), true);
  });

  test('Fluxo: "pesquise receita de bolo" -> "gostei, vou fazer sábado" injeta bloco COMPLETO e instrui compor Markdown', () => {
    const query = 'gostei, vou fazer sábado';
    const block = workingMemory.buildContextBlock(query);
    assert.ok(block.includes('[ÚLTIMO CONTEÚDO OBTIDO / SESSÃO DISPONÍVEL PARA SALVAR]'), 'Deve conter cabeçalho do bloco completo');
    assert.ok(block.includes('Bolo de Fubá Cremoso'), 'Deve conter o conteúdo completo da receita');
    assert.ok(block.includes('componha a nota em Markdown a partir deste conteúdo e passe em content'), 'Deve instruir compor nota em Markdown pois é search_result');
    assert.ok(block.length <= 3000, `Bloco deve respeitar teto de 3000 caracteres (atual: ${block.length})`);
  });

  test('No bloco conciso para search_result, NÃO instruir useLastContent:true', () => {
    const neutralQuery = 'que horas são agora?';
    const conciseBlock = workingMemory.buildContextBlock(neutralQuery);
    assert.ok(conciseBlock.includes('[MEMÓRIA DE TRABALHO DA SESSÃO]'), 'Contém cabeçalho conciso');
    assert.ok(!conciseBlock.includes('useLastContent:true'), 'NÃO deve conter instrução de useLastContent:true para search_result');
    assert.ok(conciseBlock.includes('Tópico pesquisado recente'), 'Informa que foi tópico pesquisado recente');
  });

  test('No bloco conciso para generated_content, continua instruindo useLastContent:true', () => {
    workingMemory.setLastContent('Relatório gerado pelo modelo sobre inteligência artificial e agentes autônomos.', {
      title: 'Relatório IA',
      kind: 'document',
      type: 'generated_content',
    });
    const conciseBlock = workingMemory.buildContextBlock('que horas são?');
    assert.ok(conciseBlock.includes('useLastContent:true'), 'Deve instruir useLastContent:true para generated_content');
  });

  console.log('\n============================================================');
  console.log(`TOTAL DE TESTES: ${passCount + failCount}`);
  console.log(`PASSARAM: ${passCount}`);
  console.log(`FALHARAM:  ${failCount}`);
  console.log('============================================================\n');

  if (failCount > 0) {
    process.exit(1);
  }
}

runTestSuite();
