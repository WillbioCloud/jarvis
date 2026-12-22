import assert from 'assert';
import * as path from 'path';
import { SystemOneEngine } from '../../electron/systemOne';
import { StreamSentenceSplitter, stripThinkBlocks } from '../../src/services/streamSplitter';
import { TtsSink, TTS_TRIP_STORAGE_KEYS, sanitizeForTts } from '../../src/services/ttsSink';
import {
  BackgroundTaskRunnerService,
  BACKGROUND_TASK_STORAGE_KEY,
  backgroundTaskRunner,
} from '../../src/services/backgroundTaskRunner';
import { workingMemory } from '../../src/services/workingMemory';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { selfKnowledgeService } from '../../src/services/persona/selfKnowledge';
import { promptComposer } from '../../src/services/persona/promptComposer';
import { toolRegistry, ToolOutcome } from '../../src/services/toolRegistry';
import { jarvisStreamService, extractActionTags, ALLOWED_ACTION_TOOLS } from '../../src/services/geminiStream';

// Polyfill de localStorage em memória para ambiente Node de testes
const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (key: string) => (storageMap.has(key) ? storageMap.get(key)! : null),
  setItem: (key: string, value: string) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key: string) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
};
(global as any).localStorage = mockLocalStorage;

async function runStage11Tests() {
  console.log('======================================================================');
  console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 11');
  console.log('(GEMINI-4-HYDROGEN, FAST-FAIL PIPER TTS 0ms & BACKGROUND TASK RUNNER)');
  console.log('======================================================================\n');

  // -------------------------------------------------------------------------
  // TESTE 1: Migração Apinex free/gemini-4-hydrogen, Fallback 429/5xx -> 3.8-flash -> Ollama,
  //          delta.reasoning_content e Limpeza de <think>...</think> antes do TTS
  // -------------------------------------------------------------------------
  console.log('--- TESTE 1: free/gemini-4-hydrogen, Fallback Cascata & Limpeza <think> ---');

  const sysOne = new SystemOneEngine();
  const modelDecision = await sysOne.selectOptimalModel('Olá Jarvis, tudo bem hoje?');
  assert.strictEqual(
    modelDecision.primaryModel,
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'Modelo rápido default do Sistema 1 após Etapa 12 deve ser nvidia/nemotron-3.5-lightning-30b-a3b'
  );
  assert.ok(
    modelDecision.fallbackModels.includes('nvidia/nemotron-3.5-super-vl-120b-a12b'),
    'nvidia/nemotron-3.5-super-vl-120b-a12b deve constar como fallback'
  );

  const selfSnap = selfKnowledgeService.getSnapshot();
  assert.ok(
    selfSnap.operationalStatus.activeProvider.includes('NVIDIA NIM MoE'),
    'selfKnowledge deve refletir NVIDIA NIM MoE'
  );
  const iaSeed = memoryCompressor.getAllAtoms().find((a) => a.k === 'arquitetura_ia');
  assert.ok(iaSeed, 'Semente arquitetura_ia deve existir no memoryCompressor');

  // 1.1 Limpeza de blocos <think>...</think> fragmentados no StreamSentenceSplitter, extractActionTags e sanitizeForTts
  const splitter = new StreamSentenceSplitter((s) => extractActionTags(s));
  const r1 = splitter.push('<thi');
  assert.strictEqual(r1.readySentences.length, 0, 'Não deve emitir tag <thi parcial');
  const r2 = splitter.push('nk>Deixe-me pensar passo a passo. Frase interna um. Frase interna dois.</think>');
  assert.strictEqual(r2.readySentences.length, 0, 'Nunca deve emitir sentenças de dentro de <think>...</think>');
  const r3 = splitter.push('Pois não, senhor. O cálculo foi concluído com êxito. ');
  assert.strictEqual(r3.readySentences.length, 1, 'Deve emitir apenas a frase limpa visível');
  assert.ok(
    !r3.readySentences[0].includes('Deixe-me pensar') && !r3.readySentences[0].includes('think'),
    'Sentença pronta para o TTS jamais pode conter raciocínio interno'
  );

  const sanitizedThink = sanitizeForTts('<think>Segredo interno 123</think>São 15:00, senhor.');
  assert.ok(!sanitizedThink.includes('Segredo interno'), 'sanitizeForTts deve remover <think>...</think>');
  assert.ok(sanitizedThink.includes('15 horas em ponto'), 'sanitizeForTts deve preservar e normalizar a resposta real');

  // 1.2 Stream SSE com delta.reasoning_content + Fallback HTTP 503 (hydrogen -> 3.8-flash -> Ollama local)
  const originalFetch = global.fetch;
  const originalWindow = (global as any).window;
  const attemptedApinexModels: string[] = [];

  // Cenário A: hydrogen retorna 503 -> cai automaticamente para free/gemini-3.8-flash com delta.reasoning_content + <think>
  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({ apinexApiKey: 'test-apx-key', apinexBaseUrl: 'https://api.apinex.bond/v1' }),
    },
  };
  (jarvisStreamService as any).apinexApiKey = 'test-apx-key';
  (jarvisStreamService as any).apinexBaseUrl = 'https://api.apinex.bond/v1';
  (jarvisStreamService as any).geminiKey = '';
  (jarvisStreamService as any).cloudflareApiToken = '';
  (jarvisStreamService as any).openaiKey = '';
  (jarvisStreamService as any).huggingFaceKey = '';
  (jarvisStreamService as any).modelCooldownUntil = {};

  (global as any).fetch = async (_url: string, opts?: any) => {
    const body = opts?.body ? JSON.parse(opts.body) : {};
    attemptedApinexModels.push(body.model);
    if (body.model === 'free/gemini-4-hydrogen') {
      return { ok: false, status: 503, text: async () => 'Service Unavailable' } as any;
    }
    if (body.model === 'free/gemini-3.8-flash') {
      const ssePayload = [
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Analisando contexto do senhor...' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: '<think>Raciocínio silencioso.</think>Sistemas prontos, senhor.' } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ].join('');
      const encoded = new TextEncoder().encode(ssePayload);
      let readDone = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (!readDone) {
                readDone = true;
                return { done: false, value: encoded };
              }
              return { done: true, value: undefined };
            },
          }),
        },
      } as any;
    }
    return { ok: false, status: 429, text: async () => 'Rate limit' } as any;
  };

  let collectedVisible = '';
  const genA = (jarvisStreamService as any).getStreamResponse(
    null,
    [{ role: 'user', parts: [{ text: 'Status?' }] }],
    'Status?',
    512,
    'free/gemini-4-hydrogen'
  );
  for await (const chunk of genA) {
    collectedVisible += chunk.text;
  }
  const cleanedFromSse = stripThinkBlocks(collectedVisible).trim();
  assert.strictEqual(attemptedApinexModels[0], 'free/gemini-4-hydrogen', '1ª tentativa deve ser free/gemini-4-hydrogen');
  assert.strictEqual(attemptedApinexModels[1], 'free/gemini-3.8-flash', '2ª tentativa após 503 deve ser free/gemini-3.8-flash');
  assert.strictEqual(cleanedFromSse, 'Sistemas prontos, senhor.', 'reasoning_content e <think> não devem aparecer na fala final');
  assert.ok((jarvisStreamService as any).lastReasoningTimestamp > 0, 'delta.reasoning_content deve atualizar timestamp de atividade');

  // Cenário B: Todos os modelos de nuvem retornam 429/502/503/504 -> cai para Ollama local
  let ollamaCalled = false;
  (global as any).fetch = async () => ({ ok: false, status: 502, text: async () => 'Bad Gateway' } as any);
  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({ apinexApiKey: 'test-apx-key' }),
      generateOllama: async () => {
        ollamaCalled = true;
        return { success: true, text: 'Resposta entregue via Ollama local, senhor.' };
      },
    },
  };
  let ollamaReply = '';
  const genB = (jarvisStreamService as any).getStreamResponse(
    null,
    [{ role: 'user', parts: [{ text: 'Teste offline' }] }],
    'Teste offline',
    512,
    'free/gemini-4-hydrogen'
  );
  for await (const chunk of genB) {
    ollamaReply += chunk.text;
  }
  assert.strictEqual(ollamaCalled, true, 'Deve cair automaticamente para o Ollama local após 502/503 na nuvem');
  assert.ok(ollamaReply.includes('Ollama local'), 'Resposta do Ollama local deve ser entregue');
  console.log('  ✓ free/gemini-4-hydrogen selecionado, fallback 3.8-flash -> Ollama validado e <think>/reasoning filtrados.');

  // -------------------------------------------------------------------------
  // TESTE 2: Circuit Breaker OpenRouter (60 min), Fallback Pocket TTS Local
  //          e Resposta Completa em executeReactStep2
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 2: Pocket TTS Local, Circuit Breaker 60min OpenRouter & Resposta Completa ---');

  mockLocalStorage.clear();
  const eventOrder: string[] = [];
  let openRouterCalls = 0;

  const trackedAudioPlayer = {
    playing: false,
    init: () => {},
    playAudioBlob: async (_blob: Blob) => {
      eventOrder.push('playAudioBlob');
      return true;
    },
    setOnEnd: (_cb: () => void) => {},
    markStreamFinished: () => {
      eventOrder.push('markStreamFinished');
    },
  };

  let pocketSynthesizedTexts: string[] = [];
  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({}),
      speakOpenRouterTts: async (_text: string) => {
        openRouterCalls++;
        return { success: false, provider: 'openrouter_s2_pro', status: 402, error: 'Insufficient balance' };
      },
      speakPocketTts: async (text: string) => {
        pocketSynthesizedTexts.push(text);
        return {
          success: true,
          provider: 'pocket-tts',
          voiceModelUsed: 'portuguese_24l',
          audioBase64: Buffer.from('RIFF_WAV_MOCK_AUDIO').toString('base64'),
          mimeType: 'audio/wav',
        };
      },
    },
  };

  const sink1 = new TtsSink({
    hasOpenRouterTts: true,
    preferLocalPocketTts: false,
    audioPlayer: trackedAudioPlayer,
  });

  // 1ª chamada: detecta erro 402 no OpenRouter, persiste trip de 60min em localStorage e toca no Pocket TTS
  const firstSpeak = await sink1.speak('<think>Pensando...</think>Primeira frase completa, senhor.', {
    onAudioStart: () => eventOrder.push('onAudioStart'),
    onAudioEnd: () => eventOrder.push('onAudioEnd'),
  });

  assert.strictEqual(firstSpeak.success, true);
  assert.strictEqual(firstSpeak.provider, 'pocket_tts');
  assert.strictEqual(openRouterCalls, 1, '1ª chamada tentou OpenRouter antes de abrir o disjuntor');
  assert.deepStrictEqual(
    eventOrder,
    ['onAudioStart', 'playAudioBlob', 'markStreamFinished', 'onAudioEnd'],
    'Ordem estrita de eventos de áudio do Pocket TTS local deve ser respeitada'
  );

  // Verifica persistência de 60 minutos no localStorage
  const rawOrTrip = mockLocalStorage.getItem(TTS_TRIP_STORAGE_KEYS.openrouter);
  assert.ok(rawOrTrip, 'Disjuntor OpenRouter deve estar persistido em localStorage');
  const parsedOrTrip = JSON.parse(rawOrTrip!);
  const tripDurationMin = (parsedOrTrip.disabledUntil - parsedOrTrip.trippedAt) / 60000;
  assert.ok(tripDurationMin >= 59 && tripDurationMin <= 61, `Cooldown persistido deve ser de 60 min (obtido: ${tripDurationMin}min)`);

  // 2ª chamada em NOVA instância de TtsSink (simulando reload): deve pular OpenRouter em 0ms
  openRouterCalls = 0;
  const sink2 = new TtsSink({
    hasOpenRouterTts: true,
    audioPlayer: trackedAudioPlayer,
  });

  const tSkipStart = performance.now();
  const wsSkipped = await (jarvisStreamService as any).connectElevenLabsWs({}, () => true);
  const tWsSkipMs = performance.now() - tSkipStart;
  assert.strictEqual(wsSkipped, null, 'connectElevenLabsWs desativado deve retornar null imediatamente');
  assert.ok(tWsSkipMs < 15, `connectElevenLabsWs deve retornar em ~0ms (levou ${tWsSkipMs.toFixed(2)}ms)`);

  const secondSpeak = await sink2.speak('Segunda resposta instantânea no Pocket TTS, senhor.');
  assert.strictEqual(secondSpeak.provider, 'pocket_tts');
  assert.strictEqual(openRouterCalls, 0, 'Nenhuma chamada OpenRouter deve ser feita quando disjuntor está aberto');

  // Verifica PREFER_LOCAL_POCKET_TTS=true mesmo com disjuntor resetado
  sink2.resetCircuitBreakers();
  process.env.PREFER_LOCAL_POCKET_TTS = 'true';
  try {
    const forcedSpeak = await sink2.speak('Modo Pocket local prioritário ativo, senhor.');
    assert.strictEqual(forcedSpeak.provider, 'pocket_tts');
    assert.strictEqual(openRouterCalls, 0, 'PREFER_LOCAL_POCKET_TTS=true deve tentar Pocket TTS antes do OpenRouter');
  } finally {
    delete process.env.PREFER_LOCAL_POCKET_TTS;
  }

  // Verifica executeReactStep2 enviando cleanStep2Final COMPLETO
  pocketSynthesizedTexts = [];
  sink2.tripProvider('openrouter', 60, 'Mock offline');
  (jarvisStreamService as any).ttsSink = sink2;
  (jarvisStreamService as any).getStreamResponse = async function* () {
    yield { text: '<think>Filtrando dados...</think>Primeira frase da análise, senhor. ' };
    yield { text: 'Segunda frase conclusiva da resposta.' };
  };

  const step2Res = await jarvisStreamService.executeReactStep2(
    'Liste as pastas',
    '',
    [{ toolName: 'list_directory', message: 'Pasta A, Pasta B', ok: true }],
    [],
    'System Prompt',
    1024,
    'free/gemini-4-hydrogen',
    null,
    {},
    () => true,
    Promise.resolve(null)
  );

  assert.strictEqual(
    step2Res.cleanSpoken,
    'Primeira frase da análise, senhor. Segunda frase conclusiva da resposta.',
    'cleanStep2Final deve conter todas as frases sem <think>'
  );
  assert.strictEqual(pocketSynthesizedTexts.length, 1, 'Pocket TTS deve ser acionado uma vez com a resposta completa');
  assert.ok(
    pocketSynthesizedTexts[0].includes('Primeira frase da análise') &&
      pocketSynthesizedTexts[0].includes('Segunda frase conclusiva'),
    `Pocket TTS deve receber o texto completo (recebeu: "${pocketSynthesizedTexts[0]}")`
  );
  console.log('  ✓ Disjuntor persistente (60min), prioridade Pocket TTS e texto completo em Step 2 validados.');

  // -------------------------------------------------------------------------
  // TESTE 3: Background Task Runner Desacoplado de Barge-in + Checkpoint Resumível
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 3: Background Task Runner Desacoplado + Checkpoint Resumível ---');

  mockLocalStorage.clear();
  backgroundTaskRunner.clearCheckpoint();

  // Registra ferramentas de teste determinísticas no ToolRegistry e autoriza temporariamente em ALLOWED_ACTION_TOOLS
  const toolCallCounts: Record<string, number> = { bg_step_one: 0, bg_step_two: 0, bg_step_three: 0 };
  ALLOWED_ACTION_TOOLS.add('bg_step_one');
  ALLOWED_ACTION_TOOLS.add('bg_step_two');
  ALLOWED_ACTION_TOOLS.add('bg_step_three');

  toolRegistry.register({
    name: 'bg_step_one',
    description: 'Passo 1 de teste em background',
    category: 'sistema',
    risk: 'read',
    requiresConfirmation: false,
    execute: async (args) => {
      toolCallCounts.bg_step_one++;
      await new Promise((r) => setTimeout(r, 40));
      return ToolOutcome.success(`Coleta 1 concluída (${args.target || 'default'})`);
    },
  });

  toolRegistry.register({
    name: 'bg_step_two',
    description: 'Passo 2 de teste em background',
    category: 'sistema',
    risk: 'read',
    requiresConfirmation: false,
    execute: async (args) => {
      toolCallCounts.bg_step_two++;
      await new Promise((r) => setTimeout(r, 40));
      return ToolOutcome.success(`Coleta 2 concluída (${args.target || 'default'})`);
    },
  });

  toolRegistry.register({
    name: 'bg_step_three',
    description: 'Passo 3 de teste em background',
    category: 'sistema',
    risk: 'read',
    requiresConfirmation: false,
    execute: async (args) => {
      toolCallCounts.bg_step_three++;
      return ToolOutcome.success(`Entrega 3 consolidada (${args.target || 'default'})`);
    },
  });

  // 3.1 Prova de desacoplamento: stopCurrent() (barge-in / fim do orbe laranja) NÃO mata tarefa em background!
  let completionEventPayload: any = null;
  let completionSpokenNotice = '';
  const unsubComplete = backgroundTaskRunner.onTaskCompleted((st) => {
    completionEventPayload = st;
  });

  const bgPromise = backgroundTaskRunner.startTask({
    goal: 'Auditar diretórios em segundo plano',
    retryDelayMs: 50,
    speakCallback: async (txt) => {
      completionSpokenNotice = txt;
    },
    llmStepGenerator: async (_prompt, state) => {
      if (state.completedSteps.length === 0) {
        return '<tool name="bg_step_one">{"target":"alpha"}</tool>';
      }
      if (state.completedSteps.length === 1) {
        return '<tool name="bg_step_two">{"target":"beta"}</tool>';
      }
      return '<think>Consolidando relatório...</think>Auditoria em segundo plano finalizada com sucesso, senhor.';
    },
  });

  // Enquanto a tarefa está rodando em 2º plano:
  await new Promise((r) => setTimeout(r, 15));
  assert.strictEqual(backgroundTaskRunner.hasRunningTasks, true, 'Indicador hasRunningTasks deve estar ativo durante execução');

  // Dispara barge-in / stopCurrent() da conversa de voz!
  jarvisStreamService.stopCurrent();
  assert.strictEqual(
    backgroundTaskRunner.hasRunningTasks,
    true,
    'stopCurrent() NÃO pode matar a tarefa em execução no backgroundTaskRunner'
  );

  const completedBgState = await bgPromise;
  unsubComplete();

  assert.strictEqual(completedBgState.status, 'completed', 'Tarefa em background deve concluir mesmo após stopCurrent()');
  assert.strictEqual(completedBgState.completedSteps.length, 2, 'Ambos os passos devem constar em completedSteps');
  assert.strictEqual(backgroundTaskRunner.hasRunningTasks, false, 'hasRunningTasks deve voltar para false ao concluir');
  assert.ok(completionEventPayload?.id === completedBgState.id, 'Evento onTaskCompleted deve ser emitido ao finalizar');
  assert.strictEqual(
    completionSpokenNotice,
    'Auditoria em segundo plano finalizada com sucesso, senhor.',
    'Aviso final deve ser falado via TTS local sem blocos <think>'
  );

  // 3.2 Prova de Checkpoint Resumível + Auto-Retry sem reexecutar tools anteriores!
  toolCallCounts.bg_step_one = 0;
  toolCallCounts.bg_step_two = 0;
  toolCallCounts.bg_step_three = 0;
  backgroundTaskRunner.clearCheckpoint();

  let failPhaseAttempts = 0;
  const failingBgState = await backgroundTaskRunner.startTask({
    goal: 'Executar pipeline de 3 etapas com checkpoint',
    maxRetries: 2,
    retryDelayMs: 30, // curto para teste rápido validando as 2 tentativas extras
    silentCompletionTts: true,
    llmStepGenerator: async (_prompt, state) => {
      if (state.completedSteps.length === 0) {
        return '<tool name="bg_step_one">{"target":"passo1"}</tool>';
      }
      if (state.completedSteps.length === 1) {
        return '<tool name="bg_step_two">{"target":"passo2"}</tool>';
      }
      // Após concluir passo 1 e passo 2, simula queda total do LLM (inicial + 2 retries = 3 tentativas)
      failPhaseAttempts++;
      throw new Error('HTTP 503 LLM temporariamente indisponível');
    },
  });

  assert.strictEqual(failingBgState.status, 'failed', 'Após esgotar auto-retry, tarefa deve ficar com status failed e checkpoint salvo');
  assert.strictEqual(failPhaseAttempts, 3, 'Deve realizar tentativa inicial + 2 auto-retries antes de pausar/falhar');
  assert.strictEqual(failingBgState.completedSteps.length, 2, 'Passos 1 e 2 já concluídos devem estar salvos no checkpoint');
  assert.strictEqual(toolCallCounts.bg_step_one, 1, 'bg_step_one executado apenas 1 vez mesmo durante retries');
  assert.strictEqual(toolCallCounts.bg_step_two, 1, 'bg_step_two executado apenas 1 vez mesmo durante retries');

  // Verifica sincronização no localStorage e no workingMemory
  const persistedCheckpointRaw = mockLocalStorage.getItem(BACKGROUND_TASK_STORAGE_KEY);
  assert.ok(persistedCheckpointRaw, 'BackgroundTaskState deve estar salvo no localStorage');
  const wmSummary = workingMemory.getBackgroundTaskSummary();
  assert.ok(wmSummary && wmSummary.completedStepsCount === 2, 'Resumo do checkpoint deve estar sincronizado no workingMemory');

  // Verifica injeção de [TAREFA INCOMPLETA COM CHECKPOINT] no promptComposer
  const composedWithCheckpoint = promptComposer.compose({ userText: 'continue' });
  assert.ok(
    composedWithCheckpoint.prompt.includes('[TAREFA INCOMPLETA COM CHECKPOINT]'),
    'promptComposer deve injetar [TAREFA INCOMPLETA COM CHECKPOINT]'
  );
  assert.ok(
    composedWithCheckpoint.prompt.includes('bg_step_one') && composedWithCheckpoint.prompt.includes('bg_step_two'),
    'Bloco de checkpoint deve listar todos os completedSteps já concluídos'
  );

  // Agora o Senhor pede para continuar: retoma do checkpoint exato (passo 3) SEM reexecutar passos 1 e 2!
  const resumedState = await backgroundTaskRunner.resumeTask({
    retryDelayMs: 30,
    silentCompletionTts: true,
    llmStepGenerator: async (iterPrompt, state) => {
      assert.ok(iterPrompt.includes('bg_step_one') && iterPrompt.includes('bg_step_two'), 'Prompt de retomada deve conter completedSteps');
      if (state.completedSteps.length === 2) {
        return '<tool name="bg_step_three">{"target":"passo3"}</tool>';
      }
      return 'Pipeline retomado do checkpoint e finalizado no passo 3, senhor.';
    },
  });

  assert.ok(resumedState, 'resumeTask deve retornar o estado retomado');
  assert.strictEqual(resumedState!.status, 'completed', 'Tarefa retomada deve concluir com sucesso');
  assert.strictEqual(resumedState!.completedSteps.length, 3, 'Total final deve ser de 3 completedSteps');
  assert.strictEqual(toolCallCounts.bg_step_one, 1, 'CRÍTICO: bg_step_one NÃO pode ter sido reexecutado na retomada!');
  assert.strictEqual(toolCallCounts.bg_step_two, 1, 'CRÍTICO: bg_step_two NÃO pode ter sido reexecutado na retomada!');
  assert.strictEqual(toolCallCounts.bg_step_three, 1, 'Apenas o passo faltante bg_step_three deve ser executado!');

  // Restaura globais
  ALLOWED_ACTION_TOOLS.delete('bg_step_one');
  ALLOWED_ACTION_TOOLS.delete('bg_step_two');
  ALLOWED_ACTION_TOOLS.delete('bg_step_three');
  global.fetch = originalFetch;
  (global as any).window = originalWindow;
  backgroundTaskRunner.clearCheckpoint();
  mockLocalStorage.clear();

  console.log('  ✓ Tarefa sobrevive ao barge-in (stopCurrent), faz auto-retry e retoma do checkpoint exato sem repetir tools.');

  console.log('\n======================================================================');
  console.log('🎉 PORTÃO DA ETAPA 11 VALIDADO COM 100% DE SUCESSO!');
  console.log('(GEMINI-4-HYDROGEN, FAST-FAIL PIPER TTS 0ms & CHECKPOINT RESUMÍVEL)');
  console.log('======================================================================\n');
}

runStage11Tests().catch((err) => {
  console.error('\n❌ FALHA NO PORTÃO DA ETAPA 11:', err);
  process.exit(1);
});
