/**
 * Subsistema de Observabilidade e Logging Unificado do JARVIS (Etapa 4 - T7)
 * 
 * Funcionalidades:
 * - Ring Buffer em memória (~2000 entradas)
 * - Arquivo de log rotativo em userData/logs/jarvis.log (máx 5MB)
 * - Redação estrita de segredos (chaves de API, tokens Bearer, senhas e valores do .env)
 * - Interceptação de console.* do main process
 * - Suporte híbrido à assinatura do evento 'console-message' no Electron 45+ e legado
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import util from 'util';
import { app } from 'electron';

export interface LogEntry {
  timestamp: string;
  epoch: number;
  level: 'info' | 'warn' | 'error' | 'debug';
  module: string;
  message: string;
  source?: string;
  line?: number;
}

export interface LogQueryFilter {
  minutes?: number;
  level?: 'info' | 'warn' | 'error' | 'debug';
  module?: string;
  limit?: number;
}

export interface LoggerOptions {
  maxEntries?: number;
}

export interface TurnTelemetry {
  turnNumber: number;
  sttProvider: string;
  sttMs: number;
  llmProvider: string;
  llmModel: string;
  llmFirstTokenMs: number;
  ttsProvider: string;
  ttsMs: number;
  firstSpeechMs: number;
  speaker: string;
  speakerRole: string;
}

export function normalizeSttTelemetryLabel(provider?: string): string {
  const raw = (provider || 'none').trim();
  const map: Record<string, string> = {
    groq: 'groq-whisper',
    'groq-whisper': 'groq-whisper',
    cloudflare: 'cloudflare-whisper',
    'whisper-local': 'whisper-local',
    local_whisper_cpp: 'whisper-local',
    'whisper-cpp-http': 'whisper-local',
    'whisper-cpp': 'whisper-local',
  };
  return map[raw] || raw;
}

export function normalizeTtsTelemetryLabel(provider?: string): string {
  const raw = (provider || 'none').trim();
  const map: Record<string, string> = {
    pocket_tts: 'pocket-tts',
    'pocket-tts': 'pocket-tts',
    openrouter_s2_pro: 'openrouter-s2',
    openrouter: 'openrouter',
    fish_audio: 'fish-audio',
    elevenlabs: 'elevenlabs',
    cheaperinference: 'cheaper-inference',
  };
  return map[raw] || raw;
}

/**
 * Formata a telemetria unificada em uma única linha limpa por turno (Etapa 14):
 * [TURN #14] STT: groq-whisper (390ms) → LLM: nvidia/nemotron-3.5-super-vl-120b-a12b (640ms) → TTS: pocket-tts (95ms) | 1ª fala: 1.12s | Locutor: Ricardo (owner)
 */
export function formatTurnTelemetryLine(t: TurnTelemetry): string {
  const sttLabel = normalizeSttTelemetryLabel(t.sttProvider);
  const sttMs = Math.max(0, Math.round(t.sttMs || 0));
  const llmLabel = (t.llmModel || t.llmProvider || 'local-intent').trim();
  const llmMs = Math.max(0, Math.round(t.llmFirstTokenMs || 0));
  const ttsLabel = normalizeTtsTelemetryLabel(t.ttsProvider);
  const ttsMs = Math.max(0, Math.round(t.ttsMs || 0));
  const firstSpeechSec = (Math.max(0, t.firstSpeechMs || 0) / 1000).toFixed(2);
  const speaker = (t.speaker || 'Senhor').trim();
  const role = (t.speakerRole || 'owner').trim();

  return `[TURN #${t.turnNumber}] STT: ${sttLabel} (${sttMs}ms) → LLM: ${llmLabel} (${llmMs}ms) → TTS: ${ttsLabel} (${ttsMs}ms) | 1ª fala: ${firstSpeechSec}s | Locutor: ${speaker} (${role})`;
}

export class LoggerService {
  private static instance: LoggerService | null = null;
  private ringBuffer: LogEntry[] = [];
  private readonly maxBufferSize: number = 2000;
  private logFilePath: string = '';
  private secretsToRedact: Set<string> = new Set();
  private isInitialized = false;

  private pendingLines: string[] = [];
  private currentFileSizeBytes = 0;
  private isFlushing = false;
  private flushTimer: NodeJS.Timeout | null = null;

