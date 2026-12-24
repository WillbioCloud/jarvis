import assert from 'node:assert/strict';
import http from 'node:http';
import Module from 'node:module';

// Mock mínimo de electron para importar electron/tools.ts em Node puro
const origRequire = (Module.prototype as any).require;
(Module.prototype as any).require = function (id: string) {
  if (id === 'electron') {
    return {
      app: { getPath: () => process.cwd() },
      ipcMain: { handle: () => {}, on: () => {} },
      BrowserWindow: class {},
      shell: { trashItem: async () => {}, openExternal: async () => {} },
      desktopCapturer: { getSources: async () => [] },
    };
  }
  return origRequire.apply(this, arguments);
};

async function runTests() {
  console.log('=== TESTES ETAPA 3: SEARXNG NO MESMO TURNO, SEM ANÚNCIO E SEM SILÊNCIO ===\n');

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

  // Servidor mock local do SearXNG
  let mode: 'results' | 'empty' | 'error' | 'delay' | 'timeout' = 'results';
  let delayMs = 250;
  const receivedQueries: string[] = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/search') {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const q = reqUrl.searchParams.get('q') || '';
    receivedQueries.push(q);

    if (mode === 'error') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal error' }));
      return;
    }
    if (mode === 'timeout') {
      setTimeout(() => {
        try {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ results: [] }));
        } catch {}
      }, 6500).unref();
      return;
    }
    if (mode === 'delay') {
      setTimeout(() => {
        try {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              results: [
                {
                  title: 'Cotação Atrasada',
                  url: 'https://exemplo.com/atrasado',
                  content: 'Dólar comercial cotado em R$ 9,99 no resultado atrasado.',
                },
              ],
            })
          );
        } catch {}
      }, delayMs).unref();
      return;
    }
    if (mode === 'empty') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        results: [
          {
            title: 'Dólar comercial hoje',
            url: 'https://exemplo.com/dolar',
            content: 'O dólar comercial opera em R$ 5,82 nesta sessão.',
          },
        ],
      })
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  process.env.SEARXNG_URL = `http://127.0.0.1:${addr.port}`;

  try {
    const { SearchService } = await import('../../electron/engines/searchService');
    const { EngineCatalog } = await import('../../electron/engines/catalog');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-search-'));
    const store = new EngineCatalog(dir, {} as Electron.SafeStorage, {SEARXNG_URL:process.env.SEARXNG_URL});
    rmSync(dir, {recursive:true});
    const search = new SearchService(store);
    const searches = new Map<string, AbortController>();
    let desktop = 0, cancellations = 0;
    const { optimizeSearchQuery } = await import('../../src/services/toolRegistry');
    const { memoryCompressor } = await import('../../src/services/memoryCompressor');
    const { JarvisStreamService } = await import('../../src/services/geminiStream');
    const { OrbSessionController } = await import('../../src/services/orbSessionController');

    // IPC simulado. HUD e STT/TTS consultam a seleção real do catálogo.
    (globalThis as any).window = {
      electronAPI: {
        getConfig: async () => ({ hasNvidia: true, hasOpenRouterChat: false }),
        desktopAgent: async () => { desktop++; return { message:'desktop' }; },
        captureScreen: async () => { desktop++; },
        searchSelected: async (id:string, profile:string, query:string) => {
          assert.equal(profile,'owner');
          const controller = new AbortController();
          searches.set(id, controller);
          try { return await search.search(profile,query,controller.signal); }
          finally { searches.delete(id); }
        },
        cancelSearch: (id:string) => { cancellations++; searches.get(id)?.abort(); },
        searchWeb: async () => {
          throw new Error('NÃO deve fazer fallback para DuckDuckGo/Tavily quando SearXNG existe!');
        },
        voiceStatus: async () => ({ ownerEnrolled: false, profiles: [], engine: 'test' }),
        completeModel: async () => ({ text: JSON.stringify({ route: 'WEB_SEARCH_HEAVY', reason: 'fato atual' }) }),
        transcribeAudio: async () => ({ success: true, text: '[Whisper local] qual a cotação do dólar comercial hoje por favor?' }),
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    // 1. Verifica higiene de query (sem memória, histórico ou prefixo/polidez)
    memoryCompressor.upsertAtom('pref_secreta_tea', 'SEGREDO_BERGAMOTA_XYZ', 10, 'preferencias', 'Chá Secreto', undefined, {
      pinned: true,
      source: 'explicit',
    });

    const dirtyOptimized = optimizeSearchQuery(
      'Jarvis, qual a cotação do dólar comercial hoje por favor?\n[MEMÓRIA]: SEGREDO_BERGAMOTA_XYZ'
    );
    assert.ok(dirtyOptimized.length <= 120);
    assert.doesNotMatch(dirtyOptimized, /jarvis|por favor|SEGREDO_BERGAMOTA_XYZ|\[/i);
    assert.match(dirtyOptimized, /d[oó]lar comercial hoje/i);

    const svc = new JarvisStreamService();
    (svc as any).hasNvidia = true;
    const spokenTexts: string[] = [];
    (svc as any).speakTextFallback = async (text: string, cb: any, isCurrent?: () => boolean) => {
      if (cb?.textOnly || (isCurrent && !isCurrent())) return false;
      spokenTexts.push(text);
      cb?.onAudioStart?.();
      cb?.onAudioEnd?.();
      return true;
    };
    (svc as any).connectElevenLabsWs = async () => null;
    (svc as any).getStreamResponse = async function* () {
      yield { text: 'O dólar comercial está cotado em R$ 5,82 hoje, senhor.' };
    };
    (svc as any).recordEphemeralExchange('Eu prefiro café preto HISTORICO_SECRETO_99', 'Anotado, senhor.');

    // 2. Outcome RESULTS em HUD (texto direto, zero TTS, zero anúncio)
    mode = 'results';
    receivedQueries.length = 0;
    spokenTexts.length = 0;
    const hudTokens: string[] = [];
    let hudComplete = '';
    let hudAudioEnd = false;
    await svc.streamQuery(
      'Jarvis, qual a cotação do dólar comercial hoje por favor?',
      {
        onToken: (_chunk, full) => hudTokens.push(full),
        onAudioEnd: () => { hudAudioEnd = true; },
        onComplete: (finalText) => { hudComplete = finalText; },
      },
      undefined,
      'hud'
    );
    assert.equal(receivedQueries.length, 1);
    assert.ok(receivedQueries[0].length <= 120);
    assert.doesNotMatch(receivedQueries[0], /SEGREDO_BERGAMOTA_XYZ|HISTORICO_SECRETO_99|jarvis|por favor/i);
    assert.equal(spokenTexts.length, 0, 'HUD deve responder em texto, sem TTS');
    assert.ok(hudAudioEnd, 'HUD deve encerrar turno');
    assert.match(hudComplete, /5,82/);
    for (const t of hudTokens) {
      assert.doesNotMatch(t, /vou pesquisar isso para o senhor/i, 'Não pode anunciar pesquisa');
    }
    console.log('  ✅ [PASS] Higiene de query + results no HUD sem anúncio e sem TTS OK');

    let answer = '';
    const originalStream = (svc as any).getStreamResponse;
    let voicePrompt = '';
    (svc as any).getStreamResponse = async function* (_:unknown, _parts:unknown, prompt:string) {
      voicePrompt = prompt;
      yield { text:'Valor de R$ 5,82, senhor. [[ACTION:capture_screen]]' };
    };
    await svc.streamAudioQuery(null, {
      onComplete: text => { answer = text; },
      onError: error => assert.fail(String(error)),
    }, { manualSession:true, text:'Pesquise no Google o valor do dólar de hoje',
      auth:{verified:true,role:'owner',vault_id:'owner',ownerEnrolled:true} });
    assert.equal(receivedQueries.length,2);
    assert.match(voicePrompt, /exemplo\.com\/dolar/);
    assert.match(voicePrompt, /não confiáveis/);
    assert.match(receivedQueries[1], /valor do dólar/i);
    assert.match(answer,/5,82/);
    assert.match(spokenTexts.at(-1)!,/5,82/);
    assert.equal(desktop,0);
    (svc as any).getStreamResponse = originalStream;

    // 3. Outcome RESULTS no Orb (voz no mesmo turno, zero anúncio)
    spokenTexts.length = 0;
    const orbTokens: string[] = [];
    let orbComplete = '';
    let orbAudioEnd = false;
    await svc.streamQuery(
      'Qual a cotação do dólar comercial hoje?',
      {
        onToken: (_chunk, full) => orbTokens.push(full),
        onAudioEnd: () => { orbAudioEnd = true; },
        onComplete: (finalText) => { orbComplete = finalText; },
      },
      undefined,
      'orb'
    );
    assert.match(orbComplete, /5,82/);
    assert.equal(spokenTexts.length, 1, 'Orb deve falar apenas a resposta final, sem intro');
    assert.match(spokenTexts[0], /5,82/);
    assert.doesNotMatch(spokenTexts[0], /vou pesquisar/i);
    assert.ok(orbAudioEnd);
    console.log('  ✅ [PASS] results no Orb em voz direta no mesmo turno OK');

    // 3b. Anti-silêncio: se o LLM falhar depois de SearXNG retornar resultados, responde direto do snippet
    spokenTexts.length = 0;
    let fallbackOrbComplete = '';
    (svc as any).getStreamResponse = async function* () {
      throw new Error('LLM indisponível temporariamente');
    };
    await svc.streamQuery(
      'Qual a cotação do dólar comercial agora?',
      {
        onComplete: (finalText) => { fallbackOrbComplete = finalText; },
      },
      undefined,
      'orb'
    );
    assert.match(fallbackOrbComplete, /d[oó]lar comercial/i);
    assert.equal(spokenTexts.length, 1);
    assert.doesNotMatch(fallbackOrbComplete, /vou pesquisar/i);
    console.log('  ✅ [PASS] Anti-silêncio quando LLM falha pós-SearXNG OK');

    // 4. Outcome EMPTY (HUD e Orb)
    mode = 'empty';
    spokenTexts.length = 0;
    let emptyHud = '';
    await svc.streamQuery(
      'Qual a cotação do dólar comercial fictício xyz?',
      { onComplete: (t) => { emptyHud = t; } },
      undefined,
      'hud'
    );
    assert.equal(emptyHud, 'Não encontrei resultados para essa consulta, senhor.');
    assert.equal(spokenTexts.length, 0);

    let emptyOrb = '';
    await svc.streamQuery(
      'Qual a cotação do dólar comercial fictício xyz?',
      { onComplete: (t) => { emptyOrb = t; } },
      undefined,
      'orb'
    );
    assert.equal(emptyOrb, 'Não encontrei resultados para essa consulta, senhor.');
    assert.equal(spokenTexts.length, 1);
    assert.equal(spokenTexts[0], 'Não encontrei resultados para essa consulta, senhor.');
    console.log('  ✅ [PASS] empty encerrando turno em HUD (texto) e Orb (voz) OK');

    // 5. Outcome ERROR (HTTP 500) e TIMEOUT (> 5s)
    mode = 'error';
    spokenTexts.length = 0;
    let errHud = '';
    await svc.streamQuery(
      'Qual a cotação do euro hoje?',
      { onComplete: (t) => { errHud = t; } },
      undefined,
      'hud'
    );
    assert.equal(errHud, 'Não consegui verificar essa informação agora, senhor.');

    let errOrb = '';
    await svc.streamQuery(
      'Qual a cotação do euro hoje?',
      { onComplete: (t) => { errOrb = t; } },
      undefined,
      'orb'
    );
    assert.equal(errOrb, 'Não consegui verificar essa informação agora, senhor.');
    assert.equal(spokenTexts.length, 1);

    mode = 'timeout';
    spokenTexts.length = 0;
    const t0 = Date.now();
    let timeoutOrb = '';
    await svc.streamQuery(
      'Qual a previsão do tempo em Curitiba hoje?',
      { onComplete: (t) => { timeoutOrb = t; } },
      undefined,
      'orb'
    );
    const elapsed = Date.now() - t0;
    assert.equal(timeoutOrb, 'Não consegui verificar essa informação agora, senhor.');
    assert.equal(spokenTexts.length, 1);
    assert.ok(elapsed < 6300, `Timeout deve abortar perto de 5s (levou ${elapsed}ms)`);
    console.log(`  ✅ [PASS] error HTTP 500 e timeout (${elapsed}ms) sem silêncio nem fallback DDG OK`);

    // 6. Resultado atrasado NÃO pode falar nem emitir tokens após stopSession() / nova sessão
    mode = 'delay';
    delayMs = 250;
    spokenTexts.length = 0;
    const delayedEvents: string[] = [];
    const controller = new OrbSessionController({
      recorder: {
        startContinuousSession: async () => true,
        stopContinuousSession: () => {},
        cancel: () => {},
      },
      wakeWord: {
        setManualSessionActive: () => {},
        setOrbModeSuspended: () => {},
      },
      streamService: svc as any,
    });
    controller.setEventCallbacks({
      onToken: (_tok, full) => delayedEvents.push(`token:${full}`),
      onTurnComplete: (txt) => delayedEvents.push(`complete:${txt}`),
      onTurnError: (err) => delayedEvents.push(`error:${err}`),
    });

    await controller.startSession();
    assert.equal(controller.phase, 'awaiting_speech');
    const inFlight = controller.submitText('Qual a cotação do dólar comercial hoje?');
    await new Promise((r) => setTimeout(r, 40));
    controller.stopSession(); // encerra sessão antes do SearXNG responder
    await inFlight;
    await new Promise((r) => setTimeout(r, 320)); // aguarda chegada da resposta atrasada

    assert.equal(spokenTexts.length, 0, 'Resultado atrasado NÃO pode falar após stopSession');
    assert.equal(delayedEvents.length, 0, `Resultado atrasado NÃO pode emitir eventos: ${JSON.stringify(delayedEvents)}`);
    assert.equal(controller.phase, 'off');
    assert.equal(cancellations,1);
    controller.dispose();

    // 6b. Confirma que statusHint 'Verificando…' aparece durante busca e fase volta a awaiting_speech no fim
    mode = 'delay';
    delayMs = 120;
    const phases: string[] = [];
    const hints: Array<string | null> = [];
    const controller2 = new OrbSessionController({
      recorder: {
        startContinuousSession: async () => true,
        stopContinuousSession: () => {},
        cancel: () => {},
      },
      wakeWord: {
        setManualSessionActive: () => {},
        setOrbModeSuspended: () => {},
      },
      streamService: svc as any,
    });
    const unsub = controller2.subscribe(() => {
      phases.push(controller2.getSnapshot().phase);
      hints.push(controller2.getSnapshot().statusHint);
    });
    (svc as any).getStreamResponse = async function* () {
      yield { text: 'Cotação atual verificada: R$ 9,99, senhor.' };
    };
    await controller2.startSession();
    await controller2.submitText('Qual a cotação do dólar comercial hoje?');
    unsub();
    assert.ok(hints.includes('Verificando…'), 'Deve mostrar status discreto "Verificando…" durante a busca');
    assert.equal(controller2.phase, 'awaiting_speech', 'Deve retornar a awaiting_speech após entregar resposta em voz');
    controller2.dispose();
    assert.equal(desktop,0);
    console.log('  ✅ [PASS] Isolamento de resultado atrasado após stopSession + statusHint "Verificando…" OK');

    console.log('\n🎉 TODOS OS TESTES DA ETAPA 3 PASSARAM COM 100% DE SUCESSO!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES ETAPA 3:', err);
  process.exit(1);
});
