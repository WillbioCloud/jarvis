import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  capabilities,
  defaults,
  initial,
  isLocal,
  resolve,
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
export const errorText = (e: unknown) =>
  e instanceof EngineError ? e.message : 'Motor indisponível. Confira o serviço, a chave e o modelo.';
export const identity = (m: Engine) => JSON.stringify([m.id, m.provider, m.base, m.model]);
function parseDraft(d: Draft, id: string): Engine {
  if (
    !Object.hasOwn(defaults, d.provider) ||
    !d.name.trim() ||
    d.name.length > 100 ||
    !/^[\w./:+@-]{1,240}$/.test(d.model) ||
    d.model.includes('..') ||
    !Array.isArray(d.caps) ||
    !d.caps.length ||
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
  const url = new URL(d.base.trim());
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    d.base.includes('?') ||
    d.base.includes('#') ||
    (d.provider === 'local' || d.provider === 'ollama'
      ? !loopback || !['http:', 'https:'].includes(url.protocol)
      : url.protocol !== 'https:' || loopback)
  )
    throw new EngineError('Use HTTPS para API ou localhost para servidor local. Não inclua a chave na URL.');
  if (loopback && /[:-]cloud$/i.test(d.model))
    throw new EngineError('Modelos de nuvem exigem um provedor de API.');
  if (d.provider === 'ollama' && d.caps.some((c) => c === 'audio'))
    throw new EngineError('Use o servidor local compatível com OpenAI para áudio.');
  if (
    d.caps.includes('audio') &&
    (!d.audio?.length || !d.audio.every((t) => ['stt', 'tts', 'realtime'].includes(t)))
  )
    throw new EngineError('Indique a direção do áudio.');
  return {
    id,
    name: d.name.trim(),
    provider: d.provider,
    maxSessionUsd: d.provider === 'cheaper' ? limit : undefined,
    base: url.href.replace(/\/+$/, ''),
    model: d.model,
    caps: [...new Set(d.caps)],
    audio: d.caps.includes('audio') ? d.audio : undefined,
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
  ) {
    this.file = path.join(dir, 'engines.json');
    this.data = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { catalog: { models: structuredClone(initial), choices: {}, revision: 0 }, encrypted: {} };
  }
  view() {
    return structuredClone(this.data.catalog);
  }
  model(id: string) {
    const m = this.data.catalog.models.find((x) => x.id === id);
    if (!m) throw new EngineError('Modelo não encontrado.');
    return m;
  }
  selected(role: Role) {
    return resolve(this.data.catalog, role);
  }
  async key(m: Engine) {
    const stored = this.data.encrypted[m.id];
    if (!stored) return '';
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
    if ((old && (old.base !== model.base || old.provider !== model.provider)) || d.clearKey)
      delete next.encrypted[model.id];
    if (d.key?.trim()) {
      if (!(await this.storage.isAsyncEncryptionAvailable()))
        throw new EngineError('Chave não salva. Proteção do Windows indisponível.');
      next.encrypted[model.id] = (await this.storage.encryptStringAsync(d.key.trim())).toString('base64');
      if (next.catalog.revision !== this.data.catalog.revision)
        throw new EngineError('A configuração mudou. Salve novamente.');
    }
    model.hasKey = !!next.encrypted[model.id];
    if (old) next.catalog.models[next.catalog.models.findIndex((m) => m.id === old.id)] = model;
    else next.catalog.models.push(model);
    this.commit(next);
  }
  remove(id: string) {
    this.model(id);
    const next = structuredClone(this.data);
    if (Object.values(next.catalog.choices).includes(id))
      throw new EngineError('Desvincule o modelo das funções antes de removê-lo.');
    delete next.encrypted[id];
    next.catalog.models = next.catalog.models.filter((m) => m.id !== id);
    this.commit(next);
  }
  route(role?: string, vision = false) {
    const slot = vision
      ? 'vision'
      : role === 'fast'
        ? 'fast'
        : role === 'verifier' || role === 'consolidator'
          ? 'verifier'
          : 'planner';
    const model = this.selected(slot);
    const chatConfigured = !!(this.selected('planner') || this.selected('fast'));
    return { model, managed: !!model || chatConfigured };
  }
}
