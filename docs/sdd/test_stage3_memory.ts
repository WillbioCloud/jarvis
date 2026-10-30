/**
 * Suíte de Testes Automatizada — Etapa 3: Memória de Trabalho e Persistente (H5, H6)
 * 
 * Critérios do Portão da Etapa 3 (PLANO_DE_ACAO_JARVIS.md & SDD_JARVIS_AGENTE_v2.md):
 * 1. "Pesquise X" -> "salve" salva o conteúdo completo (H5)
 * 2. 40 átomos gravados não apagam os explícitos/fixados (H6)
 * 3. Deduplicação inteligente de átomos por similaridade semântica
 * 4. Limpeza e expiração de TTL corretas
 */

import { workingMemory, WorkingMemoryService } from '../../src/services/workingMemory';
import { memoryCompressor, MemoryCompressorService } from '../../src/services/memoryCompressor';
import { jarvisStreamService } from '../../src/services/geminiStream';

// Mock de localStorage caso execute fora do browser
if (typeof globalThis.localStorage === 'undefined') {
  const memStore: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => memStore[k] || null,
    setItem: (k: string, v: string) => { memStore[k] = v; },
    removeItem: (k: string) => { delete memStore[k]; },
    clear: () => { Object.keys(memStore).forEach(k => delete memStore[k]); }
  };
}

let passedTests = 0;
let totalTests = 0;

function assert(condition: boolean, msg: string) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FALHA: ${msg}`);
    throw new Error(msg);
  }
  console.log(`✅ SUCESSO: ${msg}`);
  passedTests++;
}

async function runStage3Tests() {
  console.log('================================================================');
  console.log(' INICIANDO SUÍTE DE TESTES: ETAPA 3 (H5 & H6 - MEMÓRIA)');
  console.log('================================================================\n');

  // -------------------------------------------------------------------------
  // TESTE 1: H5 - FLUXO "Pesquise X" -> "salve" (Conteúdo Completo Preservado)
  // -------------------------------------------------------------------------
  console.log('--- TESTE 1: H5 - Fluxo "Pesquise X" -> "salve" ---');

  // Limpa estado anterior
  workingMemory.clear();

  const mockRecipeText = `
# Bolo de Cenoura com Cobertura de Chocolate

## Ingredientes da Massa
- 3 cenouras médias picadas (aprox. 360g)
- 4 ovos inteiros
- 1 xícara de óleo de milho ou girassol
- 2 xícaras de açúcar
- 2 e 1/2 xícaras de farinha de trigo peneirada
- 1 colher de sopa de fermento em pó

## Ingredientes da Cobertura Crocante
- 1 xícara de chocolate em pó 50% cacau
- 1 xícara de açúcar
- 2 colheres de sopa de manteiga
- 4 colheres de sopa de leite integral

