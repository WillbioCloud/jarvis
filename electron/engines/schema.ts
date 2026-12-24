export const roles = {
  planner: 'Planejador',
  fast: 'Resposta rápida',
  heavy: 'Pesado',
  verifier: 'Verificador',
  consolidator: 'Consolidador',
  vision: 'Visão',
  stt: 'STT · transcrição',
  tts: 'TTS · síntese',
  realtime: 'Tempo real',
  embedding: 'Embedding',
  decision: 'Decisor / Roteador',
  search: 'Pesquisa na web',
};
export const capabilities = {
  text: 'Texto',
  tools: 'Ferramentas',
  vision: 'Visão',
  audio: 'Áudio',
  embedding: 'Embedding',
  decision: 'Decisão',
  search: 'Pesquisa na web',
};
export const providers = {
  cheaper: 'CheaperInference',
  openai: 'OpenAI compatível',
  gemini: 'Gemini',
  local: 'Servidor local',
  ollama: 'Ollama local',
  search: 'API de pesquisa',
};
export type Role = keyof typeof roles;
export type AnswerRole = 'fast' | 'planner' | 'heavy';
export type Cap = keyof typeof capabilities;
export type Provider = keyof typeof providers;
export type Engine = {
  id: string;
  name: string;
  provider: Provider;
  model: string;
  base: string;
  caps: Cap[];
  audio?: ('stt' | 'tts' | 'realtime')[];
  audioProtocol?: 'inworld_stt' | 'inworld_tts' | 'openrouter_realtime' | GeminiProtocol;
  voice?: string;
  contextWindow?: number;
  maxOutput?: number;
  maxSessionUsd?: number;
  hasKey: boolean;
};
export type Draft = Omit<Engine, 'hasKey'> & { key?: string; clearKey?: boolean };
export type Choices = Partial<Record<Role, string>>;
export type Catalog = {
  connections?: Connection[];
  migrated?: boolean;
  previous?: Choices;
  models: Engine[];
  choices: Choices;
  searchProfiles?: Record<string, string>;
  searchAvailable?: Partial<Record<SearchProvider, boolean>>;
  revision: number;
  approved?: string;
};
export const defaults: Record<Provider, string> = {
  cheaper: 'https://api.cheaperinference.com/v1',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  local: 'http://127.0.0.1:11434/v1',
  ollama: 'http://127.0.0.1:11434',
  search: 'https://api.tavily.com',
};
export type Connection = {
  provider: Provider;
  name: string;
  base: string;
  hasKey?: boolean;
  environment?: boolean;
};
export type ConnectionDraft = Connection & { key?: string; clearKey?: boolean };
export const connections: Connection[] = [
  { name: 'NVIDIA NIM', provider: 'openai', base: 'https://integrate.api.nvidia.com/v1' },
  { name: 'OpenRouter', provider: 'openai', base: 'https://openrouter.ai/api/v1' },
  { name: 'DeepSeek', provider: 'openai', base: 'https://api.deepseek.com/v1' },
  ...(['openai', 'gemini', 'cheaper', 'ollama', 'local'] as const).map((provider) => ({
    provider,
    name: provider === 'openai' ? 'OpenAI' : providers[provider],
    base: defaults[provider],
  })),
];
export const connectionId = (p: Pick<Connection, 'provider' | 'base'>) => p.provider + ':' + p.base;
export function providerName(c: Catalog, m: Engine) {
  return (
    (c.connections || connections).find((p) => connectionId(p) === connectionId(m))?.name ||
    providers[m.provider]
  );
}
export type Discovery = Pick<Engine, 'caps' | 'audio' | 'audioProtocol' | 'contextWindow' | 'maxOutput'> & {
  id: string;
  name: string;
  owner?: string;
  unavailable?: boolean;
};
export const localEmbeds = {
  gemma: 'embeddinggemma:300m-qat-q4_0',
  nemotron: 'hf.co/zenmagnets/Nemotron-3-Embed-1B-Q4_K_M-GGUF:Q4_K_M',
};
export const remoteEmbed = 'nvidia/nemotron-3.5-embed-1b:free';
export const liveModels = { cheaper: 'gpt-live-1', openai: 'gpt-realtime-2.1', gemini: 'gemini-3.8-live' };
export function preset(
  id: string,
  name: string,
  provider: Provider,
  model: string,
  caps: Cap[],
  audio?: Engine['audio'],
): Engine {
  return { id, name, provider, model, caps, base: defaults[provider], hasKey: false, audio };
}
export const initial: Engine[] = [
  preset('gemma', 'EmbeddingGemma 300M · Q4', 'ollama', localEmbeds.gemma, ['embedding']),
  preset('nemotron', 'Nemotron 3 Embed 1B · Q4', 'ollama', localEmbeds.nemotron, ['embedding']),
  {
    ...preset('nemotron-free', 'Nemotron 3.5 Embed 1B · gratuito', 'openai', remoteEmbed, ['embedding']),
    base: 'https://openrouter.ai/api/v1',
  },
  preset('gemini-live', 'Gemini Live', 'gemini', liveModels.gemini, ['audio'], ['realtime']),
  preset('gpt-live', 'GPT Realtime', 'openai', liveModels.openai, ['audio'], ['realtime']),
];
export const isLocal = (m: Engine) => m.provider === 'ollama' || m.provider === 'local';
export type SearchProvider = 'searxng' | 'tavily' | 'serper';
// Built-ins reference the existing routes. They are independent of model discovery and engines.json migrations.
export const searchEngines: Engine[] = [
  { ...preset('searxng', 'SearXNG', 'local', 'searxng', ['search']), base: 'http://localhost:8080' },
  preset('tavily', 'Tavily', 'search', 'tavily', ['search']),
  { ...preset('serper', 'Serper', 'search', 'serper', ['search']), base: 'https://google.serper.dev' },
];
export function searchAdapter(m: Engine): SearchProvider | undefined {
  if (m.caps.length !== 1 || m.caps[0] !== 'search' || m.audioProtocol) return;
  if (m.provider === 'local' && m.model === 'searxng' && URL.canParse(m.base)) {
    const url = new URL(m.base);
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && /^https?:$/.test(url.protocol)
      && !url.username && !url.password && !/[?#]/.test(m.base)) return 'searxng';
  }
  if (m.provider === 'search' && (m.model === 'tavily' || m.model === 'serper') &&
      searchEngines.some(x => x.id === m.model && x.base === m.base)) return m.model;
}
export function searchChoice(c: Catalog, profile: string) {
  return profile === 'owner' ? c.choices.search :
    c.searchProfiles && Object.hasOwn(c.searchProfiles, profile) ? c.searchProfiles[profile] : undefined;
}
export function resolveSearch(c: Catalog, profile: string) {
  const id = searchChoice(c, profile) || 'searxng';
  if (id === 'off') return;
  const m = searchEngines.find(x => x.id === id) || c.models.find(x => x.id === id);
  if (!m || !searchAdapter(m)) throw Error('Motor de pesquisa incompatível.');
  return m;
}
export const audioLabels = {
  stt: 'Transcrição (STT) · áudio → texto',
  tts: 'Síntese (TTS) · texto → áudio',
  realtime: 'Conversa em tempo real · áudio → áudio',
};
export const routerSocket = 'wss://openrouter.ai/api/alpha/realtime';
export function isInworldTts(m?: Draft) {
  return !!m && isRouter(m) && inworld.get(m.model.replace(/:free$/, '')) === 'inworld_tts';
}
export function systemVoice(id?: string) {
  return !!id && /^[\p{L}][\p{L}\d _-]{0,79}$/u.test(id) && !/^[a-f\d]{32}$/i.test(id);
}
export function isInworldStt(m?: Draft) {
  return !!m && isRouter(m) && inworld.get(m.model.replace(/:free$/, '')) === 'inworld_stt' &&
    m.audioProtocol === 'inworld_stt' && m.audio?.includes('stt') === true;
}
export const isRouter = (m: Pick<Engine,'provider'|'base'>) =>
  m.provider === 'openai' && m.base === 'https://openrouter.ai/api/v1';

// Manual registration also works when the alpha catalog requires a key.
const inworld = new Map<string, 'inworld_stt' | 'inworld_tts'>([
  ['inworld/inworld-stt-1.5-realtime', 'inworld_stt'],
  ['inworld/inworld-tts-2-flash-realtime', 'inworld_tts'],
  ['inworld/inworld-tts-2-realtime', 'inworld_tts'],
]);
export function routerProtocol(m: Pick<Draft,'provider'|'base'|'model'|'audioProtocol'>) {
  if (!isRouter(m)) return;
  return inworld.get(m.model.replace(/:free$/, '')) ?? m.audioProtocol;
}
export const geminiLiveNames = {
  'gemini-3.8-live': 'Gemini 3.8 Live',
  'gemini-4-live': 'Gemini 4 Live',
} as const;
export function supportedGeminiLive(id:string):id is keyof typeof geminiLiveNames {
  return Object.hasOwn(geminiLiveNames,id);
}
type GeminiProtocol = 'gemini_live' | 'gemini_transcribe' | 'gemini_translate' | 'gemini_pending' | 'gemini_bidi_pending';
type AudioIdentity = Pick<Draft,'provider'|'model'|'audioProtocol'>;
export function geminiProtocol(m:AudioIdentity):GeminiProtocol|undefined {
  if (m.provider!=='gemini') return;
  const id=m.model.replace(/^models\//,'');
  if (supportedGeminiLive(id)) return 'gemini_live';
  const hint=m.audioProtocol;
  if (!/(?:^|-)live(?:-|$)/i.test(id) && !hint?.startsWith('gemini_')) return;
  if (/translat/i.test(id) || hint==='gemini_translate') return 'gemini_translate';
  if (/transcrib|transcript|(?:^|-)stt(?:-|$)/i.test(id) || hint==='gemini_transcribe') return 'gemini_transcribe';
  if (hint==='gemini_bidi_pending' || id==='gemini-3.8-live-extended-thinking' || id==='gemini-live-1')
    return 'gemini_bidi_pending';
  return 'gemini_pending';
}
export function geminiAudio(protocol:GeminiProtocol):Pick<Draft,'caps'|'audio'|'audioProtocol'> {
  return {caps:['audio'],audioProtocol:protocol,audio:protocol==='gemini_transcribe'?['stt']:
    protocol==='gemini_live' || protocol==='gemini_bidi_pending'?['realtime']:undefined};
}
export function geminiTransport(protocol:GeminiProtocol) {
  const label=protocol==='gemini_transcribe'?audioLabels.stt:protocol==='gemini_translate'?
    'Tradução · áudio → áudio':protocol==='gemini_live' || protocol==='gemini_bidi_pending'?'Tempo real · áudio → áudio':'Live';
  const transport=protocol==='gemini_pending'?'Streaming':'Streaming · WebSocket · BidiGenerateContent';
  return label+' · '+transport+(protocol==='gemini_live'?'':' · integração pendente');
}
export function classifyAudio(d: Draft): Draft {
  const gemini=geminiProtocol(d);
  if (gemini) return {...d,model:d.model.replace(/^models\//,''),...geminiAudio(gemini)};
  const audioProtocol = routerProtocol(d);
  if (!audioProtocol) return d;
  const audio: Engine['audio'] = audioProtocol === 'inworld_stt' ? ['stt']
    : audioProtocol === 'inworld_tts' ? ['tts'] : d.audio;
  return { ...d, audioProtocol, caps: ['audio'], audio };
}
export function supports(m: Engine, r: Role) {
  if (r === 'search') return !!searchAdapter(m);
  if (m.caps.includes('search') || m.provider === 'search') return false;
  if (isInworldStt(m)) return r === 'stt' && m.caps.includes('audio');
  if (isInworldTts(m)) return r==='tts' && m.caps.includes('audio') && m.audio?.includes('tts')===true && systemVoice(m.voice);
  const gemini=geminiProtocol(m);
  if (gemini) return gemini==='gemini_live' && r==='realtime' && supportedGeminiLive(m.model) &&
    m.base===defaults.gemini && m.caps.includes('audio') && m.audio?.includes('realtime')===true &&
    (!m.audioProtocol || m.audioProtocol==='gemini_live');
  if (m.audioProtocol) return false;
  if (r === 'decision')
    return m.caps.length === 1 && m.caps[0] === 'decision' &&
      m.provider === 'openai' && m.base === 'https://integrate.api.nvidia.com/v1';
  if (m.caps.includes('decision')) return false;
  if (r === 'realtime')
    return (
      m.caps.includes('audio') &&
      !!m.audio?.includes(r) &&
      (m.provider === 'openai' || m.provider === 'cheaper') &&
      m.base === defaults[m.provider] &&
      m.model === liveModels[m.provider]
    );
  if (r === 'stt' || r === 'tts') return m.caps.includes('audio') && !!m.audio?.includes(r);
  if (r === 'planner') return m.caps.includes('text') && m.caps.includes('tools');
  return m.caps.includes(r === 'vision' || r === 'embedding' ? r : 'text');
}
export function resolve(c: Catalog, r: Role, seen: Role[] = []): Engine | undefined {
  if (r === 'search') return resolveSearch(c, 'owner');
  if (seen.includes(r)) throw Error('Herança circular entre funções.');
  const id = c.choices[r];
  if ((r === 'stt' && (id === 'groq' || id === 'cloudflare')) || (r === 'tts' && id === 'profiles')) return;
  if (!id || (id === 'builtin' && (r === 'stt' || r === 'tts'))) return;
  const m = id.startsWith('@')
    ? resolve(c, id.slice(1) as Role, [...seen, r])
    : c.models.find((x) => x.id === id);
  if (!m || !supports(m, r)) throw Error('Modelo incompatível com ' + roles[r] + '.');
  return m;
}
export function paidInworld(m:Draft) {
  return !m.model.endsWith(':free') && (isInworldStt(m) || isInworldTts(m));
}
export function warning(m: Engine) {
  if (paidInworld(m)) return isInworldTts(m)
    ? 'Inworld pago · cobrança por caractere sintetizado.'
    : 'Inworld pago · cobrança pela duração do áudio enviado.';
  if (m.provider === 'cheaper' && m.model === liveModels.cheaper)
    return (
      'Voz paga por tempo de sessão. Reserva de US$ ' +
      (m.maxSessionUsd ?? 0.1).toFixed(2) +
      ' ao conectar. O agente pode gerar custo adicional.'
    );
  if (isLocal(m)) return 'Local · usa CPU e RAM. Sem cobrança de API.';
  if (m.model.endsWith(':free'))
    return 'Gratuito com limites. O provedor registra o conteúdo enviado. Não envie dados pessoais ou confidenciais.';
  return 'API externa · o provedor pode cobrar pelo uso e aplicar limites.';
}
export type CheaperModel = { id: string; endpoints: string[]; tools: boolean };
export const cheaperLive = (m: CheaperModel) =>
  m.endpoints.includes('/v1/realtime') ||
  (m.id === liveModels.cheaper && m.endpoints.includes('/v1/live/sessions'));
export type EngineCommand =
  | {
      op: 'discover' | 'check-connection' | 'save-connection' | 'remove-connection';
      connection: ConnectionDraft;
    }
  | { op: 'migrate'; previous: Choices }
  | { op: 'cheaper-list'; draft: Draft }
  | { op: 'read' | 'compare' | 'compatibility' }
  | { op: 'save'; draft: Draft }
  | { op: 'assign-search'; profile: string; id: string }
  | { op: 'remove' | 'pull' | 'test'; id: string; cap?: Cap | 'stt' | 'tts' | 'realtime' }
  | { op: 'assign'; choices: Choices; approve?: string };
export type EngineResult = {
  found?: Discovery[];
  listed?: CheaperModel[];
  catalog: Catalog;
  message?: string;
  error?: string;
};
export type MemoryRow = { id: string; text: string };
export type MemoryRequest = { vault: string; rows: MemoryRow[]; query: string };
export type LiveResult = {
  input?: string;
  delegated?: boolean;
  audio?: string[];
  text?: string;
  error?: string;
  active: boolean;
};
