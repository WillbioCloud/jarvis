/**
 * Suíte de Testes e Validação do Portão — Etapa 7
 * (Loop de Agente ReAct Multi-Passo, Encadeamento Pesquisa → Salvamento com Fontes,
 *  Dedução Contextual de STT e Polimento Visual do NotesEditor)
 */

import assert from 'assert';
import { workingMemory } from '../../src/services/workingMemory';
import { toolRegistry } from '../../src/services/toolRegistry';
import { jarvisStreamService } from '../../src/services/geminiStream';

console.log('======================================================================');
console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 7 (LOOP REACT & ENCADEMENTO)');
console.log('======================================================================\n');

// Mock simples para ambiente de teste Node.js
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {};
}

let savedNotesHistory: Array<{ title: string; content: string; kind?: string }> = [];
let openedBrowserUrls: string[] = [];

(globalThis as any).window = {
  dispatchEvent: () => {},
  electronAPI: {
    notesCreate: async (noteInput: any) => {
      const created = { id: `note-${Date.now()}`, ...noteInput };
      savedNotesHistory.push(created);
      return { success: true, note: created };
    },
    notesList: async () => savedNotesHistory,
    openNotesPanel: async () => ({ ok: true }),
    openBrowser: async (url: string) => {
      openedBrowserUrls.push(url);
      return { ok: true };
    },
    webSearchSearxng: async (query: string) => ({
      success: true,
      message: `Resultados da pesquisa para "${query}":\n1. [TudoGostoso - Bolo de Cenoura](https://www.tudogostoso.com.br/receita/bolo-cenoura) - Receita fofinha com chocolate.\n2. [Panelinha Rita Lobo](https://www.panelinha.com.br/bolo-cenoura) - Bolo de cenoura tradicional.`,
    }),
  },
};

