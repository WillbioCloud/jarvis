import WebSocket from 'ws';
import { EngineCatalog, EngineError } from './catalog';
import { defaults, cheaperLive, type Draft, type Engine, type CheaperModel } from './schema';

export async function cheaperModels(store: EngineCatalog, d: Draft): Promise<CheaperModel[]> {
  const old = d.id ? store.model(d.id) : undefined;
  const key = d.key?.trim() || (!d.clearKey && old?.provider === 'cheaper' ? await store.key(old) : '');
  return fetchCheaperModels(
    key || (await store.connectionKey({ provider: 'cheaper', base: defaults.cheaper, name: 'CheaperInference' })),
  );
}
export async function fetchCheaperModels(key: string): Promise<CheaperModel[]> {
  if (!key) throw new EngineError('Informe a chave do CheaperInference para listar modelos.');
  const response = await fetch(defaults.cheaper + '/models', {
    method: 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new EngineError('Catálogo CheaperInference indisponível · HTTP ' + response.status);
  const { data } = (await response.json()) as {
    data: Array<{
      id: string;
      supported_endpoints?: string[];
      features?: string[];
      supported_parameters?: Record<string, string[]>;
    }>;
  };
  if (!Array.isArray(data)) throw new EngineError('Catálogo inválido.');
  const chat = '/v1/chat/completions';
  return data
    .filter((row) => typeof row.id === 'string' && Array.isArray(row.supported_endpoints))
    .map((row) => ({
      id: row.id,
      endpoints: row.supported_endpoints!,
      tools:
        row.supported_endpoints!.includes(chat) &&
        (row.features?.includes('tool-use') || row.supported_parameters?.[chat]?.includes('tools') || false),
    }))
    .sort((a, b) => Number(cheaperLive(b)) - Number(cheaperLive(a)) || a.id.localeCompare(b.id));
}

export function cheaperDraft(d: Draft, models: CheaperModel[]): Draft {
  const m = models.find((m) => m.id === d.model);
  if (!m) throw new EngineError('Escolha um ID retornado pelo catálogo.');
  if (cheaperLive(m)) return { ...d, caps: ['audio'], audio: ['realtime'] };
  if (!m.endpoints.includes('/v1/chat/completions'))
    throw new EngineError('Endpoint indisponível para esta integração.');
  return { ...d, caps: m.tools ? ['text', 'tools'] : ['text'], audio: undefined };
}

// The published normalized protocol specifies text-message input. No documented
// microphone framing or function result schema. Never interpret deltas as commands.
export async function cheaperSession(
  m: Engine,
  key: string,
  text: string,
  signal: AbortSignal,
  connect = (url: string, headers: Record<string, string>) =>
    new WebSocket(url, { headers, handshakeTimeout: 12000, followRedirects: false }),
) {
  const limit = m.maxSessionUsd ?? 0.1;
  if (
    !key ||
    m.provider !== 'cheaper' ||
    m.base !== defaults.cheaper ||
    !/^[\w./:+@-]{1,240}$/.test(m.model) ||
    m.model.includes('..') ||
    !m.audio?.includes('realtime') ||
    !Number.isFinite(limit) ||
    limit < 0.01 ||
    limit > 25 ||
    Number(limit.toFixed(2)) !== limit
  )
    throw new EngineError('Confira modelo, chave e limite de sessão.');
  signal.throwIfAborted();
  const socket = connect(
    'wss://api.cheaperinference.com/v1/realtime?model=' +
      encodeURIComponent(m.model) +
      '&max_session_usd=' +
      limit.toFixed(2),
    { Authorization: 'Bearer ' + key },
  );
  return new Promise<string>((resolve, reject) => {
    let settled = false,
      created = false,
      answer = '',
      audio = false;
    const expired = 'Sessão encerrada por duração máxima. Inicie outra manualmente.';
    const budget = 'Limite de custo da sessão atingido. Inicie outra manualmente.';
    function finish(error?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
      if (error) reject(new EngineError(error));
      else resolve(answer || (audio ? 'Resposta de áudio recebida.' : 'Resposta concluída.'));
    }
    const timer = setTimeout(() => finish(expired), 13 * 60000);
    const stop = () => finish('Sessão interrompida.');
    signal.addEventListener('abort', stop, { once: true });
    const send = (data: unknown) => socket.send(JSON.stringify(data));
    socket.on('open', () =>
      send({
        type: 'session-update',
        config: { instructions: 'Responda em português. Sem ferramentas ou execução de ações.' },
      }),
    );
    socket.on('message', (raw) => {
      if (settled) return;
      try {
        const e = JSON.parse(raw.toString());
        if (e.type === 'error') {
          const code = e.error?.code || e.code || e.reason;
          return finish(
            code === 'budget_reached'
              ? budget
              : code === 'session_expired'
                ? expired
                : 'O provedor recusou a sessão.',
          );
        }
        if (e.type === 'session-created' && !created) {
          created = true;
          send({ type: 'conversation-item-create', item: { type: 'text-message', role: 'user', text } });
          send({ type: 'response-create' });
        }
        if (!created) return;
        if (e.type === 'audio-delta') audio = true;
        if (e.type === 'text-delta' && typeof e.delta === 'string') answer += e.delta;
        if (e.type === 'response-done')
          finish(e.response?.status && e.response.status !== 'completed' ? 'Resposta incompleta.' : undefined);
      } catch {
        finish('Evento inválido.');
      }
    });
    socket.on('close', (code, reason) =>
      finish(
        reason.toString() === 'budget_reached'
          ? budget
          : /duration|timeout|expired/.test(reason.toString())
            ? expired
            : 'Sessão encerrada antes da resposta · ' + code,
      ),
    );
    socket.on('error', () => finish('Falha na conexão CheaperInference. Confira acesso e saldo.'));
  });
}
