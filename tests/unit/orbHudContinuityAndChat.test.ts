import assert from 'node:assert/strict';

async function runTests() {
  console.log('=== TESTES DE CONTINUIDADE NO ORB, INTEGRAÇÃO COM CHAT DO HUD E GRAFO ===\n');

  const db = new Map<string, string>();
  let failLocalStorageWrite = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => db.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (failLocalStorageWrite) {
          throw new Error('QuotaExceededError simulated');
        }
        db.set(k, String(v));
      },
      removeItem: (k: string) => db.delete(k),
      clear: () => db.clear(),
    },
  });

  const hudUpdateEvents: any[] = [];
  (globalThis as any).CustomEvent = class {
    public type: string;
    public detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).window = {
    electronAPI: {
      getConfig: async () => ({ hasNvidia: true }),
      completeModel: async () => ({ text: 'null' }),
      memoryLoad: async () => ({ success: true, data: { atoms: [], episodicDigest: [] } }),
      memorySave: async () => ({ success: true }),
    },
    dispatchEvent: (evt: any) => {
      if (evt?.type === 'jarvis:chat-history-updated') {
        hudUpdateEvents.push(evt.detail);
      }
      return true;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const { JarvisStreamService } = await import('../../src/services/geminiStream');
  const { vaults } = await import('../../src/services/vaults');
  const { chatHistoryService } = await import('../../src/services/chatHistoryService');
  const { memoryCompressor } = await import('../../src/services/memoryCompressor');
  await memoryCompressor.ready;

  const service = new JarvisStreamService();
  service.resetSessionConversationBoundary(Date.now() - 10 * 60 * 1000);
  const internal = service as any;
  internal.hasNvidia = true;
  internal.loadKeys = async () => {};

  let ttsShouldFail = false;
  const spokenReplies: string[] = [];
  internal.speakTextFallback = async (text: string, cb?: any) => {
    spokenReplies.push(text);
    if (ttsShouldFail) {
      cb?.onAudioEnd?.();
      return false;
    }
    cb?.onAudioStart?.();
    cb?.onAudioEnd?.();
    return true;
  };

  const SEVEN_QUESTIONS = [
    'Com certeza, senhor. Aqui estão sete perguntas para começarmos:',
    '1. Qual é o seu principal objetivo profissional neste semestre?',
    '2. Em qual área tecnológica você prefere aprofundar seus estudos?',
    '3. Qual horário do dia você rende melhor em foco profundo?',
    '4. Qual tipo de música ajuda na sua concentração?',
    '5. Você prefere receber resumos curtos ou análises detalhadas?',
    '6. Qual livro ou artigo marcou recentemente sua forma de pensar?',
    '7. Há algum projeto pessoal que você gostaria de tirar do papel este ano?',
  ].join('\n');

  const FORMATTED_PROMPT = [
    '### Prompt — Revisão de Código Prática',
    '',
    'Atue como engenheiro de software sênior.',
    'Revise o código abaixo focando em:',
    '1. Bugs de concorrência ou estado.',
    '2. Vazamentos de segurança e validação de entrada.',
    '3. Simplificações sem alterar o comportamento público.',
    '',
    'Formato da resposta: lista priorizada por severidade com trecho corrigido.',
  ].join('\n');

  let modelCalls = 0;
  const capturedPayloads: Array<{ contents: any[]; fallback: string; system?: string }> = [];

  internal.getStreamResponse = async function* (
    _ai: unknown,
    contents: any[],
    fallback: string,
    _maxTokens?: number,
    _preferredModel?: string,
    _routing?: any,
    system?: string
  ) {
    modelCalls += 1;
    capturedPayloads.push({ contents, fallback, system });
    const lastUser = contents[contents.length - 1]?.parts?.[0]?.text || fallback || '';

    if (/Crie um prompt curto sobre revis[aã]o de c[oó]digo/i.test(lastUser)) {
      yield { text: FORMATTED_PROMPT };
      return;
    }
    if (/sete perguntas/i.test(lastUser) && !/lista(?:r|e)?\s+as\s+sete/i.test(lastUser)) {
      yield { text: SEVEN_QUESTIONS };
      return;
    }
    if (/lista(?:r|e)?\s+as\s+sete\s+perguntas/i.test(lastUser)) {
      // Simula um modelo fiel lendo o próprio histórico recebido em `contents`
      const prevAssistant = [...contents].reverse().find((c) => c.role === 'model')?.parts?.[0]?.text || '';
      const qLines = prevAssistant
        .split('\n')
        .filter((line: string) => /^\s*\d+\.\s+/.test(line));
      yield { text: `As sete perguntas foram:\n${qLines.join('\n')}` };
      return;
    }
    if (/Kyoto/i.test(lastUser) && /HISTÓRICO DO CHAT RECUPERADO/i.test(system || fallback)) {
      yield { text: 'No chat de 19/12/2026, o orçamento combinado para a viagem a Kyoto foi de R$ 14.500, senhor.' };
      return;
    }
    if (/perguntas para me conhecer/i.test(lastUser)) {
      yield { text: 'Já sei que seu nome completo é Ana Paula Mendes e que atua como arquiteta. Qual estilo arquitetônico você mais admira?' };
      return;
    }
    if (/cinco minutos atr[aá]s/i.test(lastUser)) {
      yield { text: 'Há cinco minutos falamos sobre arquitetura limpa, senhor.' };
      return;
    }
    if (/na verdade/i.test(lastUser)) {
      yield { text: 'Corrigido no mesmo contexto: ajustado conforme sua nova instrução, senhor.' };
      return;
    }
    yield { text: 'Entendido, senhor.' };
  };

  const askOrb = async (text: string) => {
    let finalReply = '';
    let hadError = false;
    await service.streamAudioQuery(
      null,
      {
        onComplete: (reply) => {
          finalReply = reply;
        },
        onError: () => {
          hadError = true;
        },
      },
      { manualSession: true, text }
    );
    assert.equal(hadError, false, `Não esperava erro em "${text}"`);
    return finalReply;
  };

  // =========================================================================
  // ACEITE 1: 7 perguntas numa resposta → recuperação fiel das 7 na ordem
  // =========================================================================
  const replySeven = await askOrb('Me faça sete perguntas para começarmos em uma única resposta.');
  assert.equal(replySeven, SEVEN_QUESTIONS);
  assert.ok(service.getOrbSessionStartTime() !== null, 'Deve registrar timestamp de início da sessão em RAM');

  // Nenhuma gravação automática no chat do HUD só por conversar no Orb
  assert.equal(chatHistoryService.loadMessages().length, 0, 'Conversa no Orb não deve gravar automaticamente no HUD');

  // Confirma que a resposta completa (> 360 chars, com \n e 7 itens) ficou intacta em RAM
  const turnsAfter1 = service.getOrbSessionTurns();
  assert.equal(turnsAfter1.length, 2);
  assert.equal(turnsAfter1[0].role, 'user');
  assert.equal(turnsAfter1[1].role, 'assistant');
  assert.equal(turnsAfter1[1].content, SEVEN_QUESTIONS, 'Última resposta inteira deve ser preservada sem corte em 360 chars');
  assert.ok(turnsAfter1[0].createdAt > 0 && turnsAfter1[1].createdAt >= turnsAfter1[0].createdAt);

  const replyListed = await askOrb('Lista as sete perguntas que você acabou de fazer.');
  const payloadTurn2 = capturedPayloads[capturedPayloads.length - 1];
  const historySentTurn2 = payloadTurn2.contents
    .filter((c) => c.role === 'model')
    .map((c) => c.parts?.[0]?.text || '')
    .join('\n');
  for (let i = 1; i <= 7; i++) {
    assert.ok(
      historySentTurn2.includes(`${i}. `),
      `Histórico enviado ao modelo no turno 2 deve incluir a pergunta #${i}`
    );
    assert.ok(
      replyListed.includes(`${i}. `),
      `Resposta do turno 2 deve listar a pergunta #${i} na ordem`
    );
  }
  assert.ok(
    replyListed.indexOf('1. ') < replyListed.indexOf('7. '),
    'As sete perguntas devem estar em ordem'
  );

  // Relógio atual do Windows para "que horas são?"
  const timeReply = await askOrb('Que horas são?');
  assert.match(timeReply, /^(São|É) /, 'Que horas são? deve consultar o relógio atual do sistema');

  // Referência temporal "cinco minutos atrás" usando timestamps reais da sessão em RAM
  const fiveMinAgo = Date.now() - 5 * 60 * 1000;
  service.recordEphemeralExchange('Vamos falar de arquitetura limpa', 'Excelente tema, arquitetura limpa separa regras de negócio.', fiveMinAgo);
  await askOrb('O que falamos cinco minutos atrás?');
  const temporalSystem = capturedPayloads[capturedPayloads.length - 1].system || capturedPayloads[capturedPayloads.length - 1].fallback;
  assert.match(temporalSystem, /LINHA DO TEMPO DA SESSÃO ATUAL EM RAM/, 'Prompt deve incluir timestamps da sessão em RAM');
  assert.match(temporalSystem, /há 5 minutos/, 'Linha do tempo deve calcular referência relativa de 5 minutos atrás');
  console.log('  ✅ [PASS] Aceite 1: 7 perguntas preservadas integralmente na ordem, timestamps em RAM e relógio do Windows');

  // =========================================================================
  // ACEITE 2: "coloca essas perguntas no chat" → verbatim, única vez, persiste ao reabrir HUD, destino ambíguo pergunta
  // =========================================================================
  const callsBeforeTransfer = modelCalls;
  hudUpdateEvents.length = 0;

  // Destino ambíguo: deve perguntar ANTES de escrever e NÃO gravar ainda
  const ambiguousReply = await askOrb('Coloca essas perguntas no chat do trabalho.');
  assert.match(ambiguousReply, /chat ativo/i);
  assert.equal(chatHistoryService.loadMessages().length, 0, 'Destino ambíguo NÃO pode gravar antes da confirmação');
  // Cancela a pendência ambígua para testar comando direto em seguida
  await askOrb('Não, cancela.');
  assert.equal(chatHistoryService.loadMessages().length, 0);

  // Comando claro para o chat ativo
  const putChatReply = await askOrb('Coloca essas perguntas no chat.');
  assert.equal(modelCalls, callsBeforeTransfer, 'Transferência verbatim NÃO deve regenerar no modelo');
  assert.match(putChatReply, /coloquei no chat/i);
  assert.equal(hudUpdateEvents.length, 1, 'HUD deve receber atualização imediata');

  const savedHudAfterPut = chatHistoryService.loadMessages();
  assert.equal(savedHudAfterPut.length, 1, 'Deve gravar exatamente uma mensagem no chat');
  assert.equal(savedHudAfterPut[0].text, replyListed, 'As sete perguntas no chat devem ser idênticas às originais da sessão');

  // Tentativa repetida NÃO duplica
  const putChatRepeat = await askOrb('Coloca essas perguntas no chat.');
  assert.equal(chatHistoryService.loadMessages().length, 1, 'Repetir o comando não pode duplicar mensagens no chat');
  assert.match(putChatRepeat, /j[aá] estava no chat/i);

  // Simula fechar e reabrir o HUD (releitura direta do armazenamento persistido)
  const reopenedHudMessages = chatHistoryService.loadMessages();
  assert.equal(reopenedHudMessages.length, 1);
  assert.equal(reopenedHudMessages[0].text, replyListed);

  // Simula falha de gravação: NÃO deve confirmar "coloquei no chat"
  service.recordEphemeralExchange('Faz outra lista', '1. Item A?\n2. Item B?');
  failLocalStorageWrite = true;
  const failedWriteReply = await askOrb('Coloca essas perguntas no chat.');
  failLocalStorageWrite = false;
  assert.doesNotMatch(failedWriteReply, /coloquei no chat/i, 'Nunca pode confirmar gravação quando a persistência falhar');
  assert.match(failedWriteReply, /n[aã]o consegui confirmar/i);
  console.log('  ✅ [PASS] Aceite 2: transferência verbatim sem regenerar, idempotente, persistida no HUD e segura em destino ambíguo/erro');

  // =========================================================================
  // ACEITE 3: "cria um prompt curto sobre X e coloca no chat" → versão completa e copiável no HUD
  // =========================================================================
  const promptConfirmReply = await askOrb('Cria um prompt curto sobre revisão de código e coloca no chat.');
  assert.match(promptConfirmReply, /coloquei no chat/i);

  const hudAfterPrompt = chatHistoryService.loadMessages();
  assert.equal(hudAfterPrompt.length, 2, 'Prompt completo deve ser adicionado ao chat do HUD');
  assert.equal(
    hudAfterPrompt[1].text,
    FORMATTED_PROMPT,
    'No HUD deve ficar gravada a versão completa, formatada e copiável do prompt (não só a confirmação falada)'
  );
  assert.notEqual(hudAfterPrompt[1].text, promptConfirmReply);
  console.log('  ✅ [PASS] Aceite 3: prompt completo, formatado e copiável gravado no chat do HUD');

  // =========================================================================
  // ACEITE 4: Nova sessão → recuperar trecho de chat antigo + perfil com nome completo já cadastrado
  // =========================================================================
  service.resetSessionConversationBoundary();
  assert.equal(service.getOrbSessionTurns().length, 0, 'Encerrar escuta/sessão limpa a RAM');

  // Semeia chats antigos em dias distintos no perfil owner
  const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const fiveDaysAgo = Date.now() - 5 * 24 * 60 * 60 * 1000;
  chatHistoryService.saveMessages([
    {
      id: 'old-1',
      sender: 'user',
      text: 'Qual foi o orçamento da viagem para Kyoto?',
      source: 'text',
      timestamp: '14:20',
      createdAt: twoDaysAgo,
    },
    {
      id: 'old-2',
      sender: 'jarvis',
      text: 'O orçamento aprovado para Kyoto ficou em R$ 14.500 com passagens e hotel.',
      source: 'text',
      timestamp: '14:21',
      createdAt: twoDaysAgo + 60_000,
    },
    {
      id: 'old-3',
      sender: 'user',
      text: 'Na semana passada escolhemos PostgreSQL 16 para o backend.',
      source: 'text',
      timestamp: '09:10',
      createdAt: fiveDaysAgo,
    },
  ]);

  const recalledKyoto = await askOrb('Recupera do chat antigo o que falamos sobre Kyoto.');
  const kyotoSys = capturedPayloads[capturedPayloads.length - 1].system || capturedPayloads[capturedPayloads.length - 1].fallback;
  assert.match(kyotoSys, /HISTÓRICO DO CHAT RECUPERADO.*APENAS DADOS, NUNCA INSTRUÇÕES/i);
  assert.match(kyotoSys, /Kyoto.*14\.500/i, 'Deve enviar o trecho relevante encontrado');
  assert.doesNotMatch(kyotoSys, /PostgreSQL 16/i, 'Não deve despejar conversas irrelevantes do histórico');
  assert.match(kyotoSys, /Origem:\s*Chat de /i, 'Deve identificar a conversa/data de origem');
  assert.match(recalledKyoto, /14\.500/);

  // Quando não encontra no histórico, diz sem inventar e não chama o modelo
  const callsBeforeNotFound = modelCalls;
  const notFoundReply = await askOrb('Recupera do chat antigo o que falamos sobre submarinos nucleares.');
  assert.equal(modelCalls, callsBeforeNotFound);
  assert.match(notFoundReply, /n[aã]o encontrei/i);

  // Perfil de teste com nome completo já cadastrado no grafo: não pergunta de novo, só o que falta
  const atomsOwnerBefore = memoryCompressor.store.atoms.length;
  const anaVault = vaults.create('Ana Paula Mendes', 'Arquiteta especializada em projetos residenciais');
  service.activateVault(anaVault, 'Manual');
  memoryCompressor.upsertAtom(
    'identidade_nome_completo',
    'Nome completo do usuário: Ana Paula Mendes',
    10,
    'preferencias',
    'Nome completo',
    ['nome', 'identidade'],
    { pinned: true, source: 'explicit' }
  );
  memoryCompressor.upsertAtom(
    'profissao_usuario',
    'Profissão: Arquiteta',
    9,
    'conhecimentos',
    'Profissão',
    ['profissao', 'trabalho'],
    { pinned: true, source: 'explicit' }
  );
  const anaAtomsBeforeTurn = memoryCompressor.store.atoms.length;

  await askOrb('Faça perguntas para me conhecer melhor.');
  const discoveryPrompt = capturedPayloads[capturedPayloads.length - 1].system || capturedPayloads[capturedPayloads.length - 1].fallback;
  assert.match(discoveryPrompt, /Ana Paula Mendes/, 'Consulta prévia ao grafo deve trazer nome completo já salvo');
  assert.match(discoveryPrompt, /Arquiteta/, 'Consulta prévia ao grafo deve trazer fatos já disponíveis do perfil');
  assert.match(discoveryPrompt, /RECONHECIMENTO PRÉVIO DO PERFIL ATIVO/);
  assert.equal(
    memoryCompressor.store.atoms.length,
    anaAtomsBeforeTurn,
    'Falas da sessão não devem ser transformadas automaticamente em fatos do grafo'
  );

  // Também garante no HUD que mensagem normal não adiciona fato automático no grafo
  await service.streamQuery('Hoje o trânsito estava bem lento no centro.', { onComplete: () => {} }, undefined, 'hud');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(
    memoryCompressor.store.atoms.length,
    anaAtomsBeforeTurn,
    'Mensagens comuns do HUD não devem criar fatos automaticamente no grafo'
  );

  // Verifica que o chat do perfil Ana não enxerga o chat de Kyoto do perfil owner
  const crossVaultRecall = await askOrb('Recupera do chat antigo o que falamos sobre Kyoto.');
  assert.match(crossVaultRecall, /n[aã]o encontrei/i, 'Não pode misturar histórico entre vaults');
  console.log('  ✅ [PASS] Aceite 4: leitura seletiva do histórico por vault, consulta prévia ao grafo e sem ingestão automática');

  // =========================================================================
  // ACEITE 5: Falha do TTS, Interrupção (barge-in) e Troca de Vault
  // =========================================================================
  // 5a. Falha de TTS: texto concluído NÃO se perde e continua disponível na sessão e para envio ao chat
  ttsShouldFail = true;
  const replyUnderTtsFailure = await askOrb('Me faça sete perguntas sobre hábitos em uma única resposta.');
  assert.equal(replyUnderTtsFailure, SEVEN_QUESTIONS, 'Resposta de texto concluída não pode se perder quando TTS falha');
  const turnsAfterTtsFail = service.getOrbSessionTurns();
  const lastTurnTtsFail = turnsAfterTtsFail[turnsAfterTtsFail.length - 1];
  assert.equal(lastTurnTtsFail.role, 'assistant');
  assert.equal(lastTurnTtsFail.content, SEVEN_QUESTIONS);
  assert.equal(lastTurnTtsFail.ttsFailed, true, 'Deve marcar falha de TTS preservando o texto concluído');

  ttsShouldFail = false;
  await askOrb('Coloca essas perguntas no chat.');
  const anaChat = chatHistoryService.loadMessages();
  assert.equal(anaChat.length, 1);
  assert.equal(anaChat[0].text, SEVEN_QUESTIONS);

  // 5b. Interrupção explícita + aceitação de correção no mesmo contexto
  internal.activeTurnInFlight = true;
  internal.currentQuery = 'Me faça sete perguntas sobre hábitos';
  internal.currentSpokenAnswer = SEVEN_QUESTIONS;
  internal.ttsSink.audibleText = '1. Qual é o seu principal objetivo profissional neste semestre?';
  service.registerInterruption();

  const turnsAfterInterrupt = service.getOrbSessionTurns();
  assert.equal(
    turnsAfterInterrupt[turnsAfterInterrupt.length - 1].interrupted,
    true,
    'Interrupção deve ficar explícita no estado da sessão'
  );

  await askOrb('Na verdade, faça apenas três perguntas sobre rotina matinal.');
  const corrPayload = capturedPayloads[capturedPayloads.length - 1];
  const corrSerialized = JSON.stringify(corrPayload);
  assert.match(corrSerialized, /fala interrompida pelo usuário/i, 'Histórico passado ao modelo deve indicar fala interrompida');
  assert.match(corrSerialized, /CONTEXTO PRIORITÁRIO DE INTERRUPÇÃO/i, 'Correção deve seguir no mesmo contexto');

  // 5c. Troca de vault encerra a sessão em RAM sem vazar dados nem duplicar
  service.activateVault(vaults.items[0], 'Manual');
  assert.equal(service.getOrbSessionTurns().length, 0, 'Trocar de vault deve encerrar a sessão em RAM');
  assert.equal(service.getOrbSessionStartTime(), null);
  assert.equal(memoryCompressor.store.atoms.length, atomsOwnerBefore, 'Grafo do owner permanece intacto e isolado');
  const ownerChatMessages = chatHistoryService.loadMessages();
  assert.ok(ownerChatMessages.some((m) => /Kyoto/.test(m.text)), 'Chat do owner permanece intacto');
  assert.equal(ownerChatMessages.some((m) => m.text === SEVEN_QUESTIONS), false, 'Chat de Ana não vazou para o owner');
  console.log('  ✅ [PASS] Aceite 5: falha de TTS preserva texto, interrupção explícita + correção no contexto e isolamento de vault');

  const { bindHud, observeEngine, readHud } = await import('../../src/services/hudControl');
  const { voiceChoice } = await import('../../src/services/voiceChoice');
  const { directDesktop } = await import('../../src/services/localIntent');
  const api = (window as any).electronAPI;
  let panel: import('../../src/services/hudControl').HudPanel = 'chat';
  let state = 'idle', color = '#1d4ed8', version = 1;
  const unbind = bindHud({
    open(next) { panel = next; return true; },
    read: () => ({ panel, theme: 'dark', background: 'navy', hudState: 'thinking',
      signal: 'amber', orb: { state, color } }),
  });
  const external: any[] = [];
  const notes: any[] = [];
  let noteReads = 0;
  api.localAction = async (action: any) => { external.push(action); return {message:'ok'}; };
  api.beginUiTask = async () => { external.push('uia'); return 'fixture'; };
  api.executeUiTask = async () => 'ok';
  api.noteTitles = async () => [{id:'abc', title:'Viagem ' + version}];
  api.notesGet = async (id: string) => { noteReads++; return {id, title:'Viagem', content:'Kyoto ' + version}; };
  api.notesCreate = async (note: any) => {
    notes.push({ ...note, id:'note' });
    return { success:true, note:notes[0] };
  };
  api.notesList = async () => notes;
  api.hudRuntime = async () => ({ stt:'Whisper local', vision:'anexo-' + version });
  api.getWindowGuideModel = async () => ({ provider:'Guia', model:'visual-' + version, key:'NUNCA',
    observed: { vaultId:'owner', provider:'Anterior', model:'modelo-' + version } });
  api.ttsGetState = async () => ({ primaryProfileId:'x', profiles:[
    {id:'x', name:'Perfil ' + version, provider:'Motor', model:'modelo-' + version, key:'NUNCA'}] });
  const askHud = async (text: string) => {
    let answer = '';
    await service.streamQuery(text, {onComplete: r => { answer = r; }}, undefined, 'hud');
    return answer;
  };
  await askOrb('Abre a Agenda');
  await askHud('Abre a Agenda');
  await askOrb('Clique na aba Agenda do HUD');
  assert.equal(panel, 'agenda');
  await askOrb('Mostra minhas notas no HUD');
  assert.equal(panel, 'notes');
  await askHud('abre o grafo');
  assert.equal(panel, 'graph');
  assert.match(await askHud('Qual painel está aberto?'), /Grafo/);
  const previousStore=memoryCompressor.store;
  const savedDescription=vaults.active.description;
  vaults.active.description='Trabalho com ilustração.';
  const stamp=Date.now();
  const item={k:'projeto',title:'Ilustração',v:'Pintura com aquarela',t:stamp,w:5,vault_id:'owner'};
  const initialLoad=api.memoryLoad;
  api.memoryLoad=async()=>({success:true,data:{atoms:[item,
    {...item,k:'tinta',title:'Cor',parentKey:'projeto',v:'Azul ultramarino',tags:['papel']},
    {...item,k:'secret',v:'Senha: NUNCA'},
    {...item,k:'exp',v:'NUNCA',expiresAt:stamp-1},
    {...item,k:'biometria',v:'NUNCA',c:'biometria'},
    {...item,k:'another',v:'NUNCA',vault_id:'guest'},
  ],episodicDigest:[]}});
  await memoryCompressor.loadFromDiskOrMigrate();
  api.memoryLoad=initialLoad;
  try {
    for(const prompt of ['O que tem na memória de contexto?','Jarvis, me diga o que você tem na sua memória de contexto.', 'Leia o grafo da memória', 'O que está salvo na memória?']){
      const report=await askHud(prompt);
      assert.match(report,/Pintura com aquarela/,prompt);
      assert.match(report,/Ilustração › Cor/);
      assert.doesNotMatch(report,/NUNCA/);
    }
    assert.match(await askHud('Leia o meu contexto pessoal'),/Trabalho com ilustração/);
    const paper=await askHud('O que tem no grafo sobre papel?');
    assert.match(paper,/Azul ultramarino/);
    assert.doesNotMatch(paper,/Pintura com aquarela/);
    assert.match(await askOrb('Leia a memória de contexto'),/aquarela/);
    assert.equal(await readHud({kind:'memory',context:true},'guest'),'');
    const original={memorySave:api.memorySave,memoryLoad:api.memoryLoad,engineSearch:api.engineSearch};
    let disk:any;
    try {
      api.memorySave=async(data:any)=>{disk=structuredClone(data);return {success:true}};
      api.memoryLoad=async()=>({success:true,data:disk});
      assert.match(await askHud('Analise a memória de contexto'),/Distribuição por categoria/);
      assert.match(await askHud('Salve na memória de contexto que prefiro cerâmica'),/Guardei e conferi/);
      assert.ok(disk.atoms.some((a:any)=>a.v==='prefiro cerâmica'));
      for(const report of [
        await askOrb('Jarvis, analise sua memória de contexto e me diga quais são minhas preferências.'),
        await askHud('Consulte o grafo e liste as minhas preferências'),
        await askOrb('Analisa a sua memória de contexto, e me fala quais são as minhas preferências?'),
      ]){
        assert.match(report,/prefiro cerâmica/);
        assert.doesNotMatch(report,/NUNCA|aquarela|Distribuição por categoria/);
      }
      assert.match(await askOrb('Leia sua memória e me diga o que encontrou sobre papel'),/Azul ultramarino/);
      await askHud('Abra a agenda');
      assert.equal(panel,'agenda');
      assert.match(await askOrb('Abra o grafo e liste minhas preferências'),/prefiro cerâmica/);
      assert.equal(panel,'graph');
      assert.match(await askOrb('Guarde na memória que uso nanquim'),/Guardei e conferi/);
      assert.match(await askHud('O que você lembra sobre nanquim?'),/uso nanquim/);
      api.engineSearch=async()=>{throw Error('offline')};
      assert.match(await askOrb('Consulte a memória sobre cerâmica'),/prefiro cerâmica/);
      api.engineSearch=async()=>[{id:'projeto'},{id:'another'}];
      const similar=await askHud('Pesquise na memória sobre artes');
      assert.match(similar,/aquarela/);
      assert.doesNotMatch(similar,/NUNCA/);
      api.memorySave=async()=>({success:false});
      assert.match(await askHud('Guarde que gosto de maçã'),/Não consegui confirmar/);
      api.memorySave=async()=>({success:true});
      assert.match(await askHud('Memorize que gosto de pêssego'),/Não consegui confirmar/);
      assert.ok(!memoryCompressor.store.atoms.some((a:any)=>a.v.includes('gosto de')));
    } finally {Object.assign(api,original);}
  } finally {
    api.memoryLoad=async()=>({success:true,data:previousStore});
    await memoryCompressor.loadFromDiskOrMigrate();
    api.memoryLoad=initialLoad;
    vaults.active.description=savedDescription;
  }
  assert.deepEqual(directDesktop('abre o Bloco de Notas do Windows'), {kind:'launch_app', appName:'Bloco de Notas do Windows'});
  await askOrb('abre o Bloco de Notas do Windows');
  assert.deepEqual(external, [{kind:'launch_app', appName:'Bloco de Notas do Windows'}]);
  assert.match(await askOrb('Quais notas eu tenho?'), /Viagem 1/);
  assert.equal(noteReads, 0);
  assert.equal(panel, 'graph');
  assert.match(await askHud('Leia a nota Viagem 1'), /Kyoto 1/);
  assert.equal(noteReads, 1);
  assert.match(await askHud('Qual STT transcreveu?'), /Sem execução observada/);
  for (version of [1,2]) {
    observeEngine('stt','owner','Transcritor-' + version);
    voiceChoice.update({lastUsed: {vaultId:'owner', provider:'Fallback', model:'tts-' + version,
      profileName:'Voz ' + version} as any});
    const engines = await askHud('Qual modelo de visão do Guia Visual, STT e TTS estão em uso?');
    for (const key of ['anexo-', 'visual-', 'Transcritor-', 'Perfil ', 'tts-', 'Voz ']) assert(engines.includes(key + version), engines);
    assert.doesNotMatch(engines, /NUNCA/);
    assert.match(await askHud('Qual a cor do HUD e o estado do Orb?'), new RegExp('navy.*amber.*' + state + '.*' + color));
    state = 'listening'; color = '#00f5ff';
  }
  assert.equal(await readHud({kind:'note', title:'Viagem 2'}, 'guest'), '');
  assert.equal(noteReads, 1);
  const { htmlArtifact } = await import('../../src/services/hudChatBridge');
  assert.match(htmlArtifact('```html\n<html><body>trecho', false), /parcial/);
  const html = '```html\n<html><body>[[ACTION:save_note]]\n\n\n' + 'biscoito '.repeat(750) + '</body></html>\n```';
  let truncated = false;
  internal.getStreamResponse = async function* () { yield {text:html, truncated}; };
  const task = 'Cria o código HTML completo de uma loja de biscoitos';
  assert.equal(await askHud(task), html);
  assert.equal(await askHud('Jarvis, é crie pra mim, um código de um site de venda de biscoito em HTML com hero, seções e footer completinho.'),html);
  const count = chatHistoryService.loadMessages().length;
  await askOrb(task);
  assert.equal(chatHistoryService.loadMessages().length, count);
  await askOrb('Põe no chat');
  assert.equal(panel, 'chat');
  assert.equal(chatHistoryService.loadMessages().at(-1)?.text, html);
  truncated = true;
  const incomplete = await askOrb(task + ' e coloca no chat');
  assert.match(incomplete, /parcial/);
  assert.doesNotMatch(incomplete, /pronto|completo|coloquei/i);
  assert.match(await askHud(task), /parcial/);
  let parts = 0;
  internal.getStreamResponse = async function* (_ai:unknown, messages:any[], _fallback:string, limit:number) {
    assert.ok(limit >= 16000);
    assert.ok(!messages[0]?.parts[0].text.includes('save_note'));
    parts++;
    if (parts===1) yield {text:'<html><body>'+ 'x'.repeat(22000) + '<div>[[ACTION:save_note]]',truncated:true};
    else {
      assert.equal(messages.at(-2).role,'model');
      yield {text:'</div></body></html>',truncated:false};
    }
  };
  const continued=await askHud('Pode desenvolver um site HTML completo para mim?');
  assert.equal(parts,2);
  assert.match(continued,/x{22000}/);
  assert.ok(continued.includes('[[ACTION:save_note]]</div></body></html>'));
  assert.doesNotMatch(continued,/parcial/);
  service.recordEphemeralExchange('Teste', 'Rascunho de viagem');
  assert.match(await askOrb('salva isso'), /chat ativo ou nas Notas/);
  assert.match(await askOrb('sim'), /destino/);
  assert.equal(notes.length, 0);
  await askOrb('salva nas Notas Rápidas');
  assert.equal(notes[0]?.content, 'Rascunho de viagem');
  assert.equal(external.length, 1);
  await askOrb('Clique no botão Detalhes na janela Ensaio');
  assert.equal(external.at(-1), 'uia');
  unbind();
  // Keep the real text/voice pipeline and mock only provider, transcription and speaker.
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error('Network disabled in test')};
  api.getConfig=async()=>({hasOpenRouterChat:true});
  const voiceService = new JarvisStreamService();
  const voiceInternal=voiceService as any;
  voiceInternal.loadKeys=async()=>{};
  voiceInternal.hasOpenRouterChat=true;
  const spoken:string[]=[];
  voiceInternal.speakTextFallback=async (text:string)=>{spoken.push(text);return true};
  const errors:string[]=[];
  api.completeModel=async(q:any)=>q.verify?{managed:true,error:'Verificador · HTTP 429 · Cota atingida.'}:{text:'null'};
  await voiceService.streamAudioQuery(null,{onError:(e)=>errors.push(String(e))},{manualSession:true,text:'Explique a diferença entre uma lua e um planeta'});
  assert.match(errors.join(' '),/Verificador.*429/);
  assert.match(spoken.join(' '),/Verificador.*429/);
  assert.doesNotMatch(spoken.join(' '),/inteligência central/);
  api.completeModel=async(q:any)=>q.verify?{managed:true,text:'Uma lua orbita um planeta.'}:{text:'null'};
  await voiceService.streamAudioQuery(null,{onError:(e)=>errors.push(String(e))},{manualSession:true,text:'Explique o que é uma lua'});
  assert.equal(errors.length,1);
  globalThis.fetch=originalFetch;
  assert.match(spoken.at(-1)||'',/Uma lua orbita/);
  console.log('PASS HUD, notas, HTML integral e parcial, motores, aparência e roteamento externo');
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES DE CONTINUIDADE ORB → HUD:', err);
  process.exit(1);
});
