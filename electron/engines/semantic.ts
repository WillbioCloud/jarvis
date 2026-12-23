import { EngineError, errorText, identity } from './catalog';
import { localEmbeds, remoteEmbed, type Engine, type MemoryRequest } from './schema';
import { request, vectors } from './providers';

function prompt(m: Engine, text: string, query = false) {
  if (/embeddinggemma/i.test(m.model))
    return (query ? 'task: search result | query: ' : 'title: none | text: ') + text;
  if (/nemotron.*embed/i.test(m.model)) return (query ? 'query: ' : 'passage: ') + text;
  return text;
}

export function cosine(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) throw new EngineError('Dimensões incompatíveis.');
  let dot = 0,
    x = 0,
    y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  const value = dot / Math.sqrt(x * y);
  if (!Number.isFinite(value)) throw new EngineError('Vetor inválido.');
  return value;
}

// Only derived data is replaced. Keep the original vault as the sole source of truth.
export class MemoryIndex {
  private scope = '';
  private rows = new Map<string, { text: string; vector: number[] }>();
  private controller = new AbortController();
  private pending = Promise.resolve();
  reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.rows.clear();
    this.scope = '';
    this.pending = Promise.resolve();
  }
  async search(m: Engine, key: string, data: MemoryRequest) {
    const scope = JSON.stringify([identity(m), data.vault]);
    if (scope !== this.scope) {
      this.reset();
      this.scope = scope;
    }
    const { signal } = this.controller;
    const run = this.pending.then(async () => {
      signal.throwIfAborted();
      const next = new Map<string, { text: string; vector: number[] }>();
      const missing = data.rows.filter((row) => {
        const old = this.rows.get(row.id);
        if (!old || old.text !== row.text) return true;
        next.set(row.id, old);
        return false;
      });
      for (let i = 0; i < missing.length; i += 8) {
        const batch = missing.slice(i, i + 8);
        const out = await vectors(
          m,
          key,
          batch.map((r) => prompt(m, r.text)),
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        );
        signal.throwIfAborted();
        batch.forEach((r, j) => next.set(r.id, { text: r.text, vector: out[j] }));
      }
      this.rows = next;
      if (!data.query || !next.size) return [];
      const [query] = await vectors(
        m,
        key,
        [prompt(m, data.query, true)],
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      );
      signal.throwIfAborted();
      if ([...next.values()].some((r) => r.vector.length !== query.length)) {
        this.rows.clear();
        return [];
      }
      return [...next]
        .map(([id, r]) => ({ id, score: cosine(r.vector, query) }))
        .filter((r) => r.score >= 0.52)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
    });
    this.pending = run.then(
      () => {},
      () => {},
    );
    return run.catch(() => []);
  }
}

export async function download(m: Engine) {
  if (m.provider !== 'ollama' || !Object.values(localEmbeds).includes(m.model))
    throw new EngineError('Download indisponível.');
  const response = await request(
    m,
    '',
    m.base + '/api/pull',
    { model: m.model, stream: false },
    AbortSignal.timeout(1800000),
  );
  if (response.status !== 'success') throw new EngineError('O Ollama não confirmou o download.');
  return m.name + ' disponível no Ollama. Use Testar para validar o modelo.';
}

const examples = [
  ['Onde deixei o automóvel?', 'O carro ficou no estacionamento do mercado.'],
  ['Que bebida prefiro pela manhã?', 'No café da manhã gosto de chá verde.'],
  ['Quando vou ao dentista?', 'A consulta odontológica ficou para terça.'],
  ['Quem cuida das plantas?', 'Marina rega o jardim durante a semana.'],
  ['Qual é minha atividade física?', 'Pratico natação na piscina do clube.'],
  ['Qual o nome do meu cachorro?', 'Meu cão se chama Fubá.'],
  ['Como chego ao trabalho?', 'Vou ao escritório de bicicleta.'],
  ['Onde ficam os livros?', 'Guardo os romances na estante da sala.'],
];

function local(models: Engine[], name: keyof typeof localEmbeds) {
  const m = models.find(
    (x) => x.provider === 'ollama' && x.model === localEmbeds[name] && x.caps.includes('embedding'),
  );
  if (!m) throw new EngineError('Modelo local ausente do catálogo.');
  return m;
}

async function measure(m: Engine) {
  const start = performance.now();
  const docs = await vectors(
    m,
    '',
    examples.map(([, d]) => prompt(m, d)),
  );
  const indexed = performance.now();
  let hits = 0;
  for (const [i, [q]] of examples.entries()) {
    const [query] = await vectors(m, '', [prompt(m, q, true)]);
    const scores = docs.map((row) => cosine(query, row));
    if (scores.every((n, j) => j === i || n < scores[i])) hits++;
  }
  const ms = (performance.now() - indexed) / examples.length;
  let ram = 'RAM indisponível';
  try {
    const response = await fetch(m.base + '/api/ps', { redirect: 'error', signal: AbortSignal.timeout(3000) });
    const running = ((await response.json()) as { models: { name: string; size: number; size_vram: number }[] })
      .models;
    const item = running.find((x) => x.name.toLowerCase() === m.model.toLowerCase());
    if (item && Number.isFinite(item.size - item.size_vram))
      ram = 'RAM estimada ' + Math.round((item.size - item.size_vram) / 1048576) + ' MiB';
  } catch {}
  return (
    m.name +
    ' · acerto em 1º lugar ' +
    hits +
    '/' +
    examples.length +
    ' · carga e índice ' +
    Math.round(indexed - start) +
    ' ms · ' +
    ms.toFixed(1) +
    ' ms/consulta · ' +
    ram
  );
}

export async function benchmark(models: Engine[]) {
  const messages: string[] = [];
  for (const id of ['gemma', 'nemotron'] as const) {
    try {
      const m = local(models, id);
      messages.push(await measure(m));
      await request(m, '', m.base + '/api/embed', { model: m.model, input: [], keep_alive: 0 }).catch(() => {});
    } catch (e) {
      messages.push(id + ' · ' + errorText(e) + ' Confira o download no Ollama.');
    }
  }
  return messages.join('\n');
}

export async function compatibility(models: Engine[], remote: Engine, key: string) {
  if (
    remote.model !== remoteEmbed ||
    remote.base !== 'https://openrouter.ai/api/v1' ||
    !remote.caps.includes('embedding')
  )
    throw new EngineError('O endpoint gratuito do OpenRouter não está configurado.');
  const m = local(models, 'nemotron');
  const input = examples.flatMap(([q, d]) => [prompt(m, q, true), prompt(m, d)]);
  const a = await vectors(m, '', input);
  const b = await vectors(remote, key, input);
  if (a[0].length !== b[0].length)
    return 'Dimensões diferentes (' + a[0].length + ' e ' + b[0].length + '). Reindexação obrigatória.';
  const sims = a.map((v, i) => cosine(v, b[i]));
  const min = Math.min(...sims);
  const mean = sims.reduce((sum, n) => sum + n, 0) / sims.length;
  return (
    sims.length +
    ' frases em português · ' +
    a[0].length +
    ' dimensões · cosseno médio ' +
    mean.toFixed(4) +
    ' · mínimo ' +
    min.toFixed(4) +
    (min < 0.999 ? ' · divergência detectada.' : ' · amostra próxima.') +
    ' A troca sempre recria o índice.'
  );
}
