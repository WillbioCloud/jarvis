import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { SystemOneEngine } from '../../electron/systemOne';
import { LoggerService } from '../../electron/log';
import { StreamSentenceSplitter } from '../../src/services/streamSplitter';
import { sanitizeForTts } from '../../src/services/ttsSink';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import { selfKnowledgeService } from '../../src/services/persona/selfKnowledge';
import { jarvisStreamService, extractActionTags } from '../../src/services/geminiStream';

async function runStage12Tests() {
  console.log('======================================================================');
  console.log('🧪 VALIDAÇÃO DO PORTÃO OFICIAL — ETAPA 12');
  console.log('(NVIDIA NIM FREE ENDPOINTS MoE, ROTEAMENTO SISTEMA 1 & REDAÇÃO NVAPI)');
  console.log('======================================================================\n');

  // -------------------------------------------------------------------------
  // TESTE 1: Roteamento Dinâmico MoE no Sistema 1 e selectVisionModel()
  // -------------------------------------------------------------------------
  console.log('--- TESTE 1: Roteamento MoE Sistema 1 para os 4 Modelos NVIDIA NIM ---');
  const engine = new SystemOneEngine();

  const fastDecision = await engine.selectOptimalModel('Olá Jarvis, tudo bem agora?');
  assert.strictEqual(fastDecision.taskProfile, 'fast_voice_chat');
  assert.strictEqual(fastDecision.primaryModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.strictEqual(fastDecision.recommendedMaxTokens, 1024);

  const quickDecision = await engine.selectOptimalModel('Sim, confirmo.');
  assert.strictEqual(quickDecision.taskProfile, 'quick_classification');
  assert.strictEqual(quickDecision.primaryModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');

  const heavyDecision = await engine.selectOptimalModel(
    'Refatore a arquitetura TypeScript e revise as queries SQL do fluxo de caixa financeiro'
  );
  assert.strictEqual(heavyDecision.taskProfile, 'code_architecture');
  assert.strictEqual(heavyDecision.primaryModel, 'moonshotai/kimi-k3.1-pro');
  assert.strictEqual(heavyDecision.recommendedMaxTokens, 4096);
  assert.strictEqual(heavyDecision.recommendedTemperature, 0.3);

  const cogDecision = await engine.selectOptimalModel(
    'Planeje os próximos marcos estratégicos dos meus projetos ativos'
  );
  assert.strictEqual(cogDecision.taskProfile, 'cognitive_reflection');
  assert.strictEqual(cogDecision.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.strictEqual(cogDecision.recommendedMaxTokens, 2560);

  const creativeDecision = await engine.selectOptimalModel(
    'Crie uma receita detalhada de risoto com notas de culinária italiana'
  );
  assert.strictEqual(creativeDecision.taskProfile, 'creative_writing');
  assert.strictEqual(creativeDecision.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.ok(
    creativeDecision.fallbackModels.includes('mistralai/mistral-large-4'),
    'mistralai/mistral-large-4 deve estar nos fallbacks estruturados'
  );

  const visionDecision = engine.selectVisionModel();
  assert.strictEqual(visionDecision.primaryModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.deepStrictEqual(visionDecision.fallbackModels, ['mistralai/mistral-large-4']);

  // Valida atualização de selfKnowledge e memoryCompressor
  const snapshot = selfKnowledgeService.getSnapshot();
  assert.ok(
    snapshot.operationalStatus.activeProvider.includes('NVIDIA NIM MoE'),
    'selfKnowledge deve mencionar NVIDIA NIM MoE'
  );
  const iaAtom = memoryCompressor.getAllAtoms().find((a) => a.k === 'arquitetura_ia');
  assert.ok(iaAtom, 'Átomo arquitetura_ia deve existir no memoryCompressor');
  console.log('  ✓ Roteamento Sistema 1 MoE, selectVisionModel() e metadados de persona validados.');

  // -------------------------------------------------------------------------
  // TESTE 2: Segurança — Redação nvapi-... no LoggerService e Zero Exposição ao Renderer
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 2: Segurança (Redação nvapi-... e Isolamento de NVIDIA_API_KEY) ---');
  const prevNvidiaEnv = process.env.NVIDIA_API_KEY;
  const fakeNvapi = 'nvapi-SecretTestToken_987654321ABCDEF';
  process.env.NVIDIA_API_KEY = fakeNvapi;

  const logger = LoggerService.getInstance();
  logger.refreshSecretPatterns();

  const redactedDirect = logger.redact(`Falha ao autenticar chave nvapi-OtherFakeKey_123456 no endpoint`);
  assert.ok(!redactedDirect.includes('nvapi-OtherFakeKey_123456'), 'Qualquer padrão nvapi-... deve ser redigido');
  assert.ok(redactedDirect.includes('nvapi-[REDACTED]'), 'Deve substituir por nvapi-[REDACTED]');

  const redactedEnvSecret = logger.redact(`Header enviado com ${fakeNvapi} e Bearer ${fakeNvapi}`);
  assert.ok(!redactedEnvSecret.includes(fakeNvapi), 'Valor exato de NVIDIA_API_KEY jamais deve permanecer nos logs');

  // Garante por inspeção estrutural que main.ts e preload.ts nunca expõem nvidiaApiKey ao renderer
  const mainSrc = fs.readFileSync(path.resolve(__dirname, '../../electron/main.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../../electron/preload.ts'), 'utf8');
  assert.ok(mainSrc.includes('hasNvidia:'), 'main.ts deve expor hasNvidia booleano');
  assert.ok(!/nvidiaApiKey\s*:/.test(mainSrc), 'main.ts NUNCA deve incluir nvidiaApiKey no payload IPC');
  assert.ok(!/nvidiaApiKey/.test(preloadSrc), 'preload.ts NUNCA deve tipar/expor nvidiaApiKey');

  if (prevNvidiaEnv === undefined) delete process.env.NVIDIA_API_KEY;
  else process.env.NVIDIA_API_KEY = prevNvidiaEnv;
  logger.refreshSecretPatterns();
  console.log('  ✓ Redação nvapi-... e isolamento estrito de NVIDIA_API_KEY no Main Process validados.');

  // -------------------------------------------------------------------------
  // TESTE 3: Prioridade streamFromNvidia, Visão Multimodal, <think>, reasoning_content e Fallback Ollama
  // -------------------------------------------------------------------------
  console.log('\n--- TESTE 3: Prioridade NVIDIA NIM, Visão Multimodal, <think> & Fallback Ollama ---');

  const originalWindow = (global as any).window;
  let apinexCalled = false;
  let capturedNvidiaPayloads: any[] = [];

  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({
        hasNvidia: true,
        nvidiaDefaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        nvidiaFastModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        nvidiaHeavyModel: 'moonshotai/kimi-k3.1-pro',
        nvidiaStructuredModel: 'mistralai/mistral-large-4',
        apinexApiKey: 'mock-apinex-key',
      }),
      streamNvidia: (payload: any, onChunk: (chunk: any) => void) => {
        capturedNvidiaPayloads.push(payload);
        setTimeout(() => {
          onChunk({ reasoning: 'Avaliando captura de tela e raciocínio MoE...' });
          onChunk({ text: '<thi' });
          onChunk({ text: 'nk>Raciocínio interno sigiloso.</think>Análise concluída' });
          onChunk({ text: ' via NVIDIA NIM, senhor.' });
          onChunk({ done: true });
        }, 10);
        return () => {};
      },
      streamApinex: (_payload: any, onChunk: (chunk: any) => void) => {
        apinexCalled = true;
        onChunk({ text: 'Resposta Apinex' });
        onChunk({ done: true });
        return () => {};
      },
    },
  };

  (jarvisStreamService as any).modelCooldownUntil = {};
  (jarvisStreamService as any).hasNvidia = true;
  (jarvisStreamService as any).apinexApiKey = 'mock-apinex-key';

  // 3.1 Turno de texto com Kimi K3.1 Pro priorizado sobre Apinex
  let collectedText = '';
  const textGen = (jarvisStreamService as any).getStreamResponse(
    null,
    [{ role: 'user', parts: [{ text: 'Refatore esse algoritmo TypeScript' }] }],
    'Refatore esse algoritmo TypeScript',
    4096,
    'moonshotai/kimi-k3.1-pro'
  );
  for await (const chunk of textGen) {
    collectedText += chunk.text;
  }

  assert.strictEqual(apinexCalled, false, 'Apinex NÃO deve ser chamado quando NVIDIA NIM responde com sucesso');
  assert.strictEqual(capturedNvidiaPayloads[0].model, 'moonshotai/kimi-k3.1-pro');
  assert.strictEqual(collectedText.trim(), 'Análise concluída via NVIDIA NIM, senhor.');
  assert.ok(!collectedText.includes('Raciocínio interno'), '<think> deve ser removido durante o streamFromNvidia');
  assert.ok(!collectedText.includes('Avaliando captura'), 'reasoning_content nunca deve vazar no texto falado');
  assert.ok((jarvisStreamService as any).lastReasoningTimestamp > 0, 'reasoning_content deve atualizar timestamp');

  // 3.2 Turno multimodal Vision (hasImage === true) convertendo inlineData para image_url
  const visionGen = (jarvisStreamService as any).getStreamResponse(
    null,
    [
      {
        role: 'user',
        parts: [
          { text: 'O que há na minha tela?' },
          { inlineData: { mimeType: 'image/jpeg', data: 'FAKE_BASE64_SCREENSHOT' } },
        ],
      },
    ],
    'O que há na minha tela?',
    2560,
    'nvidia/nemotron-3.5-lightning-30b-a3b'
  );
  let visionOut = '';
  for await (const chunk of visionGen) {
    visionOut += chunk.text;
  }
  assert.strictEqual(capturedNvidiaPayloads.length, 2);
  assert.strictEqual(
    capturedNvidiaPayloads[1].model,
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'Turnos com imagem devem priorizar nvidia/nemotron-3.5-super-vl-120b-a12b'
  );
  const lastMsg = capturedNvidiaPayloads[1].messages[capturedNvidiaPayloads[1].messages.length - 1];
  assert.ok(Array.isArray(lastMsg.content), 'Payload multimodal deve usar content como array OpenAI/NVIDIA');
  assert.ok(
    lastMsg.content.some(
      (p: any) => p.type === 'image_url' && p.image_url?.url === 'data:image/jpeg;base64,FAKE_BASE64_SCREENSHOT'
    ),
    'Captura inlineData deve ser convertida em image_url data:image/jpeg;base64,...'
  );
  assert.ok(visionOut.includes('NVIDIA NIM, senhor.'), 'Visão multimodal deve retornar síntese limpa');

  // 3.3 Limpeza adicional de <think> no StreamSentenceSplitter e sanitizeForTts
  const splitter = new StreamSentenceSplitter((s) => extractActionTags(s));
  const sp1 = splitter.push('<think>Calculando...</think>Sistema operacional estável. ');
  assert.strictEqual(sp1.readySentences[0], 'Sistema operacional estável.');
  const ttsClean = sanitizeForTts('<think>Teste interno</think>São 10:30, senhor.');
  assert.strictEqual(ttsClean, 'São 10 horas e 30 minutos, senhor.');

  // 3.4 Fallback total de nuvem (NVIDIA falha + demais provedores ausentes/falham) -> Ollama gemma4:e2b
  let ollamaFallbackCalled = false;
  (jarvisStreamService as any).apinexApiKey = '';
  (jarvisStreamService as any).geminiKey = '';
  (jarvisStreamService as any).cloudflareApiToken = '';
  (jarvisStreamService as any).openaiKey = '';
  (jarvisStreamService as any).huggingFaceKey = '';
  (jarvisStreamService as any).modelCooldownUntil = {};

  (global as any).window = {
    electronAPI: {
      getConfig: async () => ({ hasNvidia: true }),
      streamNvidia: (_payload: any, onChunk: (chunk: any) => void) => {
        setTimeout(() => onChunk({ error: 'NVIDIA NIM HTTP 503: Service Unavailable' }), 5);
        return () => {};
      },
      generateOllama: async (_prompt: string, opts?: any) => {
        ollamaFallbackCalled = true;
        assert.strictEqual(opts?.model, 'gemma4:e2b', 'Contingência offline deve acionar gemma4:e2b');
        return { success: true, text: 'Contingência Ollama gemma4:e2b operacional, senhor.' };
      },
    },
  };

  let ollamaRes = '';
  const fallbackGen = (jarvisStreamService as any).getStreamResponse(
    null,
    [{ role: 'user', parts: [{ text: 'Teste queda total' }] }],
    'Teste queda total',
    512,
    'nvidia/nemotron-3.5-lightning-30b-a3b'
  );
  for await (const chunk of fallbackGen) {
    ollamaRes += chunk.text;
  }
  assert.strictEqual(ollamaFallbackCalled, true, 'Deve cair graciosamente para Ollama gemma4:e2b na falha total de nuvem');
  assert.ok(ollamaRes.includes('Ollama gemma4:e2b'));

  // Restaura globais
  (global as any).window = originalWindow;
  (jarvisStreamService as any).modelCooldownUntil = {};
  (jarvisStreamService as any).hasNvidia = false;

  console.log('  ✓ Prioridade NVIDIA NIM, visão multimodal, supressão <think> e fallback Ollama validados.');

  console.log('\n======================================================================');
  console.log('🎉 PORTÃO DA ETAPA 12 VALIDADO COM 100% DE SUCESSO!');
  console.log('(NVIDIA NIM MoE, SISTEMA 1, REDAÇÃO NVAPI & CONTINGÊNCIA OLLAMA)');
  console.log('======================================================================\n');
}

runStage12Tests().catch((err) => {
  console.error('\n❌ FALHA NO PORTÃO DA ETAPA 12:', err);
  process.exit(1);
});
