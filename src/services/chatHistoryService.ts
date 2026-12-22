import { stemPtToken, vaults } from './vaults';

export interface PersistedMessage {
  id: string;
  sender: 'user' | 'jarvis' | 'system';
  text: string;
  source?: 'voice' | 'text';
  toolUsed?: string;
  dedupeKey?: string;
  timestamp: string;
  createdAt: number; // Timestamp epoch em ms
}

export interface AppendChatMessageOptions {
  sender: 'user' | 'jarvis' | 'system';
  text: string;
  source?: 'voice' | 'text';
  toolUsed?: string;
  dedupeKey?: string;
  createdAt?: number;
}

export interface AppendChatMessageResult {
  ok: boolean;
  written: boolean;
  duplicate: boolean;
  verified: boolean;
  message?: PersistedMessage;
  chatName: string;
  vaultId: string;
  error?: string;
}

export interface RetrievedChatSnippet {
  id: string;
  conversationLabel: string;
  sender: 'user' | 'jarvis';
  text: string;
  timestamp: string;
  createdAt: number;
  score: number;
  pairedContext?: { sender: 'user' | 'jarvis'; text: string };
}

export interface ChatHistorySearchResult {
  found: boolean;
  vaultId: string;
  vaultName: string;
  totalMessagesScanned: number;
  snippets: RetrievedChatSnippet[];
}

const STORAGE_KEY_MESSAGES = 'jarvis_persisted_messages_v1';
const STORAGE_KEY_EPOCH = 'jarvis_conversation_epoch_v1';
const CONVERSATION_GAP_MS = 2 * 60 * 60 * 1000; // 2 horas entre sessões distintas do chat

const CHAT_SEARCH_STOPWORDS = new Set([
  'chat', 'antigo', 'antiga', 'anterior', 'historico', 'conversa', 'conversamos',
  'falamos', 'falou', 'disse', 'mandei', 'mandou', 'enviei', 'recupera', 'recuperar',
  'recupere', 'busca', 'buscar', 'busque', 'procura', 'procurar', 'procure', 'lembra',
  'lembre', 'sobre', 'aquele', 'aquela', 'aquilo', 'trecho', 'mensagem', 'mensagens',
  'jarvis', 'senhor', 'para', 'com', 'sem', 'uma', 'uns', 'umas', 'dos', 'das', 'nos',
  'nas', 'que', 'qual', 'quais', 'como', 'onde', 'quando', 'tinha', 'tinhamos', 'estava',
  'voce', 'meu', 'minha', 'meus', 'minhas', 'isso', 'isto', 'aqui', 'la', 'ali', 'mais',
  'por', 'favor', 'pode', 'poderia', 'mostra', 'mostre', 'traga', 'traz', 'pega', 'pegue',
  'coisa', 'assunto', 'parte', 'texto', 'hud', 'salvo', 'salva', 'passado', 'passada',
]);

function hasLocalStorage(): boolean {
  return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function';
}

