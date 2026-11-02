/**
 * test_stage2_hotfix.ts
 * Suite de Verificação do Portão da Etapa 2 — Hotfix de Salvamento (H1, H2, H3, H4, H9)
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';

// Mock do ambiente Electron e window para execução headless em Node
const stage2NotesStore: any[] = [];
(global as any).window = {
  electronAPI: {
    notesCreate: async (note: any) => {
      if (note.title === 'SIMULATE_FAIL') {
        return { success: false, error: 'Erro simulado: permissão negada no disco.' };
      }
      const created = { id: 'note-123', title: note.title, content: note.content, kind: note.kind };
      stage2NotesStore.push(created);
      return { success: true, id: 'note-123', note: created };
    },
    notesList: async () => [...stage2NotesStore],
    getConfig: async () => ({}),
  },
  dispatchEvent: () => {},
  AudioContext: class {
    state = 'running';
    createAnalyser() { return { fftSize: 128, smoothingTimeConstant: 0.8, connect: () => {} }; }
    createBuffer() { return { copyToChannel: () => {} }; }
    createBufferSource() { return { connect: () => {}, start: () => {} }; }
  },
};

async function runStage2Tests() {
  console.log('================================================================');
  console.log('INICIANDO BATERIA DE TESTES DA ETAPA 2 (HOTFIX DE SALVAMENTO)');
  console.log('================================================================\n');

  const { extractActionTags, stripActionTags, JarvisStreamService } = await import('../../src/services/geminiStream');
  const service = new JarvisStreamService();

  // -------------------------------------------------------------
  // Teste 1: H1 - Prompt sem cortes arbitrários (ferramentas 100% presentes)
  // -------------------------------------------------------------
  console.log('TESTE 1: H1 - Orçamento e Preservação da Lista de Ferramentas...');
  
  // A. Consulta normal
  const promptNormal = (service as any).buildSystemPrompt('Como está o tempo?');
  assert(promptNormal.includes('FERRAMENTAS E PROTOCOLO DE AÇÃO'), 'Prompt deve conter cabeçalho de ferramentas');
  assert(promptNormal.includes('save_note'), 'Prompt deve conter save_note');
  assert(promptNormal.includes('search_web'), 'Prompt deve conter search_web');
  assert(promptNormal.includes('spotify_play'), 'Prompt deve conter spotify_play');

  // B. Consulta com toolContext grande (ex: 4500 caracteres de busca web)
  (service as any).toolContext = 'A'.repeat(4500);
  const promptComBusca = (service as any).buildSystemPrompt('Quem foi Alan Turing?');
  assert(promptComBusca.includes('save_note'), 'save_note deve estar presente mesmo com toolContext de 4500 chars');
  assert(promptComBusca.includes('FERRAMENTAS E PROTOCOLO DE AÇÃO'), 'Lista de ferramentas nunca pode ser truncada pela cauda');
  assert(promptComBusca.includes('[truncado por orçamento]'), 'Contexto dinâmico foi truncado pelo seu orçamento individual');
  (service as any).toolContext = '';

  console.log('  -> PASSOU: Ferramentas e identidade 100% presentes sem cortes arbitrarios.\n');

  // -------------------------------------------------------------
  // Teste 2: H3 - Parser Robusto de Tags (Legado e V2 com Markdown e links)
  // -------------------------------------------------------------
  console.log('TESTE 2: H3 - Parser Robusto de Tags (Legado e v2)...');

  // A. Nota com colchetes de checklist [ ], links markdown e virgulas dentro de aspas
  const rawTextWithRecipe = `Encontrei a receita para o senhor. [[ACTION:save_note, title:"Bolo de Cenoura, Cobertura & Calda", content:"Ingredientes:\n- [ ] 3 cenouras grandes\n- [ ] 4 ovos\n- [ ] 2 xícaras de açúcar\n\nModo de Preparo:\nBata tudo no liquidificador. Veja mais em [Receitas Web](https://receitas.com/bolo).", kind:"recipe"]] Já deixei anotado nas Notas Rápidas.`;

  const parseResult1 = extractActionTags(rawTextWithRecipe);
  assert.strictEqual(parseResult1.actions.length, 1, 'Deve extrair exatamente 1 ação');
  assert.strictEqual(parseResult1.actions[0].toolName, 'save_note');
  assert.strictEqual(parseResult1.actions[0].args.title, 'Bolo de Cenoura, Cobertura & Calda');
  assert(parseResult1.actions[0].args.content.includes('- [ ] 3 cenouras grandes'), 'Deve preservar checklist [ ]');
  assert(parseResult1.actions[0].args.content.includes('[Receitas Web](https://receitas.com/bolo)'), 'Deve preservar link Markdown');
  assert(!parseResult1.cleanText.includes('[[ACTION:'), 'cleanText não deve conter tag');
  assert(!parseResult1.cleanText.includes(']]'), 'cleanText não deve conter resquícios de colchetes fechando');

  // B. Protocolo v2 <tool name="save_note">{JSON}</tool>
  const rawTextV2 = `Receita salva. <tool name="save_note">{"title":"Torta de Limão","content":"- [ ] 1 lata de leite condensado\n- [ ] Suco de limão","kind":"recipe"}</tool> Está pronta.`;
  const parseResult2 = extractActionTags(rawTextV2);
  assert.strictEqual(parseResult2.actions.length, 1);
  assert.strictEqual(parseResult2.actions[0].toolName, 'save_note');
  assert.strictEqual(parseResult2.actions[0].args.title, 'Torta de Limão');
  assert(parseResult2.actions[0].args.content.includes('- [ ] 1 lata de leite condensado'));
  assert.strictEqual(parseResult2.cleanText.trim(), 'Receita salva.  Está pronta.');

  // C. Tags adjacentes sem espaco
  const rawAdjacent = `Configurando. [[ACTION:set_mode, mode:"orb"]][[ACTION:show_notes]]`;
  const parseResult3 = extractActionTags(rawAdjacent);
  assert.strictEqual(parseResult3.actions.length, 2);
  assert.strictEqual(parseResult3.actions[0].toolName, 'set_mode');
  assert.strictEqual(parseResult3.actions[1].toolName, 'show_notes');

  // D. stripActionTags
  const stripped = stripActionTags(rawTextWithRecipe);
  assert(!stripped.includes('save_note'));
  assert(stripped.includes('Encontrei a receita para o senhor.'));

  console.log('  -> PASSOU: Parser dual aceita Markdown complexo, checklists [ ], links e JSON v2.\n');

  // -------------------------------------------------------------
  // Teste 3: H4 - Retorno real de executeOsTool e Tratamento de Falha
  // -------------------------------------------------------------
  console.log('TESTE 3: H4 - Retorno Real de executeOsTool e Detecção de Falha...');

  // A. Sucesso real de save_note
  const successRes = await service.executeOsTool('save_note', {
    title: 'Bolo de Cenoura',
    content: 'Receita completa com mais de vinte caracteres para passar na validação.',
    kind: 'recipe',
  });
  const successMsg = typeof successRes === 'object' ? (successRes as any).message : String(successRes);
  assert(successMsg.includes('salva no bloco de notas'), 'Deve indicar sucesso real na criação da nota');
  assert(!(service as any).isToolFailure(successRes), 'Sucesso não deve ser marcado como falha');

  // B. Falha simulada em notesCreate
  const failRes = await service.executeOsTool('save_note', {
    title: 'SIMULATE_FAIL',
    content: 'Conteúdo da nota longa que falhará no mock do electronAPI com permissão negada.',
    kind: 'recipe',
  });
  const failMsg = typeof failRes === 'object' ? (failRes as any).message : String(failRes);
  assert(failMsg.startsWith('Falha ao salvar nota:'), 'Deve capturar erro retornado pela API');
  assert((service as any).isToolFailure(failRes), 'isToolFailure deve detectar o erro com precisão');

  console.log('  -> PASSOU: executeOsTool captura erro real de notesCreate e classifica falhas.\n');

  // -------------------------------------------------------------
  // Teste 4: H9 & D11 - Verificação de Não Falso Sucesso na UI
  // -------------------------------------------------------------
  console.log('TESTE 4: H9/D11 - Verificação de Falso Sucesso no App.tsx...');
  const appTsxContent = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf-8');
  assert(
    !appTsxContent.includes("'Comando processado com sucesso.'"),
    "App.tsx não deve conter fallback enganoso 'Comando processado com sucesso.'"
  );
  console.log("  -> PASSOU: Fallback 'Comando processado com sucesso.' removido do App.tsx.\n");

  // -------------------------------------------------------------
  // Teste 5: H2 - Parametrização de max_tokens
  // -------------------------------------------------------------
  console.log('TESTE 5: H2 - Parametrização de max_tokens nos Provedores...');
  const mainTsContent = fs.readFileSync(path.join(process.cwd(), 'electron', 'main.ts'), 'utf-8');
  assert(
    mainTsContent.includes('typeof maxTokens === \'number\' ? maxTokens : 600'),
    'main.ts deve usar payload.maxTokens parametrizado para Cloudflare e Apinex'
  );
  console.log('  -> PASSOU: max_tokens parametrizado para suportar respostas longas (>600 e 2048 tokens).\n');

  console.log('================================================================');
  console.log('🎉 TODOS OS TESTES DA ETAPA 2 (HOTFIX DE SALVAMENTO) PASSARAM!');
  console.log('================================================================');
}

runStage2Tests().catch((err) => {
  console.error('\n❌ FALHA NOS TESTES DA ETAPA 2:', err);
  process.exit(1);
});
