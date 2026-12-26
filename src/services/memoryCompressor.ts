import { behavioralPreference, categories, isActiveAtom, memoryInventory, personalCategory, type MemoryVersion } from './memoryCategories';
import { byReference, parseMemoryQuery, safeAtom } from './memoryQuery';
import { vaults, normalizeAtoms, rank, type Vault, type Kind } from './vaults';
import { SystemOneEngine } from '../../electron/systemOne';

export type MemoryCategory =
  | 'perfil'
  | 'relacoes'
  | 'preferencias'
  | 'projetos'
  | 'decisoes'
  | 'ferramentas'
  | 'sistema'
  | 'conhecimentos'   // NOVO: Noções técnicas, artes, regras de design, frameworks
  | 'comportamento'   // NOVO: Hábitos, pontos de atenção, esquecimentos, ritmo
  | 'biometria'       // NOVO: Perfil vocal, similaridade, locutores reconhecidos
  | 'comercial';      // NOVO: Clientes, propostas, preços, receios de venda

export interface MemoryAtom {
  id?: string;
  vault_id?: string;
  type?: Kind;
  content?: string;
  confidence?: number;
  created_at?: number;
  updated_at?: number;
  last_accessed_at?: number | null;
  k: string;          // ID/Slug semântico único (ex: "pref_cafe", "proj_jarvis_os")
  title?: string;     // Rótulo curto e legível para exibir no nó do Grafo (2 a 4 palavras, ex: "Jarvis Desktop OS")
  v: string;          // Fato completo, claro e legível em português natural (ex: "Desenvolvendo assistente Jarvis em Electron, React e Three.js")
  w: number;          // Peso / Relevância (1 a 10)
  t: number;          // Timestamp (Date.now())
  c?: MemoryCategory; // Categoria
  hierarchyPath?: string[]; // Caminho hierárquico multi-nível (ex: ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Pintura'])
  previousCategory?: string;
  previousType?: Kind;
  previousParentKey?: string;
  categorySelected?: boolean;
  parentKey?: string;       // Permite encadear sub-nós no Grafo 3D/2D
  tags?: string[];    // Palavras-chave para criar conexões cruzadas automáticas entre nós no Grafo
  pinned?: boolean;   // Se verdadeiro, protegido contra qualquer evicção automática (H6)
  source?: 'explicit' | 'heuristic' | 'agent' | 'biometric' | 'project_auditor'; // Origem do átomo de memória
  expiresAt?: number; // Timestamp opcional de expiração para fatos temporários (H6)
}

export interface CompressedMemoryStore {
  atoms: MemoryAtom[];
  episodicDigest: string[]; // Últimas interações ultra-comprimidas
}

export interface AmbientObservationEntry {
  transcript: string;
  speaker: string;
  speakerRole: 'owner' | 'family' | 'guest' | 'unknown';
  category: 'doubt' | 'project_thought' | 'art_technique' | 'commercial_thought' | 'style_or_habit' | 'household_person' | 'preference';
  timestamp: number;
  consolidated: boolean;
}

const BANAL_AMBIENT_NOISE_REGEX =
  /^(?:oi|ol[aá]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|beleza|valeu|obrigad[oa]|tchau|at[eé]\s+mais|sim|n[aã]o|uhum|aham|haha|kkk|nossa|caramba|eita|opa|passa\s+o\s+sal|fecha\s+a\s+porta|abre\s+a\s+janela|vou\s+(?:ali|no\s+banheiro|beber\s+[aá]gua|tomar\s+banho|dormir|comer)|est[aá]\s+(?:frio|quente|chovendo)|que\s+(?:calor|frio|sono|fome)|cad[eê]\s+o\s+controle|aumenta\s+o\s+volume|abaixa\s+a\s+tv|j[aá]\s+vou|espera\s+a[ií]|um\s+minuto)[.!?,;\s]*$/i;

/**
 * Funil Anti-Bloat 100% em RAM para Escuta Contínua 24/7 (Etapa 14 — Parte E):
 * - Retém no máximo as últimas 30 falas ambientes com TTL de 1 hora em RAM.
 * - Rejeita ruído cotidiano banal via SystemOne sem tocar o SSD.
 * - A fala passiva não é consolidada em fatos.
 */
export class AmbientObservationBuffer {
  private entries: AmbientObservationEntry[] = [];
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private localSystemOne = new SystemOneEngine();
  private consolidationTimer: any = null;
  private rejectedBanalCount = 0;
  private consolidationsRun = 0;

  constructor(
    private compressor: MemoryCompressorService,
    options?: {
      maxEntries?: number;
      ttlMs?: number;
      batchThreshold?: number;
      consolidationIntervalMs?: number;
      autoStartTimer?: boolean;
    }
  ) {
    this.maxEntries = options?.maxEntries ?? 30;
    this.ttlMs = options?.ttlMs ?? 60 * 60 * 1000; // 1 hora

  }

  public stopTimer(): void {
    if (this.consolidationTimer) {
      clearInterval(this.consolidationTimer);
      this.consolidationTimer = null;
    }
  }

  public pruneExpired(now: number = Date.now()): void {
    this.entries = this.entries.filter((e) => now - e.timestamp <= this.ttlMs);
  }

  public getEntries(now: number = Date.now()): AmbientObservationEntry[] {
    this.pruneExpired(now);
    return [...this.entries];
  }

  public getStats(now: number = Date.now()) {
    this.pruneExpired(now);
    return {
      inRamCount: this.entries.length,
      pendingUnconsolidatedCount: this.entries.filter((e) => !e.consolidated).length,
      rejectedBanalCount: this.rejectedBanalCount,
      consolidationsRun: this.consolidationsRun,
    };
  }

  public clear(): void {
    this.entries = [];
    this.rejectedBanalCount = 0;
  }

