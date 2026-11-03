import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadNotes,
  saveNotes,
  setNotesPathForTesting,
  Note,
} from '../../electron/notes';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: Quarentena de Arquivo Corrompido em Notes (Etapa 4.5 - E4) ===\n');

  const testTempDir = path.join(os.tmpdir(), `jarvis_notes_quarantine_test_${Date.now()}`);
  fs.mkdirSync(testTempDir, { recursive: true });
  const testNotesPath = path.join(testTempDir, 'jarvis_notes.json');
  setNotesPathForTesting(testNotesPath);

  try {
    // 1. Arquivo não existente -> devolve array vazio
    console.log('--- 1. Arquivo Inexistente ---');
    const initialNotes = loadNotes();
    assert(Array.isArray(initialNotes), 'Deve retornar array');
    assert.strictEqual(initialNotes.length, 0, 'Deve retornar array vazio');
    console.log('  ✅ [PASS] Arquivo inexistente retorna array vazio');

    // 2. Arquivo com JSON válido
    console.log('\n--- 2. Arquivo com JSON Válido ---');
    const validNotes: Note[] = [
      {
        id: 'note-1',
        title: 'Receita de Bolo',
        content: 'Farinha, ovos e leite',
        kind: 'recipe',
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    saveNotes(validNotes);
    const loadedValid = loadNotes();
    assert.strictEqual(loadedValid.length, 1);
    assert.strictEqual(loadedValid[0].title, 'Receita de Bolo');
    console.log('  ✅ [PASS] JSON válido carregado com sucesso');

    // 3. Arquivo com JSON corrompido / sintaxe inválida
    console.log('\n--- 3. JSON Corrompido: Quarentena e Inicialização Limpa ---');
    const corruptContent = '{"title": "Nota quebrada", "content": ... [SINTAXE CORROMPIDA INCOMPLETA';
    fs.writeFileSync(testNotesPath, corruptContent, 'utf-8');

    // Intercepta logs para verificar que o erro foi logado e a quarentena anunciada
    const capturedLogs: string[] = [];
    const origError = console.error;
    const origWarn = console.warn;
    console.error = (...args: any[]) => capturedLogs.push(args.join(' '));
    console.warn = (...args: any[]) => capturedLogs.push(args.join(' '));

    let loadedAfterCorrupt: Note[] = [];
    try {
      loadedAfterCorrupt = loadNotes();
    } finally {
      console.error = origError;
      console.warn = origWarn;
    }

    assert(Array.isArray(loadedAfterCorrupt), 'Deve retornar array após corrupção');
    assert.strictEqual(loadedAfterCorrupt.length, 0, 'Deve iniciar lista vazia');

    // O arquivo original não deve mais existir no caminho padrão
    assert.strictEqual(
      fs.existsSync(testNotesPath),
      false,
      'jarvis_notes.json original corrompido deve ter sido movido para fora do caminho principal'
    );

    // Deve existir o arquivo de quarentena jarvis_notes.corrupt-<timestamp>.json
    const files = fs.readdirSync(testTempDir);
    const corruptFile = files.find((f) => /^jarvis_notes\.corrupt-\d+\.json$/.test(f));
    assert(corruptFile !== undefined, 'Arquivo de quarentena jarvis_notes.corrupt-<timestamp>.json deve existir');

    const quarantinedContent = fs.readFileSync(path.join(testTempDir, corruptFile!), 'utf-8');
    assert.strictEqual(
      quarantinedContent,
      corruptContent,
      'Conteúdo corrompido foi preservado intacto no arquivo de quarentena'
    );

    // Verifica que erro foi logado
    assert(
      capturedLogs.some((l) => l.includes('[Notes] Erro ao carregar jarvis_notes.json (arquivo corrompido)')),
      'Log de erro de carregamento deve ser emitido'
    );
    assert(
      capturedLogs.some((l) => l.includes('[Notes] Arquivo corrompido movido para quarentena')),
      'Log de quarentena deve ser emitido'
    );
    console.log('  ✅ [PASS] Arquivo corrompido foi movido para quarentena e lista vazia foi iniciada');

    // 4. Salvar novas notas após quarentena funciona normalmente
    console.log('\n--- 4. Gravação pós-quarentena cria novo arquivo limpo ---');
    const freshNotes: Note[] = [
      {
        id: 'note-2',
        title: 'Nova Nota Limpa',
        content: 'Conteúdo íntegro',
        kind: 'note',
        createdAt: 2000,
        updatedAt: 2000,
      },
    ];
    saveNotes(freshNotes);
    assert.strictEqual(fs.existsSync(testNotesPath), true, 'Novo jarvis_notes.json criado com sucesso');
    const reloadedFresh = loadNotes();
    assert.strictEqual(reloadedFresh.length, 1);
    assert.strictEqual(reloadedFresh[0].title, 'Nova Nota Limpa');
    console.log('  ✅ [PASS] Gravação pós-quarentena funciona perfeitamente');

    console.log('\nTODOS OS TESTES DE QUARENTENA DE NOTAS (E4) PASSARAM COM SUCESSO!');
  } finally {
    setNotesPathForTesting(null);
    try {
      fs.rmSync(testTempDir, { recursive: true, force: true });
    } catch {}
  }
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE NOTAS QUARENTENA:', err);
  process.exit(1);
});
