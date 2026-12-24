import { EngineCatalog, EngineError, parseConnection } from './catalog';
import { fetchCheaperModels } from './cheaper';
import { geminiAudio, geminiProtocol } from './schema';
import { cheaperLive, isRouter, routerProtocol, type ConnectionDraft, type Discovery, type Cap, type Provider } from './schema';

function label(x: unknown) {
  return typeof x === 'string'
    ? x
        .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .slice(0, 100)
    : '';
}
function limit(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 100000000 ? n : undefined;
}
function model(p: Provider, row: Record<string, any>): Discovery | undefined {
  const raw = p === 'ollama' ? row.model || row.name : p === 'gemini' ? row.name : row.id;
  if (typeof raw !== 'string') return;
  const id = p === 'gemini' ? raw.replace(/^models\//, '') : raw;
  if (!/^[\w./:+@-]{1,240}$/.test(id) || id.includes('..')) return;
  const caps: Cap[] = [];
  const contains = (a: unknown, s: string) => Array.isArray(a) && a.includes(s);
  const input = row.architecture?.input_modalities ?? row.input_modalities;
  const output = row.architecture?.output_modalities ?? row.output_modalities;
  const methods = row.supportedGenerationMethods ?? (p==='gemini' ? row.supportedActions : undefined);
  const bidi = Array.isArray(methods) && methods.some(method=>/^bidiGenerateContent$/i.test(method));
  const modality = (values:unknown, kind:string) => Array.isArray(values) &&
    values.some(value=>String(value).toLowerCase()===kind);
  const out=row.outputModalities ?? output;
  const audioIn=modality(row.inputModalities ?? input,'audio');
  let audioProtocol: Discovery['audioProtocol'];
  if (p==='gemini' && bidi) {
    audioProtocol='gemini_pending';
    if (audioIn && modality(out,'audio')) audioProtocol='gemini_bidi_pending';
    else if (audioIn && modality(out,'text')) audioProtocol='gemini_transcribe';
  }
  const protocol=geminiProtocol({provider:p,model:id,audioProtocol});
  if (contains(output, 'text') || contains(methods, 'generateContent')) caps.push('text');
  if (contains(row.supported_parameters, 'tools') || contains(row.capabilities, 'tools')) caps.push('tools');
  if (contains(input, 'image')) caps.push('vision');
  if (contains(input, 'audio') || contains(output, 'audio')) caps.push('audio');
  if (
    contains(methods, 'embedContent') ||
    contains(output, 'embeddings') ||
    contains(row.capabilities, 'embedding')
  )
    caps.push('embedding');
  return {
    id,
    name: label(p === 'gemini' ? row.displayName : row.name) || label(id),
    owner: label(row.owned_by || row.details?.family || id.split('/').slice(0, -1).join('/')),
    ...(protocol ? geminiAudio(protocol) : {caps}),
    contextWindow: limit(row.context_window ?? row.context_length ?? row.inputTokenLimit),
    maxOutput: limit(row.max_output_tokens ?? row.top_provider?.max_completion_tokens ?? row.outputTokenLimit),
    unavailable: (p === 'local' || p === 'ollama') && /[:-]cloud$/i.test(id),
  };
}

function routerAudio(row: Record<string, any>, item: Discovery, source: 'all'|'stt'|'tts'|'ws') {
  const has = (values: any, type: string) =>
    Array.isArray(values) && values.some(v => (v?.type ?? v) === type);
  const input = row.architecture?.input_modalities ?? row.input_modalities;
  const output = row.architecture?.output_modalities ?? row.output_modalities;
  const known = routerProtocol({provider:'openai',base:'https://openrouter.ai/api/v1',model:item.id});
  const schema = Array.isArray(row.endpoints) && row.endpoints.find((e:any) =>
    ['inworld_stt','inworld_tts'].includes(e?.event_schema))?.event_schema;
  const protocol = known || (source === 'ws' ? schema || 'openrouter_realtime' : undefined);
  let direction: 'stt'|'tts'|'realtime'|undefined;
  if (protocol === 'inworld_stt') direction = 'stt';
  else if (protocol === 'inworld_tts') direction = 'tts';
  else if (source === 'stt' || source === 'tts') direction = source;
  else if (has(output,'transcription')) direction = 'stt';
  else if (has(output,'speech')) direction = 'tts';
  else if (source === 'ws') {
    if (has(input,'audio') && has(output,'audio')) direction = 'realtime';
    else if (has(input,'audio') && has(output,'text')) direction = 'stt';
    else if (has(input,'text') && has(output,'audio')) direction = 'tts';
    else return undefined;
  }
  if (direction) {
    item.caps = ['audio'];
    item.audio = [direction];
    item.audioProtocol = protocol;
  }
  return item;
}

export async function discover(store: EngineCatalog, d: ConnectionDraft, checkOnly = false): Promise<Discovery[]> {
  const p = parseConnection(d);
  const key = await store.connectionKey(d);
  try {
    if (p.provider === 'cheaper')
      return (await fetchCheaperModels(key)).map((m) => {
        const live = cheaperLive(m);
        const chat = m.endpoints.includes('/v1/chat/completions');
        return {
          id: m.id,
          name: label(m.id),
          caps: live ? ['audio'] : chat ? (m.tools ? ['text', 'tools'] : ['text']) : [],
          audio: live ? ['realtime'] : undefined,
          unavailable: !chat && !live,
        };
      });
    const headers: Record<string, string> = { Accept: 'application/json' };
    const gemini = p.provider === 'gemini';
    if (key) {
      if (gemini) headers['x-goog-api-key'] = key;
      else headers.Authorization = 'Bearer ' + key;
    }
    const signal = AbortSignal.timeout(20000);
    const url = new URL(p.base + (p.provider === 'ollama' ? '/api/tags' : '/models'));
    const found = new Map<string, Discovery>();
    const router = isRouter(p);
    if (router) url.searchParams.set('output_modalities', 'all');
    const add = (row: any, source: 'all'|'stt'|'tts'|'ws') => {
      if (!row || typeof row !== 'object') return;
      const m = model(p.provider, row);
      if (!m || (key && [m.id,m.name,m.owner].some(s => s?.includes(key)))) return;
      const item = router ? routerAudio(row, m, source) : m;
      if (item) found.set(item.id, item);
    };
    const pages = new Set<string>();
    if (gemini) url.searchParams.set('pageSize', checkOnly ? '1' : '100');
    while (true) {
      const res = await fetch(url.href, { method: 'GET', headers, signal, redirect: 'error' });
      if (!res.ok) {
        const reason: Record<number, string> = {
          401: 'Confira a chave.',
          403: 'Acesso negado. Confira as permissões da chave.',
          404: 'Confira a URL base ou adicione um ID manualmente.',
          429: 'Limite de solicitações atingido. Tente mais tarde.',
        };
        throw new EngineError(
          'HTTP ' + res.status + ' · ' + (reason[res.status] || 'O provedor não retornou o catálogo.'),
        );
      }
      const body = await res.json();
      const rows = gemini || p.provider === 'ollama' ? body?.models : body?.data;
      if (!Array.isArray(rows))
        throw new EngineError('Formato de catálogo incompatível. Confira a URL e o protocolo.');
      for (const row of rows) add(row, 'all');
      const token = gemini && body.nextPageToken;
      if (checkOnly || !token) break;
      if (typeof token !== 'string' || pages.has(token) || pages.size >= 100)
        throw new EngineError('Paginação inválida no catálogo.');
      pages.add(token);
      url.searchParams.set('pageToken', token);
    }
    if (router && !checkOnly) {
      const catalogs = [
        ['stt', '/api/v1/audio/transcriptions/models'],
        ['tts', '/api/v1/audio/speech/models'],
        ['ws', '/api/alpha/realtime/models'],
      ] as const;
      // Alpha access varies by key. Keep the public results on partial failures.
      const lists = await Promise.allSettled(catalogs.map(async ([,path]) => {
        const res = await fetch(new URL(path, url).href, {method:'GET', headers, signal, redirect:'error'});
        if (!res.ok) throw Error();
        const data = (await res.json())?.data;
        if (!Array.isArray(data)) throw Error();
        return data;
      }));
      lists.forEach((list,i) => {
        if (list.status === 'fulfilled') for (const row of list.value) add(row, catalogs[i][0]);
        else console.warn('[OpenRouter] Catálogo de áudio indisponível', catalogs[i][0]);
      });
    }
    return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
  } catch (e) {
    if (e instanceof EngineError) throw e;
    if (e instanceof Error && e.name === 'TimeoutError')
      throw new EngineError('Tempo de conexão esgotado. Confira o servidor.');
    throw new EngineError('Sem acesso ao catálogo. Confira a URL, a rede e o protocolo.');
  }
}
