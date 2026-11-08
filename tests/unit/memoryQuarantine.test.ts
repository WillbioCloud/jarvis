import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadMemoryFromDisk,
  saveMemoryToDisk,
  setMemoryPathForTesting,
} from '../../electron/memory';
import { MemoryCompressorService } from '../../src/services/memoryCompressor';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: Quarentena de Memória Corrompida e Escrita Atômica (Etapa 4.6 - G1) ===\n');

  const testTempDir = path.join(os.tmpdir(), `jarvis_memory_quarantine_test_${Date.now()}`);
  fs.mkdirSync(testTempDir, { recursive: true });
  const testMemoryPath = path.join(testTempDir, 'jarvis_memory.json');
  setMemoryPathForTesting(testMemoryPath);

  try {
    // 1. Arquivo Inexistente -> needMigration: true
    console.log('--- 1. Arquivo Inexistente ---');
    const initialRes = loadMemoryFromDisk();
    assert.strictEqual(initialRes.success, true);
    assert.strictEqual(initialRes.data, null);
    assert.strictEqual(initialRes.needMigration, true);
    console.log('  ✅ [PASS] Arquivo inexistente retorna needMigration: true e data: null');

    // 2. Escrita Atômica Saudável e Leitura Íntegra
    console.log('\n--- 2. Escrita Atômica Saudável e Leitura Íntegra ---');
    const validData = {
      atoms: [
        { k: 'pref_linguagem', v: 'Prefere TypeScript', w: 9, pinned: true, source: 'explicit', t: Date.now() },
        { k: 'stack_desktop', v: 'Electron e React', w: 8, pinned: true, source: 'explicit', t: Date.now() },
      ],
      episodicDigest: ['Sessão de trabalho inicializada'],
    };

    const saveRes = saveMemoryToDisk(validData);
    assert.strictEqual(saveRes.success, true, 'saveMemoryToDisk deve reportar sucesso');
    assert(fs.existsSync(testMemoryPath), 'jarvis_memory.json deve existir após save');

    // Verifica que nenhum arquivo .tmp ficou esquecido no diretório
    const dirFiles = fs.readdirSync(testTempDir);
    const tmpFiles = dirFiles.filter((f) => f.endsWith('.tmp'));
    assert.strictEqual(tmpFiles.length, 0, 'Nenhum arquivo .tmp residual após escrita atômica');

    const loadedRes = loadMemoryFromDisk();
    assert.strictEqual(loadedRes.success, true);
    assert.strictEqual(loadedRes.needMigration, false);
    assert(Array.isArray(loadedRes.data.atoms), 'Atoms deve ser array');
    assert.strictEqual(loadedRes.data.atoms.length, 2);
    assert.strictEqual(loadedRes.data.atoms[0].k, 'pref_linguagem');
    console.log('  ✅ [PASS] Dados salvos e recuperados atomicamente com sucesso');

    // 3. Arquivo com JSON Corrompido: Quarentena e Nenhum Overwrite
    console.log('\n--- 3. JSON Corrompido: Quarentena e Nenhum Overwrite (G1) ---');
    const corruptContent = '{"atoms": [{"k": "quebrado", "v": ... [ERRO_DE_SINTAXE_TRUNCADO_ABRUPTAMENTE';
    fs.writeFileSync(testMemoryPath, corruptContent, 'utf-8');

    // Intercepta logs para verificar anúncio de erro e quarentena
    const capturedLogs: string[] = [];
    const origError = console.error;
    const origWarn = console.warn;
    console.error = (...args: any[]) => capturedLogs.push(args.join(' '));
    console.warn = (...args: any[]) => capturedLogs.push(args.join(' '));

    let corruptLoadRes: any = null;
    try {
      corruptLoadRes = loadMemoryFromDisk();
    } finally {
      console.error = origError;
      console.warn = origWarn;
    }

    assert.strictEqual(corruptLoadRes.success, true);
    assert.strictEqual(corruptLoadRes.data, null);
    assert.strictEqual(corruptLoadRes.corrupted, true, 'Deve marcar como corrupted: true');
    assert.strictEqual(corruptLoadRes.needMigration, false, 'Não deve solicitar migração de localStorage');

    // O arquivo original corrompido deve ter sido movido (não existe mais em jarvis_memory.json)
    assert(!fs.existsSync(testMemoryPath), 'jarvis_memory.json original deve ter sido removido/renomeado');

    // Deve existir arquivo de quarentena jarvis_memory.corrupt-<timestamp>.json
    const filesAfterQuarantine = fs.readdirSync(testTempDir);
    const quarantineFiles = filesAfterQuarantine.filter((f) => f.startsWith('jarvis_memory.corrupt-'));
    assert.strictEqual(quarantineFiles.length, 1, 'Deve existir exatamente 1 arquivo em quarentena');

    const quarantineFilePath = path.join(testTempDir, quarantineFiles[0]);
    const quarantineContent = fs.readFileSync(quarantineFilePath, 'utf-8');
    assert.strictEqual(quarantineContent, corruptContent, 'Arquivo em quarentena preserva conteúdo corrompido para auditoria');

    assert(
      capturedLogs.some((l) => l.includes('Arquivo de memória corrompido! Movido para quarentena')),
      'Deve logar erro e informar o caminho de quarentena'
    );
    console.log('  ✅ [PASS] Arquivo corrompido movido para quarentena sem exceção não tratada');

    // Integração com MemoryCompressorService: inicialização com sementes padrão sem sobrescrever quarentena
    (globalThis as any).window = {
      dispatchEvent: () => {},
      electronAPI: {
        memoryLoad: async () => corruptLoadRes,
        memorySave: async (data: any) => saveMemoryToDisk(data),
      },
    };

    const compressor = new MemoryCompressorService();
    await compressor.loadFromDiskOrMigrate();

    const atomsAfterCleanInit = compressor.getAllAtoms();
    assert(atomsAfterCleanInit.length >= 2, 'Iniciou com as sementes padrão limpas');
    assert(
      atomsAfterCleanInit.some((a) => a.k === 'tom_de_voz'),
      'Semente padrão "tom_de_voz" presente'
    );

    // Salva novo estado e verifica que o arquivo em quarentena permanece intacto (nenhum overwrite)
    compressor.upsertAtom('novo_fato', 'Gravado após quarentena', 9, 'ferramentas');
    assert(fs.existsSync(testMemoryPath), 'Novo jarvis_memory.json recriado');
    assert(fs.existsSync(quarantineFilePath), 'Arquivo em quarentena permanece intacto (nenhum overwrite)');
    console.log('  ✅ [PASS] Serviço reinicializado com sementes e quarentena protegida contra overwrite');

    // 4. Save Interrompido Não Deixa Arquivo Truncado (Atomicidade e Resiliência)
    console.log('\n--- 4. Save Interrompido Não Deixa Arquivo Truncado (G1) ---');
    // Salva um estado conhecido e íntegro
    const stateBeforeCrash = {
      atoms: [
        { k: 'dado_critico', v: 'Valor super importante que jamais pode ser perdido', w: 10, pinned: true, source: 'explicit', t: Date.now() }
      ],
      episodicDigest: ['Registro permanente íntegro'],
    };
    saveMemoryToDisk(stateBeforeCrash);
    assert(fs.existsSync(testMemoryPath));

    // Agora simula uma falha no meio da gravação de um novo salvamento
    const corruptedPayload = {
      atoms: [
        { k: 'novo_tentado', v: 'Novo valor que falhou na escrita', w: 5, pinned: false, source: 'heuristic', t: Date.now() }
      ],
      episodicDigest: [],
    };

    const failedSaveRes = saveMemoryToDisk(corruptedPayload, undefined, true); // injectSaveFailure = true
    assert.strictEqual(failedSaveRes.success, false, 'Deve retornar success: false');

    // Verifica que o arquivo jarvis_memory.json NÃO foi truncado nem sobrescrito
    const readAfterCrash = loadMemoryFromDisk();
    assert.strictEqual(readAfterCrash.success, true);
    assert.strictEqual(readAfterCrash.data.atoms.length, 1);
    assert.strictEqual(readAfterCrash.data.atoms[0].k, 'dado_critico');
    assert.strictEqual(readAfterCrash.data.atoms[0].v, 'Valor super importante que jamais pode ser perdido');

    // Verifica que nenhum arquivo temporário (.tmp) ficou órfão no diretório
    const remainingFiles = fs.readdirSync(testTempDir);
    const lingeringTmp = remainingFiles.filter((f) => f.endsWith('.tmp'));
    assert.strictEqual(lingeringTmp.length, 0, 'Arquivo temporário da tentativa abortada foi removido/limpo');
    console.log('  ✅ [PASS] Save interrompido manteve jarvis_memory.json 100% íntegro e sem truncamento');

  } finally {
    setMemoryPathForTesting(null);
    try {
      fs.rmSync(testTempDir, { recursive: true, force: true });
    } catch {}
  }

  console.log('\nTODOS OS TESTES DE QUARENTENA E ESCRITA ATÔMICA DE MEMÓRIA (G1) PASSARAM COM SUCESSO!\n');
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE G1:', err);
  process.exit(1);
});