  private originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug,
  };

  public constructor(options?: LoggerOptions) {
    if (options?.maxEntries && options.maxEntries > 0) {
      this.maxBufferSize = options.maxEntries;
    }
    this.refreshSecretPatterns();
  }

  public static getInstance(options?: LoggerOptions): LoggerService {
    if (!LoggerService.instance) {
      LoggerService.instance = new LoggerService(options);
    }
    return LoggerService.instance;
  }

  /**
   * Recarrega valores de segredos do ambiente para redação
   */
  public refreshSecretPatterns() {
    this.secretsToRedact.clear();
    const env = process.env;
    const sensitiveKeys = [
      'GEMINI_API_KEY',
      'ELEVENLABS_API_KEY',
      'FISH_AUDIO_API_KEY',
      'HUGGINGFACE_API_KEY',
      'OPENAI_API_KEY',
      'CLOUDFLARE_API_TOKEN',
      'APINEX_API_KEY',
      'DEEPINFRA_API_KEY',
      'TAVILY_API_KEY',
      'SERPER_API_KEY',
      'SPOTIFY_CLIENT_SECRET',
      'GROQ_API_KEY',
      'NVIDIA_API_KEY',
      'OPENROUTER_API_KEY',
      'CHEAPER_INFERENCE_API_KEY',
    ];

    for (const k of sensitiveKeys) {
      const val = env[k]?.trim();
      if (val && val.length >= 6) {
        this.secretsToRedact.add(val);
      }
    }
  }

  /**
   * Registra dinamicamente uma chave salva pelo usuário para redação imediata nos logs
   */
  public registerSecret(secret?: string) {
    const val = (secret || '').trim();
    if (val.length >= 6) {
      this.secretsToRedact.add(val);
    }
  }

  /**
   * Inicializa o armazenamento de logs em disco e substitui console.*
   */
  public init() {
    if (this.isInitialized) return;
    this.isInitialized = true;

    try {
      const userDataDir = typeof app?.getPath === 'function' 
        ? app.getPath('userData') 
        : (process.env.APPDATA ? path.join(process.env.APPDATA, 'jarvis-desktop') : path.join(os.homedir(), '.jarvis_data'));
      const logsDir = path.join(userDataDir, 'logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }
      this.logFilePath = path.join(logsDir, 'jarvis.log');

      if (fs.existsSync(this.logFilePath)) {
        this.currentFileSizeBytes = fs.statSync(this.logFilePath).size;
      } else {
        this.currentFileSizeBytes = 0;
      }
    } catch (e) {
      this.logFilePath = path.join(os.tmpdir(), 'jarvis.log');
      this.currentFileSizeBytes = 0;
    }

    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = setInterval(() => {
      this.flush().catch(() => {});
    }, 500);
    if (this.flushTimer && typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }

    if (typeof app?.on === 'function') {
      app.on('will-quit', () => {
        this.flushSync();
      });
    }

    this.interceptConsole();
    this.appendEntry('info', 'SYSTEM', 'Subsistema de observabilidade e logging inicializado.');
  }

  /**
   * Aplica redação estrita a qualquer string que contenha segredos conhecidos ou padrões
   */
  public redact(text: string): string {
    if (!text || typeof text !== 'string') return '';
    let sanitized = text;

    // 1. Redação por valor exato de segredos configurados
    for (const secret of this.secretsToRedact) {
      sanitized = sanitized.split(secret).join('[REDACTED_SECRET]');
    }

    // 2. Redação por regex de padrões de tokens e chaves conhecidas
    sanitized = sanitized.replace(/(?:Bearer\s+)[a-zA-Z0-9_\-\.]{15,}/gi, 'Bearer [REDACTED_TOKEN]');
    sanitized = sanitized.replace(/\bsk-or-v1-[A-Za-z0-9_-]+/gi, 'sk-or-v1-[REDACTED]');
    sanitized = sanitized.replace(/(?:sk-[a-zA-Z0-9_\-]{15,})/gi, 'sk-[REDACTED]');
    sanitized = sanitized.replace(/\bsk_[a-zA-Z0-9_\-]{15,}\b/gi, 'sk_[REDACTED]');
    sanitized = sanitized.replace(/(?:cfut_[a-zA-Z0-9_\-]{15,})/gi, 'cfut_[REDACTED]');
    sanitized = sanitized.replace(/\bAIza[0-9A-Za-z_\-]{30,}\b/g, 'AIza[REDACTED]');
    sanitized = sanitized.replace(/\bgsk_[a-zA-Z0-9_\-]{15,}\b/gi, 'gsk_[REDACTED]');
    sanitized = sanitized.replace(/\btvly-[a-zA-Z0-9_\-]{15,}\b/gi, 'tvly-[REDACTED]');
    sanitized = sanitized.replace(/\bhf_[a-zA-Z0-9_\-]{15,}\b/gi, 'hf_[REDACTED]');
    sanitized = sanitized.replace(/\bnvapi-[A-Za-z0-9_-]+/g, 'nvapi-[REDACTED]');
    sanitized = sanitized.replace(/([?&]key=)[^&\s"'>]+/gi, '$1[REDACTED]');
    sanitized = sanitized.replace(/((?:x-api-key|xi-api-key)["']?\s*[:=]\s*["']?)[a-zA-Z0-9_\-\.]{8,}(["']?)/gi, '$1[REDACTED]$2');
    sanitized = sanitized.replace(/(?:api[_-]?key[:=]\s*["']?)[a-zA-Z0-9_\-\.]{12,}["']?/gi, 'api_key="[REDACTED]"');
    sanitized = sanitized.replace(/(?:AQ\.[a-zA-Z0-9_\-]{20,})/gi, 'AQ.[REDACTED]');

    return sanitized;
  }

  /**
   * Registra uma nova entrada no ring buffer e no arquivo de log
   */
  public appendEntry(
    level: 'info' | 'warn' | 'error' | 'debug',
    module: string,
    message: string,
    source?: string,
    line?: number
  ): LogEntry {
    const cleanMsg = this.redact(message);
    const cleanSource = source ? this.redact(source) : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      epoch: Date.now(),
      level,
      module,
      message: cleanMsg,
      source: cleanSource,
      line,
    };

    this.ringBuffer.push(entry);
    if (this.ringBuffer.length > this.maxBufferSize) {
      this.ringBuffer.shift();
    }

    this.queueLine(entry);
    return entry;
  }

  /**
   * Enfileira linha no buffer em memória para escrita assíncrona periódica
   */
  private queueLine(entry: LogEntry) {
    if (!this.logFilePath) return;
    const line = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.module}] ${entry.message}${
      entry.source ? ` (${entry.source}:${entry.line || 0})` : ''
    }\n`;
    this.pendingLines.push(line);
  }

  /**
   * Grava as linhas acumuladas de forma assíncrona sem bloquear o event loop
   */
  public async flush(): Promise<void> {
    if (this.pendingLines.length === 0 || !this.logFilePath || this.isFlushing) return;
    this.isFlushing = true;
    const batch = this.pendingLines;
    this.pendingLines = [];
    const text = batch.join('');
    const byteLength = Buffer.byteLength(text, 'utf-8');

    try {
      await fs.promises.appendFile(this.logFilePath, text, 'utf-8');
      this.currentFileSizeBytes += byteLength;

      if (this.currentFileSizeBytes > 5 * 1024 * 1024) {
        this.rotateSync();
      }
    } catch {
      if (this.pendingLines.length < 5000) {
        this.pendingLines.unshift(...batch);
      }
    } finally {
      this.isFlushing = false;
    }
  }

  /**
   * Gravação síncrona de emergência (acionada no will-quit ou testes)
   */
  public flushSync(): void {
    if (this.pendingLines.length === 0 || !this.logFilePath) return;
    const batch = this.pendingLines;
    this.pendingLines = [];
    const text = batch.join('');
    const byteLength = Buffer.byteLength(text, 'utf-8');

    try {
      fs.appendFileSync(this.logFilePath, text, 'utf-8');
      this.currentFileSizeBytes += byteLength;

      if (this.currentFileSizeBytes > 5 * 1024 * 1024) {
        this.rotateSync();
      }
    } catch {}
  }

  private rotateSync(): void {
    try {
      const oldPath = `${this.logFilePath}.old`;
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      if (fs.existsSync(this.logFilePath)) {
        fs.renameSync(this.logFilePath, oldPath);
      }
      this.currentFileSizeBytes = 0;
    } catch {}
  }

  /**
   * Intercepta métodos de console do processo principal
   */
  private interceptConsole() {
    const safeFormatArgs = (args: any[]): string => {
      try {
        return util.format(...args);
      } catch (err: any) {
        try {
          return String(err?.message || err);
        } catch {
          return '[Unformattable error]';
        }
      }
    };

    console.log = (...args: any[]) => {
      try {
        this.originalConsole.log(...args);
      } catch {}
      try {
        this.appendEntry('info', 'MAIN', safeFormatArgs(args));
      } catch {}
    };

    console.info = (...args: any[]) => {
      try {
        this.originalConsole.info(...args);
      } catch {}
      try {
        this.appendEntry('info', 'MAIN', safeFormatArgs(args));
      } catch {}
    };

    console.warn = (...args: any[]) => {
      try {
        this.originalConsole.warn(...args);
      } catch {}
      try {
        this.appendEntry('warn', 'MAIN', safeFormatArgs(args));
      } catch {}
    };

    console.error = (...args: any[]) => {
      try {
        this.originalConsole.error(...args);
      } catch {}
      try {
        this.appendEntry('error', 'MAIN', safeFormatArgs(args));
      } catch {}
    };

    console.debug = (...args: any[]) => {
      try {
        this.originalConsole.debug(...args);
      } catch {}
      try {
        this.appendEntry('debug', 'MAIN', safeFormatArgs(args));
      } catch {}
    };
  }

  /**
   * Processa evento console-message do webContents suportando tanto Electron 45+ quanto legado
   */
  public handleConsoleMessage(eventOrDetails: any, ...legacyArgs: any[]) {
    let msg = '';
    let line = 0;
    let source = '';
    let level: 'info' | 'warn' | 'error' | 'debug' = 'info';

    // Formato moderno Electron 45+ (MessageDetails ou WebContentsConsoleMessageEventParams):
    if (eventOrDetails && typeof eventOrDetails.message === 'string') {
      msg = eventOrDetails.message;
      line = eventOrDetails.lineNumber || 0;
      source = eventOrDetails.sourceId || '';
      const rawLevel = String(eventOrDetails.level || 'info').toLowerCase();
      level = rawLevel.includes('err') ? 'error' : rawLevel.includes('warn') ? 'warn' : 'info';
    } else if (legacyArgs[0] && typeof legacyArgs[0] === 'object' && typeof legacyArgs[0].message === 'string') {
      msg = legacyArgs[0].message;
      line = legacyArgs[0].lineNumber || 0;
      source = legacyArgs[0].sourceId || '';
      const rawLevel = String(legacyArgs[0].level || 'info').toLowerCase();
      level = rawLevel.includes('err') ? 'error' : rawLevel.includes('warn') ? 'warn' : 'info';
    } else if (typeof legacyArgs[1] === 'string') {
      // Formato legado: (_event, level, message, line, sourceId)
      msg = legacyArgs[1];
      line = Number(legacyArgs[2]) || 0;
      source = String(legacyArgs[3] || '');
      const numLevel = Number(legacyArgs[0]);
      level = numLevel >= 3 ? 'error' : numLevel === 2 ? 'warn' : 'info';
    } else if (typeof legacyArgs[0] === 'string') {
      msg = legacyArgs[0];
    } else {
      msg = String(eventOrDetails || '');
    }

    this.appendEntry(level, 'RENDERER', msg, source, line);
  }

  /**
   * Consulta os logs com base em filtros (minutos, nível, módulo, limite)
   */
  public getTail(filter: LogQueryFilter = {}): LogEntry[] {
    const limit = Math.min(filter.limit || 50, this.maxBufferSize);
    const now = Date.now();
    const cutoff = filter.minutes ? now - filter.minutes * 60 * 1000 : 0;

    let entries = this.ringBuffer.filter((e) => e.epoch >= cutoff);

    if (filter.level) {
      entries = entries.filter((e) => e.level === filter.level);
    }
    if (filter.module) {
      const mod = filter.module.toLowerCase();
      entries = entries.filter((e) => e.module.toLowerCase().includes(mod));
    }

    return entries.slice(-limit);
  }

  /**
   * Retorna resumo de diagnósticos recentes
   */
  public getSummary() {
    const now = Date.now();
    const last15Min = now - 15 * 60 * 1000;
    const recent = this.ringBuffer.filter((e) => e.epoch >= last15Min);

    const errors = recent.filter((e) => e.level === 'error');
    const warnings = recent.filter((e) => e.level === 'warn');
    const failures = recent.filter((e) => e.level === 'error' || e.level === 'warn');

    return {
      totalInMemory: this.ringBuffer.length,
      recent15MinCount: recent.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      latestError: errors.length > 0 ? errors[errors.length - 1] : null,
      latestWarning: warnings.length > 0 ? warnings[warnings.length - 1] : null,
      latestFailure: failures.length > 0 ? failures[failures.length - 1] : null,
      logFilePath: this.logFilePath,
    };
  }

  private ambientStatus?: { ok: boolean; consecutiveFailures: number; reason?: string; timestamp?: string; provider?: string };
  private lastTurnTelemetry: TurnTelemetry | null = null;

  public setAmbientSttStatus(status: { ok: boolean; consecutiveFailures: number; reason?: string; timestamp?: string; provider?: string }) {
    this.ambientStatus = status;
  }

  public recordTurnTelemetry(telemetry: TurnTelemetry): string {
    this.lastTurnTelemetry = telemetry;
    const line = formatTurnTelemetryLine(telemetry);
    try {
      this.originalConsole.log(line);
    } catch {}
    this.appendEntry('info', 'TURN', line);
    return line;
  }

  public getLastTurnTelemetry(): TurnTelemetry | null {
    return this.lastTurnTelemetry;
  }

  /**
   * Diagnóstico com hipótese e recomendação humana a partir da última falha (error ou warn) nos últimos 15 min
   */
  public diagnoseLastFailure(): {
    hasFailure: boolean;
    error?: string;
    level?: 'error' | 'warn';
    probableCause: string;
    suggestion: string;
  } {
    const summary = this.getSummary();
    const lastEntry = summary.latestFailure;

    if (!lastEntry && (!this.ambientStatus || this.ambientStatus.consecutiveFailures < 3)) {
      return {
        hasFailure: false,
        probableCause: 'Nenhum erro ou alerta registrado nos últimos 15 minutos.',
        suggestion: 'Todos os subsistemas reportam operação normal, senhor.',
      };
    }

    const now = Date.now();
    const last15Min = now - 15 * 60 * 1000;
    const recentLogs = this.ringBuffer.filter((e) => e.epoch >= last15Min);

    // Verificação de falhas consecutivas do STT ambient (3 ou mais)
    let ambientFailures = 0;
    for (let i = recentLogs.length - 1; i >= 0; i--) {
      const e = recentLogs[i];
      if (
        e.message.includes('[Whisper STT | ambient] ambos os provedores falharam') ||
        e.message.includes('[WakeWord] Falha na verificação ambient')
      ) {
        ambientFailures++;
      } else if (
        e.message.includes('[STT Ambient] Provedor Cloudflare respondeu') ||
        e.message.includes('[STT Ambient] Provedor Groq respondeu') ||
        e.message.includes('[WakeWord] verificação ambient: success=true')
      ) {
        break;
      }
    }

    const consecutiveFailures = Math.max(ambientFailures, this.ambientStatus?.consecutiveFailures || 0);

    if (consecutiveFailures >= 3) {
      const reasonCode = this.ambientStatus?.reason;
      let motivo = 'chave ausente ou cota esgotada';
      if (reasonCode === 'cooldown' || reasonCode === 'cooldown Cloudflare') {
        motivo = 'cooldown Cloudflare';
      } else if (reasonCode === 'http_429' || reasonCode === '429 Groq') {
        motivo = '429 Groq';
      } else if (reasonCode === 'sem_chave' || reasonCode === 'chave ausente') {
        motivo = 'chave ausente';
      } else if (reasonCode === 'rede' || reasonCode === 'erro de rede') {
        motivo = 'erro de rede';
      } else if (reasonCode === 'http_xxx') {
        motivo = 'instabilidade no serviço HTTP';
      } else if (typeof reasonCode === 'string' && reasonCode.trim()) {
        motivo = reasonCode;
      } else {
        const allText = recentLogs.map((e) => e.message).join(' ').toLowerCase();
        if (allText.includes('cooldown') || allText.includes('10k neurônios') || (allText.includes('cloudflare') && allText.includes('429'))) {
          motivo = 'cooldown Cloudflare';
        } else if (allText.includes('groq') && (allText.includes('429') || allText.includes('rate limit'))) {
          motivo = '429 Groq';
        } else if (allText.includes('não configurada') || allText.includes('nao configurada') || allText.includes('chave ausente') || allText.includes('credenciais ausentes')) {
          motivo = 'chave ausente';
        }
      }

      return {
        hasFailure: true,
        level: 'warn',
        error: `[WakeWord STT] ${consecutiveFailures} falhas consecutivas na verificação de wake word em segundo plano`,
        probableCause: `escuta em segundo plano surda: STT indisponível (${motivo}).`,
        suggestion: `Restabeleça as credenciais de STT ou aguarde o cooldown para reativar o despertar vocal em segundo plano, senhor. Motivo identificado: ${motivo}.`,
      };
    }

    if (!lastEntry) {
      return {
        hasFailure: false,
        probableCause: 'Nenhum erro ou alerta registrado nos últimos 15 minutos.',
        suggestion: 'Todos os subsistemas reportam operação normal, senhor.',
      };
    }

    const msg = lastEntry.message.toLowerCase();

    // 1. STT Cloudflare (429 ou cooldown de neurônios)
    if (
      (msg.includes('cloudflare') && (msg.includes('stt') || msg.includes('neurônio') || msg.includes('neuronio') || msg.includes('cooldown'))) ||
      (/\b429\b/.test(msg) && (msg.includes('cloudflare') || msg.includes('stt')))
    ) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Limite de neurônios ou cota diária do Cloudflare STT atingida (HTTP 429 / Cooldown).',
        suggestion: 'O sistema redirecionará automaticamente para o motor Groq Whisper ou aguardará o fim do cooldown, senhor.',
      };
    }

    // 2. Permissão de Microfone
    // "permission denied" só vira microfone se o texto também citar microfone/\bmic\b/NotAllowedError (EACCES de arquivo não é microfone)
    const hasMicMention = msg.includes('microfone') || /\bmic\b/i.test(msg) || msg.includes('notallowederror');
    if (hasMicMention && (msg.includes('permission denied') || msg.includes('notallowederror') || msg.includes('permissão') || msg.includes('permissao') || msg.includes('bloqueado'))) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Acesso ao dispositivo de microfone bloqueado ou permissão negada pelo sistema operacional.',
        suggestion: 'Autorize o acesso ao microfone nas configurações de privacidade do Windows e do aplicativo, senhor.',
      };
    }

    // 2.1 Permissão negada no sistema de arquivos (EACCES / EPERM / permission denied sem mic)
    if (msg.includes('eacces') || msg.includes('eperm') || (msg.includes('permission denied') && !hasMicMention)) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Permissão de acesso negada ao sistema de arquivos (EACCES/EPERM).',
        suggestion: 'Verifique as permissões de leitura e gravação no arquivo ou diretório solicitado, senhor.',
      };
    }

    // 3. Provedor NVIDIA NIM (HTTP 4xx / 5xx ou timeout)
    if (
      (msg.includes('nvidia') || msg.includes('integrate.api.nvidia.com')) &&
      (/\b(4\d\d|5\d\d)\b/.test(msg) || msg.includes('status') || msg.includes('nenhum modelo') || msg.includes('timeout'))
    ) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Instabilidade ou erro HTTP na API NVIDIA NIM.',
        suggestion: 'Verifique a chave NVIDIA_API_KEY ou deixe o Jarvis rotacionar para os fallbacks MoE e Ollama local, senhor.',
      };
    }

    // 3.1 Provedor Apinex (HTTP 4xx / 5xx ou nenhum modelo respondeu)
    if (
      msg.includes('apinex') &&
      (/\b(4\d\d|5\d\d)\b/.test(msg) || msg.includes('status') || msg.includes('nenhum modelo respondeu') || msg.includes('corpo nulo') || msg.includes('exceção com modelo'))
    ) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Instabilidade ou erro HTTP nos modelos gratuitos do provedor Apinex.',
        suggestion: 'O Jarvis alternará entre os modelos disponíveis ou acionará o fallback alternativo, senhor.',
      };
    }

    // 4. Provedor Groq STT
    if (msg.includes('groq') && (msg.includes('não configurada') || msg.includes('nao configurada') || msg.includes('rate limit') || msg.includes('ausente'))) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Falha ou ausência de configuração no provedor Groq Whisper.',
        suggestion: 'Verifique a chave GROQ_API_KEY no arquivo .env para manter a redundância de transcrição ativa, senhor.',
      };
    }

    // 5. Google Gemini (401, 403, API key inválida)
    if (
      (msg.includes('gemini') || msg.includes('google')) &&
      (/\b(401|403)\b/.test(msg) || msg.includes('api key') || msg.includes('api_key') || msg.includes('permission_denied') || msg.includes('invalid_argument'))
    ) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Falha de autenticação ou chave de API inválida no Google Gemini (HTTP 401/403).',
        suggestion: 'Verifique e atualize a chave GEMINI_API_KEY no arquivo .env, senhor.',
      };
    }

    // 6. SearXNG local (apenas se contiver 8080 ou searxng)
    if ((msg.includes('searxng') || msg.includes('8080')) && (msg.includes('econnrefused') || msg.includes('falhou') || msg.includes('indisponível') || msg.includes('exceção'))) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Serviço local SearXNG indisponível ou porta 8080 fechada.',
        suggestion: 'Verifique se o container docker ou processo do SearXNG está ativo no endereço localhost:8080, senhor.',
      };
    }

    // 7. Falha geral de conectividade / rede (ENOTFOUND, ETIMEDOUT, ECONNRESET, ECONNREFUSED)
    if (
      msg.includes('enotfound') ||
      msg.includes('etimedout') ||
      msg.includes('econnreset') ||
      msg.includes('econnrefused') ||
      msg.includes('fetch failed') ||
      msg.includes('network error')
    ) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Falha de conectividade ou resolução de rede (conexão recusada ou expirada).',
        suggestion: 'Verifique a conexão de internet do computador ou configurações de proxy e firewall, senhor.',
      };
    }

    // 8. Síntese de voz ElevenLabs WebSocket
    if (msg.includes('elevenlabs') || msg.includes('websocket') || msg.includes('ws timeout') || msg.includes('audioplayer')) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Falha ou latência excessiva na conexão de áudio com o ElevenLabs.',
        suggestion: 'Verifique a chave ELEVENLABS_API_KEY ou conectividade de rede com a API de voz, senhor.',
      };
    }

    // 9. Persistência de Notas
    if (msg.includes('notescreate') || msg.includes('save_note') || msg.includes('bloco de notas')) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Erro ao persistir nota no arquivo de notas do usuário.',
        suggestion: 'Certifique-se de que o diretório de dados possui permissões de escrita adequadas, senhor.',
      };
    }

    // 10. Rate limit genérico (\b429\b)
    if (/\b429\b/.test(msg) || msg.includes('quota') || msg.includes('rate limit')) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Cota de requisições do modelo excedida (Rate Limit HTTP 429).',
        suggestion: 'Aguardar o período de cooldown de 60 segundos ou acionar o motor de fallback alternativo, senhor.',
      };
    }

    // 11. Biometria Vocal (Etapa 5.5)
    if (msg.includes('biometria') || msg.includes('speakerauth') || msg.includes('voiceprint') || msg.includes('biometric_mismatch')) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Divergência de biometria vocal ou falha na extração de características acústicas do locutor.',
        suggestion: 'Certifique-se de que a voz pertence ao perfil autorizado do Senhor ou efetue um novo recadastro com a ferramenta enroll_voice, senhor.',
      };
    }

    // 12. Motor Sistema 1 LAYA (Etapa 5.5)
    if (msg.includes('systemone') || msg.includes('sistema 1') || msg.includes('laya')) {
      return {
        hasFailure: true,
        error: lastEntry.message,
        level: lastEntry.level as any,
        probableCause: 'Instabilidade ou erro na classificação neural discriminativa do Sistema 1.',
        suggestion: 'O sistema utilizará automaticamente o fallback vetorial semântico calibrado em TypeScript, senhor.',
      };
    }

    // Fallback genérico citando módulo e mensagem
    return {
      hasFailure: true,
      error: lastEntry.message,
      level: lastEntry.level as any,
      probableCause: `Alerta ou falha operacional no módulo [${lastEntry.module}]: ${lastEntry.message.slice(0, 120)}`,
      suggestion: 'Consulte os detalhes da mensagem no log do sistema para mais informações técnicas, senhor.',
    };
  }

  /**
   * Limpa buffer em memória (usado para testes)
   */
  public clearBuffer() {
    this.ringBuffer = [];
  }
}

export const logger = LoggerService.getInstance();