  public ingest(
    transcript: string,
    speakerVerification?: {
      verified?: boolean;
      speaker?: string;
      role?: 'owner' | 'family' | 'guest' | 'unknown';
    },
    now: number = Date.now()
  ): { accepted: boolean; consolidatedNow: boolean; reason: string } {
    this.pruneExpired(now);

    const clean = (transcript || '').trim();
    if (clean.length < 12 || BANAL_AMBIENT_NOISE_REGEX.test(clean)) {
      this.rejectedBanalCount++;
      return { accepted: false, consolidatedNow: false, reason: 'banal_or_short' };
    }

    const words = clean.split(/\s+/).filter((w) => w.length >= 3);
    if (words.length < 3) {
      this.rejectedBanalCount++;
      return { accepted: false, consolidatedNow: false, reason: 'insufficient_semantic_tokens' };
    }

    const s1Decision = this.localSystemOne.evaluateAmbientIntervention(clean);
    const hasHouseholdOrStyleSignal =
      /(?:meu\s+irm[aã]o|minha\s+m[aã]e|meu\s+pai|minha\s+irm[aã]|minha\s+esposa|minha\s+namorada|costumo\s+dizer|sempre\s+fa[cç]o|toda\s+manh[aã]|toda\s+noite|h[aá]bito\s+de)/i.test(
        clean
      );

    if (!s1Decision.shouldMemorizeSilently && !hasHouseholdOrStyleSignal) {
      this.rejectedBanalCount++;
      return { accepted: false, consolidatedNow: false, reason: 'system_one_filtered_noise' };
    }

    let mappedCategory: AmbientObservationEntry['category'] = 'preference';
    if (s1Decision.category !== 'none') {
      mappedCategory = s1Decision.category;
    } else if (/irm[aã]o|m[aã]e|pai|irm[aã]|esposa|namorada|tia|av[oó]/i.test(clean)) {
      mappedCategory = 'household_person';
    } else if (/costumo|sempre\s+fa[cç]o|toda\s+manh[aã]|toda\s+noite|h[aá]bito|estilo/i.test(clean)) {
      mappedCategory = 'style_or_habit';
    }

    const speaker = speakerVerification?.speaker || 'Senhor';
    const speakerRole =
      speakerVerification?.role ||
      (speakerVerification?.verified ? 'owner' : 'unknown');

    this.entries.push({
      transcript: clean.slice(0, 280),
      speaker,
      speakerRole,
      category: mappedCategory,
      timestamp: now,
      consolidated: false,
    });

    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }

    return { accepted: true, consolidatedNow: false, reason: 'buffered_in_ram' };
  }

  public consolidateIfDue(now: number = Date.now()): number {
    this.pruneExpired(now);
    return 0;
  }

  // The ambient buffer is ephemeral. Durable writes require an active request.
  public consolidateBatch(_now: number = Date.now()): number {
    return 0;
  }
}

const STORAGE_KEY = 'jarvis_compressed_memory_v2';

// Stop-words do português que inflam tokens sem adicionar semântica para a IA
const STOP_WORDS = new Set([
  'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na',
  'por', 'para', 'com', 'que', 'se', 'eu', 'voce', 'você', 'ele', 'ela', 'nos', 'nós',
  'entao', 'então', 'tipo', 'assim', 'como', 'mas', 'ou', 'ser', 'esta', 'está', 'estou',
  'fazer', 'feito', 'muito', 'mais', 'tambem', 'também', 'isso', 'aquilo', 'este', 'esse'
]);

type AtomOptions = Pick<MemoryAtom,'pinned'|'source'|'expiresAt'|'type'|'hierarchyPath'|'parentKey'|'categorySelected'>;
type MemoryFields = {value:string; category:MemoryCategory; weight?:number; title?:string; type?:Kind};
export type MemoryEdit =
  | ({action:'create'; key:string} & MemoryFields)
  | ({action:'edit'; id:string} & MemoryFields)
  | {action:'delete'; id:string};
type MutationEvent = { action:'upsert'|'delete'|'commit'|'clear'; key?:string; value?:string };
type DraftChange = (draft:CompressedMemoryStore) => MutationEvent | false | 'unchanged';

