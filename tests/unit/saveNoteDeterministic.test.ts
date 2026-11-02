/**
 * Testes Unitários: Intenção Determinística de Salvar Notas e Confirmação no Disco (Etapa 4.4 - D5)
 */
import { JarvisStreamService } from '../../src/services/geminiStream';
import { workingMemory } from '../../src/services/workingMemory';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: SAVE_NOTE DETERMINÍSTICO E RE-LEITURA NO DISCO (D5) ===\n');

  const jarvis = new JarvisStreamService();

  // 1. Cobertura completa de frases para detectLocalToolIntent
  console.log('--- 1. Intenção determinística em detectLocalToolIntent ---');

  // a) "salve/anote/guarde/registre isso [nas notas]" -> useLastContent: 'true'
  const lastContentPhrases = [
    'salve isso',
    'salva isso',
    'salvar isso',
    'salve isso nas notas',
    'salva isso na nota',
    'anote isso no bloco',
    'anota isso no bloco de notas',
    'guarde isso',
    'guarda isso nas notas',
    'registre isso',
    'registra isso',
    'salve nas notas',
    'guarde nas notas',
  ];

  for (const phrase of lastContentPhrases) {
    const res = await jarvis.detectLocalToolIntent(phrase);
    assert(res !== null, `Frase "${phrase}" detectada`);
    assert(res?.toolName === 'save_note', `Frase "${phrase}" roteada para save_note`);
    assert(res?.args?.useLastContent === 'true', `Frase "${phrase}" tem flag useLastContent: 'true'`);
  }

  // b) "salve/anote/guarde receita de X" -> topic/kind: recipe
  const recipePhrases = [
    { query: 'salve uma receita de bolo', expectedTopic: 'receita de bolo' },
    { query: 'salve a receita de bolo de cenoura', expectedTopic: 'receita de bolo de cenoura' },
    { query: 'anote a receita de risoto', expectedTopic: 'receita de risoto' },
    { query: 'guarde receita de torta de maçã', expectedTopic: 'receita de torta de maçã' },
    { query: 'registre a receita de pão caseiro', expectedTopic: 'receita de pão caseiro' },
  ];

  for (const item of recipePhrases) {
    const res = await jarvis.detectLocalToolIntent(item.query);
    assert(res !== null, `Frase de receita "${item.query}" detectada`);
    assert(res?.toolName === 'save_note', `Roteada para save_note`);
    assert(res?.args?.kind === 'recipe', `Kind é recipe`);
    assert(res?.args?.topic?.includes(item.expectedTopic), `Topic "${res?.args?.topic}" contém "${item.expectedTopic}"`);
  }

  // c) "salve/guarde um texto [sobre X | de teste]" -> topic
  const textPhrases = [
    { query: 'salve um texto de teste', expectedTopic: 'Texto de teste' },
    { query: 'salve o texto de teste', expectedTopic: 'Texto de teste' },
    { query: 'guarde um texto sobre inteligência artificial', expectedTopic: 'inteligência artificial' },
    { query: 'registre um artigo sobre automação', expectedTopic: 'automação' },
  ];

  for (const item of textPhrases) {
    const res = await jarvis.detectLocalToolIntent(item.query);
    assert(res !== null, `Frase de texto "${item.query}" detectada`);
    assert(res?.toolName === 'save_note', `Roteada para save_note`);
    assert(res?.args?.topic?.toLowerCase().includes(item.expectedTopic.toLowerCase()), `Topic "${res?.args?.topic}" contém "${item.expectedTopic}"`);
  }

  // d) Conteúdo explícito: "anote nas notas: comprar leite", etc.
  const explicitPhrases = [
    { query: 'anote nas notas: comprar leite', expectedContent: 'comprar leite' },
    { query: 'salve na nota: comprar café', expectedContent: 'comprar café' },
    { query: 'guarde nas notas que preciso viajar amanhã', expectedContent: 'preciso viajar amanhã' },
    { query: 'registre uma nota: reunião às 15 horas', expectedContent: 'reunião às 15 horas' },
    { query: 'anota: comprar ovos', expectedContent: 'comprar ovos' },
  ];

  for (const item of explicitPhrases) {
    const res = await jarvis.detectLocalToolIntent(item.query);
    assert(res !== null, `Frase explícita "${item.query}" detectada`);
    assert(res?.toolName === 'save_note', `Roteada para save_note`);
    assert(res?.args?.content === item.expectedContent, `Conteúdo explícito "${res?.args?.content}" === "${item.expectedContent}"`);
  }

  // 2. Verificação de integridade e re-leitura no disco em executeOsTool
  console.log('\n--- 2. Re-leitura de verificação em jarvis_notes.json após gravar ---');

  let diskNotes: any[] = [];
  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      notesCreate: async (noteInput: any) => {
        const created = { id: 'note-123', ...noteInput };
        diskNotes.push(created);
        return { success: true, note: created };
      },
      notesList: async () => diskNotes,
    },
  };

  // Cenário de Sucesso: gravou e confirmou existência na lista
  const successOutcome = await jarvis.executeOsTool('save_note', {
    title: 'Nota Teste 1',
    content: 'Conteúdo validado com sucesso',
  });
  assert(successOutcome.ok === true, 'Gravação confirmada com ok: true');
  assert(successOutcome.message.includes('salva no bloco de notas'), 'Mensagem confirma salvamento com "salva"');

  // Cenário de Falha de Integridade: notesCreate reportou true mas o arquivo em disco não contém a nota (simulando falha de I/O)
  diskNotes = []; // esvazia o mock do disco
  (globalThis as any).window.electronAPI.notesCreate = async () => ({ success: true, note: { id: 'phantom-note' } });
  (globalThis as any).window.electronAPI.notesList = async () => []; // lista vazia (arquivo não salvou)

  const integrityFailure = await jarvis.executeOsTool('save_note', {
    title: 'Nota Fantasma',
    content: 'Não deve confirmar se não estiver no disco',
  });
  assert(integrityFailure.ok === false, 'Sem confirmação na re-leitura, outcome.ok === false');
  assert(integrityFailure.errorCode === 'PERSISTENCE_VERIFICATION_FAILED', 'Retorna errorCode PERSISTENCE_VERIFICATION_FAILED');
  assert(!integrityFailure.message.includes('salva no bloco de notas'), 'NÃO afirma que salvou');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE SAVE_NOTE DETERMINÍSTICO (D5) PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
