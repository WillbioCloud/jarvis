/**
 * Testes Unitários: Persistência Centralizada de Memória e Ranking com Teto de Caracteres (Etapa 4.4 - D6)
 */
import { MemoryCompressorService } from '../../src/services/memoryCompressor';
import { JarvisStreamService } from '../../src/services/geminiStream';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: PERSISTÊNCIA E RANKING DE MEMÓRIA (D6) ===\n');

  // 1. Persistência Centralizada e Recuperação IPC (userData/jarvis_memory.json)
  console.log('--- 1. Carregamento e Persistência via IPC ---');
  let diskStorage: any = {
    atoms: [
      { k: 'pref_cafe', v: 'Prefere café expresso sem açúcar', w: 9, pinned: true, source: 'explicit', t: Date.now() },
      { k: 'proj_jarvis', v: 'Desenvolvendo assistente desktop Jarvis', w: 8, pinned: true, source: 'explicit', t: Date.now() },
    ],
    episodicDigest: ['Sessão anterior concluída com sucesso'],
  };

  let savedToDisk: any = null;

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      getConfig: async () => ({}),
      memoryLoad: async () => ({ success: true, data: diskStorage, needMigration: false }),
      memorySave: async (data: any) => {
        savedToDisk = data;
        diskStorage = data;
        return { success: true };
      },
    },
  };

  const memService = new MemoryCompressorService();
  await memService.loadFromDiskOrMigrate();

  assert(memService.getAllAtoms().length >= 2, 'Carregou átomos do armazenamento principal');
  assert(memService.getAllAtoms().some((a) => a.k === 'pref_cafe'), 'Átomo "pref_cafe" recuperado com sucesso');

  // Adicionar novo átomo e verificar chamada ao memorySave
  memService.upsertAtom('stack_primaria', 'Node.js e React TypeScript', 9, 'ferramentas', undefined, undefined, {
    pinned: true,
    source: 'explicit',
  });
  assert(savedToDisk !== null, 'Salvamento disparado no processo principal (memorySave)');
  assert(savedToDisk.atoms.some((a: any) => a.k === 'stack_primaria'), 'Novo átomo persistido no disco via IPC');

  // 2. Migração única a partir de localStorage
  console.log('\n--- 2. Migração única de localStorage -> disco ---');
  let localStorageData: any = {
    atoms: [
      { k: 'legado_autor', v: 'Ricardo William', w: 8, source: 'explicit' },
      { k: 'tarefa_revisao', v: 'Revisar código amanhã', w: 7, source: 'heuristic' },
    ],
    episodicDigest: [],
  };

  let localStorageCleared: boolean = false;
  const mockLocalStorage = {
    getItem: (key: string) => (key === 'jarvis_compressed_memory_v2' ? JSON.stringify(localStorageData) : null),
    setItem: () => {},
    removeItem: (key: string) => {
      if (key === 'jarvis_compressed_memory_v2') localStorageCleared = true;
    },
  };
  (globalThis as any).localStorage = mockLocalStorage;

  // Simula disco inicialmente vazio
  (globalThis as any).window.electronAPI.memoryLoad = async () => ({ success: true, data: null, needMigration: true });
  savedToDisk = null;

  const migService = new MemoryCompressorService();
  await migService.loadFromDiskOrMigrate();

  assert(savedToDisk !== null, 'Dados do localStorage migrados e gravados no disco via IPC');
  assert(savedToDisk.atoms.some((a: any) => a.k === 'legado_autor'), 'Átomo legado "legado_autor" migrado');
  assert(Boolean(localStorageCleared), 'Chave legada do localStorage removida após migração');

  // Concluída a migração, a leitura deve devolver o último snapshot salvo.
  (globalThis as any).window.electronAPI.memoryLoad = async () => ({success:true,data:structuredClone(diskStorage),needMigration:false});

  // 3. Ranking por termos em comum + Pinned
  console.log('\n--- 3. Ranking por termos em comum + Pinned ---');
  const rankService = new MemoryCompressorService();
  rankService.clearAll();

  // Inserir vários fatos distintos
  rankService.upsertAtom('fato_python', 'Gosta de programar scripts em Python para ciência de dados', 6, 'ferramentas', undefined, undefined, {
    pinned: false,
    source: 'heuristic',
  });
  rankService.upsertAtom('fato_cafe', 'Toma café preto torra média pela manhã', 6, 'preferencias', undefined, undefined, {
    pinned: false,
    source: 'heuristic',
  });
  rankService.upsertAtom('fato_corrida', 'Pratica corrida de 5km aos sábados', 5, 'preferencias', undefined, undefined, {
    pinned: false,
    source: 'heuristic',
  });
  rankService.upsertAtom('pref_fixada', 'Usuário é desenvolvedor sênior de software', 9, 'sistema', undefined, undefined, {
    pinned: true,
    source: 'explicit',
  });

  // Consulta relacionada a café
  const promptCafe = rankService.buildCompressedContextBlock('como preparar café expresso?');
  assert(promptCafe.includes('fato_cafe'), 'Fato de café injetado no prompt para consulta sobre café');
  assert(promptCafe.includes('pref_fixada'), 'Fato fixado sempre incluído no bloco permanente');

  // Consulta relacionada a python
  const promptPython = rankService.buildCompressedContextBlock('como criar um script python?');
  assert(promptPython.includes('fato_python'), 'Fato de python injetado no prompt para consulta sobre python');

  // 4. Teto de Caracteres e Log de Injeção
  console.log('\n--- 4. Teto de Caracteres (2500 chars) e Log de Injeção ---');
  // Adiciona 40 fatos longos
  for (let i = 1; i <= 40; i++) {
    rankService.upsertAtom(`fato_longo_${i}`, `Descrição detalhada do fato de teste de longo alcance número ${i} com múltiplas propriedades textuais e parâmetros operacionais.`, 7, 'projetos', undefined, undefined, {
      pinned: i <= 10,
      source: i <= 10 ? 'explicit' : 'heuristic',
    });
  }

  const promptCeiling = rankService.buildCompressedContextBlock('qualquer consulta de teste');
  assert(promptCeiling.length > 0, 'Bloco de memória gerado');
  assert(promptCeiling.length <= 2600, `Respeitou teto de caracteres (atual: ${promptCeiling.length} chars <= 2600 chars)`);
  assert(promptCeiling.includes('[MEMÓRIA PERMANENTE DO USUÁRIO]'), 'Contém seção permanente');

  // 5. Integração com executeOsTool('save_memory')
  console.log('\n--- 5. executeOsTool save_memory com log ---');
  const originalFacts=JSON.stringify(memService.store.atoms);
  for(let i=0;i<12;i++){
    const out=memService.ingestAmbientObservation('Toda manhã eu prefiro café com leite '+i,{verified:true,role:'owner',householdVoiceSummary:'Fala solta'});
    assert(!out.accepted && !out.consolidatedNow,'Fala passiva não é salva');
  }
  assert(memService.ambientBuffer.consolidateBatch()===0,'Nenhum lote passivo persistido');
  assert(JSON.stringify(memService.store.atoms)===originalFacts,'Fatos anteriores preservados');
  const jarvis = new JarvisStreamService();
  const outcome = await jarvis.executeOsTool('save_memory', {
    key: 'pref_editor',
    value: 'Utiliza Visual Studio Code com tema escuro',
  });
  assert(outcome.ok === true, 'save_memory executado com sucesso (ok: true)');
  assert(outcome.message.includes('gravado na memória'), 'Mensagem confirma salvamento na memória');

  // 6. Ausência de dual-write em saveLocal (E6)
  console.log('\n--- 6. Ausência de dual-write em saveLocal (E6) ---');
  let localStorageWriteAttempted = false;
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: (key: string) => {
      if (key === 'jarvis_compressed_memory_v2') {
        localStorageWriteAttempted = true;
      }
    },
    removeItem: () => {},
  };

  const noDualWriteService = new MemoryCompressorService();
  noDualWriteService.upsertAtom('teste_dual_write', 'Valor para checagem de dual-write', 8, 'sistema');
  assert(
    localStorageWriteAttempted === false,
    'saveLocal NÃO deve mais gravar em localStorage (dual-write removido)!'
  );
  console.log('  ✅ [PASS] saveLocal persiste exclusivamente no disco via IPC, sem dual-write');

  // 7. Subida do Limite de Caracteres de 160 para 400 (E6)
  console.log('\n--- 7. Limite de Caracteres do Fato (400 chars) (E6) ---');
  const longFact350 = 'A'.repeat(350);
  noDualWriteService.upsertAtom('fato_longo_350', longFact350, 9, 'sistema', undefined, undefined, {
    pinned: true,
    source: 'explicit',
  });
  const atom350 = noDualWriteService.getAllAtoms().find((a) => a.k === 'fato_longo_350');
  assert(atom350 !== undefined, 'Átomo deve ter sido inserido');
  assert(atom350?.v.length === 350, 'Fato de 350 chars NÃO deve ser truncado em 160 chars!');

  const longFact450 = 'B'.repeat(450);
  noDualWriteService.upsertAtom('fato_longo_450', longFact450, 9, 'sistema', undefined, undefined, {
    pinned: true,
    source: 'explicit',
  });
  const atom450 = noDualWriteService.getAllAtoms().find((a) => a.k === 'fato_longo_450');
  assert(atom450 !== undefined, 'Átomo deve ter sido inserido');
  assert(atom450?.v.length === 400, 'Fato que excede 400 chars é truncado exatamente em 400 chars (e não 160)!');
  console.log('  ✅ [PASS] Limite de caracteres do fato foi expandido para 400 caracteres com sucesso');

  // 8. Fato explícito "lembre que X" sobrevive a reinício (E6)
  console.log('\n--- 8. Fato explícito "lembre que X" sobrevive a reinício (E6) ---');
  let diskStoreState: any = null;
  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      getConfig: async () => ({}),
      memoryLoad: async () => ({ success: true, data: diskStoreState, needMigration: false }),
      memorySave: async (data: any) => {
        diskStoreState = JSON.parse(JSON.stringify(data));
        return { success: true };
      },
    },
  };

  // Turno 1: Usuário diz "lembre que eu almoço às 12:30 na cantina do laboratório"
  const userText = 'Lembre que eu almoço às 12:30 na cantina do laboratório.';
  const detectedIntent = await jarvis.detectLocalToolIntent(userText);
  assert(detectedIntent !== null, 'Deve detectar intenção de gravação de memória');
  assert(detectedIntent?.toolName === 'save_memory', 'toolName deve ser save_memory');

  const saveOutcome = await jarvis.executeOsTool('save_memory', detectedIntent!.args);
  assert(saveOutcome.ok === true, 'save_memory executado com sucesso');
  assert(diskStoreState !== null, 'Dados foram salvos no disco');

  // Turno 2: Reinício do aplicativo (nova instância de serviço carregando do disco)
  const restartedMemService = new MemoryCompressorService();
  await restartedMemService.loadFromDiskOrMigrate();

  const persistedAtom = restartedMemService
    .getAllAtoms()
    .find((a) => a.v.includes('almoço às 12:30 na cantina do laboratório'));
  assert(persistedAtom !== undefined, 'Fato explícito DEVE sobreviver ao reinício e ser carregado do disco!');
  assert(persistedAtom?.source === 'explicit', 'source deve ser explicit');
  assert(persistedAtom?.pinned === true, 'pinned deve ser true');
  console.log('  ✅ [PASS] Fato explícito "lembre que X" sobrevive a reinício e é recarregado do disco');

  // 6. Bloqueio de gravação antes do loadFromDiskOrMigrate resolver (F4)
  console.log('\n--- 6. Bloqueio de gravação antes do load resolver (F4) ---');
  let memorySaveCalls = 0;
  let lastSavedPayload: any = null;
  let resolveMemoryLoad: (val: any) => void = () => {};

  const loadPromise = new Promise((resolve) => {
    resolveMemoryLoad = resolve;
  });

  (globalThis as any).window = {
    dispatchEvent: () => {},
    electronAPI: {
      memoryLoad: () => loadPromise,
      memorySave: async (data: any) => {
        memorySaveCalls++;
        lastSavedPayload = data;
        return { success: true };
      },
    },
  };

  const pendingService = new MemoryCompressorService();
  assert(pendingService.isLoaded === false, 'isLoaded deve ser false enquanto o load estiver pendente');

  // Faz upsert antes do load resolver
  pendingService.upsertAtom('fato_temporario', 'Inserido antes do load', 8, 'ferramentas');

  // memorySave NÃO deve ter sido chamado ainda!
  assert(memorySaveCalls === 0, 'memorySave NÃO deve ser chamado antes do load resolver (gravação bloqueada)');
  assert(lastSavedPayload === null, 'Nenhum dado salvo em disco antes do load');

  // Agora resolve o load com dados pré-existentes do disco
  const diskData = {
    atoms: [
      { k: 'preexistente', v: 'Fato antigo salvo no disco', w: 9, pinned: true, source: 'explicit', t: Date.now() },
    ],
    episodicDigest: [],
  };
  resolveMemoryLoad({ success: true, data: diskData, needMigration: false });

  // Aguarda um tick para que a Promise e o finally do loadFromDiskOrMigrate concluam
  await new Promise((r) => setTimeout(r, 50));

  assert(pendingService.isLoaded === true, 'isLoaded deve ser true após load resolver');
  assert(memorySaveCalls === 1, 'memorySave deve ser disparado após o load resolver com o save pendente');
  assert(
    lastSavedPayload && lastSavedPayload.atoms.some((a: any) => a.k === 'preexistente'),
    'Disco preservou átomo preexistente (não foi sobrescrito por sementes)'
  );
  assert(
    lastSavedPayload && lastSavedPayload.atoms.some((a: any) => a.k === 'fato_temporario'),
    'Átomo inserido durante a pendência foi incluído com sucesso no salvamento'
  );
  console.log('  ✅ [PASS] upsertAtom antes do load resolver não sobrescreve o disco');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE PERSISTÊNCIA E RANKING (E6) PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
