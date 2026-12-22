import assert from 'node:assert/strict';

async function runTests() {
  console.log('=== TESTES ETAPA 4: MEMÓRIA PRIMEIRO SELETIVA, EDIÇÃO NA MESMA SESSÃO E ISOLAMENTO ===\n');

  const storageMap = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    },
  });

  // Captura console.log e console.info para auditar ausência de conteúdo sensível/conversacional nos logs
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origInfo = console.info;
  console.log = (...args: any[]) => {
    capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  console.info = (...args: any[]) => {
    capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };

  let searxCalls = 0;
  try {
    (globalThis as any).window = {
      electronAPI: {
        getConfig: async () => ({ hasNvidia: true }),
        voiceStatus: async () => ({ ownerEnrolled: false, profiles: [], engine: 'test' }),
        completeModel: async () => ({ text: 'null' }), // força classificação local determinística
        webSearchSearxng: async (q: string) => {
          searxCalls += 1;
          return {
            success: true,
            message: `[Cotação](https://exemplo.com) Dólar em R$ 5,80 para ${q}.`,
            data: { status: 'results', count: 1, results: 'Dólar em R$ 5,80.' },
          };
        },
        memoryLoad: async () => ({ success: true, data: { atoms: [], episodicDigest: [] } }),
        memorySave: async () => ({ success: true }),
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const { vaults, rank } = await import('../../src/services/vaults');
    const { memoryCompressor } = await import('../../src/services/memoryCompressor');
    const { JarvisStreamService } = await import('../../src/services/geminiStream');
    await memoryCompressor.ready;

    const svc = new JarvisStreamService();
    (svc as any).hasNvidia = true;
    (svc as any).speakTextFallback = async (_t: string, cb: any) => {
      cb?.onAudioStart?.();
      cb?.onAudioEnd?.();
      return true;
    };
    (svc as any).connectElevenLabsWs = async () => null;

    const promptsSentToModel: string[] = [];
    (svc as any).getStreamResponse = async function* (_ai: any, contents: any[], fallbackText: string) {
      const fullPrompt = fallbackText || JSON.stringify(contents);
      promptsSentToModel.push(fullPrompt);
      if (/DADO PESSOAL AUSENTE/.test(fullPrompt)) {
        yield { text: 'Ainda não tenho essa informação pessoal registrada, senhor. Qual seria?' };
        return;
      }
      if (/\[CONTEXTO DA MEMÓRIA\][\s\S]*jasmim/i.test(fullPrompt)) {
        yield { text: 'Atualmente o senhor prefere chá de jasmim quente.' };
        return;
      }
      if (/\[CONTEXTO DA MEMÓRIA\][\s\S]*bergamota/i.test(fullPrompt)) {
        yield { text: 'O senhor prefere chá de bergamota sem açúcar.' };
        return;
      }
      if (/fotoss[ií]ntese/i.test(fullPrompt)) {
        yield { text: 'A fotossíntese é o processo em que plantas convertem luz em energia química, senhor.' };
        return;
      }
      yield { text: 'O dólar está em R$ 5,80 hoje, senhor.' };
    };

    // 1. Popula 25 átomos irrelevantes + 1 preferência fictícia no perfil principal
    const owner = vaults.active;
    memoryCompressor.clearAll();
    for (let i = 1; i <= 25; i++) {
      memoryCompressor.upsertAtom(
        `fato_irrelevante_${i}`,
        `Registro neutro sobre engenharia mecânica número ${i}`,
        6,
        'conhecimentos',
        `Fato ${i}`,
        ['engenharia'],
        { pinned: false, source: 'explicit' }
      );
    }
    memoryCompressor.upsertAtom(
      'pref_cha_usuario',
      'Prefiro chá de bergamota sem açúcar',
      10,
      'preferencias',
      'Preferência de Chá',
      ['cha', 'bebida'],
      { pinned: true, source: 'explicit' }
    );
    svc.clearConsultationAuditLog();

    // 2. Pergunta no Orb -> consulta seletiva (<= 5 de 26 átomos)
    let reply1 = '';
    await svc.streamQuery('Qual chá eu prefiro?', { onComplete: (t) => { reply1 = t; } }, undefined, 'orb');
    const audit1 = svc.getConsultationAuditLog().at(-1)!;
    assert.ok(audit1);
    assert.deepEqual(audit1.stages, ['session_context', 'recent_decisions', 'profile_memory', 'profile_memory']);
    assert.equal(audit1.channel, 'orb');
    assert.ok(audit1.counts.memoryHits >= 1 && audit1.counts.memoryHits <= 5, `Esperado <= 5 hits, obteve ${audit1.counts.memoryHits}`);
    assert.equal(audit1.counts.totalAtoms, 26);
    assert.doesNotMatch(promptsSentToModel.at(-1)!, /engenharia mecânica número 12/, 'NÃO deve despejar átomos irrelevantes');
    assert.match(reply1, /bergamota sem açúcar/i);
    assert.equal(searxCalls, 0);

    // 3. Edita a preferência na mesma sessão (como VaultPanel.tsx faz) e pergunta novamente no Orb
    const teaAtom = memoryCompressor.store.atoms.find((a) => a.k === 'pref_cha_usuario')!;
    assert.ok(teaAtom);
    await new Promise((r) => setTimeout(r, 15));
    const editedAt = Date.now();
    Object.assign(teaAtom, {
      v: 'Prefiro chá de jasmim quente',
      content: 'Prefiro chá de jasmim quente',
      t: editedAt,
      updated_at: editedAt,
      source: 'explicit',
      confidence: 1,
      title: memoryCompressor.generateTitle('Prefiro chá de jasmim quente'),
      tags: memoryCompressor.extractTags('Prefiro chá de jasmim quente'),
    });
    memoryCompressor.commit();

    // Garante que rank prioriza a versão mais recente mesmo se houver outro átomo antigo empatado
    const ranked = rank(memoryCompressor.store.atoms, 'Qual chá eu prefiro agora?', 5);
    assert.equal(ranked[0].k, 'pref_cha_usuario');
    assert.match(ranked[0].v, /jasmim quente/i);

    let reply2 = '';
    await svc.streamQuery('Qual chá eu prefiro agora?', { onComplete: (t) => { reply2 = t; } }, undefined, 'orb');
    const prompt2 = promptsSentToModel.at(-1)!;
    assert.match(prompt2, /ATENÇÃO: MEMÓRIA EDITADA NESTA SESSÃO/);
    assert.match(prompt2, /jasmim quente/i);
    assert.match(reply2, /jasmim quente/i);
    assert.equal(searxCalls, 0);

    // 4. Isolamento entre perfis: Vault B e Guest não veem bergamota/jasmim e perguntam em vez de inventar ou buscar na web
    const vaultB = vaults.create('Perfil Secundário B');
    svc.activateVault(vaultB, 'Manual');
    let replyB = '';
    await svc.streamQuery('Qual chá eu prefiro?', { onComplete: (t) => { replyB = t; } }, undefined, 'orb');
    const auditB = svc.getConsultationAuditLog().at(-1)!;
    assert.equal(auditB.destination, 'ask_missing_personal');
    assert.equal(auditB.counts.memoryHits, 0);
    assert.doesNotMatch(promptsSentToModel.at(-1)!, /bergamota|jasmim/i);
    assert.match(replyB, /não tenho essa informação pessoal/i);
    assert.equal(searxCalls, 0);

    svc.activateVault(vaults.guest, 'Manual');
    let replyGuest = '';
    await svc.streamQuery('Qual chá eu prefiro?', { onComplete: (t) => { replyGuest = t; } }, undefined, 'orb');
    const auditGuest = svc.getConsultationAuditLog().at(-1)!;
    assert.equal(auditGuest.destination, 'ask_missing_personal');
    assert.doesNotMatch(promptsSentToModel.at(-1)!, /bergamota|jasmim/i);
    assert.match(replyGuest, /não tenho essa informação pessoal/i);
    assert.equal(searxCalls, 0);

    // Retorna para o owner para testar roteamento epistêmico
    svc.activateVault(owner, 'Manual');

    // 5a. Dado pessoal ausente -> pergunta, zero busca web
    let replyPet = '';
    await svc.streamQuery('Qual é o nome do meu cachorro?', { onComplete: (t) => { replyPet = t; } }, undefined, 'hud');
    const auditPet = svc.getConsultationAuditLog().at(-1)!;
    assert.equal(auditPet.destination, 'ask_missing_personal');
    assert.equal(auditPet.channel, 'hud');
    assert.match(replyPet, /não tenho essa informação pessoal/i);
    assert.equal(searxCalls, 0);

    // 5b. Pergunta geral estável -> conhecimento do modelo, zero busca web
    let replyScience = '';
    await svc.streamQuery('O que é fotossíntese?', { onComplete: (t) => { replyScience = t; } }, undefined, 'hud');
    const auditScience = svc.getConsultationAuditLog().at(-1)!;
    assert.equal(auditScience.destination, 'model_knowledge');
    assert.match(replyScience, /fotossíntese/i);
    assert.equal(searxCalls, 0);

    // 5c. Fato atual -> SearXNG
    await svc.streamQuery('Qual a cotação do dólar hoje?', { onComplete: () => {} }, undefined, 'hud');
    const auditLive = svc.getConsultationAuditLog().at(-1)!;
    assert.equal(auditLive.destination, 'searxng_search');
    assert.equal(searxCalls, 1);

    // 6. Auditoria de logs: [ConsultAudit] presente e ZERO conteúdo privado nos logs
    const auditLines = capturedLogs.filter((l) => l.includes('[ConsultAudit]'));
    assert.ok(auditLines.length >= 6, `Esperado >= 6 linhas de [ConsultAudit], obteve ${auditLines.length}`);
    for (const line of capturedLogs) {
      assert.doesNotMatch(line, /bergamota|jasmim|cachorro/i, `Conteúdo da conversa vazou para log: ${line}`);
    }

    origLog('  ✅ [PASS] Consulta seletiva (<=5/26), edição na mesma sessão vencendo turno anterior OK');
    origLog('  ✅ [PASS] Isolamento Vault B e Guest + zero vazamento OK');
    origLog('  ✅ [PASS] Roteamento epistêmico (pessoal ausente -> pergunta | estável -> modelo | atual -> SearXNG) OK');
    origLog(`  ✅ [PASS] Logs [ConsultAudit] (${auditLines.length} eventos) sem conteúdo de conversa OK`);
    origLog('\n🎉 TODOS OS TESTES DA ETAPA 4 PASSARAM COM 100% DE SUCESSO!');
  } finally {
    console.log = origLog;
    console.info = origInfo;
  }
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES ETAPA 4:', err);
  process.exit(1);
});
