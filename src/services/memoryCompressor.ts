import { stemPtToken, vaults, normalizeAtoms, type Kind } from './vaults';
import { SystemOneEngine } from '../../electron/systemOne';

export type MemoryCategory =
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
 * - Consolida padrões recorrentes a cada 10 minutos ou a cada 8 observações relevantes acumuladas,
 *   fundindo com átomos existentes em vez de criar duplicatas.
 */
export class AmbientObservationBuffer {
  private entries: AmbientObservationEntry[] = [];
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly batchThreshold: number;
  private readonly consolidationIntervalMs: number;
  private localSystemOne = new SystemOneEngine();
  private consolidationTimer: any = null;
  private lastConsolidatedAt = Date.now();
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
    this.batchThreshold = options?.batchThreshold ?? 8;
    this.consolidationIntervalMs = options?.consolidationIntervalMs ?? 10 * 60 * 1000; // 10 minutos

    if (options?.autoStartTimer !== false) {
      this.consolidationTimer = setInterval(() => {
        this.consolidateIfDue();
      }, this.consolidationIntervalMs);
      if (this.consolidationTimer && typeof this.consolidationTimer.unref === 'function') {
        this.consolidationTimer.unref();
      }
    }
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

    const pendingCount = this.entries.filter((e) => !e.consolidated).length;
    const elapsedSinceLast = now - this.lastConsolidatedAt;
    if (pendingCount >= this.batchThreshold || elapsedSinceLast >= this.consolidationIntervalMs) {
      this.consolidateBatch(now);
      return { accepted: true, consolidatedNow: true, reason: 'accepted_and_consolidated' };
    }