async function runStage7Validation() {
  try {
    // -------------------------------------------------------------
    // PILAR 1: ROTEAMENTO DE INTENÇÃO COMPOSTA (ENCADEAMENTO)
    // -------------------------------------------------------------
    console.log('--- TESTE 1: Roteamento de Intenção Composta (Pesquisa + Salvamento) ---');
    
    const chainedPrompt1 = 'Ok, Jarvis, pesquisa pra mim uma receita de bolo de cenoura com cobertura de chocolate e guarde como nota nas notas rápidas.';
    const detected1 = await jarvisStreamService.detectLocalToolIntent(chainedPrompt1);
    
    assert.ok(detected1, 'Deveria detectar intenção composta local');
    assert.strictEqual(detected1?.toolName, 'search_and_save_note', 'Deve rotear para search_and_save_note');
    assert.ok(detected1?.args?.query.includes('bolo de cenoura'), 'Query deve conter o termo da busca');
    console.log('  ✓ Intenção composta 1 roteada para search_and_save_note com sucesso.');

    const chainedPrompt2 = 'Jarvis busque a história de Roma antiga e salve isso no bloco de notas.';
    const detected2 = await jarvisStreamService.detectLocalToolIntent(chainedPrompt2);
    assert.strictEqual(detected2?.toolName, 'search_and_save_note');
    assert.ok(/hist[oó]ria de roma antiga/i.test(detected2?.args?.query || ''));
    console.log('  ✓ Intenção composta 2 roteada para search_and_save_note com sucesso.');

    // -------------------------------------------------------------
    // PILAR 2: EXTRAÇÃO E CITAÇÃO AUTOMÁTICA DE FONTES NO WORKING MEMORY
    // -------------------------------------------------------------
    console.log('\n--- TESTE 2: Extração e Citação de Fontes no WorkingMemory ---');
    
    const rawSearchText = `Resultados da pesquisa para bolo de cenoura:
1. [TudoGostoso - Bolo de Cenoura](https://www.tudogostoso.com.br/receita/bolo-cenoura) - A melhor receita de bolo fofinho.
2. [Panelinha - Bolo com Chocolate](https://www.panelinha.com.br/bolo-chocolate) - Cobertura brilhante e ingredientes selecionados.
3. Mais detalhes em https://cybercook.com.br/bolo-de-cenoura-especial.`;

    const extractedSources = workingMemory.extractSourcesFromText(rawSearchText);
    assert.strictEqual(extractedSources.length, 3, 'Deve extrair exatamente 3 fontes');
    assert.strictEqual(extractedSources[0].title, 'TudoGostoso - Bolo de Cenoura');
    assert.strictEqual(extractedSources[0].url, 'https://www.tudogostoso.com.br/receita/bolo-cenoura');
    assert.strictEqual(extractedSources[1].title, 'Panelinha - Bolo com Chocolate');
    assert.strictEqual(extractedSources[2].url, 'https://cybercook.com.br/bolo-de-cenoura-especial');
    console.log('  ✓ Fontes extraídas corretamente (Markdown e URLs brutas).');

    // Salva na memória de trabalho e valida preservação
    workingMemory.setLastContent(rawSearchText, {
      title: 'Pesquisa Bolo de Cenoura',
      type: 'search_result',
      sources: extractedSources,
    });

    const storedLast = workingMemory.getLastContent();
    assert.ok(storedLast?.sources && storedLast.sources.length === 3, 'Fontes devem ser persistidas no WorkingMemoryItem');
    console.log('  ✓ Fontes persistidas com integridade na memória de trabalho.');

    // -------------------------------------------------------------
    // PILAR 3: EXECUÇÃO DE SAVE_NOTE COM INJEÇÃO DE FONTES CONSULTADAS
    // -------------------------------------------------------------
    console.log('\n--- TESTE 3: Execução de save_note com Injeção de Fontes ---');
    
    savedNotesHistory = [];
    const recipeBody = `## Ingredientes
- 3 cenouras médias
- 3 ovos
- 1 xícara de óleo
- 2 xícaras de farinha de trigo
- 2 xícaras de açúcar
- 1 colher de fermento

## Modo de Preparo
Bata os líquidos no liquidificador, misture aos secos e asse por 40 minutos a 180°C.`;

    const saveRes = await toolRegistry.execute('save_note', {
      title: 'Receita de Bolo de Cenoura',
      content: recipeBody,
      kind: 'recipe',
    }, {
      origin: 'user',
      generateNonStreaming: async () => 'Conteúdo sintetizado',
    });

    assert.ok(saveRes.ok, 'save_note deve retornar ok: true');
    assert.strictEqual(savedNotesHistory.length, 1, 'Deve ter salvo 1 nota');
    const savedNote = savedNotesHistory[0];
    assert.ok(savedNote.content.includes('### 🌐 Fontes Consultadas'), 'Nota salva deve conter a seção de fontes consultadas');
    assert.ok(savedNote.content.includes('https://www.tudogostoso.com.br/receita/bolo-cenoura'), 'Nota salva deve listar URL da fonte');
    assert.ok(savedNote.content.includes('TudoGostoso - Bolo de Cenoura'), 'Nota salva deve listar título da fonte');
    console.log('  ✓ save_note anexou a seção de fontes consultadas com sucesso.');

    // -------------------------------------------------------------
    // PILAR 4: DEDUÇÃO CONTEXTUAL DE STT RUÍDOSO
    // -------------------------------------------------------------
    console.log('\n--- TESTE 4: Dedução Contextual de STT com Ruído Fonético ---');
    
    // Simula que há uma receita/pesquisa ativa em workingMemory
    workingMemory.setLastContent(recipeBody, {
      title: 'Receita de Bolo de Cenoura Fofinho',
      kind: 'recipe',
      type: 'search_result',
    });

    const noisyPrompts = [
      'vai só vá',
      'dajaj, vai só vá',
      'pode salvar',
      'tá jarvis, pode salvar',
      'isso salva',
    ];

    for (const noisy of noisyPrompts) {
      const deduced = await jarvisStreamService.detectLocalToolIntent(noisy);
      assert.ok(deduced, `Deveria deduzir intenção para "${noisy}"`);
      assert.strictEqual(deduced?.toolName, 'save_note', `Deveria deduzir save_note para "${noisy}"`);
      console.log(`  ✓ Transcrição ruídosa "${noisy}" deduzida com sucesso como save_note.`);
    }

    // -------------------------------------------------------------
    // PILAR 5: FERRAMENTA COMPOSTA search_and_save_note
    // -------------------------------------------------------------
    console.log('\n--- TESTE 5: Execução Completa da Ferramenta Composta ---');
    
    savedNotesHistory = [];
    const compositeRes = await toolRegistry.execute('search_and_save_note', {
      query: 'receita de bolo de cenoura com chocolate',
      saveAs: 'receita',
    }, {
      origin: 'user',
      generateNonStreaming: async (prompt: string) => {
        return `## Ingredientes
- 3 cenouras
- 3 ovos
- Farinha e açúcar

## Modo de Preparo
Bata tudo e asse a 180°C.`;
      },
    });

    assert.ok(compositeRes.ok, 'search_and_save_note deve retornar ok: true');
    assert.strictEqual(savedNotesHistory.length, 1, 'Deve ter salvo a nota automaticamente');
    const compSavedNote = savedNotesHistory[0];
    assert.ok(compSavedNote.content.includes('## Ingredientes'), 'Nota composta deve ter ingredientes');
    assert.ok(compSavedNote.content.includes('### 🌐 Fontes Consultadas'), 'Nota composta deve ter fontes consultadas');
    console.log('  ✓ search_and_save_note executou busca, síntese e salvamento com fontes em 1 passo.');

    // -------------------------------------------------------------
    // PILAR 6: ROTEAMENTO SEMÂNTICO E QUANTIFICADORES EM list_directory (HOTFIX 7.1)
    // -------------------------------------------------------------
    console.log('\n--- TESTE 6: Roteamento Semântico e Quantificadores de Pastas ---');

    const folderPrompts = [
      'Liste cinco pastas da minha área de trabalho começando pela lixeira',
      'Quais são as pastas do meu desktop',
      'Mostre 5 pastas da área de trabalho',
      'Jarvis liste pastas do desktop',
    ];

    for (const p of folderPrompts) {
      const detected = await jarvisStreamService.detectLocalToolIntent(p);
      assert.ok(detected, `Deveria detectar intenção para "${p}"`);
      assert.ok(
        detected?.toolName === 'list_directory' || detected?.toolName === 'list_folder',
        `Esperado list_directory para "${p}", obteve ${detected?.toolName}`
      );
      assert.strictEqual(detected?.args?.dirPath, 'desktop', `dirPath deve ser 'desktop' para "${p}"`);
      console.log(`  ✓ Intenção detectada com sucesso para: "${p}" -> ${detected?.toolName} ('desktop')`);
    }

    // -------------------------------------------------------------
    // PILAR 7: GUARDIÃO UNIVERSAL DE PROMESSAS VERBAIS (HOTFIX 7.1)
    // -------------------------------------------------------------
    console.log('\n--- TESTE 7: Guardião Universal de Promessas Verbais sem Tag ---');

    // 1) Promessa verbal de listar pastas sem tag emitida pelo LLM
    const guardListing = jarvisStreamService.detectGuardedToolFromPromise(
      'liste cinco pastas da minha área de trabalho',
      'Vou listar e organizar agora mesmo as cinco pastas da sua área de trabalho para o senhor.'
    );
    assert.ok(guardListing, 'Guardião deveria detectar promessa verbal de listagem');
    assert.strictEqual(guardListing?.toolName, 'list_directory');
    assert.strictEqual(guardListing?.args?.dirPath, 'desktop');
    console.log('  ✓ Guardião interceptou promessa verbal de listagem e acionou list_directory.');

    // 2) Promessa verbal de auditar projetos sem tag emitida pelo LLM
    const guardProjects = jarvisStreamService.detectGuardedToolFromPromise(
      'como estão os meus projetos no workspace?',
      'Vou verificar e escanear os projetos do workspace para trazer o status atualizado, senhor.'
    );
    assert.ok(guardProjects, 'Guardião deveria detectar promessa verbal de escanear projetos');
    assert.strictEqual(guardProjects?.toolName, 'scan_workspace_projects');
    console.log('  ✓ Guardião interceptou promessa verbal de escaneamento de projetos.');

    // 3) Promessa verbal de busca web sem tag emitida pelo LLM
    const guardWeb = jarvisStreamService.detectGuardedToolFromPromise(
      'qual a cotação do dólar hoje?',
      'Vou pesquisar a cotação atual do dólar na internet para o senhor agora mesmo.'
    );
    assert.ok(guardWeb, 'Guardião deveria detectar promessa verbal de pesquisa web');
    assert.strictEqual(guardWeb?.toolName, 'search_web');
    console.log('  ✓ Guardião interceptou promessa verbal de pesquisa na web.');

    // -------------------------------------------------------------
    // PILAR 8: INJEÇÃO DE "LIXEIRA" NO DESKTOP NATIVO (HOTFIX 7.1)
    // -------------------------------------------------------------
    console.log('\n--- TESTE 8: Injeção de "Lixeira" no Desktop Nativo ---');
    
    // Importa dinamicamente a função do backend
    const { list_directory } = await import('../../electron/tools');
    const desktopListing = await list_directory('desktop');
    assert.ok(desktopListing.success, 'list_directory("desktop") deve executar com sucesso');
    assert.ok(desktopListing.data, 'Deve retornar dados de pastas');
    assert.ok(desktopListing.data.folders.includes('Lixeira'), 'Pastas do desktop devem conter "Lixeira" injetada');
    assert.strictEqual(desktopListing.data.folders[0], 'Lixeira', '"Lixeira" deve ser o primeiro item das pastas');
    console.log('  ✓ "Lixeira" injetada com sucesso no topo das pastas do Desktop:', desktopListing.data.folders.slice(0, 5));

    console.log('\n======================================================================');
    console.log('🎉 TODOS OS TESTES DO PORTÃO DA ETAPA 7 E HOTFIX 7.1 PASSARAM (100%)!');
    console.log('======================================================================\n');
  } catch (err) {
    console.error('\n❌ FALHA NA VALIDAÇÃO DO PORTÃO DA ETAPA 7:', err);
    process.exit(1);
  }
}

runStage7Validation();

