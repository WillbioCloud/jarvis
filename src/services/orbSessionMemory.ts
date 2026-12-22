export interface OrbSessionTurn {
  id: string;
  vaultId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  interrupted?: boolean;
  partialSpoken?: string;
  ttsFailed?: boolean;
}

export interface OrbSessionHistoryOptions {
  vaultId: string;
  excludeText?: string;
  forceExpanded?: boolean;
  maxUserTurns?: number;
  maxTotalChars?: number;
  boundaryAt?: number;
}

export interface OrbHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  interrupted?: boolean;
}

const DEFAULT_MAX_STORED_TURNS = 20; // até 10 pares completos em RAM
const DEFAULT_BASE_PAIRS = 4;
const DEFAULT_EXPANDED_PAIRS = 10;
const DEFAULT_BASE_BUDGET_CHARS = 9000;
const DEFAULT_EXPANDED_BUDGET_CHARS = 14000;
const MAX_LAST_ASSISTANT_CHARS = 6000;
const MAX_OLDER_TURN_CHARS = 1600;

/**
 * Preserva quebras de linha, listas numeradas e blocos de formatação (ex.: 7 perguntas ou prompts),
 * removendo apenas espaços excessivos horizontais sem destruir estrutura.
 */
export function normalizePreservingStructure(raw: string): string {
  if (raw?.includes('```')) return raw.replace(/\r\n?/g, '\n').trim();
  return (raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDateTimeShort(ts: number): string {
  const d = new Date(ts);
  return `${d.toLocaleDateString('pt-BR')} às ${d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export function formatRelativeAge(ts: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.round((now - ts) / 1000));
  if (diffSec < 45) return 'agora há pouco';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin === 1) return 'há 1 minuto';
  if (diffMin < 60) return `há ${diffMin} minutos`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours === 1) return 'há 1 hora';
  return `há ${diffHours} horas`;
}

export function hasTemporalOrSessionRecallReference(query: string): boolean {
  const q = (query || '').trim().toLowerCase();
  if (!q) return false;
  return (
    /\b(?:\d+|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|poucos|alguns|v[aá]rios)\s+(?:minutos?|segundos?|horas?)\s+atr[aá]s\b/i.test(q) ||
    /\b(?:h[aá]\s+(?:pouco|\d+|alguns|um|dois|tr[eê]s|quatro|cinco|dez)\s*(?:minutos?|segundos?)?|mais\s+cedo|no\s+(?:in[ií]cio|come[cç]o)\s+da\s+(?:conversa|sess[aã]o)|antes\s+disso|l[aá]\s+atr[aá]s|anteriormente|na\s+primeira\s+pergunta|primeiro\s+que\s+(?:falamos|eu\s+disse))\b/i.test(q) ||
    /\b(?:todas?\s+as?\s+(?:\w+\s+)?perguntas|as\s+(?:sete|\d+)\s+perguntas|lista(?:r|e)?\s+(?:as\s+)?(?:\w+\s+)?perguntas|quais\s+(?:foram|eram)\s+as\s+perguntas|repita|repete|o\s+que\s+(?:voc[eê]\s+)?(?:acabou\s+de|tinha)\s+(?:falar|dizer|perguntar|fazer)|o\s+que\s+falamos)\b/i.test(q)
  );
}

/**
 * Memória de curta duração (100% em RAM) para a sessão ativa do Orb.
 * - Mantém ordem exata e papéis (`user` / `assistant`) com timestamps reais.
 * - Preserva a última resposta do Jarvis inteira (incluindo listas e formatação) sempre que couber no orçamento.
 * - Registra interrupções e falhas de TTS sem apagar respostas de texto concluídas.
 * - Limpa integralmente ao encerrar a sessão ou trocar o vault.
 */
export class OrbSessionMemory {
  private vaultId: string | null = null;
  private startedAt: number | null = null;
  private turns: OrbSessionTurn[] = [];
  private seq = 0;

  public startSession(vaultId: string, now = Date.now()): void {
    this.vaultId = vaultId;
    this.startedAt = now;
    this.turns = [];
  }

  public reset(): void {
    this.vaultId = null;
    this.startedAt = null;
    this.turns = [];
  }

  public getSessionStartTime(): number | null {
    return this.startedAt;
  }

  public getActiveVaultId(): string | null {
    return this.vaultId;
  }

  private ensureVault(vaultId: string, now: number): void {
    if (this.vaultId !== vaultId) {
      this.vaultId = vaultId;
      this.startedAt = now;
      this.turns = [];
    } else if (this.startedAt === null) {
      this.startedAt = now;
    }
  }

  private trimStoredTurns(): void {
    if (this.turns.length > DEFAULT_MAX_STORED_TURNS) {
      this.turns.splice(0, this.turns.length - DEFAULT_MAX_STORED_TURNS);
    }
  }

  /**
   * Registra uma fala FINAL do usuário (nunca parciais).
   */
  public recordUserTurn(vaultId: string, rawText: string, now = Date.now()): OrbSessionTurn | null {
    const content = normalizePreservingStructure(rawText);
    if (!content || content.startsWith('[SISTEMA:')) return null;
    this.ensureVault(vaultId, now);

    // Evita duplicar exatamente o mesmo turno de usuário caso já registrado para o turno em andamento
    const prev = this.turns[this.turns.length - 1];
    if (prev && prev.role === 'user' && prev.content === content && Math.abs(now - prev.createdAt) < 1500) {
      return prev;
    }

    const turn: OrbSessionTurn = {
      id: `orb-u-${++this.seq}-${now}`,
      vaultId,
      role: 'user',
      content: content.slice(0, 2400),
      createdAt: now,
    };
    this.turns.push(turn);
    this.trimStoredTurns();
    return turn;
  }

  /**
   * Registra a resposta COMPLETA em texto do Jarvis preservando listas e quebras de linha.
   * Deve ser chamado assim que o texto é concluído (antes do TTS), para que falhas de TTS ou
   * interrupções não apaguem o texto já produzido.
   */
  public recordAssistantTurn(
    vaultId: string,
    rawText: string,
    options?: { now?: number; interrupted?: boolean; partialSpoken?: string; ttsFailed?: boolean }
  ): OrbSessionTurn | null {
    const content = normalizePreservingStructure(rawText);
    if (!content) return null;
    const now = options?.now ?? Date.now();
    this.ensureVault(vaultId, now);

    const prev = this.turns[this.turns.length - 1];
    if (prev && prev.role === 'assistant' && prev.content === content && Math.abs(now - prev.createdAt) < 2000) {
      if (options?.interrupted) prev.interrupted = true;
      if (options?.partialSpoken) prev.partialSpoken = options.partialSpoken;
      if (options?.ttsFailed) prev.ttsFailed = true;
      return prev;
    }

    const turn: OrbSessionTurn = {
      id: `orb-a-${++this.seq}-${now}`,
      vaultId,
      role: 'assistant',
      content: content.includes('```') ? content : content.slice(0, MAX_LAST_ASSISTANT_CHARS),
      createdAt: now,
      ...(options?.interrupted ? { interrupted: true } : {}),
      ...(options?.partialSpoken ? { partialSpoken: normalizePreservingStructure(options.partialSpoken) } : {}),
      ...(options?.ttsFailed ? { ttsFailed: true } : {}),
    };
    this.turns.push(turn);
    this.trimStoredTurns();
    return turn;
  }

  /**
   * Registra um par completo usuário + assistente (compatível com recordEphemeralExchange),
   * sem duplicar caso o turno do usuário e/ou assistente já tenham sido gravados antes do TTS.
   */
  public recordExchange(vaultId: string, userText: string, assistantText: string, now = Date.now()): void {
    const u = normalizePreservingStructure(userText);
    const a = normalizePreservingStructure(assistantText);
    this.ensureVault(vaultId, now);

    // Se o par exato (user, assistant) já é o final da sessão, não duplica
    const n = this.turns.length;
    if (
      n >= 2 &&
      this.turns[n - 2].role === 'user' &&
      this.turns[n - 1].role === 'assistant' &&
      this.turns[n - 2].content === u.slice(0, 2400) &&
      this.turns[n - 1].content === a.slice(0, MAX_LAST_ASSISTANT_CHARS)
    ) {
      return;
    }

    // Se o último turno já é exatamente a fala atual do usuário, registra apenas a resposta do assistente
    const last = this.turns[n - 1];
    if (last && last.role === 'user' && last.content === u.slice(0, 2400)) {
      this.recordAssistantTurn(vaultId, a, { now: Math.max(now, last.createdAt + 1) });
      return;
    }

    this.recordUserTurn(vaultId, u, now);
    this.recordAssistantTurn(vaultId, a, { now: now + 1 });
  }

  /**
   * Marca a última resposta do Jarvis como interrompida (ou grava o texto parcial caso o stream tenha sido cortado no meio).
   */
  public markLastAssistantInterrupted(
    vaultId: string,
    partialGenerated?: string,
    partialSpoken?: string,
    now = Date.now()
  ): OrbSessionTurn | null {
    if (this.vaultId !== vaultId) return null;
    const last = this.turns[this.turns.length - 1];
    if (last && last.role === 'assistant') {
      last.interrupted = true;
      if (partialSpoken) {
        last.partialSpoken = normalizePreservingStructure(partialSpoken);
      }
      return last;
    }
    const cleanPartial = normalizePreservingStructure(partialGenerated || partialSpoken || '');
    if (!cleanPartial) return null;
    return this.recordAssistantTurn(vaultId, cleanPartial, {
      now,
      interrupted: true,
      partialSpoken: partialSpoken || cleanPartial,
    });
  }

  /**
   * Marca a última resposta concluída do Jarvis como tendo sofrido falha no TTS (mantendo o texto intacto!).
   */
  public markLastAssistantTtsFailed(vaultId: string): void {
    if (this.vaultId !== vaultId) return;
    const last = this.turns[this.turns.length - 1];
    if (last && last.role === 'assistant') {
      last.ttsFailed = true;
    }
  }

  public getTurns(vaultId: string, boundaryAt = 0): OrbSessionTurn[] {
    if (this.vaultId !== vaultId) return [];
    return this.turns.filter((t) => t.vaultId === vaultId && t.createdAt >= boundaryAt).map((t) => ({ ...t }));
  }

  /**
   * Busca a resposta mais relevante da sessão para comandos como "coloca essas perguntas no chat".
   * Retorna o texto EXATO original (sem resumir nem regenerar).
   */
  public findAssistantTurnForTransfer(
    vaultId: string,
    hint: string,
    boundaryAt = 0
  ): OrbSessionTurn | null {
    const turns = this.getTurns(vaultId, boundaryAt).filter((t) => t.role === 'assistant');
    if (turns.length === 0) return null;

    const h = (hint || '').toLowerCase();
    const wantsQuestions = /\b(?:perguntas?|question[aá]rio|itens|lista)\b/i.test(h);
    const wantsPrompt = /\b(?:prompt)\b/i.test(h);

    const isMetaAck = (txt: string) =>
      txt.length < 130 &&
      /^(?:pronto|feito|coloquei|enviei|j[aá]\s+coloquei|esse\s+conte[uú]do\s+j[aá]\s+estava|entendido|certo|perfeito)/i.test(
        txt.trim()
      );

    if (wantsQuestions) {
      // Prioriza a resposta mais recente com múltiplas perguntas ou lista numerada
      for (let i = turns.length - 1; i >= 0; i--) {
        const t = turns[i];
        const qMarks = (t.content.match(/\?/g) || []).length;
        const numberedLines = (t.content.match(/(?:^|\n)\s*\d+[.)]\s+/g) || []).length;
        if (qMarks >= 2 || numberedLines >= 2) {
          return t;
        }
      }
    }

    if (wantsPrompt) {
      for (let i = turns.length - 1; i >= 0; i--) {
        const t = turns[i];
        if (!isMetaAck(t.content) && t.content.length >= 60) {
          return t;
        }
      }
    }

    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i];
      if (!isMetaAck(t.content)) {
        return t;
      }
    }

    return turns[turns.length - 1];
  }

  /**
   * Seleciona o histórico recente da sessão dentro de um orçamento de contexto:
   * - Começa nos últimos 4 pares de turnos; expande até 8–10 pares quando solicitado ou em referências anteriores/temporais.
   * - Preserva a última resposta do Jarvis INTEIRA sempre que couber no orçamento (incluindo listas e quebras de linha).
   */
  public getWindowedHistory(options: OrbSessionHistoryOptions): OrbHistoryMessage[] {
    const raw = this.getTurns(options.vaultId, options.boundaryAt ?? 0);
    if (raw.length === 0) return [];

    const ex = normalizePreservingStructure(options.excludeText || '');
    while (raw.length > 0 && raw[raw.length - 1].role === 'user' && raw[raw.length - 1].content === ex) {
      raw.pop();
    }
    if (raw.length === 0) return [];

    const expanded = Boolean(options.forceExpanded);
    const targetPairs = options.maxUserTurns ?? (expanded ? DEFAULT_EXPANDED_PAIRS : DEFAULT_BASE_PAIRS);
    const maxBudget = options.maxTotalChars ?? (expanded ? DEFAULT_EXPANDED_BUDGET_CHARS : DEFAULT_BASE_BUDGET_CHARS);

    // 1. Seleciona até targetPairs de trás para frente contando falas do usuário
    const slice: OrbSessionTurn[] = [];
    let userCount = 0;
    for (let i = raw.length - 1; i >= 0; i--) {
      const turn = raw[i];
      if (!turn.content) continue;
      slice.unshift(turn);
      if (turn.role === 'user') {
        userCount += 1;
        if (userCount >= targetPairs) break;
      }
    }
    while (slice.length > 0 && slice[0].role === 'assistant') {
      slice.shift();
    }
    if (slice.length === 0) return [];

    // 2. Identifica o índice da última resposta do assistente (prioridade máxima de preservação integral!)
    let lastAssistantIdx = -1;
    for (let i = slice.length - 1; i >= 0; i--) {
      if (slice[i].role === 'assistant') {
        lastAssistantIdx = i;
        break;
      }
    }

    const formatContent = (turn: OrbSessionTurn, maxChars: number): string => {
      const tagPrefix = turn.interrupted ? '[fala interrompida pelo usuário] ' : '';
      const rawBody = turn.content;
      const body = rawBody.length > maxChars ? rawBody.slice(0, Math.max(80, maxChars - 3)) + '…' : rawBody;
      return `${tagPrefix}${body}`;
    };

    // 3. Aplica orçamento de caracteres preservando integralmente a última resposta do Jarvis sempre que couber
    const formatted: OrbHistoryMessage[] = new Array(slice.length);
    let usedChars = 0;

    // Primeiro reserva a última resposta inteira (até MAX_LAST_ASSISTANT_CHARS e maxBudget)
    if (lastAssistantIdx >= 0) {
      const lastTurn = slice[lastAssistantIdx];
      const cap = Math.min(MAX_LAST_ASSISTANT_CHARS, Math.max(800, maxBudget - 400));
      const text = formatContent(lastTurn, cap);
      formatted[lastAssistantIdx] = {
        role: lastTurn.role,
        content: text,
        createdAt: lastTurn.createdAt,
        interrupted: lastTurn.interrupted,
      };
      usedChars += text.length;
    }

    // Depois preenche do mais recente para o mais antigo respeitando maxBudget
    for (let i = slice.length - 1; i >= 0; i--) {
      if (i === lastAssistantIdx) continue;
      const turn = slice[i];
      const remaining = maxBudget - usedChars;
      if (remaining < 120) break;
      const cap = Math.min(MAX_OLDER_TURN_CHARS, remaining);
      const text = formatContent(turn, cap);
      formatted[i] = {
        role: turn.role,
        content: text,
        createdAt: turn.createdAt,
        interrupted: turn.interrupted,
      };
      usedChars += text.length;
    }

    const out = formatted.filter(Boolean);
    while (out.length > 0 && out[0].role === 'assistant') {
      out.shift();
    }
    return out;
  }

  /**
   * Bloco temporal leve da sessão atual em RAM para interpretar referências como "cinco minutos atrás".
   */
  public buildTemporalContextBlock(
    vaultId: string,
    now = Date.now(),
    boundaryAt = 0,
    maxMessages = 8
  ): string {
    const turns = this.getTurns(vaultId, boundaryAt);
    if (turns.length === 0 && this.startedAt === null) return '';
    const startTs = this.startedAt ?? turns[0]?.createdAt ?? now;
    const lines: string[] = [
      `[LINHA DO TEMPO DA SESSÃO ATUAL EM RAM — DADOS TEMPORAIS]:`,
      `Início da sessão: ${formatDateTimeShort(startTs)} (${formatRelativeAge(startTs, now)}). Agora: ${formatDateTimeShort(now)}.`,
    ];

    const recent = turns.slice(-Math.max(2, maxMessages));
    for (const t of recent) {
      const who = t.role === 'user' ? 'Usuário' : 'Jarvis';
      const status = t.interrupted ? ' [interrompida]' : t.ttsFailed ? ' [áudio falhou, texto mantido]' : '';
      const preview = t.content.replace(/\s+/g, ' ').slice(0, 90);
      lines.push(`- ${formatTimeShort(t.createdAt)} (${formatRelativeAge(t.createdAt, now)}) ${who}${status}: "${preview}${t.content.length > 90 ? '…' : ''}"`);
    }
    lines.push('[/LINHA DO TEMPO DA SESSÃO ATUAL EM RAM]');
    return lines.join('\n');
  }
}
