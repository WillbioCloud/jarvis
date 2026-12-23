export const roles = {
  planner: 'Planejador',
  fast: 'Resposta rápida',
  verifier: 'Verificador',
  vision: 'Visão',
  stt: 'STT · transcrição',
  tts: 'TTS · síntese',
  realtime: 'Tempo real',
  embedding: 'Embedding',
};
export const capabilities = {
  text: 'Texto',
  tools: 'Ferramentas',
  vision: 'Visão',
  audio: 'Áudio',
  embedding: 'Embedding',
};
export const providers = {
  cheaper: 'CheaperInference',
  openai: 'OpenAI compatível',
  gemini: 'Gemini',
  local: 'Servidor local',
  ollama: 'Ollama local',
};
export type Role = keyof typeof roles;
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
  voice?: string;
  maxSessionUsd?: number;
  hasKey: boolean;
};
export type Draft = Omit<Engine, 'hasKey'> & { key?: string; clearKey?: boolean };
export type Choices = Partial<Record<Role, string>>;
export type Catalog = { models: Engine[]; choices: Choices; revision: number; approved?: string };
export const defaults: Record<Provider, string> = {
  cheaper: 'https://api.cheaperinference.com/v1',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  local: 'http://127.0.0.1:11434/v1',
  ollama: 'http://127.0.0.1:11434',
};
export const localEmbeds = {
  gemma: 'embeddinggemma:300m-qat-q4_0',
  nemotron: 'hf.co/zenmagnets/Nemotron-3-Embed-1B-Q4_K_M-GGUF:Q4_K_M',
};
export const remoteEmbed = 'nvidia/nemotron-3.5-embed-1b:free';
export const liveModels = { openai: 'gpt-realtime-2.1', gemini: 'gemini-3.8-live' };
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
export function supports(m: Engine, r: Role) {
  if (r === 'realtime')
    return (
      m.caps.includes('audio') &&
      !!m.audio?.includes(r) &&
      (m.provider === 'gemini' || m.provider === 'openai') &&
      m.base === defaults[m.provider] &&
      m.model === liveModels[m.provider]
    );
  if (r === 'stt' || r === 'tts') return m.caps.includes('audio') && !!m.audio?.includes(r);
  if (r === 'planner') return m.caps.includes('text') && m.caps.includes('tools');
  return m.caps.includes(r === 'fast' || r === 'verifier' ? 'text' : r);
}
export function resolve(c: Catalog, r: Role, seen: Role[] = []): Engine | undefined {
  if (seen.includes(r)) throw Error('Herança circular entre funções.');
  const id = c.choices[r];
  if (!id || (id === 'builtin' && (r === 'stt' || r === 'tts'))) return;
  const m = id.startsWith('@') ? resolve(c, id.slice(1) as Role, [...seen, r]) : c.models.find((x) => x.id === id);
  if (!m || !supports(m, r)) throw Error('Modelo incompatível com ' + roles[r] + '.');
  return m;
}
export function warning(m: Engine) {
  if (isLocal(m)) return 'Local · usa CPU e RAM. Sem cobrança de API.';
  if (m.model.endsWith(':free'))
    return 'Gratuito com limites. O provedor registra o conteúdo enviado. Não envie dados pessoais ou confidenciais.';
  return 'API externa · o provedor pode cobrar pelo uso e aplicar limites.';
}
export type CheaperModel = { id: string; endpoints: string[]; tools: boolean };
export const cheaperLiveIds = ['gemini-3.8-live', 'muse-realtime-voice-1.0'];
export const cheaperLive = (m: CheaperModel) =>
  m.endpoints.includes('/v1/realtime') && cheaperLiveIds.includes(m.id);
export type EngineCommand =
  | { op: 'cheaper-list'; draft: Draft }
  | { op: 'read' | 'compare' | 'compatibility' }
  | { op: 'save'; draft: Draft }
  | { op: 'remove' | 'pull' | 'test'; id: string; cap?: Cap | 'stt' | 'tts' | 'realtime' }
  | { op: 'assign'; choices: Choices; approve?: string };
export type EngineResult = { listed?: CheaperModel[]; catalog: Catalog; message?: string; error?: string };
export type MemoryRow = { id: string; text: string };
export type MemoryRequest = { vault: string; rows: MemoryRow[]; query: string };
export type LiveResult = { text?: string; error?: string; active: boolean };
