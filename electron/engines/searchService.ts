import { web_search_searxng, web_search_serper, web_search_tavily } from '../tools';
import type { EngineCatalog } from './catalog';
import { searchAdapter, searchEngines } from './schema';
import { optimizeSearchQuery, type SearchResponse } from './webSearch';
import type { OrbDiagnostics } from './orbDiagnostics';

export class SearchService {
  constructor(private store: EngineCatalog, private diagnostics?: OrbDiagnostics) {}

  async search(profile: string, request: string, signal: AbortSignal): Promise<SearchResponse> {
    const start = performance.now();
    const query = optimizeSearchQuery(request);
    const engine = this.store.selected('search', profile);
    const provider = engine && searchAdapter(engine);
    const finish = (status: SearchResponse['status'], results: SearchResponse['results'] = []): SearchResponse => {
      const latencyMs = Math.round(performance.now() - start);
      this.diagnostics?.search(provider, status, results.length, latencyMs);
      return { query, provider: provider ?? null, latencyMs, status, results,
        error: status === 'error' ? 'Pesquisa na web indisponível, senhor.' :
          status === 'cancelled' ? 'Pesquisa cancelada, senhor.' : undefined };
    };
    if (signal.aborted) return finish('cancelled');
    if (!engine || !provider || !query) return finish('error');
    try {
      const builtin = searchEngines.includes(engine);
      const key = provider === 'searxng' ? '' :
        await (builtin ? this.store.connectionKey(engine) : this.store.key(engine));
      signal.throwIfAborted();
      if (provider !== 'searxng' && !key) return finish('error');
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      const reply = provider === 'searxng'
        ? await web_search_searxng(query, 5, false, deadline, builtin ? this.store.searxBase() : engine.base)
        : provider === 'tavily' ? await web_search_tavily(query, 5, deadline, key)
        : await web_search_serper(query, 5, deadline, key);
      deadline.throwIfAborted();
      if (!reply.success) return finish('error');
      const results = reply.data?.hits || [];
      return finish(results.length ? 'results' : 'empty', results);
    } catch {
      return finish(signal.aborted ? 'cancelled' : 'error');
    }
  }
}