function normalizeSearchText(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extractSearchTokens(raw: string): string[] {
  const matches = normalizeSearchText(raw).match(/[a-z0-9]+/g) || [];
  const out = new Set<string>();
  for (const m of matches) {
    if (m.length >= 2 && !CHAT_SEARCH_STOPWORDS.has(m)) {
      out.add(stemPtToken(m));
    }
  }
  return [...out];
}

function formatConversationOrigin(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return 'Chat salvo do perfil';
  const d = new Date(ts);
  const dateStr = d.toLocaleDateString('pt-BR');
  const timeStr = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `Chat de ${dateStr} às ${timeStr}`;
}

class ChatHistoryService {
  private scope(key: string) {
    return vaults.active.vault_id === 'owner' ? key : key + '.' + vaults.active.vault_id;
  }
  private guestMessages: PersistedMessage[] = [];
  public changeVault() { this.guestMessages = []; this.epoch = Date.now(); this.loadEpoch(); this.notify(); }
  public forget(id: string) {
    if (!hasLocalStorage()) return;
    for (const k of [STORAGE_KEY_MESSAGES, STORAGE_KEY_EPOCH]) localStorage.removeItem(k + '.' + id);
  }
  private epoch: number = Date.now();
  private listeners: Array<() => void> = [];

  constructor() {
    this.loadEpoch();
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

  private emitHistoryUpdatedEvent(vaultId: string) {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('jarvis:chat-history-updated', { detail: { vaultId } }));
      } catch {}
    }
  }

  public getActiveChatName(): string {
    return `Chat ativo (${vaults.active.name})`;
  }

  private loadEpoch() {
    if (vaults.active === vaults.guest || !hasLocalStorage()) return;
    try {
      const stored = localStorage.getItem(this.scope(STORAGE_KEY_EPOCH));
      if (stored) {
        this.epoch = parseInt(stored, 10) || Date.now();
      } else {
        this.epoch = Date.now();
        localStorage.setItem(this.scope(STORAGE_KEY_EPOCH), String(this.epoch));
      }
    } catch {
      this.epoch = Date.now();
    }
  }

  public getEpoch(): number {
    return this.epoch;
  }

  /**
   * Retorna os dias decorridos desde o início do ciclo atual de 30 dias
   */
  public getDaysElapsed(): number {
    const elapsedMs = Math.max(0, Date.now() - this.epoch);
    return Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
  }

  /**
   * Retorna quantos dias restam antes da exclusão programada (0 a 30)
   */
  public getDaysRemaining(): number {
    return Math.max(0, 30 - this.getDaysElapsed());
  }

  /**
   * Verifica se o histórico está no dia da exclusão (resta 1 dia ou menos)
   */
  public isNearExpiration(): boolean {
    return this.getDaysElapsed() >= 29;
  }

  /**
   * Carrega as mensagens salvas do armazenamento local (escopo do perfil/vault ativo)
   */
  public loadMessages(): PersistedMessage[] {
    if (vaults.active === vaults.guest) return this.guestMessages.slice();
    if (!hasLocalStorage()) return [];
    try {
      const raw = localStorage.getItem(this.scope(STORAGE_KEY_MESSAGES));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn('[ChatHistoryService] Erro ao carregar mensagens:', e);
    }
    return [];
  }

  /**
   * Salva as mensagens de forma segura no armazenamento local
   */
  public saveMessages(messages: PersistedMessage[]): boolean {
    if (vaults.active === vaults.guest) {
      this.guestMessages = messages.slice(-18);
      this.notify();
      return true;
    }
    if (!hasLocalStorage()) return false;
    try {
      // Limita a 200 mensagens para garantir carregamento instantâneo da interface sem lag
      const toSave = messages.slice(-200);
      localStorage.setItem(this.scope(STORAGE_KEY_MESSAGES), JSON.stringify(toSave));
      this.notify();
      return true;
    } catch (e) {
      console.warn('[ChatHistoryService] Erro ao persistir mensagens:', e);
      return false;
    }
  }

  /**
   * Grava uma única mensagem no chat ativo do perfil atual com deduplicação idempotente,
   * confirmação real por releitura e atualização reativa do HUD.
   */
  public appendMessageToActiveChat(options: AppendChatMessageOptions): AppendChatMessageResult {
    const vaultId = vaults.active.vault_id;
    const chatName = this.getActiveChatName();
    const cleanText = (options.text || '').replace(/\r\n?/g, '\n').trim();

    if (!cleanText) {
      return {
        ok: false,
        written: false,
        duplicate: false,
        verified: false,
        chatName,
        vaultId,
        error: 'Conteúdo vazio para gravação no chat.',
      };
    }

    const existing = this.loadMessages();

    // 1. Deduplicação por dedupeKey explícita
    if (options.dedupeKey) {
      const byKey = existing.find(m => m.dedupeKey === options.dedupeKey && m.sender === options.sender && m.text === cleanText);
      if (byKey) {
        return {
          ok: true,
          written: false,
          duplicate: true,
          verified: true,
          message: byKey,
          chatName,
          vaultId,
        };
      }
    }

    // 2. Deduplicação por conteúdo idêntico recente do mesmo remetente (protege contra cliques/tentativas repetidas)
    const recentTail = existing.slice(-8);
    const sameRecent = recentTail.find(
      (m) => m.sender === options.sender && (m.text || '').replace(/\r\n?/g, '\n').trim() === cleanText
    );
    if (sameRecent) {
      return {
        ok: true,
        written: false,
        duplicate: true,
        verified: true,
        message: sameRecent,
        chatName,
        vaultId,
      };
    }

    const now = options.createdAt ?? Date.now();
    const newMsg: PersistedMessage = {
      id: `chat-${options.sender}-${now}-${Math.random().toString(36).slice(2, 6)}`,
      sender: options.sender,
      text: cleanText,
      source: options.source ?? 'text',
      ...(options.toolUsed ? { toolUsed: options.toolUsed } : {}),
      ...(options.dedupeKey ? { dedupeKey: options.dedupeKey } : {}),
      timestamp: new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      createdAt: now,
    };

    const next = [...existing, newMsg].slice(-200);
    const saved = this.saveMessages(next);
    if (!saved) {
      return {
        ok: false,
        written: false,
        duplicate: false,
        verified: false,
        chatName,
        vaultId,
        error: 'Não foi possível persistir a mensagem no armazenamento local do HUD.',
      };
    }

    // 3. Releitura real para confirmar gravação antes de autorizar confirmação falada
    const reloaded = this.loadMessages();
    const confirmed = reloaded.find((m) => m.id === newMsg.id && m.text === cleanText);
    if (!confirmed) {
      return {
        ok: false,
        written: false,
        duplicate: false,
        verified: false,
        chatName,
        vaultId,
        error: 'A gravação no chat não pôde ser confirmada na releitura.',
      };
    }

    this.emitHistoryUpdatedEvent(vaultId);
    return {
      ok: true,
      written: true,
      duplicate: false,
      verified: true,
      message: confirmed,
      chatName,
      vaultId,
    };
  }

  /**
   * Busca seletiva no histórico de conversas salvas do perfil/vault ativo.
   * Segmenta em conversas por data/janela de tempo para identificar a origem e retorna apenas os trechos relevantes.
   */
  public searchPersistedConversations(
    query: string,
    options?: { maxSnippets?: number; excludeRecentMs?: number }
  ): ChatHistorySearchResult {
    const vaultId = vaults.active.vault_id;
    const vaultName = vaults.active.name;
    const maxSnippets = options?.maxSnippets ?? 4;

    const all = this.loadMessages().filter(
      (m) =>
        (m.sender === 'user' || m.sender === 'jarvis') &&
        Boolean(m.text?.trim()) &&
        !String(m.id).startsWith('init-') &&
        !String(m.id).startsWith('sys-') &&
        !m.text.trim().startsWith('[SISTEMA:')
    );

    if (all.length === 0) {
      return { found: false, vaultId, vaultName, totalMessagesScanned: 0, snippets: [] };
    }

    // Agrupa mensagens em conversas lógicas por janela de tempo / dia
    const conversationLabels: string[] = new Array(all.length);
    let currentConvStart = all[0].createdAt || 0;
    let currentLabel = formatConversationOrigin(currentConvStart);
    for (let i = 0; i < all.length; i++) {
      const ts = all[i].createdAt || 0;
      const prevTs = i > 0 ? all[i - 1].createdAt || 0 : ts;
      const dayChanged =
        ts > 0 &&
        prevTs > 0 &&
        new Date(ts).toDateString() !== new Date(prevTs).toDateString();
      if (i > 0 && (dayChanged || (ts > 0 && prevTs > 0 && ts - prevTs > CONVERSATION_GAP_MS))) {
        currentConvStart = ts;
        currentLabel = formatConversationOrigin(currentConvStart);
      }
      conversationLabels[i] = currentLabel;
    }

    const tokens = extractSearchTokens(query);
    if (tokens.length === 0) {
      // Sem termos específicos: devolve os últimos trechos do chat salvo (mais antigo que excludeRecentMs, se pedido)
      const now = Date.now();
      const cutoff = options?.excludeRecentMs ? now - options.excludeRecentMs : now + 1;
      const candidates = all
        .map((m, idx) => ({ m, idx }))
        .filter(({ m }) => !m.createdAt || m.createdAt <= cutoff)
        .slice(-maxSnippets);
      return {
        found: candidates.length > 0,
        vaultId,
        vaultName,
        totalMessagesScanned: all.length,
        snippets: candidates.map(({ m, idx }) => ({
          id: m.id,
          conversationLabel: conversationLabels[idx],
          sender: m.sender as 'user' | 'jarvis',
          text: m.text.slice(0, 700),
          timestamp: m.timestamp,
          createdAt: m.createdAt,
          score: 1,
        })),
      };
    }

    const scored: RetrievedChatSnippet[] = [];
    for (let i = 0; i < all.length; i++) {
      const m = all[i];
      const msgNorm = normalizeSearchText(m.text);
      const msgTokens = new Set(
        (msgNorm.match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 2).map(stemPtToken)
      );

      let score = 0;
      for (const tok of tokens) {
        if (msgTokens.has(tok)) score += 3;
        else if (tok.length >= 3 && msgNorm.includes(tok)) score += 1.5;
      }

      if (score > 0) {
        // Inclui o par imediato (pergunta do usuário ou resposta do Jarvis) para contexto completo sem enviar todo o histórico
        let pairedContext: { sender: 'user' | 'jarvis'; text: string } | undefined;
        if (m.sender === 'user' && i + 1 < all.length && all[i + 1].sender === 'jarvis' && conversationLabels[i + 1] === conversationLabels[i]) {
          pairedContext = { sender: 'jarvis', text: all[i + 1].text.slice(0, 500) };
        } else if (m.sender === 'jarvis' && i > 0 && all[i - 1].sender === 'user' && conversationLabels[i - 1] === conversationLabels[i]) {
          pairedContext = { sender: 'user', text: all[i - 1].text.slice(0, 300) };
        }

        scored.push({
          id: m.id,
          conversationLabel: conversationLabels[i],
          sender: m.sender as 'user' | 'jarvis',
          text: m.text.slice(0, 700),
          timestamp: m.timestamp,
          createdAt: m.createdAt,
          score,
          pairedContext,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
    const top = scored.slice(0, maxSnippets);

    return {
      found: top.length > 0,
      vaultId,
      vaultName,
      totalMessagesScanned: all.length,
      snippets: top,
    };
  }

  /**
   * Preserva a conversa por mais 30 dias (renova o ciclo de vida)
   */
  public extend30Days(): { daysRemaining: number } {
    this.epoch = Date.now();
    if (vaults.active !== vaults.guest && hasLocalStorage()) {
      try {
        localStorage.setItem(this.scope(STORAGE_KEY_EPOCH), String(this.epoch));
      } catch {}
    }
    console.log('[ChatHistoryService] Ciclo de memória renovado por mais 30 dias.');
    this.notify();
    return { daysRemaining: 30 };
  }

  /**
   * Executa a limpeza da conversa antiga preservando os fatos semânticos do Grafo Neural
   */
  public purgeOldHistory(): { deletedCount: number; preservedCount: number } {
    const existing = this.loadMessages();
    const initialCount = existing.length;

    // Mantém a última mensagem de boas-vindas e zera o restante
    const preserved = existing.slice(-1);
    this.saveMessages(preserved);
    this.extend30Days();

    console.log(`[ChatHistoryService] Limpeza concluída: ${initialCount - preserved.length} mensagens antigas removidas.`);
    return {
      deletedCount: initialCount - preserved.length,
      preservedCount: preserved.length,
    };
  }
}

export const chatHistoryService = new ChatHistoryService();