const restricted = (text:string) =>
  /\[\[|<\s*\/?(?:tool|action)\b|\[sistema:|\b(?:senha|password|pin|token|credencial|segredo|biometria|chave (?:de |da )?api|api[_ -]?key|bearer|passphrase|passwd|passcode|secret|authorization|otp|cvv)\b|(?:sk-|nvapi-|ci_live_|ghp_|gsk_|AIza)\w+/i.test(text);
const validKey = (key:string) => typeof key==='string' && !!key.trim() && key===key.trim()
  && key.length<=256 && !/[\p{Cc}\[\]<>]/u.test(key);
const validFields = ({value,category,weight,title,type}:MemoryFields) =>
  typeof value==='string' && !!value.trim() && value.length<=400 && categories.includes(category)
  && (weight===undefined || (Number.isFinite(weight) && weight>=1 && weight<=10))
  && (title===undefined || (typeof title==='string' && title.length<=120))
  && (type===undefined || type==='behavioral' || type==='factual');

const auditProfiles = new WeakMap<Vault,string>();
function auditProfile(v:Vault) {
  if (!auditProfiles.has(v)) auditProfiles.set(v,crypto.randomUUID().slice(0,12));
  return auditProfiles.get(v)!;
}

export class MemoryCompressorService {
  private listeners: Array<() => void> = [];
  private mutationListeners: Array<(evt: { action: 'upsert' | 'delete' | 'commit' | 'clear'; key?: string; value?: string }) => void> = [];
  public ambientBuffer: AmbientObservationBuffer;

  public onMutation(fn: (evt: { action: 'upsert' | 'delete' | 'commit' | 'clear'; key?: string; value?: string }) => void): () => void {
    this.mutationListeners.push(fn);
    return () => {
      this.mutationListeners = this.mutationListeners.filter(l => l !== fn);
    };
  }

  private emitMutation(evt: { action: 'upsert' | 'delete' | 'commit' | 'clear'; key?: string; value?: string }): void {
    for (const fn of this.mutationListeners) {
      try { fn(evt); } catch {}
    }
  }

  private data: CompressedMemoryStore = { atoms: [], episodicDigest: [] };

  public isLoaded: boolean = false;
  public ready: Promise<void> = Promise.resolve();
  private principal?: CompressedMemoryStore;
  private diskRevision?: string;

  public switchStore(next: typeof vaults.active, source: string) {
    if (next!==vaults.guest && !vaults.items.includes(next)) throw Error('Perfil inválido');
    if (!this.isLoaded) throw Error('Aguarde o carregamento da memória');
    if (next !== vaults.active || next === vaults.guest) {
      const store = next === vaults.guest ? { atoms: [], episodicDigest: [] }
        : next.vault_id === 'owner' ? this.principal! : vaults.read(next.vault_id);
      if (vaults.active.vault_id === 'owner') this.principal = this.data;
      this.session++;
      this.revision++;
      this.ambientBuffer.clear();
      this.data = store;
      vaults.active = next;
    }
    vaults.source = source;
    normalizeAtoms(next, this.data.atoms);
    vaults.notify();
    this.notify();
  }

  // Profile edits only update the profile index. Do not evict or rewrite graph records.
  public commitProfile(fields?:Pick<Vault,'name'|'description'|'persona'>) {
    if (!this.isLoaded || vaults.active === vaults.guest) return false;
    const proposed={...vaults.active,...fields};
    if (!proposed.name.trim()) return false;
    normalizeAtoms(proposed, this.data.atoms.map(a=>({...a})));
    if (!vaults.updateActive(proposed)) return false;
    this.revision++;
    this.notify();
    this.emitMutation({ action: 'commit' });
    return true;
  }

  public commit() {
    return this.transact(()=>({action:'commit'}));
  }

  constructor() {
    this.ambientBuffer = new AmbientObservationBuffer(this);
    if (typeof window !== 'undefined' && window.electronAPI?.memoryLoad) {
      this.ready = this.loadFromDiskOrMigrate();
    } else {
      try {
        this.loadLocal();
        this.isLoaded = true;
      } catch {
        this.reportError('Memória local inválida. Gravação suspensa.');
      }
    }
  }

  /**
   * Ingere fala ambiente passiva através do AmbientObservationBuffer em RAM (sem inchar o SSD)
   */
  public ingestAmbientObservation(
    transcript: string,
    speakerVerification?: {
      verified?: boolean;
      speaker?: string;
      role?: 'owner' | 'family' | 'guest' | 'unknown';
      householdVoiceSummary?: string | null;
    },
    now: number = Date.now()
  ) {
    // Passive audio is never evidence of a request to remember something.
    // Explicit requests go through the active conversation's memory tool.
    return {accepted:false, consolidatedNow:false, reason:'explicit_request_required'};
  }

  public subscribe(cb: () => void) {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  private notify() {
    this.listeners.forEach((cb) => {
      try { cb(); } catch {}
    });
  }

  public async loadFromDiskOrMigrate(): Promise<void> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (vaults.active.vault_id !== 'owner' || !api?.memoryLoad) return;
    this.isLoaded = false;
    try {
      const res = await api.memoryLoad();
      if (!res?.success) throw Error();
      await vaults.recoverRegistration();
      this.diskRevision = res.diskRevision;
      if (Array.isArray(res.data?.atoms)) {
        // O disco é autoritativo, inclusive quando o usuário excluiu o último registro.
        this.data = { ...structuredClone(res.data), episodicDigest: [...res.data.episodicDigest ?? []] };
      } else if (res.corrupted) {
        console.warn('[Memory] Memória corrompida isolada em quarentena.');
      } else if (res.data != null) {
        throw Error();
      } else if (res.needMigration && this.loadLocal()) {
        if (!api.memorySave || !(await api.memorySave(this.data,this.diskRevision)).success) throw Error();
        const disk = await api.memoryLoad();
        if (!disk.success || JSON.stringify(disk.data) !== JSON.stringify(this.data)) throw Error();
        this.diskRevision = disk.diskRevision;
        localStorage.setItem('jarvis_memory_migrated', 'true');
        localStorage.removeItem(STORAGE_KEY);
      }
      normalizeAtoms(vaults.active, this.data.atoms);
      this.revision++;
      this.isLoaded = true;
      this.notify();
      vaults.notify();
    } catch {
      this.reportError('Falha ao carregar ou migrar a memória. Gravação suspensa.');
    }
  }

  private loadLocal(): boolean {
    if (typeof localStorage === 'undefined' || localStorage.getItem('jarvis_memory_migrated') === 'true') return false;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return false;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.atoms)) throw Error();
    this.data = {
      ...parsed,
      episodicDigest: parsed.episodicDigest ?? [],
      atoms: parsed.atoms.map((a: MemoryAtom) => {
        const heuristic = a.source === 'heuristic' || (!a.source && /^(?:tarefa|foco|stack|proj|pref|estilo)_/i.test(a.k));
        const days = a.k.startsWith('foco_') ? 3 : a.k.startsWith('tarefa_') ? 7 : 30;
        return {
          ...a,
          title: a.title ?? this.generateTitle(a.v),
          tags: a.tags ?? this.extractTags(`${a.k} ${a.v}`),
          w: a.w ?? (heuristic ? 7 : 9),
          pinned: a.pinned ?? !heuristic,
          source: a.source ?? (heuristic ? 'heuristic' : 'explicit'),
          expiresAt: a.expiresAt ?? (heuristic ? (a.t ?? Date.now()) + days * 86400000 : undefined),
        };
      }),
    };
    return true;
  }

  private lastError = '';
  private reportError(message: string) {
    this.lastError = message;
    vaults.error = message;
    vaults.notify();
    return false;
  }

  private revision = 0;
  private get inventoryRevision() { return this.revision + vaults.registryRevision; }
  private session = 0;
  private pending?: Promise<boolean>;
  private get registered() {
    return vaults.items.filter(v=>v.vault_id!=='guest').length;
  }

  public inventory(now = Date.now()) {
    const v = vaults.active;
    return memoryInventory(this.data.atoms,v.vault_id,now,this.inventoryRevision,this.session,this.registered,auditProfile(v));
  }

  public current(version: MemoryVersion) {
    return this.isLoaded && version.profile===vaults.active.vault_id && version.auditId===auditProfile(vaults.active)
      && version.session===this.session && version.revision===this.inventoryRevision
      && version.registered===this.registered && Date.now()<version.validUntil;
  }

  public endSession() {
    this.session++;
    this.notify();
  }

  // Retrocompatibilidade de leitura. Nenhum objeto entregue ao consumidor pertence ao armazenamento.
  public get store(): CompressedMemoryStore {
    return structuredClone({...this.data,atoms:this.data.atoms.filter(a=>this.belongsToActiveProfile(a))});
  }

  public async verify(version:MemoryVersion, rows:MemoryAtom[]) {
    if (version.profile!=='owner' || !this.current(version)) return [];
    const disk = await window.electronAPI?.memoryLoad?.().catch(()=>undefined);
    if (!this.current(version) || !disk?.success || !Array.isArray(disk.data?.atoms)) return [];
    return rows.filter(a=>a.source==='explicit' && disk.data.atoms.some((row:MemoryAtom)=>
      row.vault_id===version.profile && row.k===a.k && row.v===a.v && isActiveAtom(row)));
  }

  // Só publica o rascunho depois da confirmação. Cada operação começa na última versão confirmada.
  private transact(change:DraftChange, version?:MemoryVersion, durable=false):Promise<boolean> {
    const profile=vaults.active, session=this.session;
    const owner=profile.vault_id==='owner', guest=profile===vaults.guest;
    const active=()=>profile===vaults.active && session===this.session;
    const api=typeof window!=='undefined'?window.electronAPI:undefined;
    const fail=(message:string)=>active() && this.reportError(message);
    const run=async()=>{
      if (!this.isLoaded) await this.ready;
      if (guest || !this.isLoaded || !active() || !vaults.items.includes(profile)) return false;
      if (version && !this.current(version)) return fail('A memória mudou. Reabra o registro antes de salvar.');
      if (durable && (!owner || !api?.memorySave || !api.memoryLoad)) return false;
      if (version && owner && !api?.memorySave) return fail('Persistência da memória indisponível.');
      const base=this.data;
      const draft=structuredClone(base);
      const event=change(draft);
      if (!event) return fail('Alteração inválida ou não permitida neste perfil.');
      if (event==='unchanged') {
        if (!durable) return true;
        const disk=await api!.memoryLoad!();
        return active() && !!disk?.success && (this.diskRevision!==undefined ?
          this.diskRevision===disk.diskRevision : JSON.stringify(disk.data)===JSON.stringify(base));
      }
      const updated={...profile};
      normalizeAtoms(updated,draft.atoms);
      if (owner && (api?.memorySave || api?.memoryLoad)) {
        if (!api.memorySave || !api.memoryLoad) return fail('Persistência da memória indisponível.');
        const saved=await api.memorySave(draft,this.diskRevision);
        if (!saved?.success) return fail(saved?.error || 'Falha ao salvar memória principal.');
        const disk=await api.memoryLoad();
        if (!disk?.success || JSON.stringify(disk.data)!==JSON.stringify(draft))
          return fail('Não foi possível confirmar a memória por releitura.');
        this.diskRevision=disk.diskRevision;
      } else if (!owner && !guest) {
        const previous=vaults.read(profile.vault_id);
        normalizeAtoms({...profile},previous.atoms);
        if (JSON.stringify(previous)!==JSON.stringify(base)) return fail('A memória local mudou. Recarregue antes de salvar.');
        if (!vaults.save(draft)) return false;
      }
      // Uma troca durante o IPC não transfere o resultado para a pessoa que entrou.
      Object.assign(base,draft);
      if (this.data!==base || profile!==vaults.active) return false;
      this.revision++;
      profile.core_profile=updated.core_profile;
      if (vaults.error===this.lastError) vaults.error='';
      if (!guest) vaults.persist();
      this.notify();
      if (!active()) return false;
      this.emitMutation(event);
      return !guest && (!owner || !!api?.memorySave);
    };
    const safeRun=()=>run().catch(()=>fail('Falha ao salvar ou conferir a memória.'));
    if (!owner || (!api?.memorySave && !api?.memoryLoad)) return safeRun();
    const result=this.pending ? this.pending.then(safeRun) : safeRun();
    this.pending=result;
    void result.finally(()=>{ if(this.pending===result) this.pending=undefined; });
    return result;
  }

  /**
   * Extrai as palavras-chave principais e gera uma chave semântica única
   * Exemplo: prefix="proj", content="desenvolvendo banco com supabase" -> "proj_banco_supabase"
   */
  public generateSemanticKey(prefix: string, content: string): string {
    const normalized = content
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ');
    const words = normalized
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    const mainWords = words.slice(0, 2);
    const slug = mainWords.join('_') || 'geral';
    return `${prefix}_${slug}`;
  }

  /**
   * Gera um título limpo e legível para nós do grafo (até 24 caracteres)
   */
  public generateTitle(content: string): string {
    const clean = content.trim().replace(/[.,;:!?]+$/, '');
    if (clean.length <= 24) return clean;
    const words = clean.split(/\s+/);
    let res = '';
    for (const w of words) {
      if ((res + ' ' + w).trim().length > 24) break;
      res = (res + ' ' + w).trim();
    }
    return res || clean.slice(0, 24);
  }

  /**
   * Extrai tags relevantes (palavras >= 4 letras sem stop-words) para links cruzados
   */
  public extractTags(text: string): string[] {
    const norm = text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ');
    const words = norm.split(/\s+/).filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
    return Array.from(new Set(words)).slice(0, 6);
  }

  /**
   * Token pruning interno usado para indexação e busca semântica
   */
  public pruneTokens(text: string): string {
    return text
      .replace(/[^\w\sÀ-ÿ0-9:/.-]/gi, '')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w.toLowerCase()))
      .join(' ')
      .slice(0, 140);
  }

  public searchAtoms(query: string, limit = 5, snapshot=this.inventory()): MemoryAtom[] {
    if (!query.trim() || vaults.active===vaults.guest || !this.current(snapshot.version)) return [];
    const spec=parseMemoryQuery(query);
    if (spec.unknown || spec.historical) return [];
    const rows=snapshot.atoms.filter(a=>safeAtom(a) && (!spec.category || a.c===spec.category));
    return spec.id || spec.title ? byReference(rows,spec).slice(0,limit) : rank(rows,query,limit);
  }

  /**
   * Determina a categoria com base na chave ou conteúdo
   */
  public inferCategory(key: string): MemoryCategory {
    const k = key.toLowerCase();
    const personal = personalCategory(key,key);
    if (personal) return personal;
    if (k.includes('comerc') || k.includes('venda') || k.includes('preco') || k.includes('preço') || k.includes('cliente') || k.includes('propost')) return 'comercial';
    if (k.includes('conhec') || k.includes('tecnic') || k.includes('arte') || k.includes('design') || k.includes('framework')) return 'conhecimentos';
    if (k.includes('comport') || k.includes('habito') || k.includes('hábito') || k.includes('atencao') || k.includes('atenção') || k.includes('rotina')) return 'comportamento';
    if (k.includes('prefer') || k.includes('tom') || k.includes('idioma') || k.includes('estilo') || k.includes('regra')) return 'preferencias';
    if (k.includes('proj') || k.includes('stack') || k.includes('app') || k.includes('repo') || k.includes('tarefa') || k.includes('foco')) return 'projetos';
    if (k.includes('arquitet') || k.includes('decis') || k.includes('padrao') || k.includes('audio') || k.includes('nota')) return 'decisoes';
    if (k.includes('tool') || k.includes('ferramenta') || k.includes('chrome') || k.includes('tela') || k.includes('api')) return 'ferramentas';
    return 'sistema';
  }

  /**
   * Extrai fatos permanentes em português natural e preserva frases completas
   */
  public ingestInteraction(userText: string, jarvisReply: string) {
    const cleanUser = userText.trim();
    if (!cleanUser || cleanUser.length < 3 || cleanUser.startsWith('[SISTEMA:')) return;

    // Regras comportamentais estritas (Sempre Pinned e Explícito)
    if (
      /(?:n[aã]o|nunca|jamais|pare de|evite|deixe de)\s+(?:de\s+)?(?:me\s+)?corrigi?r?(?:indo|[ae])?/i.test(cleanUser) ||
      /(?:quero|pe[çc]o|gostaria|desejo)\s+(?:que\s+)?(?:voc[eê]\s+)?(?:n[aã]o|nunca)\s+(?:me\s+)?corrij[ae]/i.test(cleanUser) ||
      /n[aã]o\s+(?:fique|venha)\s+(?:me\s+)?corrigindo/i.test(cleanUser) ||
      /n[aã]o\s+corrij[ae]\s+(?:a\s+minha|minha)?\s*(?:pron[uú]ncia|fala|palavra)/i.test(cleanUser)
    ) {
      this.upsertAtom(
        'regra_comportamento',
        'NUNCA corrigir o usuário em nenhuma hipótese (incluindo pronúncia, termos ou fala)',
        10,
        'preferencias',
        'Não Corrigir Usuário',
        undefined,
        { pinned: true, source: 'explicit' }
      );
    } else if (/(?:n[aã]o|nunca|jamais)\s+(?:me\s+)?(?:interrompa|corte)/i.test(cleanUser)) {
      this.upsertAtom(
        'regra_comportamento',
        'Não interromper a fala do usuário',
        10,
        'preferencias',
        'Não Interromper',
        undefined,
        { pinned: true, source: 'explicit' }
      );
    }

    // Etapa 3.1.5: Ignorar negações de preferências ou gostos ("não gosto de", "nunca prefiro", etc.)
    const hasNegation = /(?:n[aã]o|nunca|jamais|deixo de)\s+(?:gosto|gosta|prefiro|curto|desenvolvo|trabalho|uso)/i.test(cleanUser);

    // Padrões semânticos flexíveis:
    // Heurísticas viram source: 'heuristic', pinned: false, w <= 7, com TTL (Etapa 3.1.5)
    const patterns: Array<{
      regex: RegExp;
      prefix: string;
      defaultKey?: string;
      weight: number;
      category: MemoryCategory;
      titlePrefix?: string;
      pinned: boolean;
      source: 'explicit' | 'heuristic';
      ttlDays?: number;
    }> = [
      { regex: /(?:meu nome [eé]|me chamo)\s+([a-zA-ZÀ-ÿ\s]+)/i, prefix: 'pref', defaultKey: 'user_nome', weight: 10, category: 'perfil', titlePrefix: 'Nome do Usuário', pinned: true, source: 'explicit' },
      { regex: /(?:me\s+chame\s+de|pode\s+me\s+chamar\s+de)\s+([a-zA-ZÀ-ÿ\s]+)/i, prefix: 'pref', defaultKey: 'user_tratamento', weight: 10, category: 'preferencias', titlePrefix: 'Tratamento', pinned: true, source: 'explicit' },
      { regex: /(?:lembre(?:-se)? que|guarde que|anote que)\s+(.+)/i, prefix: 'nota', weight: 10, category: 'decisoes', pinned: true, source: 'explicit' },
      // Heurísticas (w <= 7, pinned: false, source: 'heuristic', com TTL 30 dias)
      { regex: /(?:trabalho com|uso a stack|minha stack [eé])\s+([^.,;]+)/i, prefix: 'stack', weight: 7, category: 'projetos', pinned: false, source: 'heuristic', ttlDays: 30 },
      { regex: /(?:meu projeto|estou criando|desenvolvendo)\s+([^.,;]+)/i, prefix: 'proj', weight: 7, category: 'projetos', pinned: false, source: 'heuristic', ttlDays: 30 },
      { regex: /(?:prefiro|gosto de)\s+([^.,;]+)/i, prefix: 'pref', weight: 7, category: 'preferencias', pinned: false, source: 'heuristic', ttlDays: 30 },
      { regex: /(?:meu estilo|eu costumo falar|gíria que eu uso|como eu falo)\s+(.+)/i, prefix: 'estilo', weight: 7, category: 'preferencias', pinned: false, source: 'heuristic', ttlDays: 30 },
      { regex: /(?:preciso|tenho que|vou|devo)\s+(?:terminar|entregar|fazer|finalizar)\s+(.+?)(?:\s+(?:hoje|amanhã|até|na sexta|no domingo)|$)/i, prefix: 'tarefa', weight: 7, category: 'projetos', pinned: false, source: 'heuristic', ttlDays: 7 },
      { regex: /(?:estou trabalhando|meu foco|focando)\s+(?:em|no|na)\s+([^.,;]+)/i, prefix: 'foco', weight: 7, category: 'projetos', pinned: false, source: 'heuristic', ttlDays: 3 },
    ];

    for (const p of patterns) {
      if (hasNegation && (p.prefix === 'pref' || p.prefix === 'stack' || p.prefix === 'proj' || p.prefix === 'estilo')) {
        continue;
      }

      const match = cleanUser.match(p.regex);
      if (match && match[1]) {
        let rawContent = match[1].trim();
        // Descarta se a própria captura começar com negação
        if (/^(?:n[aã]o|nunca)\s+/i.test(rawContent)) {
          continue;
        }

        // Etapa 3.3.6: Captura de nome e tratamento limitada estritamente a 1 a 3 palavras
        if (p.defaultKey === 'user_nome' || p.defaultKey === 'user_tratamento') {
          rawContent = rawContent.split(/\s+(?:e|mas|que|porque|onde|quando|pra|para|com)\b/i)[0].trim();
          const words = rawContent.split(/\s+/).filter(Boolean).slice(0, 3);
          rawContent = words.join(' ');
        }

        if (rawContent.length >= 3) {
          const key = p.defaultKey || this.generateSemanticKey(p.prefix, rawContent);
          const capitalizedVal = rawContent.charAt(0).toUpperCase() + rawContent.slice(1);
          const title = p.titlePrefix || this.generateTitle(capitalizedVal);
          const expiresAt = p.ttlDays ? Date.now() + p.ttlDays * 24 * 3600 * 1000 : undefined;
          this.upsertAtom(key, capitalizedVal, p.weight, p.category, title, undefined, {
            pinned: p.pinned,
            source: p.source,
            expiresAt,
          });
        }
      }
    }

    // Etapa 5.6 (Sub-tarefa 5.6.3): Extração Cognitiva Autônoma (conhecimentos, comportamento e comercial)
    this.ingestAutonomousCognitiveInsights(cleanUser, jarvisReply);

    // Digest episódico
    const compressedTurn = `U:${this.pruneTokens(cleanUser)}->J:${this.pruneTokens(jarvisReply)}`;
    return this.transact(draft=>{
      draft.episodicDigest=[...draft.episodicDigest,compressedTurn].slice(-6);
      return {action:'commit'};
    });
  }

  /**
   * Extrator Cognitivo Autônomo (Etapa 5.6 - Sub-tarefa 5.6.3):
   * Captura conhecimentos, técnicas, noções de arte/design, pontos de atenção comportamentais
   * e aspectos comerciais sem depender de comandos explícitos "lembre que".
   */
  public ingestAutonomousCognitiveInsights(userText: string, jarvisReply: string): void {
    const cleanUser = userText.trim();
    if (cleanUser.length < 5) return;

    // 1. NOÇÕES TÉCNICAS E CONHECIMENTOS (c: 'conhecimentos')
    // Ex: "estava pintando uma maçã e esqueci da iluminação", "contraste de valor define o volume", "shaders glsl"
    const isArtOrTechnique =
      /(?:pintando|desenhando|ilustrando|pintura|desenho|ilustra[çc][ãa]o|quadro|ma[çc][ãa]|natureza\s+morta)\b/i.test(cleanUser) ||
      /(?:ilumina[çc][ãa]o|luz\s+e\s+sombra|contraste\s+de\s+valor|ponto\s+de\s+fuga|perspectiva|paleta\s+de\s+cor|shaders?|glsl)\b/i.test(cleanUser);

    if (isArtOrTechnique) {
      if (/(?:ilumina[çc][ãa]o|luz|sombra|fonte\s+de\s+luz)/i.test(cleanUser)) {
        this.upsertAtom(
          'conhec_artes_iluminacao',
          'Definir direção e intensidade da fonte de luz antes de aplicar cores e sombras em ilustrações e pinturas',
          9,
          'conhecimentos',
          'Noção: Iluminação e Luz',
          ['artes', 'pintura', 'iluminacao', 'luz', 'desenho'],
          {
            pinned: true,
            source: 'agent',
            hierarchyPath: ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Pintura'],
            parentKey: 'cat_conhecimentos',
          }
        );

        // Deriva regra de conduta comportamental para o Jarvis
        this.upsertAtom(
          'regra_conduta_artes',
          'Perguntar sobre a direção da iluminação e intensidade de luz antes de opinar sobre cores em criações artísticas',
          9,
          'preferencias',
          'Conduta: Foco em Iluminação',
          ['conduta', 'artes', 'iluminacao', 'jarvis'],
          {
            pinned: true,
            source: 'agent',
            hierarchyPath: ['Senhor', 'Preferências', 'Conduta do Jarvis'],
            parentKey: 'cat_preferencias',
          }
        );
      } else if (/(?:contraste|valor|volume)/i.test(cleanUser)) {
        this.upsertAtom(
          'conhec_artes_contraste',
          'Contraste de valor tonal define o volume e a tridimensionalidade das formas',
          9,
          'conhecimentos',
          'Noção: Contraste e Volume',
          ['artes', 'volume', 'contraste', 'design'],
          {
            pinned: true,
            source: 'agent',
            hierarchyPath: ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Fundamentos'],
            parentKey: 'cat_conhecimentos',
          }
        );
      }
    }

    // 2. DEFEITOS, HÁBITOS E PONTOS DE ATENÇÃO (c: 'comportamento')
    // Ex: "esqueci de novo", "sempre esqueço da iluminação", "sou perfeccionista demais", "travei no projeto", "procrastinando"
    const isForgetful = /(?:esqueci|esquecendo|sempre\s+esque[çc]o|vivo\s+esquecendo|tenho\s+esquecido)\s+(?:de\s+)?([^.,;!?]+)/i.exec(cleanUser);
    if (isForgetful && isForgetful[1]) {
      const topic = isForgetful[1].trim();
      const slug = this.generateSemanticKey('atencao', topic);
      this.upsertAtom(
        slug,
        `Ponto de atenção do Senhor: tendência a esquecer de ${topic}. Jarvis deve agir como lembrete preventivo assertivo.`,
        10,
        'comportamento',
        `Atenção: ${this.generateTitle(topic)}`,
        ['comportamento', 'atencao', 'esquecimento', 'habito'],
        {
          pinned: true,
          source: 'agent',
          hierarchyPath: ['Senhor', 'Comportamento', 'Pontos de Atenção'],
          parentKey: 'cat_comportamento',
        }
      );
    }

    const isScopeOrPerfectionism = /(?:perfeccionis(?:mo|ta)|escopo\s+demais|adicionando\s+coisa\s+demais|travei\s+no\s+projeto|procrastin(?:ando|a[çc][ãa]o)|enrolando\s+pra\s+terminar)/i.test(cleanUser);
    if (isScopeOrPerfectionism) {
      this.upsertAtom(
        'comport_atencao_perfeccionismo',
        'Tendência a perfeccionismo e expansão de escopo que atrasa entregas; Jarvis deve cobrar fechamento de versão e entregas parciais',
        10,
        'comportamento',
        'Atenção: Perfeccionismo e Escopo',
        ['comportamento', 'escopo', 'prazos', 'perfeccionismo'],
        {
          pinned: true,
          source: 'agent',
          hierarchyPath: ['Senhor', 'Comportamento', 'Pontos de Atenção'],
          parentKey: 'cat_comportamento',
        }
      );
    }

    // 3. COMERCIAL, VENDAS E CLIENTES (c: 'comercial')
    // Ex: "receio de cobrar", "medo de passar o preço", "não sei quanto cobrar do cliente", "proposta parada", "cliente sumiu"
    const isCommercialHesitation =
      /(?:receio|medo|vergonha|inseguran[çc]a|d[uú]vida)\s+(?:de\s+)?(?:cobrar|passar\s+o\s+pre[çc]o|mandar\s+a\s+proposta|pedir\s+adiantado|pedir\s+o\s+valor)/i.test(cleanUser) ||
      /(?:n[aã]o\s+sei\s+quanto\s+cobrar|quanto\s+devo\s+cobrar)/i.test(cleanUser);

    if (isCommercialHesitation) {
      this.upsertAtom(
        'comercial_postura_vendas',
        'Insegurança recorrente na precificação e envio de propostas; Jarvis deve incentivar cobrança justa, envio imediato e clareza de honorários',
        9,
        'comercial',
        'Postura Comercial: Cobrança e Envio',
        ['comercial', 'vendas', 'preco', 'proposta', 'clientes'],
        {
          pinned: true,
          source: 'agent',
          hierarchyPath: ['Senhor', 'Comportamento', 'Comercial'],
          parentKey: 'cat_comercial',
        }
      );
    }

    const clientProposalMatch = /(?:proposta\s+d[eo]|or[çc]amento\s+d[eo]|cliente)\s+([A-Za-zÀ-ÿ0-9_\-\s]{3,25})/i.exec(cleanUser);
    if (clientProposalMatch && clientProposalMatch[1] && /(?:pendente|parada|aguardando|enviar|fechar)/i.test(cleanUser)) {
      const clientName = clientProposalMatch[1].trim();
      const slug = this.generateSemanticKey('cli', clientName);
      this.upsertAtom(
        slug,
        `Proposta ou negociação em aberto com ${clientName}. Exige acompanhamento ativo e cobrança de retorno.`,
        8,
        'comercial',
        `Cliente: ${this.generateTitle(clientName)}`,
        ['comercial', 'cliente', 'proposta', 'negociacao'],
        {
          pinned: true,
          source: 'agent',
          hierarchyPath: ['Senhor', 'Comportamento', 'Comercial', 'Clientes'],
          parentKey: 'cat_comercial',
        }
      );
    }
  }

  public async rememberConfirmed(value:string, key?:string, category?:MemoryCategory, weight=10) {
    const session=this.session;
    const saved=await this.transact(draft=>{
      if (typeof value!=='string' || (key!==undefined && !validKey(key))) return false;
      const text=value.trim();
      const current=draft.atoms.find(a=>this.belongsToActiveProfile(a) && (key ? a.k===key :
        a.v===text && a.source==='explicit' && a.expiresAt==null));
      const k=current?.k ?? key ?? 'nota_'+crypto.randomUUID();
      const behavior=behavioralPreference(text);
      const c=category ?? current?.c ?? personalCategory(k,text) ?? (behavior?'preferencias':this.inferCategory(text));
      if (!validFields({value,category:c,weight}) || restricted(text) || restricted(k) ||
          c==='biometria' || current?.c==='biometria' || current?.source==='biometric') return false;
      if (current?.v===text && current.source==='explicit' && current.pinned && current.expiresAt==null &&
          (!category || category===current.c)) return 'unchanged';
      return this.put(draft,k,text,weight,c,this.generateTitle(text),this.extractTags(text),
        {source:'explicit',pinned:true,type:behavior?'behavioral':current?.type});
    },undefined,true);
    if (session===this.session && typeof window!=='undefined') window.electronAPI?.memoryReceipt?.(saved?'verified':'failed');
    return saved;
  }

  // A interface só pode fornecer os campos editáveis. ID, dono, origem e datas são internos.
  public mutate(version:MemoryVersion, input:MemoryEdit) {
    if (!version || !input || vaults.active===vaults.guest) return Promise.resolve(false);
    const edit=structuredClone(input);
    return this.transact(draft=>{
      const fields=edit.action==='delete'?['action','id']:
        ['action',edit.action==='create'?'key':'id','value','title','category','weight','type'];
      if (Object.keys(edit).some(k=>!fields.includes(k))) return false;
      if (edit.action==='create') {
        if (!validKey(edit.key) || draft.atoms.some(a=>a.k===edit.key || a.id===edit.key)) return false;
        return this.put(draft,edit.key,edit.value,edit.weight??9,edit.category,edit.title,undefined,
          {pinned:true,source:'explicit',categorySelected:true,type:edit.type});
      }
      if (!validKey(edit.id)) return false;
      const matches=draft.atoms.filter(a=>this.belongsToActiveProfile(a) && (a.id??a.k)===edit.id);
      if (matches.length!==1) return false;
      const a=matches[0];
      if (edit.action==='delete') return this.remove(draft,a);
      if (edit.action!=='edit' || a.source==='biometric' || a.c==='biometria') return false;
      return this.put(draft,a.k,edit.value,edit.weight??a.w,edit.category,edit.title,undefined,
        {source:'explicit',categorySelected:true,type:edit.type??a.type},'edit');
    },{...version});
  }

  public upsertAtom(key:string, value:string, weight=7, category?:MemoryCategory, title?:string,
    tags?:string[], options?:AtomOptions) {
    const details=structuredClone({tags,options});
    return this.transact(draft=>this.put(draft,key,value,weight,category ?? this.inferCategory(key),
      title,details.tags,details.options));
  }

  private put(draft:CompressedMemoryStore, key:string, value:string, weight:number, category:MemoryCategory,
    title?:string, tags?:string[], options:AtomOptions={},mode:'edit'|'upsert'='upsert'):MutationEvent|false|'unchanged' {
    if (!validKey(key) || !validFields({value,category,weight,title,type:options.type}) ||
        Object.keys(options).some(k=>!['source','pinned','type','categorySelected','parentKey','hierarchyPath','expiresAt'].includes(k)) ||
        (options.pinned!==undefined && typeof options.pinned!=='boolean') ||
        (options.categorySelected!==undefined && typeof options.categorySelected!=='boolean') ||
        (options.parentKey!==undefined && !validKey(options.parentKey)) ||
        (options.hierarchyPath!==undefined && (!Array.isArray(options.hierarchyPath) ||
          options.hierarchyPath.some(part=>typeof part!=='string'))) ||
        (tags && (!Array.isArray(tags) || tags.some(t=>typeof t!=='string'))) ||
        (options.expiresAt!=null && !Number.isFinite(options.expiresAt)) ||
        (options.source && !['explicit','heuristic','agent','project_auditor','biometric'].includes(options.source))) return false;
    const matches=draft.atoms.filter(a=>a.k===key || a.id===key);
    const old=matches[0];
    if (matches.length>1 || (old && (old.k!==key || !this.belongsToActiveProfile(old) || !isActiveAtom(old)))) return false;
    const pinned=!!options.pinned || options.source==='explicit' || options.source==='biometric' ||
      key==='regra_comportamento' || /^(?:pref_user_|nota_|bio_)/.test(key);
    const source=options.source ?? (pinned?'explicit':'heuristic');
    if (source!=='biometric' && (category==='biometria' || old?.source==='biometric' || old?.c==='biometria' ||
        restricted([key,value,title,options.parentKey,...options.hierarchyPath??[],...tags??[]].join(' ')))) return false;
    if (old && (old.pinned || old.source==='explicit') && source!=='explicit' &&
        !(source===old.source && (source==='biometric'||source==='project_auditor'))) return false;
    if (old && source==='biometric' && old.source!=='biometric') return false;
    const now=Date.now(), text=value.trim();
    const type=options.categorySelected && ['perfil','biometria','relacoes'].includes(category) ? 'factual' :
      options.categorySelected && category==='preferencias' ? 'behavioral' : options.type ?? old?.type;
    const atom:MemoryAtom={
      ...old,k:key,v:text,content:text,w:weight,t:now,updated_at:now,created_at:old?.created_at??old?.t??now,
      // Uma edição manual não transforma um candidato da auditoria em projeto confirmado.
      c:category, type, source:mode==='edit'?old?.source:source,
      pinned:mode==='edit'?old?.pinned:old?.pinned || pinned, vault_id:vaults.active.vault_id,
      title:title?.trim() || old?.title || this.generateTitle(text),
      tags:tags ?? old?.tags ?? this.extractTags(`${key} ${text}`),
      categorySelected:options.categorySelected??old?.categorySelected,
      hierarchyPath:options.hierarchyPath??old?.hierarchyPath,
      parentKey:options.parentKey??old?.parentKey,
      expiresAt:options.expiresAt??old?.expiresAt,
    };
    if (old) {
      if (JSON.stringify({...atom,t:old.t,updated_at:old.updated_at})===JSON.stringify(old)) return 'unchanged';
      draft.atoms[draft.atoms.indexOf(old)]=atom;
    } else draft.atoms.push(atom);
    return {action:'upsert',key,value:text};
  }

  public consolidate(result:{action:string;id?:string;merge_id?:string;content:string;type:Kind},
    hits:MemoryAtom[],version:MemoryVersion) {
    const {action,id,merge_id,content,type}=result;
    if (action==='IGNORE') return Promise.resolve(true);
    if (!['ADD','UPDATE','MERGE'].includes(action) || typeof content!=='string' ||
        !['behavioral','factual'].includes(type) || vaults.active===vaults.guest) return Promise.resolve(false);
    const text=content.trim(), references=structuredClone(hits);
    return this.transact(draft=>{
      const rows=draft.atoms.filter(a=>this.belongsToActiveProfile(a) && isActiveAtom(a));
      const find=(key?:string)=>rows.find(a=>a.k===key && !a.pinned && a.source!=='explicit' && safeAtom(a) &&
        references.some(h=>h.k===key && h.v===a.v && h.t===a.t && this.belongsToActiveProfile(h)));
      const target=action==='ADD'?undefined:find(id);
      const other=action==='MERGE'?find(merge_id):undefined;
      if ((action!=='ADD' && !target) || (action==='MERGE' && (!other || other===target))) return false;
      if (rows.some(a=>a!==target && a!==other && a.v.toLowerCase()===text.toLowerCase())) return 'unchanged';
      if (other) other.expiresAt=Date.now();
      const key=target?.k??crypto.randomUUID();
      const event=this.put(draft,key,text,target?.w??7,target?.c??'sistema',this.generateTitle(text),
        this.extractTags(text),{source:target?.source??'agent',type});
      if (!event) return false;
      if (event==='unchanged') return other ? {action:'commit'} : event;
      draft.atoms.find(a=>a.k===key)!.confidence=.8;
      return event;
    },{...version});
  }

  // Compatibilidade com integrações antigas. O estado vocal pertence apenas ao reconhecimento local.
  public syncBiometricProfileAtom(_status: {enrolled:boolean; speaker?:string; score?:number; samplesCount?:number; engine?:string}) {}
  public syncHouseholdVoicesHypothesis(_summary?:string|null) {}

  private belongsToActiveProfile(a: MemoryAtom) {
    return !a.vault_id || a.vault_id === vaults.active.vault_id;
  }

  private remove(draft:CompressedMemoryStore, atom:MemoryAtom):MutationEvent {
    draft.atoms.splice(draft.atoms.indexOf(atom),1);
    return {action:'delete',key:atom.k,value:atom.v};
  }

  public deleteAtom(key:string) {
    return this.transact(draft=>{
      const matches=draft.atoms.filter(a=>a.k===key && this.belongsToActiveProfile(a));
      return matches.length===1 ? this.remove(draft,matches[0]) : false;
    });
  }

  public clearAll() {
    return this.transact(draft=>{
      draft.atoms=draft.atoms.filter(a=>!this.belongsToActiveProfile(a));
      draft.episodicDigest=[];
      return {action:'clear'};
    });
  }

  public buildCompressedContextBlock(currentQuery = '', includeDigest = false): string {
    const rankedAtoms = this.getAllAtoms().filter(a=>a.k!=='regra_comportamento' && safeAtom(a));
    const totalCount = rankedAtoms.length;

    if (currentQuery) {
      const stopwords = new Set(['que', 'com', 'para', 'por', 'como', 'mais', 'meu', 'minha', 'onde', 'qual', 'quem', 'isso', 'esse', 'essa', 'este', 'esta', 'dos', 'das', 'uma', 'uns', 'umas']);
      const qTokens = this.pruneTokens(currentQuery)
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !stopwords.has(t));

      rankedAtoms.sort((a, b) => {
        const aHaystack = `${a.k} ${a.title || ''} ${a.v} ${(a.tags || []).join(' ')}`.toLowerCase();
        const bHaystack = `${b.k} ${b.title || ''} ${b.v} ${(b.tags || []).join(' ')}`.toLowerCase();
        const aMatches = qTokens.reduce((acc, t) => acc + (aHaystack.includes(t) ? 20 : 0), 0);
        const bMatches = qTokens.reduce((acc, t) => acc + (bHaystack.includes(t) ? 20 : 0), 0);
        const aPinnedBonus = (a.pinned || a.source === 'explicit') ? 50 : 0;
        const bPinnedBonus = (b.pinned || b.source === 'explicit') ? 50 : 0;
        const aScore = aMatches + aPinnedBonus + (a.w || 5);
        const bScore = bMatches + bPinnedBonus + (b.w || 5);
        return bScore - aScore || b.t - a.t;
      });
    } else {
      rankedAtoms.sort((a, b) => {
        const aPinnedBonus = (a.pinned || a.source === 'explicit') ? 50 : 0;
        const bPinnedBonus = (b.pinned || b.source === 'explicit') ? 50 : 0;
        return (bPinnedBonus + (b.w || 5)) - (aPinnedBonus + (a.w || 5)) || b.t - a.t;
      });
    }

    const catLabels: Record<MemoryCategory, string> = {
      perfil: 'Perfil do usuário',
      relacoes: 'Relações',
      preferencias: 'Preferências',
      projetos: 'Projetos',
      decisoes: 'Decisões',
      ferramentas: 'Ferramentas',
      sistema: 'Sistema',
      conhecimentos: 'Conhecimentos',
      comportamento: 'Comportamento',
      biometria: 'Biometria',
      comercial: 'Comercial',
    };

    // Teto de caracteres aumentado para acomodar mais contexto relevante por consulta (Etapa 4.4 - D6)
    const MAX_MEMORY_CHARS = 2500;
    const selectedPermanent: MemoryAtom[] = [];
    const selectedHeuristic: MemoryAtom[] = [];
    let currentLength = 0;

    for (const atom of rankedAtoms) {
      const cat = catLabels[atom.c || 'sistema'] || 'Sistema';
      const lineLen = `- [${cat}] ${atom.k}: ${atom.v}\n`.length;
      if (currentLength + lineLen > MAX_MEMORY_CHARS) {
        break;
      }
      if (atom.source === 'explicit' || atom.pinned) {
        selectedPermanent.push(atom);
      } else {
        selectedHeuristic.push(atom);
      }
      currentLength += lineLen;
    }

    const injectedCount = selectedPermanent.length + selectedHeuristic.length;
    console.log(`[Memory] injetados=${injectedCount} de ${totalCount}`);

    if (injectedCount === 0) return '';

    const blocks: string[] = [];

    if (selectedPermanent.length > 0) {
      const permLines = selectedPermanent.map((a) => {
        const cat = catLabels[a.c || 'sistema'] || 'Sistema';
        return `- [${cat}] ${a.k}: ${a.v}`;
      });
      blocks.push(`[MEMÓRIA PERMANENTE DO USUÁRIO]:\n${permLines.join('\n')}`);
    }

    if (selectedHeuristic.length > 0) {
      const heuLines = selectedHeuristic.map((a) => {
        const cat = catLabels[a.c || 'sistema'] || 'Sistema';
        return `- [${cat}] ${a.k}: ${a.v}`;
      });
      blocks.push(`[FATOS OBSERVADOS / CONTEXTO RECENTE]:\n${heuLines.join('\n')}`);
    }

    if (includeDigest && this.data.episodicDigest.length > 0) {
      blocks.push(`[HISTÓRICO RECENTE]: ${this.data.episodicDigest.slice(-2).join(' | ')}`);
    }

    return blocks.join('\n\n');
  }

  public getBehaviorRule(): string {
    return this.getAllAtoms().find((a) => a.k === 'regra_comportamento')?.v || '';
  }

  public getAllAtoms(): MemoryAtom[] {
    return this.inventory().atoms;
  }

  public getStore(): CompressedMemoryStore {
    return this.store;
  }
}

export const memoryCompressor = new MemoryCompressorService();
