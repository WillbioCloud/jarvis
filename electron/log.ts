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

export class LoggerService {
  private static instance: LoggerService | null = null;
  private ringBuffer: LogEntry[] = [];
  private readonly maxBufferSize = 2000;
  private logFilePath: string = '';
  private secretsToRedact: Set<string> = new Set();
  private isInitialized = false;

  private originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug,
  };

  private constructor() {
    this.refreshSecretPatterns();
  }

  public static getInstance(): LoggerService {
    if (!LoggerService.instance) {
      LoggerService.instance = new LoggerService();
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
    ];

    for (const k of sensitiveKeys) {
      const val = env[k]?.trim();
      if (val && val.length >= 6) {
        this.secretsToRedact.add(val);
      }
    }
  }

  /**
   * Inicializa o armazenamento de logs em disco e substitui console.*
   */
  public init() {
    if (this.isInitialized) return;
    this.isInitialized = true;

    try {
      const userDataDir = typeof app?.getPath === 'function' ? app.getPath('userData') : path.join(os.homedir(), '.jarvis_data');
      const logsDir = path.join(userDataDir, 'logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }
      this.logFilePath = path.join(logsDir, 'jarvis.log');
    } catch (e) {
      this.logFilePath = path.join(os.tmpdir(), 'jarvis.log');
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
    sanitized = sanitized.replace(/(?:sk-[a-zA-Z0-9_\-]{15,})/gi, 'sk-[REDACTED]');
    sanitized = sanitized.replace(/(?:cfut_[a-zA-Z0-9_\-]{15,})/gi, 'cfut_[REDACTED]');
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

    this.writeToDisk(entry);
    return entry;
  }

  /**
   * Grava a entrada no arquivo rotativo
   */
  private writeToDisk(entry: LogEntry) {
    if (!this.logFilePath) return;
    try {
      const line = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.module}] ${entry.message}${
        entry.source ? ` (${entry.source}:${entry.line || 0})` : ''
      }\n`;

      fs.appendFileSync(this.logFilePath, line, 'utf-8');

      // Rotação simples se o arquivo passar de 5MB
      if (fs.existsSync(this.logFilePath)) {
        const stat = fs.statSync(this.logFilePath);
        if (stat.size > 5 * 1024 * 1024) {
          const oldPath = `${this.logFilePath}.old`;
          if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
          fs.renameSync(this.logFilePath, oldPath);
        }
      }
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

    return {
      totalInMemory: this.ringBuffer.length,
      recent15MinCount: recent.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      latestError: errors.length > 0 ? errors[errors.length - 1] : null,
      latestWarning: warnings.length > 0 ? warnings[warnings.length - 1] : null,
      logFilePath: this.logFilePath,
    };
  }

  /**
   * Diagnóstico com hipótese e recomendação humana a partir do último erro
   */
  public diagnoseLastFailure(): {
    hasFailure: boolean;
    error?: string;
    probableCause: string;
    suggestion: string;
  } {
    const summary = this.getSummary();
    const lastErr = summary.latestError;

    if (!lastErr) {
      return {
        hasFailure: false,
        probableCause: 'Nenhum erro registrado nos últimos 15 minutos.',
        suggestion: 'Todos os subsistemas reportam operação normal, senhor.',
      };
    }

    const msg = lastErr.message.toLowerCase();

    // Catálogo de causas prováveis e sugestões estruturadas:
    if (msg.includes('429') || msg.includes('quota') || msg.includes('rate limit')) {
      return {
        hasFailure: true,
        error: lastErr.message,
        probableCause: 'Cota de requisições do modelo excedida (Rate Limit HTTP 429).',
        suggestion: 'Aguardar o período de cooldown de 60 segundos ou acionar o motor de fallback alternativo.',
      };
    }

    if (msg.includes('searxng') || msg.includes('8080') || msg.includes('econnrefused')) {
      return {
        hasFailure: true,
        error: lastErr.message,
        probableCause: 'Serviço local SearXNG indisponível ou porta 8080 fechada.',
        suggestion: 'Verifique se o container docker ou processo do SearXNG está ativo no endereço localhost:8080.',
      };
    }

    if (msg.includes('elevenlabs') || msg.includes('websocket') || msg.includes('ws timeout')) {
      return {
        hasFailure: true,
        error: lastErr.message,
        probableCause: 'Falha ou latência excessiva na conexão WebSocket com o ElevenLabs.',
        suggestion: 'Verifique a chave ELEVENLABS_API_KEY ou conectividade de rede com a API de voz.',
      };
    }

    if (msg.includes('notescreate') || msg.includes('save_note') || msg.includes('bloco de notas')) {
      return {
        hasFailure: true,
        error: lastErr.message,
        probableCause: 'Erro ao persistir nota no arquivo de notas do usuário.',
        suggestion: 'Certifique-se de que o diretório de dados possui permissões de escrita adequadas.',
      };
    }

    return {
      hasFailure: true,
      error: lastErr.message,
      probableCause: `Falha operacional no módulo [${lastErr.module}].`,
      suggestion: 'Consulte os detalhes da mensagem no log do sistema para mais informações técnicas.',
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