## Modo de Preparo
1. Bata no liquidificador as cenouras, os ovos e o óleo até obter um creme bem homogêneo (cerca de 4 minutos).
2. Transfira para um bowl grande e misture delicadamente o açúcar e a farinha de trigo aos poucos.
3. Adicione o fermento e misture suavemente de baixo para cima com uma espátula.
4. Despeje em uma forma untada e enfarinhada (22x33cm).
5. Asse em forno pré-aquecido a 180°C por aproximadamente 40 a 45 minutos.
6. Para a calda: misture todos os ingredientes numa panela e ferva em fogo médio até engrossar.
7. Despeje a calda ainda quente sobre o bolo furadinho para formar a casquinha crocante.
  `.trim();

  // Simula busca web de receita que salva no workingMemory e scratchpad
  workingMemory.setLastContent(mockRecipeText, {
    query: 'receita de bolo de cenoura',
    title: 'Receita de Bolo de Cenoura com Cobertura de Chocolate',
    kind: 'recipe',
    type: 'search_result',
  });

  const lastSaved = workingMemory.getLastContent();
  assert(lastSaved !== null, 'Conteúdo recente foi armazenado com sucesso no workingMemory');
  assert(lastSaved!.content.length >= 800, `Conteúdo armazenado preserva tamanho completo (${lastSaved!.content.length} chars)`);
  assert(lastSaved!.kind === 'recipe', 'Categoria detectada é recipe');

  // Turno seguinte: Usuário diz "gostei, salva isso nas notas"
  const userFollowUp = 'Gostei muito dessa receita, senhor! Pode salvar nas notas?';
  const contextBlock = workingMemory.buildContextBlock(userFollowUp);

  assert(
    contextBlock.includes('DISPONÍVEL PARA SALVAR'),
    'Bloco de contexto identifica intenção de salvamento e injeta tag de conteúdo recente'
  );
  assert(
    contextBlock.includes('Bolo de Cenoura com Cobertura de Chocolate'),
    'Bloco de contexto contém o título exato da receita pesquisada'
  );
  assert(
    contextBlock.includes('Ingredientes da Cobertura Crocante'),
    'Bloco de contexto contém o texto completo da receita (sem cortes)'
  );

  // Simula executeOsTool com chamada 'save_note' onde args.content veio omitido ou curto
  let capturedNoteContent = '';
  let capturedNoteTitle = '';
  let capturedNoteKind = '';

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      notesCreate: async (note: { title: string; content: string; kind: string }) => {
        capturedNoteTitle = note.title;
        capturedNoteContent = note.content;
        capturedNoteKind = note.kind;
        return { success: true, message: 'Nota criada com sucesso.' };
      }
    }
  };

  const toolOutcome = await jarvisStreamService.executeOsTool('save_note', {
    title: 'Bolo de Cenoura com Cobertura',
    kind: 'recipe',
    useLastContent: true,
  });

  assert(
    toolOutcome.includes('salva no bloco de notas'),
    'save_note executou com sucesso usando fallback do workingMemory'
  );
  assert(
    capturedNoteContent.includes('Ingredientes da Cobertura Crocante'),
    'Conteúdo salvo na nota contém os ingredientes e passos completos da receita'
  );
  assert(
    capturedNoteContent.length >= 800,
    `Nota salva no disco preserva os ${capturedNoteContent.length} caracteres originais`
  );

  console.log('\n--- TESTE 2: H6 - 40 Átomos Gravados Não Apagam os Explícitos ---');

  // Reinicia compressor de memória para o teste
  const testMem = new MemoryCompressorService();
  testMem.clearAll();

  // 1. Cadastra fatos explícitos e fixados do usuário
  testMem.upsertAtom('user_nome', 'Willian Bio', 10, 'preferencias', 'Nome do Usuário', undefined, { pinned: true, source: 'explicit' });
  testMem.upsertAtom('user_tratamento', 'Senhor', 10, 'preferencias', 'Tratamento', undefined, { pinned: true, source: 'explicit' });
  testMem.upsertAtom('stack_core', 'React 19, Vite, TypeScript e Electron', 10, 'projetos', 'Stack Tecnológica', undefined, { pinned: true, source: 'explicit' });
  testMem.upsertAtom('regra_comportamento', 'NUNCA corrigir o usuário em nenhuma hipótese', 10, 'preferencias', 'Não Corrigir Usuário', undefined, { pinned: true, source: 'explicit' });
  testMem.upsertAtom('nota_cafe', 'Gosta de café expresso sem açúcar', 8, 'preferencias', 'Gosto por Café', undefined, { pinned: true, source: 'explicit' });

  const initialPinnedKeys = ['user_nome', 'user_tratamento', 'stack_core', 'regra_comportamento', 'nota_cafe'];
  for (const k of initialPinnedKeys) {
    const found = testMem.store.atoms.find(a => a.k === k);
    assert(found !== undefined && found.pinned === true, `Átomo explícito "${k}" cadastrado e marcado como pinned`);
  }

  // 2. Grava 40 átomos heurísticos/voláteis diversos (tarefas, focos, pesquisas temporárias)
  console.log('Gravando 40 átomos voláteis e heurísticos no grafo...');
  for (let i = 1; i <= 40; i++) {
    const isTask = i % 2 === 0;
    testMem.upsertAtom(
      `temp_${isTask ? 'tarefa' : 'foco'}_${i}`,
      `Fato ou tarefa temporária gerada na iteração ${i} para testar saturação`,
      Math.floor(Math.random() * 4) + 6, // pesos entre 6 e 9
      isTask ? 'projetos' : 'sistema',
      `Temp ${i}`,
      undefined,
      { pinned: false, source: 'heuristic', expiresAt: Date.now() + 100000 }
    );
  }

  // 3. Verifica se os 5 átomos explícitos/fixados continuam TODOS intactos na memória!
  for (const k of initialPinnedKeys) {
    const preserved = testMem.store.atoms.find(a => a.k === k);
    assert(
      preserved !== undefined,
      `Átomo explícito "${k}" CONTINUA 100% PRESERVADO após 40 inserções volumosas!`
    );
    assert(
      preserved!.pinned === true,
      `Átomo explícito "${k}" mantém status pinned === true intacto`
    );
  }

  assert(
    testMem.store.atoms.length <= 50,
    `Total de átomos respeita teto máximo configurado (${testMem.store.atoms.length} <= 50)`
  );

  console.log('\n--- TESTE 3: Deduplicação Semântica por Similaridade entre Heurísticos ---');

  const beforeDedupeCount = testMem.store.atoms.length;
  // Inserção de fato heurístico com texto praticamente idêntico em categoria igual (Etapa 3.4.3: dedupe só entre heurísticos)
  testMem.upsertAtom(
    'heu_cafe_base',
    'Gosta de café expresso sem açúcar sempre',
    7,
    'preferencias',
    'Café Expresso',
    undefined,
    { pinned: false, source: 'heuristic' }
  );

  testMem.upsertAtom(
    'heu_cafe_novo',
    'Gosta de café expresso sem açúcar sempre',
    7,
    'preferencias',
    'Café Expresso',
    undefined,
    { pinned: false, source: 'heuristic' }
  );

  const cafeHeuristics = testMem.store.atoms.filter(a => a.c === 'preferencias' && a.source === 'heuristic' && a.v.toLowerCase().includes('café expresso'));
  assert(
    cafeHeuristics.length === 1,
    `Deduplicação ativada: atualizou átomo existente de café sem criar duplicata (encontrado ${cafeHeuristics.length})`
  );

  console.log('\n--- TESTE 4: TTL e Expiração no WorkingMemory ---');

  // Instancia workingMemory com TTL minúsculo de 50ms para teste determinístico
  const shortTtlWm = new WorkingMemoryService(50);
  shortTtlWm.setLastContent('Conteúdo efêmero que deve expirar rapidamente', {
    title: 'Efêmero',
    kind: 'note',
  });

  assert(shortTtlWm.getLastContent() !== null, 'Conteúdo obtido com sucesso antes do TTL expirar');

  await new Promise(r => setTimeout(r, 70));

  assert(
    shortTtlWm.getLastContent() === null,
    'Conteúdo retorna null com sucesso após expiração do TTL'
  );

  // Teste de clearScratchpad limpando ambos
  workingMemory.setLastContent('Dado para limpar', { title: 'Teste' });
  jarvisStreamService.clearScratchpad();
  assert(workingMemory.getLastContent() === null, 'clearScratchpad limpa workingMemory completamente');

  console.log('\n================================================================');
  console.log(` TODOS OS ${passedTests}/${totalTests} TESTES DA ETAPA 3 PASSARAM COM SUCESSO!`);
  console.log('================================================================\n');
}

runStage3Tests().catch((err) => {
  console.error('\n❌ ERRO FATAL NOS TESTES DA ETAPA 3:', err);
  process.exit(1);
});