    return { accepted: true, consolidatedNow: false, reason: 'buffered_in_ram' };
  }

  public consolidateIfDue(now: number = Date.now()): number {
    this.pruneExpired(now);
    const pendingCount = this.entries.filter((e) => !e.consolidated).length;
    if (pendingCount === 0) return 0;
    if (pendingCount >= this.batchThreshold || now - this.lastConsolidatedAt >= this.consolidationIntervalMs) {
      return this.consolidateBatch(now);
    }
    return 0;
  }

  /**
   * Consolida observações acumuladas em RAM fundindo por tema semântico com átomos existentes no Grafo
   */
  public consolidateBatch(now: number = Date.now()): number {
    this.pruneExpired(now);
    const pending = this.entries.filter((e) => !e.consolidated);
    if (pending.length === 0) return 0;

    const grouped = new Map<AmbientObservationEntry['category'], AmbientObservationEntry[]>();
    for (const item of pending) {
      item.consolidated = true;
      const arr = grouped.get(item.category) || [];
      arr.push(item);
      grouped.set(item.category, arr);
    }

    let atomsTouched = 0;
    for (const [cat, items] of grouped.entries()) {
      const combinedSnippet = items
        .map((i) => i.transcript)
        .slice(-3)
        .join(' | ')
        .slice(0, 360);

      let targetCategory: MemoryCategory = 'comportamento';
      let keyPrefix = 'amb_habito';
      let title = 'Padrão Ambiente';
      let hierarchyPath = ['Senhor', 'Comportamento', 'Observações Ambientes'];

      if (cat === 'project_thought' || cat === 'doubt') {
        targetCategory = 'projetos';
        keyPrefix = 'amb_proj';
        title = 'Contexto de Projeto (Ambiente)';
        hierarchyPath = ['Senhor', 'Projetos', 'Observações Ambientes'];
      } else if (cat === 'art_technique') {
        targetCategory = 'conhecimentos';
        keyPrefix = 'amb_arte';
        title = 'Técnica Artística (Ambiente)';
        hierarchyPath = ['Senhor', 'Conhecimentos', 'Observações Ambientes'];
      } else if (cat === 'commercial_thought') {
        targetCategory = 'comercial';
        keyPrefix = 'amb_comercial';
        title = 'Contexto Comercial (Ambiente)';
        hierarchyPath = ['Senhor', 'Comportamento', 'Comercial'];
      } else if (cat === 'household_person') {
        targetCategory = 'biometria';
        keyPrefix = 'amb_casa';
        title = 'Menção Familiar na Casa';
        hierarchyPath = ['Senhor', 'Relações', 'Ambiente Doméstico'];
      } else if (cat === 'preference') {
        targetCategory = 'preferencias';
        keyPrefix = 'amb_pref';
        title = 'Preferência Observada';
        hierarchyPath = ['Senhor', 'Preferências', 'Observações Ambientes'];
      }

      const key = this.compressor.generateSemanticKey(keyPrefix, items[0].transcript);
      // Verifica se já existe átomo ambiente da mesma categoria com sobreposição para fundir sem duplicar
      const existingSameCat = this.compressor.store.atoms.find(
        (a) =>
          !a.pinned &&
          a.k.startsWith(keyPrefix) &&
          (a.k === key || this.compressor.calculateSimilarity(a.v, combinedSnippet) >= 0.45)
      );

      const finalKey = existingSameCat ? existingSameCat.k : key;
      const mergedValue = existingSameCat
        ? `${existingSameCat.v.split(' | ')[0]} | Recente: ${combinedSnippet}`.slice(0, 380)
        : combinedSnippet;

      this.compressor.upsertAtom(
        finalKey,
        mergedValue,
        Math.min(7, 5 + items.length),
        targetCategory,
        title,
        undefined,
        {
          pinned: false,
          source: 'heuristic',
          expiresAt: now + 14 * 24 * 3600 * 1000,
          hierarchyPath,
        }
      );
      atomsTouched++;
    }

    this.lastConsolidatedAt = now;
    this.consolidationsRun++;
    return atomsTouched;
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

export class MemoryCompressorService {
  public static readonly HARD_MAX_TOTAL_ATOMS = 150;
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

  private static readonly INITIAL_SEEDS: MemoryAtom[] = [
    {
      k: 'tom_de_voz',
      title: 'Tom de Voz',
      v: 'Britânico elegante, respostas concisas em 1-2 frases',
      w: 10,
      t: Date.now(),
      c: 'preferencias',
      tags: ['voz', 'britanico', 'estilo', 'elegante', 'respostas'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'interface_estilo',
      title: 'Dark Mode Cyber',
      v: 'Dark mode futurista com HUD cibernético e Orbe 3D',
      w: 9,
      t: Date.now(),
      c: 'preferencias',
      tags: ['interface', 'design', 'dark', 'hud', 'orbe'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'projeto_ativo',
      title: 'Jarvis Desktop OS',
      v: 'Jarvis Desktop Assistant com Grafo Sináptico',
      w: 10,
      t: Date.now(),
      c: 'projetos',
      tags: ['jarvis', 'desktop', 'grafo', 'assistente', 'electron'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'stack_core',
      title: 'Stack Tecnológica',
      v: 'React 19, Vite, TypeScript, Electron e Three.js',
      w: 9,
      t: Date.now(),
      c: 'projetos',
      tags: ['react', 'electron', 'threejs', 'typescript', 'vite', 'jarvis'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'arquitetura_ia',
      title: 'Modelos de IA',
      v: 'NVIDIA NIM MoE (Nemotron 3.5 Super VL 120B, Lightning 30B, Kimi K3.1 Pro, Mistral Large 4) com contingência offline Ollama gemma4:e2b e Kyutai Pocket TTS (portuguese_24l)',
      w: 10,
      t: Date.now(),
      c: 'decisoes',
      tags: ['nvidia', 'nemotron', 'kimi', 'mistral', 'moe', 'ollama', 'pocket-tts'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'audio_engine',
      title: 'Motor de Voz e Ouvido',
      v: 'Transcrição em português por Whisper local, com alternativas Groq e Cloudflare. Síntese de voz via OpenRouter.',
      w: 8,
      t: Date.now(),
      c: 'decisoes',
      tags: ['audio', 'voz', 'openrouter', 'whisper-local', 'pocket-tts', 'bargein'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'ferramentas_os',
      title: 'Controle do Sistema',
      v: 'Navegador Chrome, Leitura de tela nativa, Shell e Arquivos',
      w: 9,
      t: Date.now(),
      c: 'ferramentas',
      tags: ['ferramentas', 'chrome', 'sistema', 'arquivos', 'desktop'],
      pinned: true,
      source: 'explicit',
    },
    {
      k: 'atalhos_globais',
      title: 'Atalhos Globais',
      v: 'Ctrl+Shift+Espaço (HUD) e Ctrl+Shift+V / Alt+Espaço (Orbe)',
      w: 8,
      t: Date.now(),
      c: 'sistema',
      tags: ['atalhos', 'hud', 'orbe', 'sistema', 'teclado'],
      pinned: true,
      source: 'explicit',
    },
  ];

  public store: CompressedMemoryStore = {
    atoms: [...MemoryCompressorService.INITIAL_SEEDS],
    episodicDigest: ['Inicialização do sistema neural Jarvis', 'Módulos de visão e áudio operacionais'],
  };

  public isLoaded: boolean = false;
  public ready: Promise<void> = Promise.resolve();
  private principal?: CompressedMemoryStore;

  public switchStore(next: typeof vaults.active, source: string) {
    if (!this.isLoaded) throw Error('Aguarde o carregamento da memória');
    if (next !== vaults.active || next === vaults.guest) {
      const store = next === vaults.guest ? { atoms: [], episodicDigest: [] }
        : next.vault_id === 'owner' ? this.principal! : vaults.read(next.vault_id);
      if (vaults.active.vault_id === 'owner') this.principal = this.store;
      this.ambientBuffer.clear();
      this.store = store;
      vaults.active = next;
    }
    vaults.source = source;
    normalizeAtoms(next, this.store.atoms);
    vaults.notify();
    this.notify();
  }

  public commit() {
    this.saveLocal();
    this.emitMutation({ action: 'commit' });
  }
  private pendingSave: boolean = false;

  constructor() {
    this.ambientBuffer = new AmbientObservationBuffer(this);
    this.loadLocal();
    if (typeof window !== 'undefined' && window.electronAPI?.memoryLoad) {
      this.isLoaded = false;
      this.ready = this.loadFromDiskOrMigrate().catch(() => {});
    } else {
      this.isLoaded = true;
    }
  }

  /**
   * Garante teto máximo absoluto de 150 átomos totais em jarvis_memory.json no SSD (Etapa 14 — Parte E),
   * evictando primeiro átomos não-fixados mais antigos/fracos.
   */
  public enforceHardAtomCeiling(maxTotal: number = MemoryCompressorService.HARD_MAX_TOTAL_ATOMS): void {
    const now = Date.now();
    this.store.atoms = this.store.atoms.filter((a) => !a.expiresAt || a.expiresAt > now);
    if (this.store.atoms.length <= maxTotal) return;

    const nonPinned = this.store.atoms.filter((a) => !a.pinned && a.source !== 'explicit');
    const pinned = this.store.atoms.filter((a) => a.pinned || a.source === 'explicit');

    nonPinned.sort((a, b) => a.w - b.w || a.t - b.t);
    const excess = this.store.atoms.length - maxTotal;

    if (nonPinned.length >= excess) {
      const survivingNonPinned = nonPinned.slice(excess);
      this.store.atoms = [...pinned, ...survivingNonPinned];
    } else {
      pinned.sort((a, b) => {
        const aCrit = a.k === 'regra_comportamento' || a.k === 'bio_perfil_vocal_senhor' ? 100 : 0;
        const bCrit = b.k === 'regra_comportamento' || b.k === 'bio_perfil_vocal_senhor' ? 100 : 0;
        return (aCrit + a.w) - (bCrit + b.w) || a.t - b.t;
      });
      this.store.atoms = pinned.slice(pinned.length - maxTotal);
    }

    this.store.atoms.sort((a, b) => b.w - a.w || b.t - a.t);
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
    if (speakerVerification?.householdVoiceSummary) {
      this.syncHouseholdVoicesHypothesis(speakerVerification.householdVoiceSummary);
    }
    return this.ambientBuffer.ingest(transcript, speakerVerification, now);
  }

  /**
   * Registra/atualiza um único nó consolidado de hipótese de vozes recorrentes na casa (Etapa 14 — Parte C.2)
   */
  public syncHouseholdVoicesHypothesis(summaryText?: string | null): void {
    if (!summaryText || !summaryText.trim()) return;
    this.upsertAtom(
      'bio_hipotese_vozes_casa',
      summaryText.trim(),
      8,
      'biometria',
      'Vozes Recorrentes na Casa',
      ['biometria', 'ambiente', 'casa', 'vozes', 'moradores'],
      {
        pinned: false,
        source: 'biometric',
        hierarchyPath: ['Senhor', 'Biometria', 'Ambiente Doméstico'],
        parentKey: 'cat_biometria',
      }
    );
  }

  /**
   * Registra pessoa identificada no diálogo social em 2 perguntas no Grafo Cognitivo (Etapa 14 — Parte D.1):
   * ['Senhor', 'Relações', role === 'family' ? 'Família' : 'Visitantes', `${name} (${relation})`]
   */
  public registerSocialRelationNode(
    name: string,
    relation: string,
    role: 'family' | 'guest',
    samplesCount = 3
  ): MemoryAtom {
    const cleanName = name.trim();
    const cleanRel = relation.trim();
    const label = `${cleanName} (${cleanRel})`;
    const branch = role === 'family' ? 'Família' : 'Visitantes';
    const slug = cleanName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'pessoa';

    const key = `rel_${role}_${slug}`;
    const hierarchyPath = ['Senhor', 'Relações', branch, label];
    const val = `${cleanName} é ${cleanRel} do Ricardo (perfil biométrico vocal '${role}' salvo com ${samplesCount} amostras).`;

    this.upsertAtom(
      key,
      val,
      10,
      'biometria',
      label,
      ['relacoes', role === 'family' ? 'familia' : 'visitantes', slug, cleanRel.toLowerCase()],
      {
        pinned: true,
        source: 'biometric',
        hierarchyPath,
        parentKey: 'cat_biometria',
      }
    );

    return this.store.atoms.find((a) => a.k === key)!;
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
    try {
      if (typeof window !== 'undefined' && window.electronAPI?.memoryLoad) {
        const res = await window.electronAPI.memoryLoad();
        if (res?.success && res.data && Array.isArray(res.data.atoms)) {
          const diskAtoms = res.data.atoms;
          const seedKeys = new Set(MemoryCompressorService.INITIAL_SEEDS.map((s) => s.k));
          const pendingAtoms = this.store.atoms.filter((a) => !seedKeys.has(a.k));

          this.store = {
            atoms: diskAtoms,
            episodicDigest: Array.isArray(res.data.episodicDigest) ? res.data.episodicDigest : [],
          };

          for (const pendingAtom of pendingAtoms) {
            const idx = this.store.atoms.findIndex((a) => a.k === pendingAtom.k);
            if (idx >= 0) {
              this.store.atoms[idx] = pendingAtom;
            } else {
              this.store.atoms.push(pendingAtom);
            }
          }

          console.log(`[Memory] ${this.store.atoms.length} átomos carregados do disco (userData/jarvis_memory.json).`);
          this.notify();
          return;
        }
        if (res?.corrupted) {
          console.warn('[Memory] Memória em disco corrompida e movida para quarentena. Iniciando com sementes padrão.');
          this.store = {
            atoms: [...MemoryCompressorService.INITIAL_SEEDS],
            episodicDigest: ['Inicialização do sistema neural Jarvis', 'Módulos de visão e áudio operacionais'],
          };
          this.notify();
          return;
        }
      }

      // Migração única do localStorage para o disco (Etapa 4.4 - D6)
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.atoms) && parsed.atoms.length > 0) {
            this.applyLocalMigration(parsed);
            if (typeof window !== 'undefined' && window.electronAPI?.memorySave) {
              await window.electronAPI.memorySave(this.store);
              console.log('[Memory] Migração única concluída: localStorage -> userData/jarvis_memory.json.');
            }
            try {
              localStorage.removeItem(STORAGE_KEY);
              localStorage.setItem('jarvis_memory_migrated', 'true');
            } catch {}
            this.notify();
            return;
          }
        }
      }
    } catch (e: any) {
      console.warn('[Memory] Erro ao carregar ou migrar memória:', e?.message || e);
    } finally {
      this.isLoaded = true;
      normalizeAtoms(vaults.active, this.store.atoms);
      vaults.notify();
      if (this.pendingSave) {
        this.pendingSave = false;
        this.saveLocal();
      }
    }
  }

  public applyLocalMigration(parsed: any) {
    const SEED_KEYS = new Set(MemoryCompressorService.INITIAL_SEEDS.map((s) => s.k));
    const seedMap = new Map(MemoryCompressorService.INITIAL_SEEDS.map((s) => [s.k, s]));

    const migratedAtoms: MemoryAtom[] = parsed.atoms.map((a: any) => {
      const isSeed = SEED_KEYS.has(a.k);
      const seedDef = seedMap.get(a.k);

      const isVolatilePrefix = /^(?:tarefa|foco|stack|proj|pref|estilo)_/i.test(a.k);
      const isHeuristicSource = a.source === 'heuristic';
      const shouldExpire = isHeuristicSource || (!a.source && isVolatilePrefix);

      const finalSource: 'explicit' | 'heuristic' = shouldExpire ? 'heuristic' : 'explicit';
      const finalPinned = !shouldExpire;
      const finalWeight = shouldExpire ? Math.min(a.w || 7, 7) : (a.w || 9);
      const finalExpiresAt = shouldExpire
        ? (a.expiresAt || Date.now() + (a.k.startsWith('foco_') ? 3 : a.k.startsWith('tarefa_') ? 7 : 30) * 24 * 3600 * 1000)
        : undefined;

      return {
        ...a,
        title: isSeed && seedDef ? seedDef.title : (a.title || this.generateTitle(a.v || a.k)),
        v: isSeed && seedDef ? seedDef.v : a.v,
        tags: isSeed && seedDef ? seedDef.tags : (a.tags && a.tags.length > 0 ? a.tags : this.extractTags(`${a.k} ${a.v}`)),
        w: finalWeight,
        pinned: finalPinned,
        source: finalSource,
        expiresAt: finalExpiresAt,
      };
    });

    for (const initialAtom of MemoryCompressorService.INITIAL_SEEDS) {
      if (!migratedAtoms.some((a) => a.k === initialAtom.k)) {
        migratedAtoms.push({ ...initialAtom, t: Date.now() });
      }
    }

    this.store = {
      atoms: migratedAtoms,
      episodicDigest: Array.isArray(parsed.episodicDigest) ? parsed.episodicDigest : [],
    };
  }

  private loadLocal() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.atoms) && parsed.atoms.length > 0) {
            this.applyLocalMigration(parsed);
          }
        }
      }
    } catch {}
  }

  private saveLocal() {
    this.enforceHardAtomCeiling(MemoryCompressorService.HARD_MAX_TOTAL_ATOMS);
    if (!this.isLoaded) {
      this.pendingSave = true;
      this.notify();
      return;
    }
    normalizeAtoms(vaults.active, this.store.atoms);
    vaults.save(this.store);
    if (vaults.active.vault_id !== 'owner') { this.notify(); return; }
    try {
      if (typeof window !== 'undefined' && window.electronAPI?.memorySave) {
        window.electronAPI.memorySave(this.store).then(r => {
          if (!r.success) throw Error();
        }).catch(() => { vaults.error = 'Falha ao salvar memória principal'; vaults.notify(); });
      }
    } catch {}
    this.notify();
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

  public searchAtoms(query: string, limit = 5): MemoryAtom[] {
    const q = this.pruneTokens(query).toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return [...this.store.atoms]
      .map((atom) => {
        const haystack = `${atom.k} ${atom.title || ''} ${atom.v} ${(atom.tags || []).join(' ')}`.toLowerCase();
        const score = tokens.reduce((acc, t) => acc + (haystack.includes(t) ? 2 : 0), 0);
        return { atom, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.atom.w - a.atom.w)
      .slice(0, limit)
      .map((x) => x.atom);
  }

  /**
   * Determina a categoria com base na chave ou conteúdo
   */
  public inferCategory(key: string): MemoryCategory {
    const k = key.toLowerCase();
    if (k.includes('bio') || k.includes('voz') || k.includes('locutor')) return 'biometria';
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
   * Calcula a similaridade Jaccard entre dois textos para deduplicação semântica
   */
  public calculateSimilarity(str1: string, str2: string): number {
    const tokens1 = this.pruneTokens(str1).toLowerCase().split(/\s+/).filter(Boolean);
    const tokens2 = this.pruneTokens(str2).toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens1.length === 0 || tokens2.length === 0) return 0;
    const set1 = new Set(tokens1);
    const set2 = new Set(tokens2);
    let intersection = 0;
    for (const w of set1) {
      if (set2.has(w)) intersection++;
    }
    const union = new Set([...tokens1, ...tokens2]).size;
    return union === 0 ? 0 : intersection / union;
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
      console.log('[Memória Sináptica] Aprendida regra estrita no Grafo: NUNCA corrigir o usuário.');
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
      console.log('[Memória Sináptica] Aprendida regra estrita: Não interromper o usuário.');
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
      { regex: /(?:meu nome [eé]|me chamo)\s+([a-zA-ZÀ-ÿ\s]+)/i, prefix: 'pref', defaultKey: 'user_nome', weight: 10, category: 'preferencias', titlePrefix: 'Nome do Usuário', pinned: true, source: 'explicit' },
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
    this.store.episodicDigest.push(compressedTurn);
    if (this.store.episodicDigest.length > 6) {
      this.store.episodicDigest.shift();
    }

    this.saveLocal();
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

  public upsertAtom(
    key: string,
    value: string,
    weight = 7,
    category?: MemoryCategory,
    title?: string,
    tags?: string[],
    options?: {
      pinned?: boolean;
      source?: 'explicit' | 'heuristic' | 'agent' | 'biometric' | 'project_auditor';
      expiresAt?: number;
      hierarchyPath?: string[];
      parentKey?: string;
    }
  ) {
    const cat = category || this.inferCategory(key);
    const cleanVal = value.trim().slice(0, 400);
    const atomTitle = title || this.generateTitle(cleanVal);
    const atomTags = tags && tags.length > 0 ? tags : this.extractTags(`${key} ${cleanVal}`);

    const isPinned =
      options?.pinned === true ||
      options?.source === 'explicit' ||
      options?.source === 'biometric' ||
      key === 'regra_comportamento' ||
      key.startsWith('pref_user_') ||
      key.startsWith('nota_') ||
      key.startsWith('bio_');

    const atomSource = options?.source || (isPinned ? 'explicit' : 'heuristic');
    const expiresAt = options?.expiresAt;

    // 1. Busca existente por chave exata
    let existingIdx = this.store.atoms.findIndex((a) => a.k === key);

    // 2. Se não encontrar por chave exata:
    // - Para explícitos em 'preferencias', atualiza se o mesmo assunto/tópico explícito já existe (evita versão antiga vencendo).
    // - Para heurísticos, deduplica por similaridade semântica (>= 0.8) apenas entre heurísticos.
    if (existingIdx === -1 && atomSource === 'explicit' && cat === 'preferencias' && key !== 'regra_comportamento') {
      const topicTokens = (s: string) =>
        new Set(
          (s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .match(/[a-z0-9]+/g)
            ?.filter(w => w.length >= 2 && !STOP_WORDS.has(w))
            .map(stemPtToken) || []
        );
      const newTokens = topicTokens(cleanVal);
      if (newTokens.has('prefer')) {
        const subjectTokens = [...newTokens].filter(t => t !== 'prefer');
        if (subjectTokens.length > 0) {
          const subjectSet = new Set(subjectTokens);
          existingIdx = this.store.atoms.findIndex(a => {
            if (a.c !== 'preferencias' || a.source !== 'explicit' || a.k === 'regra_comportamento' || a.k === 'tom_de_voz' || a.k === 'interface_estilo') return false;
            const oldTokens = topicTokens(a.v);
            if (!oldTokens.has('prefer')) return false;
            const overlap = [...oldTokens].filter(t => t !== 'prefer' && subjectSet.has(t)).length;
            return overlap >= 1 && (a.k === key || (a.k.startsWith('pref_') && key.startsWith('pref_')));
          });
        }
      }
    } else if (existingIdx === -1 && atomSource === 'heuristic' && !isPinned) {
      existingIdx = this.store.atoms.findIndex((a) => {
        if (a.c !== cat) return false;
        if (a.source !== 'heuristic' || a.pinned) return false;
        const simVal = this.calculateSimilarity(a.v, cleanVal);
        const simAll = this.calculateSimilarity(`${a.k} ${a.v}`, `${key} ${cleanVal}`);
        return simVal >= 0.8 || simAll >= 0.8;
      });
      if (existingIdx > -1) {
        console.log('[MemoryCompressor] Deduplicação heurística aplicada (similaridade >= 0.8).');
      }
    }

    // Regra crítica 3.1.5: NUNCA sobrescrever fato fixado por heurístico
    if (existingIdx > -1) {
      const existing = this.store.atoms[existingIdx];
      if ((existing.pinned || existing.source === 'explicit') && atomSource === 'heuristic') {
        console.log('[MemoryCompressor] Sobrescrita de átomo fixado/explícito por heurístico ignorada.');
        return;
      }
    }

    const nowTs = Date.now();
    const newAtom: MemoryAtom = {
      created_at: this.store.atoms[existingIdx]?.created_at ?? nowTs,
      type: this.store.atoms[existingIdx]?.type,
      last_accessed_at: this.store.atoms[existingIdx]?.last_accessed_at,
      k: existingIdx > -1 ? this.store.atoms[existingIdx].k : key,
      title: atomTitle,
      v: cleanVal,
      w: Math.max(1, Math.min(10, weight)),
      t: nowTs,
      updated_at: nowTs,
      c: cat,
      hierarchyPath: options?.hierarchyPath || (existingIdx > -1 ? this.store.atoms[existingIdx].hierarchyPath : undefined),
      parentKey: options?.parentKey || (existingIdx > -1 ? this.store.atoms[existingIdx].parentKey : undefined),
      tags: atomTags,
      pinned: existingIdx > -1 ? (this.store.atoms[existingIdx].pinned || isPinned) : isPinned,
      source: existingIdx > -1 ? (this.store.atoms[existingIdx].source === 'explicit' ? 'explicit' : atomSource) : atomSource,
      expiresAt: expiresAt || (existingIdx > -1 ? this.store.atoms[existingIdx].expiresAt : undefined),
    };

    if (existingIdx > -1) {
      this.store.atoms[existingIdx] = newAtom;
    } else {
      this.store.atoms.push(newAtom);
    }

    // 3. Purga átomos expirados
    const now = Date.now();
    this.store.atoms = this.store.atoms.filter((a) => !a.expiresAt || a.expiresAt > now);

    // 4. Teto para fixados (máx 80 com aviso) (Etapa 3.1.5 e 3.4.3)
    const MAX_PINNED_ATOMS = 80;
    const MAX_VOLATILE_ATOMS = 40;

    let pinnedAtoms = this.store.atoms.filter((a) => a.pinned || a.source === 'explicit');
    if (pinnedAtoms.length > MAX_PINNED_ATOMS) {
      console.warn(
        `[MemoryCompressor] AVISO: Teto de átomos fixados atingido (${pinnedAtoms.length} > ${MAX_PINNED_ATOMS}). Descartando fixados excedentes menos relevantes.`
      );
      pinnedAtoms.sort((a, b) => a.w - b.w || a.t - b.t);
      const toRemove = pinnedAtoms.slice(0, pinnedAtoms.length - MAX_PINNED_ATOMS);
      const removeKeys = new Set(toRemove.map((a) => a.k));
      this.store.atoms = this.store.atoms.filter((a) => !removeKeys.has(a.k));
      pinnedAtoms = this.store.atoms.filter((a) => a.pinned || a.source === 'explicit');
    }

    // 5. Política de Evicção para Voláteis / Não-Fixados (Etapa 3.4.3: MAX_TOTAL = 80 fixados + 40 voláteis)
    // Átomos com pinned: true ou source === 'explicit' NUNCA são descartados pela evicção de voláteis.
    // Voláteis são mantidos até o teto dedicado de 40, permitindo que voláteis entrem mesmo com 55+ fixados.
    const volatileAtoms = this.store.atoms.filter((a) => !a.pinned && a.source !== 'explicit');
    if (volatileAtoms.length > MAX_VOLATILE_ATOMS) {
      // Ordena não-fixados por menor peso e mais antigos primeiro para descarte
      volatileAtoms.sort((a, b) => a.w - b.w || a.t - b.t);
      const toRemoveVolatiles = volatileAtoms.slice(0, volatileAtoms.length - MAX_VOLATILE_ATOMS);
      const removeVolatileKeys = new Set(toRemoveVolatiles.map((a) => a.k));
      this.store.atoms = this.store.atoms.filter((a) => !removeVolatileKeys.has(a.k));
      console.log(
        `[MemoryCompressor] Evicção de voláteis executada: mantidos ${pinnedAtoms.length} fixados e ${MAX_VOLATILE_ATOMS} voláteis (total: ${this.store.atoms.length})`
      );
    }

    // Ordenação final por relevância e recência
    this.store.atoms.sort((a, b) => b.w - a.w || b.t - a.t);
    this.saveLocal();
    this.emitMutation({ action: 'upsert', key: newAtom.k, value: newAtom.v });
  }

  /**
   * Espelha automaticamente o status da biometria vocal do Senhor no Grafo Cognitivo
   */
  public syncBiometricProfileAtom(status: {
    enrolled: boolean;
    speaker?: string;
    score?: number;
    samplesCount?: number;
    engine?: string;
  }): void {
    const cleanSpeaker = (!status.speaker || /n[aã]o cadastrado|sil[eê]ncio|desconhecido/i.test(status.speaker)) ? 'Senhor' : status.speaker;
    const statusText = status.enrolled
      ? 'Perfil vocal cadastrado de '+cleanSpeaker+' ('+(status.samplesCount ?? 'quantidade desconhecida')+' amostras, motor '+(status.engine || 'local')+'). A autorização depende da verificação do turno atual.'
      : 'Nenhuma voz de proprietário cadastrada. Concluir cadastro em Memória > Perfil.';
    if (this.store.atoms.some(a=>a.k==='bio_perfil_vocal_senhor' && a.v===statusText)) return;
    this.upsertAtom(
      'bio_perfil_vocal_senhor',
      statusText,
      10,
      'biometria',
      'Biometria Vocal: Senhor',
      ['biometria', 'voz', 'seguranca', 'locutor', 'ecapa-tdnn'],
      {
        pinned: true,
        source: 'biometric',
        hierarchyPath: ['Senhor', 'Biometria', 'Voz Autorizada'],
        parentKey: 'cat_biometria',
      }
    );
  }

  public deleteAtom(key: string) {
    const existing = this.store.atoms.find((a) => a.k === key);
    this.store.atoms = this.store.atoms.filter((a) => a.k !== key);
    this.saveLocal();
    this.emitMutation({ action: 'delete', key, value: existing?.v });
  }

  public clearAll() {
    this.store.atoms = [];
    this.store.episodicDigest = [];
    this.saveLocal();
    this.emitMutation({ action: 'clear' });
  }

  /**
   * Bloco de Injeção Ultra-Claro e Estruturado para o Jarvis (< 75 tokens)
   */
  public buildCompressedContextBlock(currentQuery = '', includeDigest = false): string {
    const totalCount = this.store.atoms.filter((a) => a.k !== 'regra_comportamento').length;
    let rankedAtoms = [...this.store.atoms].filter((a) => a.k !== 'regra_comportamento');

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

    if (includeDigest && this.store.episodicDigest.length > 0) {
      blocks.push(`[HISTÓRICO RECENTE]: ${this.store.episodicDigest.slice(-2).join(' | ')}`);
    }

    return blocks.join('\n\n');
  }

  public getBehaviorRule(): string {
    return this.store.atoms.find((a) => a.k === 'regra_comportamento')?.v || '';
  }

  public getAllAtoms(): MemoryAtom[] {
    return [...this.store.atoms];
  }

  public getStore(): CompressedMemoryStore {
    return this.store;
  }
}

export const memoryCompressor = new MemoryCompressorService();
