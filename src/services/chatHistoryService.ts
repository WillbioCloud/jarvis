export interface PersistedMessage {
  id: string;
  sender: 'user' | 'jarvis' | 'system';
  text: string;
  toolUsed?: string;
  timestamp: string;
  createdAt: number; // Timestamp epoch em ms
}

const STORAGE_KEY_MESSAGES = 'jarvis_persisted_messages_v1';
const STORAGE_KEY_EPOCH = 'jarvis_conversation_epoch_v1';

function hasLocalStorage(): boolean {
  return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function';
}

class ChatHistoryService {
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

  private loadEpoch() {
    if (!hasLocalStorage()) return;
    try {
      const stored = localStorage.getItem(STORAGE_KEY_EPOCH);
      if (stored) {
        this.epoch = parseInt(stored, 10) || Date.now();
      } else {
        this.epoch = Date.now();
        localStorage.setItem(STORAGE_KEY_EPOCH, String(this.epoch));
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
   * Carrega as mensagens salvas do armazenamento local
   */
  public loadMessages(): PersistedMessage[] {
    if (!hasLocalStorage()) return [];
    try {
      const raw = localStorage.getItem(STORAGE_KEY_MESSAGES);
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
  public saveMessages(messages: PersistedMessage[]) {
    if (!hasLocalStorage()) return [];
    try {
      // Limita a 200 mensagens para garantir carregamento instantâneo da interface sem lag
      const toSave = messages.slice(-200);
      localStorage.setItem(STORAGE_KEY_MESSAGES, JSON.stringify(toSave));
    } catch (e) {
      console.warn('[ChatHistoryService] Erro ao persistir mensagens:', e);
    }
    this.notify();
  }

  /**
   * Preserva a conversa por mais 30 dias (renova o ciclo de vida)
   */
  public extend30Days(): { daysRemaining: number } {
    this.epoch = Date.now();
    if (hasLocalStorage()) {
      try {
        localStorage.setItem(STORAGE_KEY_EPOCH, String(this.epoch));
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
