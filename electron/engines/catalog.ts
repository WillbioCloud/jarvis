import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  capabilities,
  classifyAudio,
  geminiProtocol,
  connections,
  connectionId,
  type Connection,
  type ConnectionDraft,
  defaults,
  initial,
  isLocal,
  resolve,
  resolveSearch,
  searchAdapter,
  searchEngines,
  searchChoice,
  roles,
  supports,
  type Catalog,
  type Choices,
  type Draft,
  type Engine,
  type Role,
} from './schema';

type SecretStore = Pick<
  Electron.SafeStorage,
  'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'
>;
type Data = { catalog: Catalog; encrypted: Record<string, string> };
export class EngineError extends Error {}
export function errorText(e: unknown) {
  if (e instanceof EngineError) return e.message;
  if (e instanceof Error) {
    if (e.name === 'TimeoutError') return 'Tempo de resposta esgotado.';
    if (e.name === 'AbortError') return 'Solicitação interrompida.';
    const code = (e.cause as { code?: string } | undefined)?.code;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Não foi possível localizar o servidor do modelo.';
    if (code === 'ECONNREFUSED') return 'Conexão recusada. Confira se o serviço está em execução.';
    if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'O servidor interrompeu a conexão.';
    if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'Tempo de conexão esgotado.';
  }
  return 'Motor indisponível. Confira o serviço, a chave e o modelo.';
}
export const identity = (m: Engine) => JSON.stringify([m.id, m.provider, m.base, m.model]);
function tokens(n?: number) {
  if (n !== undefined && (!Number.isSafeInteger(n) || n < 1 || n > 100000000))
    throw new EngineError('Use um número inteiro positivo de tokens.');
  return n;
}
function checkedBase(d: Connection) {
  if (!Object.hasOwn(defaults, d.provider) || !URL.canParse(d.base))
    throw new EngineError('Confira o protocolo e a URL base.');
  const url = new URL(d.base.trim());
  const local = d.provider === 'local' || d.provider === 'ollama';
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    /[?#]/.test(d.base) ||
    local !== loopback ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  )
    throw new EngineError('Use HTTPS para API ou localhost para servidor local. Não inclua a chave na URL.');
  const base = url.href.replace(/\/+$/, '');
  if (d.provider === 'cheaper' && base !== defaults.cheaper)
    throw new EngineError('URL do CheaperInference inválida.');
  return base;
}
export function parseConnection(d: Connection) {
  const base = checkedBase(d);
  const name = d.name.trim();
  if (!name || name.length > 80) throw new EngineError('Informe o nome do provedor.');
  return { provider: d.provider, base, name };
}
function parseDraft(d: Draft, id: string): Engine {
  d = classifyAudio({ ...d, base: checkedBase(d) });
  if (
    !Object.hasOwn(defaults, d.provider) ||
    !d.name.trim() ||
    d.name.length > 100 ||
    !/^[\w./:+@-]{1,240}$/.test(d.model) ||
    d.model.includes('..') ||
    !Array.isArray(d.caps) ||
    !d.caps.length ||
    (d.caps.includes('decision') && d.caps.length !== 1) ||
    (d.caps.includes('search') && d.caps.length !== 1) ||
    (d.provider === 'search' && !d.caps.includes('search')) ||
    !d.caps.every((c) => Object.hasOwn(capabilities, c))
  )
    throw new EngineError('Confira nome, ID e capacidades.');
  if (d.provider === 'cheaper' && d.base !== defaults.cheaper)
    throw new EngineError('URL do CheaperInference inválida.');
  const limit = d.maxSessionUsd ?? 0.1;
  if (
    d.provider === 'cheaper' &&
    (!Number.isFinite(limit) || limit < 0.01 || limit > 25 || Number(limit.toFixed(2)) !== limit)
  )
    throw new EngineError('Informe entre US$ 0,01 e US$ 25,00 com até duas casas decimais.');
  const base = d.base;
  if (isLocal({ ...d, hasKey: false }) && /[:-]cloud$/i.test(d.model))
    throw new EngineError('Modelos de nuvem exigem um provedor de API.');
  if (d.provider === 'ollama' && d.caps.some((c) => c === 'audio'))
    throw new EngineError('Use o servidor local compatível com OpenAI para áudio.');
  if (
    d.caps.includes('audio') && !geminiProtocol(d) &&
    (!d.audio?.length || !d.audio.every((t) => ['stt', 'tts', 'realtime'].includes(t)))
  )
    throw new EngineError('Indique a direção do áudio.');
  return {
    id,
    name: d.name.trim(),
    provider: d.provider,
    maxSessionUsd: d.provider === 'cheaper' ? limit : undefined,
    base,
    contextWindow: tokens(d.contextWindow),
    maxOutput: tokens(d.maxOutput),
    model: d.model,
    caps: [...new Set(d.caps)],
    audio: d.caps.includes('audio') ? d.audio : undefined,
    audioProtocol: d.audioProtocol,
    voice: d.voice?.trim().slice(0, 80),
    hasKey: false,
  };
}
export class EngineCatalog {
  private data: Data;
  private file: string;
  constructor(
    dir: string,
    private storage: SecretStore,
    private env: NodeJS.ProcessEnv = {},
  ) {
    this.file = path.join(dir, 'engines.json');
    this.data = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { catalog: { models: structuredClone(initial), choices: {}, revision: 0 }, encrypted: {} };
  }
  view() {
    const c = structuredClone(this.data.catalog);
    c.searchAvailable = { tavily: !!this.env.TAVILY_API_KEY?.trim(), serper: !!this.env.SERPER_API_KEY?.trim() };
    const all = new Map(connections.map((p) => [connectionId(p), p]));
    for (const p of c.connections || []) all.set(connectionId(p), p);
    for (const m of c.models)
      if (!all.has(connectionId(m)))
        all.set(connectionId(m), { provider: m.provider, base: m.base, name: new URL(m.base).host });
    c.connections = [...all.values()].map((p) => ({
      ...p,
      hasKey: !!this.data.encrypted[connectionId(p)],
      environment: !!this.environmentKey(p),
    }));
    return c;
  }
  model(id: string) {
    const m = this.data.catalog.models.find((x) => x.id === id);
    if (!m) throw new EngineError('Modelo não encontrado.');
    return m;
  }
  selected(role: Role, profile = 'owner') {
    if (role === 'search') return resolveSearch(this.data.catalog, profile);
    return resolve(this.data.catalog, role);
  }
  searxBase() {
    const base = (this.env.SEARXNG_URL || searchEngines[0].base).trim().replace(/\/+$/, '');
    if (!searchAdapter({ ...searchEngines[0], base })) throw new EngineError('SearXNG local indisponível.');
    return base;
  }
  assignSearch(profile: string, id: string) {
    if (!/^[\w-]{1,128}$/.test(profile) || typeof id !== 'string' || profile === '__proto__')
      throw new EngineError('Perfil ou motor inválido.');
    const next = structuredClone(this.data);
    const c = next.catalog;
    if (profile === 'owner') {
      if (id) c.choices.search = id;
      else delete c.choices.search;
    } else {
      c.searchProfiles ??= {};
      if (id) c.searchProfiles[profile] = id;
      else delete c.searchProfiles[profile];
    }
    this.commit(next);
  }
  // Keys don't disclose the Google project. An explicit project ID groups
  // multiple credentials. Otherwise isolate each configured credential.
  geminiProject(m: Engine) {
    const project = this.env.JARVIS_GEMINI_PROJECT_ID?.trim();
    const scope = project || this.data.encrypted[m.id] || this.data.encrypted[connectionId(m)] ||
      this.env.GEMINI_API_KEY?.trim() || 'unconfigured';
    return createHash('sha256').update(scope).digest('hex');
  }
  private environmentKey(p: Connection) {
    const env = this.env;
    if (p.provider === 'search' && p.base === defaults.search) return env.TAVILY_API_KEY?.trim();
    if (p.provider === 'search' && p.base === 'https://google.serper.dev') return env.SERPER_API_KEY?.trim();
    if (p.provider === 'gemini' && p.base === defaults.gemini) return env.GEMINI_API_KEY?.trim();
    if (p.provider === 'cheaper' && p.base === defaults.cheaper) return env.CHEAPER_INFERENCE_API_KEY?.trim();
    if (p.provider !== 'openai') return;
    if (
      p.base === 'https://integrate.api.nvidia.com/v1' &&
      (!env.NVIDIA_BASE_URL || env.NVIDIA_BASE_URL.trim().replace(/\/+$/, '') === p.base)
    )
      return env.NVIDIA_API_KEY?.trim();
    if (p.base === 'https://openrouter.ai/api/v1') return env.OPENROUTER_API_KEY?.trim();
    if (p.base === defaults.openai) return env.OPENAI_API_KEY?.trim();
    if (p.base === 'https://api.deepseek.com/v1') return env.DEEPSEEK_API_KEY?.trim();
  }
  async connectionKey(d: ConnectionDraft) {
    const p = parseConnection(d);
    if (d.key?.trim()) return d.key.trim();
    const id = connectionId(p);
    const stored = this.data.encrypted[id];
    if (!stored || d.clearKey) return this.environmentKey(p) || '';
    if (!(await this.storage.isAsyncEncryptionAvailable()))
      throw new EngineError('Proteção de chaves indisponível no Windows.');
    const result = await this.storage.decryptStringAsync(Buffer.from(stored, 'base64'));
    if (this.data.encrypted[id] !== stored) throw new EngineError('A configuração mudou. Tente novamente.');
    return result.result;
  }
  async saveConnection(d: ConnectionDraft, remove = false) {
    const p = parseConnection(d);
    const id = connectionId(p);
    const next = structuredClone(this.data);
    const list = (next.catalog.connections || []).filter((x) => connectionId(x) !== id);
    const preset = connections.find((x) => connectionId(x) === id);
    if (remove && (preset || next.catalog.models.some((m) => connectionId(m) === id)))
      throw new EngineError('Remova primeiro os modelos deste provedor personalizado.');
    if (remove || d.clearKey) delete next.encrypted[id];
    if (!remove) {
      if (d.key?.trim()) await this.encrypt(next, id, d.key);
      list.push(preset || p);
    }
    next.catalog.connections = list;
    this.commit(next);
  }
  private async encrypt(next: Data, id: string, key: string) {
    if (!(await this.storage.isAsyncEncryptionAvailable()))
      throw new EngineError('Chave não salva. Proteção do Windows indisponível.');
    next.encrypted[id] = (await this.storage.encryptStringAsync(key.trim())).toString('base64');
    if (next.catalog.revision !== this.data.catalog.revision)
      throw new EngineError('A configuração mudou. Salve novamente.');
  }
  async key(m: Engine) {
    const stored = this.data.encrypted[m.id];
    if (!stored) {
      const saved = this.model(m.id);
      if (identity(saved) !== identity(m)) return '';
      const key = await this.connectionKey({ name: saved.provider, base: saved.base, provider: saved.provider });
      if (identity(this.model(m.id)) !== identity(m))
        throw new EngineError('A configuração mudou. Tente novamente.');
      return key;
    }
    if (!(await this.storage.isAsyncEncryptionAvailable()))
      throw new EngineError('Proteção de chaves indisponível no Windows.');
    const result = await this.storage.decryptStringAsync(Buffer.from(stored, 'base64'));
    if (identity(this.model(m.id)) !== identity(m) || this.data.encrypted[m.id] !== stored)
      throw new EngineError('A configuração mudou. Repita a solicitação.');
    return result.result;
  }
  private commit(next: Data) {
    const c = next.catalog;
    for (const role of Object.keys(roles) as Role[]) {
      try {
        resolve(c, role);
        if (role === 'search') for (const profile of Object.keys(c.searchProfiles || {})) resolveSearch(c, profile);
      } catch {
        throw new EngineError('Revise a seleção ou a herança de ' + roles[role] + '.');
      }
    }
    const emb = resolve(c, 'embedding');
    if (!emb || isLocal(emb)) delete c.approved;
    else if (c.approved !== identity(emb))
      throw new EngineError('Confirme o envio das memórias para esta API antes de salvar.');
    c.revision++;
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, this.file);
    this.data = next;
  }
  migrate(previous: Choices, stt: string, tts: string) {
    if (this.data.catalog.migrated) return;
    const next = structuredClone(this.data);
    const c = next.catalog;
    c.previous = {};
    for (const role of ['planner', 'fast', 'heavy', 'consolidator'] as const) {
      const id = previous[role]?.trim();
      if (id && /^[\w./:@+-]{1,240}$/.test(id)) c.previous[role] = id;
    }
    c.choices.stt ??= stt === 'local' ? 'builtin' : stt;
    c.choices.tts ??= tts === 'pocket' ? 'builtin' : 'profiles';
    if (c.choices.planner && !c.choices.heavy) c.choices.heavy = '@planner';
    if (c.choices.verifier && !c.choices.consolidator) c.choices.consolidator = '@verifier';
    c.migrated = true;
    this.commit(next);
  }
  assign(choices: Choices, approve?: string) {
    const next = structuredClone(this.data);
    const c = next.catalog;
    if (Object.keys(choices).some((k) => !Object.hasOwn(roles, k))) throw new EngineError('Função inválida.');
    c.choices = { ...choices };
    const emb = resolve(c, 'embedding');
    if (emb && approve === emb.id) c.approved = identity(emb);
    this.commit(next);
  }
  async save(d: Draft) {
    const next = structuredClone(this.data);
    const old = d.id ? this.model(d.id) : undefined;
    const model = parseDraft(d, old?.id || randomUUID());
    if (old && old.caps.includes('search') && identity(old) !== identity(model) &&
        ['owner', ...Object.keys(next.catalog.searchProfiles || {})].some(p => searchChoice(next.catalog, p) === old.id))
      throw new EngineError('Desvincule o motor de pesquisa antes de mudar o serviço.');
    if ((old && (old.base !== model.base || old.provider !== model.provider)) || d.clearKey)
      delete next.encrypted[model.id];
    if (d.key?.trim()) await this.encrypt(next, model.id, d.key);
    model.hasKey = !!next.encrypted[model.id];
    if (old) next.catalog.models[next.catalog.models.findIndex((m) => m.id === old.id)] = model;
    else next.catalog.models.push(model);
    this.commit(next);
  }
  remove(id: string) {
    this.model(id);
    const next = structuredClone(this.data);
    if (Object.values(next.catalog.choices).includes(id) || Object.values(next.catalog.searchProfiles || {}).includes(id))
      throw new EngineError('Desvincule o modelo das funções antes de removê-lo.');
    delete next.encrypted[id];
    next.catalog.models = next.catalog.models.filter((m) => m.id !== id);
    this.commit(next);
  }
  route(role?: string, vision = false) {
    const slot = vision
      ? 'vision'
      : role === 'fast' || role === 'heavy' || role === 'verifier' || role === 'consolidator'
        ? role
        : 'planner';
    const c = this.data.catalog;
    const model =
      this.selected(slot) ||
      (!c.migrated && slot === 'heavy'
        ? this.selected('planner')
        : !c.migrated && slot === 'consolidator'
          ? this.selected('verifier')
          : undefined);
    const configured = !!(this.selected('planner') || this.selected('fast') || this.selected('heavy'));
    return { model, managed: !!model || configured, previous: c.previous?.[slot] };
  }
}
