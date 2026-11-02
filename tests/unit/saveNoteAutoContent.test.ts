/**
 * Testes Unitários: Geração Automática de Conteúdo em save_note vazio e Log de Ferramentas (Etapa 4.3 - A5)
 */
import { JarvisStreamService } from '../../src/services/geminiStream';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: SAVE_NOTE COM GERAÇÃO AUTOMÁTICA E LOG (A5) ===\n');

  const jarvis = new JarvisStreamService();

  let savedNotes: Array<{ title: string; content: string; kind?: string }> = [];

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      notesCreate: async (note: any) => {
        savedNotes.push(note);
        return { success: true };
      },
    },
  };

  // Mock de generateNonStreaming para simular resposta do LLM sem chamar API externa no teste unitário
  (jarvis as any).generateNonStreaming = async (prompt: string) => {
    if (prompt.includes('Texto de teste')) {
      return '# Texto de teste\nConteúdo gerado com sucesso pelo modelo LLM.';
    }
    if (prompt.includes('Receita de bolo')) {
      return '# Receita de Bolo de Cenoura\n\n## Ingredientes\n- 3 cenouras\n- 4 ovos\n- 2 xícaras de açúcar\n\n## Modo de Preparo\nBata tudo no liquidificador e asse a 180°C.';
    }
    return '';
  };

  // 1. Caso "salve um texto de teste"
  console.log('--- 1. Reprodução com log: "salve um texto de teste" ---');
  (jarvis as any).currentQuery = 'salve um texto de teste';
  savedNotes = [];

  const outcome1 = await jarvis.executeOsTool('save_note', { title: 'Texto de teste' });
  assert(outcome1.ok === true, 'Caso 1: outcome1.ok === true');
  assert(savedNotes.length === 1, 'Caso 1: Nota foi salva via notesCreate');
  assert(savedNotes[0].title === 'Texto de teste', 'Caso 1: Título correto');
  assert(savedNotes[0].content.includes('Conteúdo gerado com sucesso'), 'Caso 1: Conteúdo gerado e preenchido na nota');
  assert(outcome1.message.includes('salva no bloco de notas'), 'Caso 1: Mensagem confirma salvamento');

  // 2. Caso "salve uma receita de bolo"
  console.log('\n--- 2. Reprodução com log: "salve uma receita de bolo" ---');
  (jarvis as any).currentQuery = 'salve uma receita de bolo';
  savedNotes = [];

  const outcome2 = await jarvis.executeOsTool('save_note', { title: 'Receita de bolo', kind: 'recipe' });
  assert(outcome2.ok === true, 'Caso 2: outcome2.ok === true');
  assert(savedNotes.length === 1, 'Caso 2: Nota de receita salva via notesCreate');
  assert(savedNotes[0].title === 'Receita de bolo', 'Caso 2: Título correto');
  assert(savedNotes[0].kind === 'recipe', 'Caso 2: kind === recipe');
  assert(savedNotes[0].content.includes('Modo de Preparo'), 'Caso 2: Conteúdo da receita gerado e preenchido');
  assert(outcome2.message.includes('salva no bloco de notas'), 'Caso 2: Mensagem confirma salvamento');

  // 3. Caso de falha: consulta genérica sem tema e sem conteúdo -> EMPTY_CONTENT
  console.log('\n--- 3. save_note sem tema nem conteúdo -> EMPTY_CONTENT ---');
  (jarvis as any).currentQuery = 'como está o trânsito?';

  const outcome3 = await jarvis.executeOsTool('save_note', {});
  assert(outcome3.ok === false, 'Caso 3: outcome3.ok === false');
  assert(outcome3.errorCode === 'EMPTY_CONTENT', 'Caso 3: errorCode === EMPTY_CONTENT');
  assert(outcome3.message.includes('não salvei'), 'Caso 3: Mensagem informa que não salvou');

  // 4. Caso de falha no backend: notesCreate falha
  console.log('\n--- 4. Falha na gravação do backend (notesCreate erro) ---');
  (jarvis as any).currentQuery = 'salve um texto de teste';
  (globalThis as any).window.electronAPI.notesCreate = async () => ({ success: false, error: 'Disco cheio' });

  const outcome4 = await jarvis.executeOsTool('save_note', { title: 'Texto de teste' });
  assert(outcome4.ok === false, 'Caso 4: outcome4.ok === false');
  assert(outcome4.errorCode === 'SAVE_FAILED', 'Caso 4: errorCode === SAVE_FAILED');
  assert(outcome4.message.includes('Falha ao salvar nota'), 'Caso 4: Mensagem reporta erro');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE SAVE_NOTE COM AUTO-GERAÇÃO PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
