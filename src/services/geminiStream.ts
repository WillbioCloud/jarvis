import { GoogleGenAI } from '@google/genai';
import { VoiceRecorder, voiceRecorder, convertBlobTo16kWav } from './voiceRecorder';
import { memoryCompressor } from './memoryCompressor';
import { chatHistoryService } from './chatHistoryService';
import { workingMemory } from './workingMemory';
import { systemOneClient } from './systemOneClient';
import { promptComposer } from './persona/promptComposer';

export interface AgentStep {
  id: string;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
  timestamp: number;
}

export interface StreamCallbacks {
  onToken?: (token: string, fullText: string) => void;
  onSentence?: (sentence: string) => void;
  onAudioStart?: () => void;
  onAudioEnd?: () => void;
  onToolCall?: (toolName: string, args: Record<string, any>) => void;
  onError?: (error: Error | string) => void;
  onComplete?: (fullText: string, userQuery?: string) => void;
  onTranscriptDetected?: (transcript: string) => void;
  onStep?: (steps: AgentStep[]) => void;
}

import { toolRegistry, ToolOutcome, ToolDef, ToolRisk } from './toolRegistry';
import type { ToolOutcomeData } from './toolRegistry';
export { ToolOutcome, toolRegistry };
export type { ToolOutcomeData };

export function isToolFailure(result?: ToolOutcome | string | null): boolean {
  if (!result) return false;

  // Etapa 3.2.1: Para ToolOutcome usar SOMENTE .ok
  if (typeof result === 'object' && 'ok' in result) {
    return !result.ok;
  }

  // Heurística de texto só para string legada, só com startsWith (sem includes de "erro"/"falha"/"nenhum lembrete")
  if (typeof result !== 'string') return false;

  const trimmed = result.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  return (
    lower.startsWith('erro') ||
    lower.startsWith('falha') ||
    lower.startsWith('exceção') ||
    lower.startsWith('excecao') ||
    lower.startsWith('acesso bloqueado') ||
    lower.startsWith('ferramenta desconhecida') ||
    lower.startsWith('ação bloqueada') ||
    lower.startsWith('acao bloqueada') ||
    lower.startsWith('aplicativo não encontrado') ||
    lower.startsWith('aplicativo nao encontrado') ||
    lower.startsWith('conteúdo da nota não especificado') ||
    lower.startsWith('conteudo da nota nao especificado') ||
    lower.startsWith('não salvei') ||
    lower.startsWith('nao salvei') ||
    lower.startsWith('não encontrei') ||
    lower.startsWith('nao encontrei') ||
    lower.startsWith('senhor, não consegui') ||
    lower.startsWith('senhor, nao consegui') ||
    lower.startsWith('não consegui') ||
    lower.startsWith('nao consegui') ||
    lower.startsWith('comando inválido') ||
    lower.startsWith('comando invalido')
  );
}

/**
 * Reprodutor de áudio contínuo de baixa latência usando Web Audio API.
 * Conecta e reproduz chunks lineares de PCM 24000Hz sem decodificadores intermediários (zero latency).
 */
export class AudioStreamPlayer {
  private ctx: AudioContext | null = null;
  private nextStartTime = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  public analyser: AnalyserNode | null = null;
  private isPlaying = false;
  private onEndCallback?: () => void;
  private endTimeout: any = null;
  private streamFinished = false;

  public init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 24000 });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.8;
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public beginStream() {
    this.streamFinished = false;
    this.init();
  }

  private scheduleEndCheck() {
    if (this.endTimeout) {
      clearTimeout(this.endTimeout);
      this.endTimeout = null;
    }
    if (!this.ctx || this.nextStartTime <= 0) return;
    const remainingMs = Math.max(250, (this.nextStartTime - this.ctx.currentTime) * 1000 + 450);
    this.endTimeout = setTimeout(() => {
      if (this.ctx && this.ctx.currentTime >= this.nextStartTime - 0.05) {
        if ((this.isPlaying || this.activeSources.length > 0) && this.streamFinished) {
          this.isPlaying = false;
          this.activeSources = [];
          if (this.onEndCallback) {
            this.onEndCallback();
          }
        }
      }
    }, remainingMs);
  }

  /**
   * Toca chunk de áudio em formato PCM linear 16-bit 24kHz (padrão ElevenLabs de latência mínima)
   */
  public async playPcmChunk(base64Audio: string) {
    this.init();
    if (!this.ctx || !this.analyser) return;

    try {
      const binaryString = atob(base64Audio);
      const len = binaryString.length;
      if (len < 2) return;

      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      // Converte PCM 16-bit little-endian para Float32 [-1.0, 1.0]
      const numSamples = Math.floor(len / 2);
      const dataView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const float32 = new Float32Array(numSamples);

      for (let i = 0; i < numSamples; i++) {
        const int16 = dataView.getInt16(i * 2, true);
        float32[i] = int16 < 0 ? int16 / 32768.0 : int16 / 32767.0;
      }

      const audioBuffer = this.ctx.createBuffer(1, numSamples, 24000);
      audioBuffer.copyToChannel(float32, 0);

      const source = this.ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.analyser);

      const currentTime = this.ctx.currentTime;
      const startTime = Math.max(currentTime, this.nextStartTime);
      source.start(startTime);
      this.nextStartTime = startTime + audioBuffer.duration;
      this.activeSources.push(source);
      this.isPlaying = true;
      this.scheduleEndCheck();

      source.onended = () => {
        const index = this.activeSources.indexOf(source);
        if (index > -1) {
          this.activeSources.splice(index, 1);
        }
        if (this.activeSources.length === 0 && this.streamFinished) {
          if (this.endTimeout) {
            clearTimeout(this.endTimeout);
            this.endTimeout = null;
          }
          this.isPlaying = false;
          if (this.onEndCallback) {
            this.onEndCallback();
          }
        }
      };
    } catch (err) {
      console.warn('[AudioPlayer] Falha ao tocar PCM:', err);
    }
  }

  /**
   * Toca blob de áudio (MP3 / WAV / WebM) com decodificação no AudioContext
   * Conecta ao analisador de frequências para mover as partículas do Reator Arc em tempo real
   */
  public async playAudioBlob(blob: Blob): Promise<boolean> {
    this.init();
    if (!this.ctx || !this.analyser) return false;

    try {
      const arrayBuffer = await blob.arrayBuffer();
      const audioBuffer = await this.ctx.decodeAudioData(arrayBuffer);

      const source = this.ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.analyser);

      const currentTime = this.ctx.currentTime;
      const startTime = Math.max(currentTime, this.nextStartTime);
      source.start(startTime);
      this.nextStartTime = startTime + audioBuffer.duration;
      this.activeSources.push(source);
      this.isPlaying = true;
      this.scheduleEndCheck();

      source.onended = () => {
        const index = this.activeSources.indexOf(source);
        if (index > -1) {
          this.activeSources.splice(index, 1);
        }
        if (this.activeSources.length === 0) {
          if (this.endTimeout) {
            clearTimeout(this.endTimeout);
            this.endTimeout = null;
          }
          this.isPlaying = false;
          if (this.onEndCallback) {
            this.onEndCallback();
          }
        }
      };
      return true;
    } catch (err) {
      console.warn('[AudioPlayer] Falha ao tocar áudio blob:', err);
      return false;
    }
  }

  public markStreamFinished() {
    this.streamFinished = true;
    if (this.activeSources.length === 0) {
      this.isPlaying = false;
      if (this.endTimeout) {
        clearTimeout(this.endTimeout);
        this.endTimeout = null;
      }
      this.onEndCallback?.();
    } else {
      this.scheduleEndCheck();
    }
  }

  public stopAll() {
    if (this.endTimeout) {
      clearTimeout(this.endTimeout);
      this.endTimeout = null;
    }
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {}
    }
    this.activeSources = [];
    this.isPlaying = false;
    this.nextStartTime = 0;
    this.streamFinished = false;
  }

  public getVisualizerData(): Uint8Array {
    if (!this.analyser) return new Uint8Array(0);
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(dataArray);
    return dataArray;
  }

  public setOnEnd(cb: () => void) {
    this.onEndCallback = cb;
  }

  public get playing(): boolean {
    return this.isPlaying;
  }
}

/**
 * Allowlist estrita de ferramentas autorizadas via tags [[ACTION:...]] (S3 / H8)
 */
export const ALLOWED_ACTION_TOOLS = new Set([
  'set_mode',
  'launch_app',
  'open_browser',
  'open_folder',
  'list_folder',
  'list_directory',
  'read_file',
  'search_web',
  'search_images',
  'search_memory',
  'save_memory',
  'set_reminder',
  'list_reminders',
  'show_reminders',
  'clear_scratchpad',
  'capture_screen',
  'get_active_window',
  'get_system_time',
  'open_memory_graph',
  'spotify_play',
  'spotify_play_playlist',
  'spotify_list_playlists',
  'spotify_control',
  'spotify_auth',
  'save_note',
  'search_and_save_note',
  'list_notes',
  'show_notes',
  'search_notes',
  'update_note',
  'delete_note',
  'update_reminder',
  'delete_reminder',
  'fetch_url',
  'recall_last_content',
  'read_logs',
  'runtime_status',
  'diagnose_last_failure',
  'enroll_voice',
  'verify_voice_status',
  'get_self_knowledge',
  'scan_workspace_projects',
  'update_project_status',
  'inspect_project_summary',
  'close_image_panel',
  'close_notes_panel',
  'close_reminders_panel',
  'save_and_schedule_recipe',
]);

/**
 * Detecta se a dúvida/solicitação do usuário é sobre código ou programação (Etapa 4.3.B2)
 */
export function isProgrammingIntent(prompt: string): boolean {
  if (!prompt) return false;
  const p = prompt.trim();
  // Blocos de código markdown ou crases de código
  if (/```[\s\S]*```/.test(p) || /`[^`]+`/.test(p)) return true;
  // Palavras-chave técnicas e termos de programação
  const progKeywords = /\b(?:c[oó]digo|script|fun[cç][aã]o|algoritmo|classe|endpoint|api|bug|debug|stack\s*trace|traceback|regex|sql|query|select|insert|update|delete|typescript|javascript|python|rust|c\+\+|c\#|java|golang|go|php|ruby|swift|kotlin|docker|kubernetes|git|html|css|tailwind|react|vue|node|npm|powershell|bash)\b/i;
  const progQuestions = /(?:como (?:fa[cç]o|fazer|implementar|criar|codificar|programar|resolver|corrigir|otimizar)|qual o erro|por que (?:d[aá]|deu) erro|escreva (?:um|uma)? (?:c[oó]digo|script|fun[cç][aã]o|algoritmo)|implemente|refatore)/i;
  return progKeywords.test(p) || progQuestions.test(p);
}

/**
 * Validação anti-placeholder: descarta tags com valores de exemplo fictícios
 */
function isDummyValue(val?: any): boolean {
  if (val === undefined || val === null) return true;
  const str = String(val).trim();
  if (!str) return true;
  return /^(app|name|nome|valor|url|target|p|path|folderpath|f|filepath|txt|content|q|query|termo)$/i.test(str) ||
    /^https?:\/\/(url|\.\.\.)/i.test(str);
}

function hasPlaceholder(toolName: string, args: Record<string, any>): boolean {
  if (toolName === 'launch_app' && isDummyValue(args.appName || args.name)) return true;
  if (toolName === 'open_browser' && isDummyValue(args.url || args.target)) return true;
  if (toolName === 'open_folder' && isDummyValue(args.folderPath || args.path)) return true;
  if (toolName === 'search_web' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'search_memory' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'search_images' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'save_memory' && (isDummyValue(args.key || args.k) || isDummyValue(args.value || args.v))) return true;
  if (toolName === 'spotify_play' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'spotify_play_playlist' && isDummyValue(args.name || args.playlist)) return true;
  return false;
}

function safeParseJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    let inQuote = false;
    let escaped = false;
    let sanitized = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (escaped) {
        sanitized += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        sanitized += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inQuote = !inQuote;
        sanitized += ch;
        continue;
      }
      if (inQuote) {
        if (ch === '\n') {
          sanitized += '\\n';
          continue;
        }
        if (ch === '\r') {
          sanitized += '\\r';
          continue;
        }
        if (ch === '\t') {
          sanitized += '\\t';
          continue;
        }
      }
      sanitized += ch;
    }
    try {
      return JSON.parse(sanitized);
    } catch {
      return null;
    }
  }
}

function parseActionTagArgs(rawArgs: string): Record<string, any> {
  const args: Record<string, any> = {};
  let i = 0;
  const len = rawArgs.length;

  while (i < len) {
    while (i < len && /[\s,]/.test(rawArgs[i])) i++;
    if (i >= len) break;

    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_]/.test(rawArgs[i])) i++;
    const key = rawArgs.slice(keyStart, i).trim();
    if (!key) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(rawArgs[i])) i++;
    if (i >= len || rawArgs[i] !== ':') {
      args[key] = true;
      continue;
    }
    i++; // consome ':'

    while (i < len && /\s/.test(rawArgs[i])) i++;
    if (i >= len) break;

    let val = '';
    const quoteChar = rawArgs[i];
    if (quoteChar === '"' || quoteChar === "'") {
      i++; // consome abertura de aspas
      const valStart = i;
      let escaped = false;
      while (i < len) {
        const ch = rawArgs[i];
        if (escaped) {
          escaped = false;
          i++;
        } else if (ch === '\\') {
          escaped = true;
          i++;
        } else if (ch === quoteChar) {
          break;
        } else {
          i++;
        }
      }
      val = rawArgs.slice(valStart, i);
      val = val.replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      if (i < len && rawArgs[i] === quoteChar) i++; // consome fechamento de aspas
    } else {
      const valStart = i;
      while (i < len && rawArgs[i] !== ',') i++;
      val = rawArgs.slice(valStart, i).trim();
    }
    args[key] = val;
  }
  return args;
}

export interface ExtractedActionTagsResult {
  cleanText: string;
  actions: Array<{ toolName: string; args: Record<string, any> }>;
  hasUnclosedTag: boolean;
  unclosedTagSnippet?: string;
}

/**
 * Extrai e remove tags de ação estilo <tool name="...">JSON</tool> ou [[ACTION:toolName, key:"value"]] do texto
 * Garante que tags abertas/truncadas nunca vazem para o cleanText (TTS, UI ou histórico) (Etapa 3.1.2)
 */
export function extractActionTags(text: string): ExtractedActionTagsResult {
  const actions: Array<{ toolName: string; args: Record<string, any> }> = [];
  let hasUnclosedTag = false;
  let unclosedTagSnippet: string | undefined = undefined;

  // 1. Processar protocolo v2 fechado: <tool name="xyz">{JSON}</tool>
  let workingText = text.replace(/<tool\s+name=["']([a-zA-Z0-9_]+)["']>([\s\S]*?)<\/tool>/gi, (_match, toolNameRaw, jsonBody) => {
    const toolName = (toolNameRaw || '').trim().toLowerCase();
    if (!ALLOWED_ACTION_TOOLS.has(toolName)) {
      console.warn(`[Jarvis Security] Tag <tool name="${toolNameRaw}"> rejeitada (fora da allowlist autorizada).`);
      return '';
    }
    const parsedArgs = safeParseJson(jsonBody.trim());
    if (parsedArgs && typeof parsedArgs === 'object') {
      if (!hasPlaceholder(toolName, parsedArgs)) {
        actions.push({ toolName, args: parsedArgs });
      }
    }
    return '';
  });

  // 1.1 Detectar e remover <tool aberto não fechado antes do fim da string
  const unclosedToolMatch = workingText.match(/<tool\b[\s\S]*$/i);
  if (unclosedToolMatch && unclosedToolMatch.index !== undefined) {
    hasUnclosedTag = true;
    unclosedTagSnippet = unclosedToolMatch[0].slice(0, 100);
    workingText = workingText.slice(0, unclosedToolMatch.index);
  }

  // 2. Processar protocolo legado: [[ACTION:toolName, key:"value", ...]] com scanner balanceado (tolerante a [ ], markdown e aspas)
  let result = '';
  let i = 0;
  const len = workingText.length;

  while (i < len) {
    if (workingText.startsWith('[[ACTION:', i)) {
      const tagStart = i;
      let j = tagStart + 9;
      let inQuote = false;
      let quoteChar = '';
      let escaped = false;
      let tagEnd = -1;

      while (j < len) {
        const ch = workingText[j];
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (ch === '\\' && inQuote) {
          escaped = true;
          j++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          if (!inQuote) {
            inQuote = true;
            quoteChar = ch;
          } else if (ch === quoteChar) {
            inQuote = false;
            quoteChar = '';
          }
          j++;
          continue;
        }
        if (!inQuote && workingText.startsWith(']]', j)) {
          tagEnd = j + 2;
          break;
        }
        j++;
      }

      if (tagEnd !== -1) {
        const inside = workingText.slice(tagStart + 9, tagEnd - 2).trim();
        const firstComma = inside.indexOf(',');
        let toolNameRaw = '';
        let rawArgs = '';
        if (firstComma !== -1) {
          toolNameRaw = inside.slice(0, firstComma).trim();
          rawArgs = inside.slice(firstComma + 1).trim();
        } else {
          const match = inside.match(/^([a-zA-Z0-9_\-]+)(?:[:\s]+([\s\S]*))?$/);
          if (match) {
            toolNameRaw = match[1].trim();
            rawArgs = (match[2] || '').trim();
          } else {
            toolNameRaw = inside.trim();
          }
        }
        const toolName = toolNameRaw.toLowerCase();
        if (ALLOWED_ACTION_TOOLS.has(toolName)) {
          const args = parseActionTagArgs(rawArgs);
          if (!hasPlaceholder(toolName, args)) {
            actions.push({ toolName, args });
          }
        } else {
          console.warn(`[Jarvis Security] Tag de ferramenta '${toolNameRaw}' rejeitada (fora da allowlist autorizada).`);
        }
        i = tagEnd;
        continue;
      } else {
        // Tag [[ACTION: não fechada antes do final do texto (truncamento)
        hasUnclosedTag = true;
        unclosedTagSnippet = workingText.slice(tagStart, tagStart + 100);
        // Corta aqui para que a tag aberta nunca vá ao result (TTS, UI nem histórico)
        break;
      }
    }
    result += workingText[i];
    i++;
  }

  // Sanitização final anti-vazamento de qualquer resquício
  let cleanText = result.trim();
  const residualActionIdx = cleanText.indexOf('[[ACTION:');
  if (residualActionIdx !== -1) {
    hasUnclosedTag = true;
    cleanText = cleanText.slice(0, residualActionIdx).trim();
  }
  const residualToolIdx = cleanText.search(/<tool\b/i);
  if (residualToolIdx !== -1) {
    hasUnclosedTag = true;
    cleanText = cleanText.slice(0, residualToolIdx).trim();
  }

  return { cleanText, actions, hasUnclosedTag, unclosedTagSnippet };
}

export function stripActionTags(text: string): string {
  return extractActionTags(text).cleanText;
}

const REGISTERED_APP_ALIASES_DEFAULT = new Set([
  'chrome', 'google chrome', 'navegador',
  'edge', 'msedge', 'microsoft edge',
  'calc', 'calculadora',
  'notepad', 'bloco de notas',
  'code', 'vscode', 'visual studio code',
  'paint', 'mspaint',
  'explorer', 'explorador', 'explorador de arquivos',
  'taskmgr', 'gerenciador de tarefas',
  'spotify',
  'league of legends', 'lol', 'league',
]);

export class JarvisStreamService {
  private geminiKey = '';
  private elevenLabsKey = '';
  private elevenLabsVoiceId = '';
  private fishAudioKey = '';
  private fishAudioVoiceId = '';
  private huggingFaceKey = '';
  private huggingFaceModel = 'Qwen/Qwen2.5-72B-Instruct';
  private openaiKey = '';
  private openaiModel = 'gpt-4o-mini';
  private cloudflareApiToken = '';
  private cloudflareAccountId = '';
  private cloudflareModel = '@cf/meta/llama-3.1-8b-instruct';
  private apinexApiKey = '';
  private apinexBaseUrl = '';
  private apinexCodeModel = 'free/qwen-3.8-max';
  private modelCooldownUntil: Record<string, number> = {};
  private searchCache = new Map<string, { result: string; timestamp: number }>();
  private static readonly SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
  private audioPlayer = new AudioStreamPlayer();
  private activeWs: WebSocket | null = null;
  private isAborted = false;
  private receivedAudioChunks = 0;
  private currentQuery = '';
  private currentSpokenAnswer = '';
  private consecutiveInterruptions = 0;
  private lastInterruptionContext: {
    previousQuery: string;
    partialAnswer: string;
    count: number;
  } | null = null;

  private turnId = 0;
  private committed = false;
  private nextSeq = 0;
  private segments: { seq: number; text: string }[] = [];
  private sttInflight = new Set<Promise<void>>();
  private toolContext = '';
  private remindersContext = '';
  private interruptionBlock = '';
  private sessionScratchpad: string[] = [];
  private scratchpadLastTopic = '';
  private pendingAmbientDoubt: string | null = null;
  public lastSpeakerVerification?: { verified: boolean; speaker?: string; score?: number; ownerEnrolled?: boolean };
  public lastAudioBuffer?: ArrayBuffer | null;

  public setPendingDoubt(text: string) {
    this.pendingAmbientDoubt = text.trim();
  }

  public getAndClearPendingDoubt(): string | null {
    const t = this.pendingAmbientDoubt;
    this.pendingAmbientDoubt = null;
    return t;
  }

  public appendToScratchpad(text: string) {
    if (!text || text.trim().length < 40) return;
    this.sessionScratchpad.push(text.trim());
    // Limita a 6000 chars totais para não inflar o prompt
    while (this.sessionScratchpad.join('\n').length > 6000 && this.sessionScratchpad.length > 1) {
      this.sessionScratchpad.shift();
    }
    console.log(`[Scratchpad] +1 item (${this.sessionScratchpad.length} no total, ${this.sessionScratchpad.join('\n').length} chars)`);
  }

  public clearScratchpad() {
    this.sessionScratchpad = [];
    this.scratchpadLastTopic = '';
    workingMemory.clear();
    console.log('[Scratchpad] Memória temporária de sessão e working memory limpas.');
  }

  private async loadRemindersContext(query: string): Promise<void> {
    const isSessionStart = query.trim().startsWith('[SISTEMA: INÍCIO DE SESSÃO]');
    const isReminderQuery = /(?:lembr|agenda|compromisso|reuni[aã]o|evento|tarefa)/i.test(query);

    if (isReminderQuery || isSessionStart) {
      try {
        const reminders = await window.electronAPI?.listReminders?.();
        if (Array.isArray(reminders)) {
          const pending = reminders.filter((r: any) => r.status === 'pending');
          const now = Date.now();
          const appts = pending.filter((r: any) => r.type === 'appointment');
          const rems = pending.filter((r: any) => r.type !== 'appointment');
          const upcomingAppts = appts.filter((r: any) => r.dueAt >= now);
          const overdueAppts = appts.filter((r: any) => r.dueAt < now);
          const upcomingRems = rems.filter((r: any) => r.dueAt >= now);
          const overdueRems = rems.filter((r: any) => r.dueAt < now);

          const parts: string[] = [];
          if (upcomingAppts.length > 0) parts.push(`${upcomingAppts.length} compromisso(s) agendado(s)`);
          if (upcomingRems.length > 0) parts.push(`${upcomingRems.length} lembrete(s) pendente(s)`);
          if (overdueAppts.length > 0) parts.push(`${overdueAppts.length} compromisso(s) atrasado(s)`);
          if (overdueRems.length > 0) parts.push(`${overdueRems.length} lembrete(s) atrasado(s)`);

          const firstItem = upcomingAppts[0] || upcomingRems[0] || overdueAppts[0] || overdueRems[0];
          const summary = parts.length > 0
            ? `O senhor tem ${parts.join(' e ')}. Próximo item: "${firstItem?.title || ''}" (${new Date(firstItem?.dueAt || 0).toLocaleString('pt-BR')}).`
            : 'O senhor não tem compromissos nem lembretes pendentes no momento.';

          this.remindersContext = `[AGENDA E LEMBRETES PENDENTES]: ${summary}`;
          if (!this.toolContext && /(quais|listar?|ver|meus|tem|tenho)/i.test(query)) {
            this.toolContext = `Lembretes pendentes do usuário:\n${summary}`;
          }
        } else {
          this.remindersContext = '[AGENDA E LEMBRETES PENDENTES]: Nenhum compromisso ou lembrete pendente.';
        }
      } catch (e) {
        console.warn('[Reminders] Falha ao carregar lembretes para o prompt:', e);
        this.remindersContext = '';
      }
    } else {
      this.remindersContext = '';
    }
  }

  public formatSpokenTime(date = new Date()): string {
    const hh = date.getHours();
    const mm = date.getMinutes();
    const prefix = (hh === 0 || hh === 1 || hh === 12) ? 'É' : 'São';
    let hStr = '';
    if (hh === 0) hStr = 'meia-noite';
    else if (hh === 12) hStr = 'meio-dia';
    else if (hh === 1) hStr = '1 hora';
    else hStr = `${hh} horas`;

    if (mm === 0) {
      return `${prefix} ${hStr} em ponto, senhor.`;
    } else if (mm === 1) {
      return `${prefix} ${hStr} e 1 minuto, senhor.`;
    } else {
      return `${prefix} ${hStr} e ${mm} minutos, senhor.`;
    }
  }

  public hasPending() { return !this.committed && this.segments.length > 0; }
  public canAccumulate() { return !this.committed && (this.segments.length > 0 || this.sttInflight.size > 0); }

  public registerInterruption() {
    if (this.currentQuery && (this.audioPlayer.playing || this.currentSpokenAnswer.length > 0)) {
      this.consecutiveInterruptions += 1;
      this.lastInterruptionContext = {
        previousQuery: this.currentQuery,
        partialAnswer: stripActionTags(this.currentSpokenAnswer).trim(),
        count: this.consecutiveInterruptions,
      };
      console.log(
        `[Jarvis Interrupção] Registrada interrupção #${this.consecutiveInterruptions}. Pergunta anterior: "${this.currentQuery}" | Falado até aqui: "${this.lastInterruptionContext.partialAnswer}"`
      );
    }
    this.stopCurrent();
  }

  private buildInterruptionDirective(currentInput: string): string {
    if (!this.lastInterruptionContext) {
      this.consecutiveInterruptions = 0;
      return '';
    }

    const { previousQuery, partialAnswer, count } = this.lastInterruptionContext;
    const calmaWarning =
      count >= 3
        ? ' ATENÇÃO ESPECIAL: O usuário interrompeu você consecutivamente 3 ou mais vezes seguidas! Inicie obrigatoriamente sua fala expressando isso de forma bem-humorada e elegante no estilo britânico do Jarvis (ex: "Poxa, senhor, vá com calma! Uma coisa de cada vez..." ou "Com calma, senhor, meus circuitos mal conseguem acompanhar tanta pressa!").'
        : '';

    const directive =
      `\n[CONTEXTO DE INTERRUPÇÃO CONVERSACIONAL]:` +
      ` O usuário acabou de interromper a resposta anterior à pergunta: '${previousQuery}'.` +
      (partialAnswer ? ` Você havia falado até aqui antes de ser interrompido: '${partialAnswer}'.` : '') +
      ` Nova fala do usuário: "${currentInput}".` +
      ` INSTRUÇÃO DE SÍNTESE: Avalie com inteligência: se ele mudou de assunto, responda à nova fala; se for uma pergunta complementar ou relacionada, faça a síntese do raciocínio anterior com o novo pedido e dê uma resposta completa que atenda a ambos em 1-2 frases.${calmaWarning}\n`;

    // Limpa após injetar no turno atual
    this.lastInterruptionContext = null;
    return directive;
  }

  private getRecentHistory(excludeText = '', maxTurns = 4): { role: 'user' | 'assistant'; content: string }[] {
    const out = chatHistoryService.loadMessages()
      .filter(m => (m.sender === 'user' || m.sender === 'jarvis') && m.text?.trim()
        && !String(m.id).startsWith('init-') && !String(m.id).startsWith('sys-'))
      .map(m => ({
        role: (m.sender === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: stripActionTags(m.text).replace(/\s+/g, ' ').trim().slice(0, 220),
      }));
    const ex = excludeText.replace(/\s+/g, ' ').trim().slice(0, 220);
    while (out.length && out[out.length - 1].role === 'user' && out[out.length - 1].content === ex) out.pop();
    const last = out.slice(-maxTurns * 2);
    while (last.length && last[0].role === 'assistant') last.shift();
    return last;
  }

  public isToolFailure(result?: ToolOutcome | string | null): boolean {
    return isToolFailure(result);
  }

  private buildSystemPrompt(userText: string): string {
    const memRaw = memoryCompressor.buildCompressedContextBlock(userText, false);
    const mem = memRaw.length > 2000 ? memRaw.slice(0, 2000) + '...' : memRaw;
    const workingMemBlock = workingMemory.buildContextBlock(userText);
    const memoryBlock = [mem, workingMemBlock].filter(Boolean).join(' ');

    const { prompt } = promptComposer.compose({
      userText,
      rule: memoryCompressor.getBehaviorRule(),
      toolContext: this.toolContext,
      sessionScratchpad: this.sessionScratchpad,
      remindersContext: this.remindersContext,
      interruptionBlock: this.interruptionBlock,
      memoryBlock,
    });

    return prompt;
  }

  public getPromptComposer() {
    return promptComposer;
  }

  constructor() {
    this.loadKeys();
  }

  public async loadKeys() {
    if (typeof window !== 'undefined' && window.electronAPI) {
      try {
        const config = await window.electronAPI.getConfig();
        if (config.geminiApiKey) this.geminiKey = config.geminiApiKey;
        if (config.elevenLabsApiKey) this.elevenLabsKey = config.elevenLabsApiKey;
        if (config.elevenLabsVoiceId) this.elevenLabsVoiceId = config.elevenLabsVoiceId;
        if (config.fishAudioApiKey) this.fishAudioKey = config.fishAudioApiKey;
        if (config.fishAudioVoiceId) this.fishAudioVoiceId = config.fishAudioVoiceId;
        if (config.huggingFaceApiKey) this.huggingFaceKey = config.huggingFaceApiKey;
        if (config.huggingFaceModel) this.huggingFaceModel = config.huggingFaceModel;
        if (config.openaiApiKey) this.openaiKey = config.openaiApiKey;
        if (config.openaiModel) this.openaiModel = config.openaiModel;
        if (config.cloudflareApiToken) this.cloudflareApiToken = config.cloudflareApiToken;
        else if (config.hasCloudflare && !this.cloudflareApiToken) this.cloudflareApiToken = 'configured';
        if (config.cloudflareAccountId) this.cloudflareAccountId = config.cloudflareAccountId;
        if (config.cloudflareModel) this.cloudflareModel = config.cloudflareModel;
        if (config.apinexApiKey) this.apinexApiKey = config.apinexApiKey;
        else if (config.hasApinex && !this.apinexApiKey) this.apinexApiKey = 'configured';
        if (config.apinexBaseUrl) this.apinexBaseUrl = config.apinexBaseUrl;
        if (config.apinexCodeModel) this.apinexCodeModel = config.apinexCodeModel;
      } catch (e) {
        console.warn('Erro ao carregar credenciais via IPC:', e);
      }
    }

    if (!this.geminiKey && process.env.GEMINI_API_KEY) {
      this.geminiKey = process.env.GEMINI_API_KEY;
    }
    if (!this.elevenLabsKey && process.env.ELEVENLABS_API_KEY) {
      this.elevenLabsKey = process.env.ELEVENLABS_API_KEY;
    }
    if (!this.elevenLabsVoiceId && process.env.ELEVENLABS_VOICE_ID) {
      this.elevenLabsVoiceId = process.env.ELEVENLABS_VOICE_ID;
    }
    if (!this.fishAudioKey && process.env.FISH_AUDIO_API_KEY) {
      this.fishAudioKey = process.env.FISH_AUDIO_API_KEY;
    }
    if (!this.fishAudioVoiceId && process.env.FISH_AUDIO_VOICE_ID) {
      this.fishAudioVoiceId = process.env.FISH_AUDIO_VOICE_ID;
    }
    if (!this.huggingFaceKey && process.env.HUGGINGFACE_API_KEY) {
      this.huggingFaceKey = process.env.HUGGINGFACE_API_KEY;
    }
    if (process.env.HUGGINGFACE_MODEL) {
      this.huggingFaceModel = process.env.HUGGINGFACE_MODEL;
    }
    if (!this.openaiKey && process.env.OPENAI_API_KEY) {
      this.openaiKey = process.env.OPENAI_API_KEY;
    }
    if (process.env.OPENAI_MODEL) {
      this.openaiModel = process.env.OPENAI_MODEL;
    }
    if (!this.cloudflareApiToken && process.env.CLOUDFLARE_API_TOKEN) {
      this.cloudflareApiToken = process.env.CLOUDFLARE_API_TOKEN;
    }
    if (!this.cloudflareAccountId && process.env.CLOUDFLARE_ACCOUNT_ID) {
      this.cloudflareAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    }
    if (process.env.CLOUDFLARE_MODEL) {
      this.cloudflareModel = process.env.CLOUDFLARE_MODEL;
    }
    if (!this.apinexApiKey && process.env.APINEX_API_KEY) {
      this.apinexApiKey = process.env.APINEX_API_KEY;
    }
    if (!this.apinexBaseUrl && process.env.APINEX_BASE_URL) {
      this.apinexBaseUrl = process.env.APINEX_BASE_URL;
    }
  }

  public getAudioPlayer(): AudioStreamPlayer {
    return this.audioPlayer;
  }

  public stopCurrent() {
    this.turnId++;
    this.isAborted = true;
    this.audioPlayer.stopAll();
    if (this.activeWs) {
      try {
        if (this.activeWs.readyState === WebSocket.OPEN || this.activeWs.readyState === WebSocket.CONNECTING) {
          this.activeWs.close();
        }
      } catch {}
      this.activeWs = null;
    }
  }

  /**
   * Conecta ao WebSocket da ElevenLabs usando PCM linear 24000Hz (ultra-baixa latência)
   * Possui timeout estrito de 2500ms e encerramento limpo para nunca bloquear o pipeline
   */
  private async connectElevenLabsWs(callbacks: StreamCallbacks, isCurrent: () => boolean): Promise<WebSocket | null> {
    await this.loadKeys();

    if (!this.elevenLabsKey || !this.elevenLabsVoiceId) {
      console.warn('[Jarvis] Chaves ElevenLabs ausentes.');
      return null;
    }

    this.receivedAudioChunks = 0;
    if (callbacks.onAudioEnd) {
      this.audioPlayer.setOnEnd(callbacks.onAudioEnd);
    }
    const voiceId = this.elevenLabsVoiceId;
    const wsUrl = `wss://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream-input?model_id=eleven_turbo_v2_5&optimize_streaming_latency=2&output_format=pcm_24000`;

    return new Promise((resolve) => {
      let resolved = false;
      const safeResolve = (ws: WebSocket | null) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(ws);
        }
      };

      const timer = setTimeout(() => {
        console.warn('[ElevenLabs] Timeout de 2500ms ao conectar WebSocket. Ativando modo resiliente.');
        safeResolve(null);
      }, 2500);

      try {
        const ws = new WebSocket(wsUrl);

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              text: ' ',
              voice_settings: { stability: 0.6, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true },
              xi_api_key: this.elevenLabsKey,
            })
          );
          safeResolve(ws);
        };

        ws.onmessage = async (event) => {
          if (!isCurrent()) return;
          try {
            const data = JSON.parse(event.data);
            if (data.audio) {
              this.receivedAudioChunks++;
              if (callbacks.onAudioStart) callbacks.onAudioStart();
              await this.audioPlayer.playPcmChunk(data.audio);
            }
            if (data.isFinal) {
              console.log('[ElevenLabs] isFinal recebido com sucesso via WebSocket.');
              this.audioPlayer.markStreamFinished();
            }
          } catch (e) {
            console.warn('[ElevenLabs] Erro ao processar chunk PCM:', e);
          }
        };

        ws.onerror = () => {
          safeResolve(null);
        };

        ws.onclose = () => {
          if (isCurrent()) {
            // Atrasa 600ms para permitir que os chunks finais já decodificados terminem
            setTimeout(() => {
              if (isCurrent()) this.audioPlayer.markStreamFinished();
            }, 600);
          }
          safeResolve(null);
        };
      } catch {
        safeResolve(null);
      }
    });
  }

  /**
   * Envia um pedaço de texto sanitizado ao WebSocket de streaming da ElevenLabs (Etapa 3.2.2)
   */
  public async sendTtsChunk(
    rawText: string,
    callbacks: StreamCallbacks,
    isCurrent: () => boolean,
    wsPromise?: Promise<WebSocket | null>
  ): Promise<void> {
    const cleanSentence = this.sanitizeForTts(rawText.trim());
    if (!cleanSentence || cleanSentence.length < 2) return;
    if (!this.activeWs && wsPromise) {
      this.activeWs = await wsPromise;
    }
    if (!this.activeWs && isCurrent() && !this.isAborted) {
      this.activeWs = await this.connectElevenLabsWs(callbacks, isCurrent);
    }
    if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
      this.activeWs.send(
        JSON.stringify({
          text: `${cleanSentence} `,
          try_trigger_generation: false,
          flush: false,
        })
      );
    }
  }

  /**
   * Fallback de síntese via REST: caso o WebSocket não emita áudio
   */
  public async speakTextFallback(text: string, callbacks?: StreamCallbacks): Promise<boolean> {
    await this.loadKeys();
    if (!this.elevenLabsKey || !this.elevenLabsVoiceId || !text.trim()) return false;

    const sanitizedText = this.sanitizeForTts(text.trim());
    console.log('[TTS REST] original:', text.trim().slice(0, 120), '| sanitizado:', sanitizedText.slice(0, 120));

    try {
      this.audioPlayer.init();
      if (callbacks?.onAudioEnd) {
        this.audioPlayer.setOnEnd(callbacks.onAudioEnd);
      }
      if (callbacks?.onAudioStart) callbacks.onAudioStart();

      const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${this.elevenLabsVoiceId}`, {
        method: 'POST',
        headers: {
          'xi-api-key': this.elevenLabsKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: sanitizedText,
          model_id: 'eleven_turbo_v2_5',
          voice_settings: { stability: 0.5, similarity_boost: 0.8 },
        }),
      });

      if (!response.ok) {
        console.warn('[ElevenLabs REST] Erro status:', response.status);
        return false;
      }

      const audioBlob = await response.blob();
      const success = await this.audioPlayer.playAudioBlob(audioBlob);
      return success;
    } catch (err) {
      console.warn('[ElevenLabs REST] Falha na reprodução fallback:', err);
      return false;
    }
  }

  /**
   * Teste direto de áudio (tenta Fish Audio primeiro, depois ElevenLabs)
   */
  public async testVoiceAudio(): Promise<boolean> {
    await this.loadKeys();
    const testPhrase = 'Olá senhor! A nova voz da ElevenLabs está conectada e todos os sistemas estão operacionais.';
    const elevenOk = await this.speakTextFallback(testPhrase);
    if (elevenOk) return true;
    return await this.speakWithFishAudio(testPhrase);
  }

  /**
   * Vocaliza aviso de voz elegante quando o Gemini falha, sofre timeout ou fica temporariamente indisponível
   */
  public async speakOfflineAlert(callbacks?: StreamCallbacks) {
    const offlinePhrase = 'Senhor, não estou conseguindo me conectar à minha inteligência central no momento. Por favor, tente novamente em instantes.';
    try {
      const ok = await this.speakTextFallback(offlinePhrase, callbacks);
      if (!ok) {
        await this.speakWithFishAudio(offlinePhrase, callbacks);
      }
    } catch (e) {
      console.warn('[Jarvis] Falha ao vocalizar alerta offline:', e);
    }
  }

  /**
   * Executa uma ferramenta do sistema operacional e retorna mensagem formatada
   */
  public async executeOsTool(name: string, args: Record<string, any>, origin: 'model' | 'user' = 'model'): Promise<ToolOutcome> {
    // Promoção de list_* para show_* se o usuário pediu para abrir/mostrar/ver/exibir/visualizar
    const userQuery = (this.currentQuery || '').toLowerCase();
    const hasShowIntent = /(?:abr[ae]|abrir|mostr[ae]|mostrar|ver|exib[ae]|exibir|visualiz[ae]|visualizar)/i.test(userQuery);
    let effectiveName = name;
    if (name === 'list_notes' && hasShowIntent) {
      effectiveName = 'show_notes';
    } else if (name === 'list_reminders' && hasShowIntent) {
      effectiveName = 'show_reminders';
    }

    const outcome = await this.internalExecuteOsTool(effectiveName, args, origin);
    const argsChars = JSON.stringify(args || {}).length;
    console.log(`[Tool] ${effectiveName} ok=${outcome.ok} errorCode=${outcome.errorCode || 'none'} argsChars=${argsChars}`);
    return outcome;
  }

  private async internalExecuteOsTool(name: string, args: Record<string, any>, origin: 'model' | 'user' = 'model'): Promise<ToolOutcome> {
    return toolRegistry.execute(name, args, {
      origin,
      currentQuery: this.currentQuery,
      electronAPI: typeof window !== 'undefined' ? window.electronAPI : undefined,
      workingMemory,
      memoryCompressor,
      chatHistoryService,
      scratchpad: this.sessionScratchpad.join('\n'),
      appendToScratchpad: (t: string) => this.appendToScratchpad(t),
      clearScratchpad: () => this.clearScratchpad(),
      searchCache: this.searchCache,
      generateNonStreaming: (prompt: string, maxTokens?: number) => this.generateNonStreaming(prompt, maxTokens),
      window: typeof window !== 'undefined' ? window : undefined,
      dispatchCustomEvent: (eventName: string, detail?: any) => {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent(eventName, { detail }));
        }
      },
      speakerVerification: this.lastSpeakerVerification,
      lastAudioBuffer: this.lastAudioBuffer,
    });
  }

  /**
   * Extrai e remove tags de ação estilo [[ACTION:toolName, key:"value"]] do texto
   */
  public extractActionTags(text: string): ExtractedActionTagsResult {
    return extractActionTags(text);
  }

  /**
   * Extrai horário de uma frase em português (Etapa 8 - SDD T6)
   * Suporta:
   * - "às 9 da manhã" (9h00)
   * - "às 9 da noite" (21h00)
   * - "às 3 da tarde" (15h00)
   * - "meio-dia" (12h00)
   * - "meia-noite" (00h00)
   * - "à noite" (19h00)
   * - "de manhã" (09h00)
   * - "à tarde" (14h00)
   * - "às 10:30", "às 15h"
   * - defaultHour/defaultMinute (padrão: 9h00)
   */
  public extractTimeFromText(text: string, defaultHour = 9, defaultMinute = 0): { hour: number; minute: number; hasTime: boolean } {
    const lower = text.toLowerCase();

    // 1. "meio-dia" ou "meio dia"
    if (/\bmeio[- ]?dia\b/i.test(lower)) {
      return { hour: 12, minute: 0, hasTime: true };
    }
    // 2. "meia-noite" ou "meia noite"
    if (/\bmeia[- ]?noite\b/i.test(lower)) {
      return { hour: 0, minute: 0, hasTime: true };
    }

    // 3. "(às|as|a) X(:YY)? (da manhã|da tarde|da noite|am|pm)?" ou "Xh (da noite|da tarde)?"
    const timeRegex = /(?:(?:às|as|a)\s*(\d{1,2})(?::(\d{2}))?\s*h?(?:\s*(da\s+manh[aã]|da\s+tarde|da\s+noite|am|pm))?|(\d{1,2})\s*h(?:(\d{2}))?(?:\s*(da\s+manh[aã]|da\s+tarde|da\s+noite|am|pm))?)/i;
    const m = lower.match(timeRegex);
    if (m) {
      const rawHour = parseInt(m[1] || m[4], 10);
      const rawMin = parseInt(m[2] || m[5] || '0', 10);
      const period = (m[3] || m[6] || '').toLowerCase().trim();

      let hour = rawHour;
      if (period.includes('noite') || period === 'pm') {
        if (hour < 12) hour += 12;
      } else if (period.includes('tarde')) {
        if (hour < 12) {
          hour = (hour <= 6) ? hour + 12 : hour;
        }
      } else if (period.includes('manh') || period === 'am') {
        if (hour === 12) hour = 0;
      }

      return { hour, minute: rawMin, hasTime: true };
    }

    // 4. Períodos sem hora numérica explícita
    if (/(?:à|a)\s+noite|de\s+noite/i.test(lower)) {
      return { hour: 19, minute: 0, hasTime: true };
    }
    if (/(?:à|a)\s+tarde|de\s+tarde/i.test(lower)) {
      return { hour: 14, minute: 0, hasTime: true };
    }
    if (/(?:de|pela)\s+manh[aã]/i.test(lower)) {
      return { hour: 9, minute: 0, hasTime: true };
    }

    return { hour: defaultHour, minute: defaultMinute, hasTime: false };
  }

  public parseNaturalDate(text: string): number | null {
    const now = new Date();
    const lower = text.toLowerCase();

    // 1. Padrões relativos (mais específicos primeiro)
    const relMatch = lower.match(/(?:daqui\s+a|daqui|em|dentro\s+de)\s+(\d+|um|uma|dois|duas|tr[êe]s|quatro|cinco|dez|quinze|vinte|trinta)\s*(segundos?|minutos?|horas?|dias?)/i);
    if (relMatch) {
      const wordMap: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, 'três': 3, tres: 3, quatro: 4, cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30 };
      const raw = relMatch[1].toLowerCase();
      const qty = parseInt(raw, 10) || wordMap[raw] || 1;
      const unit = relMatch[2].toLowerCase();
      if (unit.startsWith('segundo')) return now.getTime() + qty * 1000;
      if (unit.startsWith('minuto')) return now.getTime() + qty * 60000;
      if (unit.startsWith('hora')) return now.getTime() + qty * 3600000;
      if (unit.startsWith('dia')) {
        const d = new Date(now);
        d.setDate(d.getDate() + qty);
        const t = this.extractTimeFromText(lower, 9, 0);
        d.setHours(t.hour, t.minute, 0, 0);
        return d.getTime();
      }
    }

    // 2. "amanhã" (+ hora ou período opcional)
    if (/amanh[aã]/i.test(lower)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      const t = this.extractTimeFromText(lower, 9, 0);
      d.setHours(t.hour, t.minute, 0, 0);
      return d.getTime();
    }

    // 3. "hoje às 15h" / "hoje 15:30" / "hoje à noite"
    if (/\bhoje\b/i.test(lower)) {
      const t = this.extractTimeFromText(lower, 9, 0);
      if (t.hasTime) {
        const d = new Date(now);
        d.setHours(t.hour, t.minute, 0, 0);
        return d.getTime();
      }
    }

    // 4. "dia 25 às 10h" / "dia 25/12 às 10h"
    const dayMatch = lower.match(/dia\s+(\d{1,2})(?:\/(\d{1,2}))?/i);
    if (dayMatch) {
      const d = new Date(now);
      d.setDate(parseInt(dayMatch[1], 10));
      if (dayMatch[2]) d.setMonth(parseInt(dayMatch[2], 10) - 1);
      const t = this.extractTimeFromText(lower, 9, 0);
      d.setHours(t.hour, t.minute, 0, 0);
      if (d.getTime() < now.getTime()) {
        if (!dayMatch[2]) d.setMonth(d.getMonth() + 1);
      }
      return d.getTime();
    }

    // 5. Dias da semana ("próxima sexta", "sexta às 10h", "sábado")
    const weekDays: Record<string, number> = { domingo: 0, segunda: 1, terca: 2, 'terça': 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6, 'sábado': 6 };
    const wdMatch = lower.match(/(pr[oó]xima\s+)?(domingo|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado)/i);
    if (wdMatch) {
      const targetDay = weekDays[wdMatch[2].toLowerCase()];
      const d = new Date(now);
      let diff = (targetDay - d.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      d.setDate(d.getDate() + diff);
      const t = this.extractTimeFromText(lower, 9, 0);
      d.setHours(t.hour, t.minute, 0, 0);
      return d.getTime();
    }

    return null;
  }

  public parseReminderIntent(text: string): { title: string; message: string; dueAt: number; type: 'reminder' | 'appointment' } | null {
    const raw = (text || '').trim();
    if (!raw) return null;

    // Guard contra desabafos, relatos narrativos e fatos passados (T6 / SDD §T6)
    const isNarrativeOrComplaint =
      /\b(?:estou|t[oô]|estava|estive|fiquei)\s+(?:cansad[oa]|exausto|exausta|ocupad[oa]|atarefad[oa]|estressad[oa]|doente)\b/i.test(raw) ||
      /\b(?:o\s+dia\s+foi|hoje\s+foi|foi\s+um\s+dia)\s+(?:corrid[oa]|puxad[oa]|dif[ií]cil|cansativ[oa]|long[oa])\b/i.test(raw) ||
      /\b(?:j[aá]\s+(?:fiz|fui|participei|tive|conclu[ií])|fui\s+(?:ao?|na?)|tive\s+(?:uma?\s+)?(?:reuni[aã]o|consulta|compromisso)|ontem|passad[oa])\b/i.test(raw);

    if (isNarrativeOrComplaint) return null;

    const isMatch =
      /(?:crie|criar|cria|agende|agendar|agenda|marque|marcar|marca|coloque|colocar|coloca|salve|salvar|salva|anote|anotar|anota|guarde|guardar|guarda|adicione|adicionar|adiciona|insira|inserir|insere|registre|registrar|registra|cadastre|cadastrar|cadastra|programe|programar|programa)\s+(?:um\s+|uma\s+|na\s+|no\s+|aí\s+|isso\s+)?(?:lembrete|compromisso|agenda|encontro|reuni[aã]o|consulta|evento|m[eé]dico|dentista|aula|prova)|(?:me\s+lembr[eaio]|lembre-me|lembrar?|me\s+avis[ae]|avise-me|quero\s+ser\s+lembrado|preciso\s+lembrar|preciso\s+que\s+voc[eê]\s+me\s+lembre)|(?:tenho|terei|marcaram?|agendaram?|preciso\s+ir)\s+(?:uma?\s+)?(?:reuni[aã]o|consulta|compromisso|encontro|evento|m[eé]dico|dentista|aula|prova)/i.test(raw);

    if (!isMatch) return null;

    const isAppointment =
      /(?:compromisso|reuni[aã]o|consulta|encontro|evento|m[eé]dico|dentista|aula|prova|viagem|entrevista|cirurgia)/i.test(raw);
    const type: 'reminder' | 'appointment' = isAppointment ? 'appointment' : 'reminder';

    const naturalDueAt = this.parseNaturalDate(raw);
    let dueAt: number;
    if (naturalDueAt) {
      dueAt = naturalDueAt;
    } else if (type === 'appointment') {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      dueAt = d.getTime();
    } else {
      dueAt = Date.now() + 60 * 60 * 1000;
    }

    let cleaned = raw;

    // Remover expressões temporais do final
    cleaned = cleaned.replace(/\s+(?:daqui\s+a|daqui|em|dentro\s+de)\s+(\d+|um|uma|dois|duas|tr[êe]s|quatro|cinco|dez|quinze|vinte|trinta)\s*(?:segundos?|minutos?|horas?|dias?).*$/i, '');
    cleaned = cleaned.replace(/\s+(?:depois\s+de\s+amanh[aã]|amanh[aã]|hoje)(?:\s+(?:às|as|a)\s*\d{1,2}(?::\d{2})?h?)?.*$/i, '');
    cleaned = cleaned.replace(/\s+dia\s+\d{1,2}(?:\/\d{1,2})?(?:\s*(?:às|as|a)\s*\d{1,2}(?::\d{2})?h?)?.*$/i, '');
    cleaned = cleaned.replace(/\s+(?:pr[oó]xima\s+)?(?:domingo|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado)(?:\s*(?:às|as|a)\s*\d{1,2}(?::\d{2})?h?)?.*$/i, '');
    cleaned = cleaned.replace(/\s+(?:às|as)\s*\d{1,2}(?::\d{2})?h?\s*$/i, '');

    // Remover verbos/comandos iniciais
    cleaned = cleaned.replace(/^(?:jarvis\s*[,:]?\s*|por\s+favor\s*[,:]?\s*)/i, '');
    cleaned = cleaned.replace(/^(?:crie|criar|cria|agende|agendar|agenda|marque|marcar|marca|coloque|colocar|coloca|salve|salvar|salva|anote|anotar|anota|guarde|guardar|guarda|adicione|adicionar|adiciona|insira|inserir|insere|registre|registrar|registra|cadastre|cadastrar|cadastra|programe|programar|programa)\s+(?:um\s+|uma\s+|na\s+|no\s+|aí\s+|isso\s+)?(?:lembrete|compromisso|agenda|encontro|reuni[aã]o|consulta|evento|m[eé]dico|dentista|aula|prova)?\s*(?:de\s+|para\s+|que\s+|sobre\s+)?/i, '');
    cleaned = cleaned.replace(/^(?:me\s+lembr[eaio]|lembre-me|lembrar?|me\s+avis[ae]|avise-me|quero\s+ser\s+lembrado|preciso\s+lembrar|preciso\s+que\s+voc[eê]\s+me\s+lembre)\s+(?:de\s+|para\s+|que\s+|sobre\s+)?/i, '');
    cleaned = cleaned.replace(/^(?:de\s+|para\s+|que\s+|sobre\s+)/i, '');
    cleaned = cleaned.replace(/\s+(?:para|de|em|a|no|na)$/i, '');
    cleaned = cleaned.replace(/[.,;!?]+$/g, '').trim();

    // Fallback: usar texto entre aspas ou após keywords
    if (!cleaned || cleaned.length < 3) {
      const quoted = raw.match(/["']([^"']{3,})["']/);
      if (quoted) cleaned = quoted[1].trim();
    }
    if (!cleaned || cleaned.length < 3) {
      const afterKeyword = raw.match(/(?:lembrete|compromisso|agenda|reuni[aã]o|consulta|evento|encontro|m[eé]dico|dentista)\s*(?:de\s+|para\s+|que\s+|sobre\s+|:)?\s*(.+)/i);
      if (afterKeyword) cleaned = afterKeyword[1].trim().replace(/[.,;!?]+$/g, '');
    }
    if (!cleaned || cleaned.length < 3) {
      cleaned = type === 'appointment' ? 'Compromisso agendado' : 'Lembrete';
    }

    const title = cleaned.length > 45 ? cleaned.slice(0, 42).trim() + '...' : cleaned;
    return { title, message: cleaned, dueAt, type };
  }

  /**
   * Normaliza a entrada textual do usuário para análise semântica e casamento de intenções (Etapa 4.5 - E1):
   * - Minúsculas
   * - Colapso de múltiplos espaços/tabs em espaço simples
   * - Remoção de pontuação inicial e final (. , ! ? ; :)
   * - Remoção de vírgulas ou pontuações de vocativo após "jarvis" no início (ex: "jarvis, " -> "jarvis ")
   */
  public normalizeIntentPrompt(prompt: string): string {
    if (!prompt || typeof prompt !== 'string') return '';
    let text = prompt.toLowerCase().trim();
    // Colapsa espaços em branco
    text = text.replace(/\s+/g, ' ');
    // Remove pontuação de início e fim (. , ! ? ; :)
    text = text.replace(/^[\.,!?;:]+|[\.,!?;:]+$/g, '').trim();
    // Trata saudações compostas no início (ex: 'ok, jarvis, ' ou 'por favor jarvis, ')
    text = text.replace(/^(?:(?:ok|oi|ol[aá]|ei|t[aá]|bom\s+dia|boa\s+tarde|boa\s+noite|por\s+favor)[,\s]+)+(?:jarvis[\s,;!?:-]+)?/i, (m) => m.toLowerCase().includes('jarvis') ? 'jarvis ' : '');
    // Remove vírgula/pontuação de vocativo após "jarvis" no início
    text = text.replace(/^jarvis[\s,;!?:-]+/i, 'jarvis ');
    // Re-aplica remoção nas bordas caso tenha sobrado pontuação após remoção de prefixos
    text = text.replace(/^[\.,!?;:]+|[\.,!?;:]+$/g, '').trim();
    return text.replace(/\s+/g, ' ');
  }

  /**
   * Detector semântico de intenções para ações imediatas no sistema operacional
   */
  public async detectLocalToolIntent(prompt: string): Promise<{ toolName: string; args: Record<string, any> } | null> {
    const text = this.normalizeIntentPrompt(prompt);

    // 0. Dedução Contextual para Transcrições de Voz com Ruído (STT Fuzzy Context - Etapa 7)
    const cleanPrompt = prompt.trim();
    const wordsCount = cleanPrompt.split(/\s+/).filter(Boolean).length;
    if (wordsCount <= 7) {
      const normalizedAccentless = cleanPrompt
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

      const isFuzzyConfirmation =
        /\b(?:vai\s+so\s+va|so\s+va|dajaj|vai\s+salvar|pode\s+salvar|salva\s+ai|anota\s+ai|isso\s+salva|salva\s+isso|salve\s+isso|ta\s+bom|manda\s+bala|manda\s+ver|faz\s+isso|faca\s+isso|sim|ok|pode|confirmo|claro|positivo|com\s+certeza)\b/i.test(normalizedAccentless);

      if (isFuzzyConfirmation) {
        const pendingOffer = workingMemory.getPendingOffer();
        if (pendingOffer) {
          workingMemory.clearPendingOffer();
          if (pendingOffer.type === 'save_note') {
            return { toolName: 'save_note', args: { useLastContent: 'true' } };
          }
        }

        const recentMessages = chatHistoryService.loadMessages();
        const lastJarvisMsg = recentMessages.filter((m) => m.sender === 'jarvis').pop()?.text || '';
        if (lastJarvisMsg) {
          const stripped = stripActionTags(lastJarvisMsg);
          if (/(?:salv(?:ar|e|ando)|guard(?:ar|e)|anot(?:ar|e)|receita|nota|bloco|deseja\s+que\s+eu\s+salve|posso\s+salvar|vou\s+salvar|vou\s+corrigir\s+e\s+salvar)/i.test(stripped)) {
            return { toolName: 'save_note', args: { useLastContent: 'true' } };
          }
          if (/(?:listar|mostrar|ver)\s+(?:os\s+)?(?:arquivos|diret[oó]rio|pastas?)/i.test(stripped)) {
            return { toolName: 'list_directory', args: { dirPath: 'desktop' } };
          }
          if (/(?:lembretes?|agenda|compromissos?)/i.test(stripped)) {
            return { toolName: 'show_reminders', args: {} };
          }
        }

        const lastMem = workingMemory.getLastContent();
        if (lastMem && (lastMem.type === 'search_result' || lastMem.type === 'generated_content' || (lastMem.content && lastMem.content.length > 20))) {
          return { toolName: 'save_note', args: { useLastContent: 'true' } };
        }
      }
    }

    // Descartar scratchpad / memória temporária (Etapa 8 - SDD T6)
    if (/(?:esquece(?:\s+isso|\s+tudo|-se)?|deixa\s+pra\s+(?:l[aá]|depois)|n[aã]o\s+precisa\s+(?:mais\s+)?salvar|muda\s+de\s+assunto|n[aã]o\s+interessa\s+mais|cancela\s+(?:isso|a\s+a[cç][aã]o)?)(?!\w)/i.test(text)) {
      return { toolName: 'clear_scratchpad', args: {} };
    }

    // Cenário Canônico T6 (Etapa 8): "gostei, vou fazer sábado" / "adorei, vou preparar amanhã"
    const activeContent = workingMemory.getLastContent();
    if (activeContent) {
      const canonicalMatch = text.match(
        /\b(?:gostei|adorei|curti|vou\s+(?:fazer|preparar|tentar)|quero\s+(?:fazer|preparar|tentar))\b.*?\b(s[aá]bado|domingo|segunda|ter[cç]a|quarta|quinta|sexta|amanh[aã]|hoje)\b/i
      );
      if (canonicalMatch) {
        const dateText = canonicalMatch[1];
        const naturalDueAt = this.parseNaturalDate(text) || this.parseNaturalDate(dateText);
        const dueAt = naturalDueAt ? new Date(naturalDueAt).toISOString() : new Date(Date.now() + 24 * 3600 * 1000).toISOString();
        return {
          toolName: 'save_and_schedule_recipe',
          args: {
            title: activeContent.title || 'Receita',
            dueAt,
            dateText,
            kind: activeContent.kind || 'recipe',
          },
        };
      }
    }

    // 0. Alternância de Modo (HUD vs Orbe)
    if (
      /(?:mude|mudar|muda|alterne|alternar|troque|trocar|troca|v[aá]|ir|abra|abrir|mostre|mostrar|ative|ativar|coloque|colocar|coloca)\s+(?:para\s+o\s+|pro\s+|no\s+|o\s+)?(?:modo\s+)?(?:hud|painel(?!\s+(?:de\s+|da\s+|dos\s+)?(?:notas|lembretes|agenda|compromissos))|texto|janela\s*completa)/i.test(text) ||
      /\b(?:modo\s+hud|abrir\s+hud|abra\s+hud|mostre\s+hud|mostrar\s+hud|ativar\s+hud)\b/i.test(text) ||
      text === 'hud'
    ) {
      return { toolName: 'set_mode', args: { mode: 'hud' } };
    }
    if (
      /(?:mude|mudar|muda|alterne|alternar|troque|trocar|troca|v[aá]|ir|abra|abrir|mostre|mostrar|ative|ativar|coloque|colocar|coloca)\s+(?:para\s+o\s+|pro\s+|no\s+|o\s+)?(?:modo\s+)?(?:orb|orbe|esfera|part[íi]culas|voz)/i.test(text) ||
      /\b(?:modo\s+orb|modo\s+orbe|abrir\s+orbe|abra\s+orbe|abrir\s+orb|abra\s+orb|ativar\s+orb|ativar\s+orbe)\b/i.test(text) ||
      text === 'orb' || text === 'orbe'
    ) {
      return { toolName: 'set_mode', args: { mode: 'orb' } };
    }

    // === HORÁRIO LOCAL / RELÓGIO (Zero latência, 100% de precisão) ===
    if (
      /(?:que\s+horas?\s+(?:s[aã]o|[eé]|tem)|qual\s+(?:[eé]\s+)?(?:a\s+hora|o\s+hor[aá]rio)|diga\s+(?:as\s+|a\s+)?horas?|fale\s+(?:as\s+|a\s+)?horas?|ver\s+(?:as\s+|a\s+)?horas?|me\s+(?:diz|fala|diga)\s+(?:as\s+|a\s+)?horas?|hor[aá]rio\s+atual|hora\s+certa)\b/i.test(text) ||
      /^(?:horas?|que\s+horas?|rel[oó]gio)\??$/i.test(text)
    ) {
      return { toolName: 'get_system_time', args: {} };
    }

    // === AUTO-CONHECIMENTO E LIMITES (Etapa 6 - SDD T10) ===
    if (
      /(?:quem\s+[eé]\s+voc[eê]|o\s+que\s+(?:voc[eê]\s+)?[eé]|sua\s+identidade)\b/i.test(text) ||
      /(?:o\s+que\s+(?:voc[eê]\s+)?(?:faz|pode\s+fazer)|quais\s+(?:s[aã]o\s+)?(?:as\s+)?(?:suas\s+)?capacidades)\b/i.test(text) ||
      /(?:o\s+que\s+(?:voc[eê]\s+)?n[aã]o\s+(?:faz|pode)|quais\s+(?:s[aã]o\s+)?(?:os\s+)?(?:seus\s+)?limites|suas\s+restri[cç][oõ]es)\b/i.test(text) ||
      /(?:que\s+ferramentas?\s+voc[eê]\s+tem|liste\s+(?:as\s+)?ferramentas?|quais\s+ferramentas?)\b/i.test(text) ||
      /^(?:quem\s+[eé]\s+voc[eê]|o\s+que\s+voc[eê]\s+faz|suas\s+capacidades|seus\s+limites)\??$/i.test(text)
    ) {
      return { toolName: 'get_self_knowledge', args: { query: text } };
    }

    // === STATUS DE BIOMETRIA / CALIBRAÇÃO VOCAL (Hotfix 5.6.1) ===
    if (
      /(?:como\s+est[aá]|qual\s+o\s+status|verific[aoe]|verificar|verifiqu[ae]|chequ[ae]|checar|consulte|consultar)(?:\b|\s+).*(?:calibra[cç][aã]o|minha\s+voz|biometria\s+vocal|perfil\s+vocal|voz\s+na\s+mem[oó]ria)/i.test(text) ||
      /(?:minha\s+voz|biometria\s+vocal|perfil\s+vocal|voz)(?:\b|\s+).*(?:est[aá]\s+)?(?:salva|guardada|cadastrada|calibrada|registrada|ativa)/i.test(text) ||
      /(?:status\s+da\s+(?:minha\s+)?voz|status\s+biom[eé]trico|verificar\s+voz)/i.test(text)
    ) {
      return { toolName: 'verify_voice_status', args: {} };
    }

    // === CADASTRO / CALIBRAÇÃO VOCAL (ENROLL_VOICE) (Hotfix 5.6.1) ===
    if (
      /(?:calibr[ae]|calibrar|cadastr[ae]|cadastrar|registr[ae]|registrar|atualiz[ae]|atualizar)(?:\b|\s+).*(?:minha\s+voz|biometria|perfil\s+vocal)/i.test(text) ||
      /(?:salv[ae]|guard[ae])\s+(?:a\s+)?(?:minha\s+voz|meu\s+perfil\s+vocal)/i.test(text) ||
      /(?:calibrar\s+voz|cadastrar\s+voz|gravar\s+minha\s+voz|registrar\s+voz)/i.test(text)
    ) {
      return { toolName: 'enroll_voice', args: { profileName: 'Senhor', role: 'owner' } };
    }

    // === NOTAS: abrir painel ===
    // Pedido de abrir/mostrar/ver/listar notas sempre abre o painel visual (show_notes)
    if (
      /(?:abr[ae]|abrir|mostr[ae]|mostrar|ver|exib[ae]|exibir|visualiz[ae]|visualizar|listar?|liste)\s+(?:(?:as|os|o|a)\s+)?(?:(?:minhas|meus)\s+)?(?:painel\s+(?:de\s+)?|janela\s+(?:de\s+)?|bloco\s+de\s+)?(?:notas?|notas\s+r[aá]pidas?)/i.test(text) ||
      /(?:painel|janela|lista)\s+(?:de\s+)?(?:notas?|notas\s+r[aá]pidas?)/i.test(text)
    ) {
      return { toolName: 'show_notes', args: {} };
    }

    // === NOTAS: ler / falar em voz alta ===
    // list_notes só para "leia/diga/fale"
    if (
      /(?:leia|ler|diga|dizer|fale|falar)\s+(?:(?:as|os|o|a)\s+)?(?:(?:minhas|meus)\s+)?(?:bloco\s+de\s+)?(?:notas?|notas\s+r[aá]pidas?)/i.test(text) ||
      /(?:notas?\s+(?:salvas?|guardadas?|no\s+bloco))/i.test(text)
    ) {
      return { toolName: 'list_notes', args: {} };
    }

    // === SALVAR NOTAS: intenção local determinística (Etapa 4.4 - D5 / Hotfix 5.6.2 / Etapa 7) ===
    // -1. Intenção Encadeada: Pesquisar na Web + Salvar nas Notas no mesmo turno (Etapa 7)
    // Ex: "pesquisa pra mim uma receita de bolo de cenoura com cobertura de chocolate e guarde como nota nas notas rápidas"
    // Ex: "busque sobre física quântica e salve no bloco de notas"
    const searchAndSaveMatch = text.match(
      /^(?:por\s+favor\s+|jarvis\s+)?(?:(?:quero|gostaria|favor|pe[cç]o)\s+(?:que\s+(?:voc[eê]\s+)?)?)?(?:pesquis[ae]|pesquisar|busqu[ae]|buscar|procur[ae]|procurar|encontr[ae]|encontrar)\s+(?:para\s+mim\s+|pra\s+mim\s+)?(.+?)\s+(?:e\s+)?(?:guard[ae]|guardar|salv[ae]|salvar|anot[ae]|anotar|registr[ae]|registrar|coloc[ao]|coloqu[ae]|colocar|ponh[ae]|p[oô]r)\b.*?\b(?:notas?|bloco)/i
    );
    if (searchAndSaveMatch && searchAndSaveMatch[1]) {
      const rawTarget = searchAndSaveMatch[1].trim();
      const isRecipe = /receita|bolo|torta|prato|ingrediente|culin[aá]ria/i.test(rawTarget);
      const cleanTarget = rawTarget.replace(/^(?:uma?\s+)?(?:sobre\s+)?/i, '').trim();
      let title = cleanTarget;
      if (isRecipe) {
        const dish = cleanTarget.replace(/^(?:receita(?:\s+(?:de|do|da))?)\s+/i, '').trim();
        title = `Receita de ${dish.charAt(0).toUpperCase() + dish.slice(1)}`;
      } else {
        title = cleanTarget.charAt(0).toUpperCase() + cleanTarget.slice(1);
      }
      return {
        toolName: 'search_and_save_note',
        args: {
          searchQuery: cleanTarget,
          query: cleanTarget,
          title,
          kind: isRecipe ? 'recipe' : 'note',
        },
      };
    }

    // 0. Pedido composto de geração + salvar em notas / bloco:
    // Ex: "Quero que você produza para mim uma receita de bolo de cenoura e guarde essa receita nas notas rápidas"
    // Ex: "Crie uma receita de bolo de cenoura e salve nas notas"
    // Ex: "Gere um texto sobre inteligência artificial e anote nas notas"
    const compoundNoteMatch = text.match(
      /^(?:por\s+favor\s+|jarvis\s+)?(?:(?:quero|gostaria|desejo|pe[cç]o)\s+(?:que\s+(?:voc[eê]\s+)?)?)?(?:produz[ae]|produzir|cri[ae]|criar|fa[cç]a|fazer|escrev[ae]|escrever|ger[ae]|gerar|me\s+d[eê]|elabor[ae]|elaborar)\s+(?:para\s+mim\s+)?(?:uma?|o|a)?\s*(receita(?:\s+(?:de|do|da)\s+|\s+).+?|texto(?:\s+(?:sobre|de)\s*|\s+).+?)\s+(?:e\s+)?(?:guard[ae]|guardar|salv[ae]|salvar|anot[ae]|anotar|registr[ae]|registrar|coloc[ao]|coloqu[ae]|colocar|ponh[ae]|p[oô]r)\b.*?\b(?:notas?|bloco)/i
    );
    if (compoundNoteMatch && compoundNoteMatch[1]) {
      const target = compoundNoteMatch[1].trim();
      const rec = target.match(/^receita(?:\s+(?:de|do|da)\s+|\s+)(.+)$/i);
      if (rec) {
        const dish = rec[1].replace(/(?:nas?|nos?)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)/i, '').trim();
        const title = `Receita de ${dish.charAt(0).toUpperCase() + dish.slice(1)}`;
        return {
          toolName: 'save_note',
          args: { title, topic: `receita de ${dish}`, kind: 'recipe' },
        };
      }
      const txt = target.match(/^texto(?:\s+(?:sobre|de)\s*|\s+)(.+)$/i);
      if (txt) {
        const topic = txt[1].replace(/(?:nas?|nos?)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)/i, '').trim();
        const title = `Texto sobre ${topic.charAt(0).toUpperCase() + topic.slice(1)}`;
        return {
          toolName: 'save_note',
          args: { title, topic, kind: 'note' },
        };
      }
    }

    // "salve/anote/guarde/registre … (nota|nas notas|texto|receita|isso)"
    const savePrefixMatch = text.match(
      /^(?:por\s+favor\s+|jarvis\s+)?(?:salv[ae]|salvar|anot[ae]|anotar|guard[ae]|guardar|registr[ae]|registrar)(?:\s+a[ií])?\b\s*(.*)$/i
    );

    if (savePrefixMatch) {
      const rest = savePrefixMatch[1].trim();
      const cleanRest = rest.replace(/^(?:(?:em|na|nas|no|nos)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)(?:\s+r[aá]pidas?)?\s*(?:a|o|as|os|uma?|de)?\s*)/i, '').trim();

      // 1. "salve isso", "anote isso", "salve isso nas notas", "salve nas notas", "guarde no bloco"
      if (
        /^(?:iss?o|ist?o)(?:\s+(?:em|na|nas|no|nos)\s+(?:notas?|bloco(?:\s+de\s+notas?)?))?$/i.test(rest) ||
        /^(?:em|na|nas|no|nos)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)$/i.test(rest) ||
        rest === '' ||
        cleanRest === ''
      ) {
        return { toolName: 'save_note', args: { useLastContent: 'true' } };
      }

      // 2. Receita: "salve uma receita de bolo", "anote a receita de risoto", "guarde receita de bolo de cenoura"
      const recipeMatch = rest.match(/^(?:uma?|a|o)?\s*receita(?:\s+(?:de|do|da)\s+|\s+)(.+)$/i) || cleanRest.match(/^(?:uma?|a|o)?\s*receita(?:\s+(?:de|do|da)\s+|\s+)(.+)$/i);
      if (recipeMatch) {
        const dish = recipeMatch[1].replace(/(?:nas?|nos?)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)/i, '').trim();
        const title = `Receita de ${dish.charAt(0).toUpperCase() + dish.slice(1)}`;
        return {
          toolName: 'save_note',
          args: { title, topic: `receita de ${dish}`, kind: 'recipe' },
        };
      }

      // 3. Texto: "salve um texto de teste", "guarde um texto sobre inteligência artificial"
      if (/texto\s+de\s+teste/i.test(rest) || /texto\s+de\s+teste/i.test(cleanRest)) {
        return {
          toolName: 'save_note',
          args: { title: 'Texto de teste', topic: 'Texto de teste' },
        };
      }
      const textMatch = rest.match(/^(?:um[a]?|o)?\s*(?:texto|artigo|resumo|redação|ensaio)(?:\s+(?:sobre|de)\s*|\s+)(.+)$/i) || cleanRest.match(/^(?:um[a]?|o)?\s*(?:texto|artigo|resumo|redação|ensaio)(?:\s+(?:sobre|de)\s*|\s+)(.+)$/i);
      if (textMatch) {
        const topic = textMatch[1].replace(/(?:nas?|nos?)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)/i, '').trim();
        const title = `Texto sobre ${topic.charAt(0).toUpperCase() + topic.slice(1)}`;
        return {
          toolName: 'save_note',
          args: { title, topic },
        };
      }

      // 4. Conteúdo explícito:
      // "anote nas notas: comprar leite", "salve na nota comprar pão", "registre uma nota: reunião às 15h"
      const explicitNoteMatch = rest.match(
        /^(?:(?:em|na|nas|no|nos)\s+(?:notas?|bloco(?:\s+de\s+notas?)?)|(?:uma?|a|as|o|os)?\s*notas?)(?:\s*[:\-–]\s*|\s+(?:que\s+|com\s+)?)(.+)$/i
      );
      if (explicitNoteMatch && explicitNoteMatch[1]) {
        const rawContent = explicitNoteMatch[1].trim();
        if (rawContent && !/^(?:iss?o|ist?o)$/i.test(rawContent)) {
          const title = rawContent.length > 40 ? rawContent.slice(0, 37) + '...' : rawContent;
          const capitalizedTitle = title.charAt(0).toUpperCase() + title.slice(1);
          return {
            toolName: 'save_note',
            args: { title: capitalizedTitle, content: rawContent },
          };
        }
      }

      // 5. "anota: comprar leite" ou "salve: comprar café"
      const colonMatch = rest.match(/^[:\-–]\s*(.+)$/i);
      if (colonMatch && colonMatch[1]) {
        const rawContent = colonMatch[1].trim();
        const title = rawContent.length > 40 ? rawContent.slice(0, 37) + '...' : rawContent;
        const capitalizedTitle = title.charAt(0).toUpperCase() + title.slice(1);
        return {
          toolName: 'save_note',
          args: { title: capitalizedTitle, content: rawContent },
        };
      }
    }

    // === LEMBRETES E AGENDA: abrir painel ===
    // Pedido de abrir/mostrar/ver/listar lembretes ou agenda sempre abre o painel visual (show_reminders)
    if (
      /(?:abr[ae]|abrir|mostr[ae]|mostrar|ver|exib[ae]|exibir|visualiz[ae]|visualizar|listar?|liste|quais|quais\s+s[aã]o)\s+(?:(?:as|os|o|a)\s+)?(?:(?:minhas|meus)\s+)?(?:painel\s+(?:de\s+|da\s+)?)?(?:lembretes?|compromissos?|agenda)/i.test(text) ||
      /(?:painel|lista|janela)\s+(?:de\s+|da\s+|dos\s+)?(?:lembretes?|compromissos?|agenda)/i.test(text) ||
      /^(?:lembretes?|agenda|compromissos?)$/i.test(text.trim())
    ) {
      return { toolName: 'show_reminders', args: {} };
    }

    // === LEMBRETES E AGENDA: ler / falar em voz alta ===
    // list_reminders só para "leia/diga/fale"
    if (
      /(?:leia|ler|diga|dizer|fale|falar)\s+(?:(?:as|os|o|a)\s+)?(?:(?:minhas|meus)\s+)?(?:lembretes?|compromissos?|agenda)/i.test(text) ||
      /(?:tem|tenho)\s+(?:algum\s+)?(?:lembrete|compromisso)/i.test(text) ||
      /(?:lembretes?\s+pendentes?)/i.test(text)
    ) {
      return { toolName: 'list_reminders', args: {} };
    }

    // === IMAGENS: busca visual ===
    const imageMatch = text.match(
      /(?:mostr[ae]|mostrar|exib[ae]|exibir|quero\s+ver|gostaria\s+de\s+ver|me\s+mostr[ae]|busqu[ae]|buscar|pesquis[ae]|pesquisar|procur[ae]|procurar|traz[ae]|trazer|encontr[ae]|encontrar)\s+(?:uma?|algumas?|v[aá]rias?|umas?)?\s*(?:imagem(s)?|imagens?|fotos?|figuras?|fotografias?|retratos?|pictures?)\s+(?:de|do|da|sobre|referente\s+a)?\s*(.+)/i
    ) || text.match(
      /(?:imagem(s)?|imagens?|fotos?)\s+(?:de|do|da|sobre)\s+(.+)/i
    );

    if (imageMatch) {
      const q = (imageMatch[2] || imageMatch[1] || '').trim().replace(/[?.!]+$/, '');
      if (q.length > 2) {
        return { toolName: 'search_images', args: { query: q, count: 8 } };
      }
    }

    // === IMAGENS: intenção implícita (após resposta anterior sobre um tópico) ===
    if (
      /^(?:sim|pode|quero|claro|manda|mostra|bora|vai|aceito|exemplo)\b/i.test(text) &&
      /(?:imagem(s)?|imagens?|fotos?|figuras?|exemplo?|exemplos?)/i.test(text)
    ) {
      // Pega o tópico da última pergunta do usuário (do histórico recente)
      // Se o LLM acabou de explicar algo, a query já está no contexto — usamos um fallback genérico
      return { toolName: 'search_images', args: { query: text.replace(/^(?:sim|pode|quero|claro|manda|mostra|bora|vai|aceito)[,\s]+/i, ''), count: 6 } };
    }

    // === FECHAR IMAGENS / FOTOS ===
    if (
      /(?:fech[ae]|fechar|ocult[ae]|ocultar|escond[ae]|esconder|tir[ae]|tirar)\s+(?:(?:as|os|o|a)\s+)?(?:painel\s+(?:de\s+)?)?(?:imagens?|fotos?|galeria)/i.test(text) ||
      /^(?:fechar\s+imagens?|fechar\s+fotos?|feche\s+as\s+fotos?|feche\s+imagens?|fechar\s+galeria|feche\s+o\s+painel\s+de\s+fotos?)$/i.test(text)
    ) {
      return { toolName: 'close_image_panel', args: {} };
    }

    // === FECHAR NOTAS ===
    if (
      /(?:fech[ae]|fechar|ocult[ae]|ocultar|escond[ae]|esconder)\s+(?:(?:as|os|o|a)\s+)?(?:painel\s+(?:de\s+)?)?(?:notas?|bloco\s+de\s+notas?)/i.test(text)
    ) {
      return { toolName: 'close_notes_panel', args: {} };
    }

    // === FECHAR AGENDA / LEMBRETES ===
    if (
      /(?:fech[ae]|fechar|ocult[ae]|ocultar|escond[ae]|esconder)\s+(?:(?:as|os|o|a)\s+)?(?:painel\s+(?:de\s+|da\s+)?)?(?:lembretes?|compromissos?|agenda)/i.test(text)
    ) {
      return { toolName: 'close_reminders_panel', args: {} };
    }

    // PRIORIDADE MÁXIMA: Lembretes e Compromissos (evita ser engolido por search_web)
    const reminderIntent = this.parseReminderIntent(text);
    if (reminderIntent) {
      return {
        toolName: 'set_reminder',
        args: {
          title: reminderIntent.title,
          message: reminderIntent.message,
          delayMs: Math.max(1000, reminderIntent.dueAt - Date.now()),
          dueAt: reminderIntent.dueAt,
          type: reminderIntent.type,
        },
      };
    }

    // 1.A. Abrir no navegador com busca (prioritário, mais específico)
    const openSearchMatch = text.match(
      /(?:abra|abrir|acesse|acessar|jog[ae]|mande|manda)\s+(?:o\s+|uma\s+|no\s+|na\s+)?(?:google|chrome|navegador)\s+(?:e\s+)?(?:pesquis\w+|pesquisando|procur\w+|busc\w+)\s+(?:sobre\s+|por\s+)?(.+)/i
    ) || text.match(
      /(?:pesquis\w+|procur\w+|busc\w+)\s+(?:no\s+|na\s+)?(?:google|chrome|navegador)\s+(?:e\s+)?(?:abra|mostre)\s+(?:uma\s+)?(?:aba|janela|resultado)?\s*(?:sobre|por)?\s*(.+)/i
    );

    if (openSearchMatch) {
      const q = openSearchMatch[1].trim().replace(/[?.!]+$/, '');
      if (q.length > 2) {
        return {
          toolName: 'open_browser',
          args: { url: `https://www.google.com/search?q=${encodeURIComponent(q)}` },
        };
      }
    }

    // 1.B. Pesquisa rica (Tavily — retorna texto) — Validação discriminativa via Sistema 1 (Resolução de D7)
    const searchMatch =
      text.match(/(?:pesquis[ae]|consult[ae]|procur[ae]|busqu[ae]|pesquisar|consultar|procurar|buscar)\s+(?:na\s+)?(?:internet|web|rede)?\s*(?:sobre|por)?\s*(.+)/i) ||
      text.match(/(?:o que é|quem é|qual o resultado|como está|quanto custa|quanto é|me diga sobre|me fale sobre)\s+(.+)/i);

    if (searchMatch) {
      // Diagnóstico D7: Avalia se a intenção realmente necessita de busca na web
      // ou se é um conceito técnico/estável a ser respondido diretamente pelo modelo
      const decision = await systemOneClient.decideRoute(text);
      if (decision.needsWebSearch) {
        let q = (searchMatch[1] || '')
          .replace(/^(?:sobre|por|na internet|no google|na web|na rede|do google|da internet)\s+/i, '')
          .trim()
          .replace(/[?.!]+$/, '');
        if (q.length > 2) {
          return { toolName: 'search_web', args: { query: q } };
        }
      }
      // Se decision.needsWebSearch for false (ex: "o que é um closure em JS?"), não intercepta aqui,
      // permitindo fluxo natural direto para o LLM responder sem acionar search_web.
    }

    // 2. Abrir Pasta no Explorador de Arquivos (Explorer)
    const openFolderMatch = text.match(
      /(?:abra|abrir|mostre|mostrar|acesse|acessar)\s+(?:a\s+)?(?:pasta|diret[oó]rio)\s*(?:de|do|da)?\s*(downloads?|desktop|[aá]rea de trabalho|documentos?|documents?|imagens?|fotos?|m[uú]sicas?|v[ií]deos?|projeto|jarvis|[a-zA-Z]:\\[^\s]+|\/[^\s]+)/i
    );
    if (openFolderMatch) {
      return { toolName: 'open_folder', args: { folderPath: openFolderMatch[1] } };
    }

    // 3 e 4.C: Listar arquivos e/ou pastas de diretório com quantificadores e filtros (Hotfix 7.1)
    // Ex: "liste cinco pastas da minha área de trabalho começando pela lixeira"
    // Ex: "quais são as pastas do meu desktop"
    // Ex: "mostre 5 pastas da área de trabalho"
    // Ex: "o que tem na minha área de trabalho"
    // Ex: "liste os arquivos e pastas da pasta downloads"
    const listDirMatch = text.match(
      /(?:liste|listar|leia|ler|mostre|mostrar|veja|ver|verifique|verificar|o que tem|quais\s+(?:s[aã]o\s+)?(?:as\s+|os\s+)?(?:pastas?|arquivos?)|conte[uú]do\s+d[eoa])\s+(?:(?:as|os|\d+|uma?|duas?|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|algumas?|principais|todas?)\s+)?(?:pastas?|arquivos?|itens?)?\s*(?:e\s+(?:pastas?|arquivos?))?\s*(?:d[eoa]|n[oa]|em)?\s*(?:minha\s+|meu\s+|nosso\s+|sua\s+)?(?:pasta\s+|diret[oó]rio\s+)?(downloads?|desktop|[aá]rea\s+de\s+trabalho|documentos?|documents?|imagens?|fotos?|m[uú]sicas?|v[ií]deos?|projeto|jarvis|[a-zA-Z]:\\[^\s]+|\/[^\s]+)/i
    );
    if (listDirMatch && listDirMatch[1]) {
      const rawDir = listDirMatch[1].trim().toLowerCase();
      const targetDir = /desktop|[aá]rea\s+de\s+trabalho/i.test(rawDir) ? 'desktop' : rawDir;
      return { toolName: 'list_directory', args: { dirPath: targetDir } };
    }

    // 4.A. Caminho absoluto explícito
    const pathMatch = text.match(
      /(?:leia|ler|mostre o conte[uú]do d[eoa]|abra o arquivo|abrir o arquivo)\s+([a-zA-Z]:\\[^\s]+|\/[^\s]+)/i
    );
    if (pathMatch) {
      return { toolName: 'read_file', args: { filePath: pathMatch[1] } };
    }

    // 4.B. Nome de arquivo (com ou sem extensão), opcionalmente com local
    const namedMatch =
      text.match(
        /(?:leia|ler|mostre o conte[uú]do d[eoa]|abra o arquivo|abrir o arquivo)\s+(?:o\s+arquivo\s+)?(?:chamado\s+)?["']([^"']+)["']/i
      ) ||
      text.match(
        /(?:leia|ler|mostre o conte[uú]do d[eoa]|abra o arquivo|abrir o arquivo)\s+(?:o\s+arquivo\s+)?(?:chamado\s+)?([a-zA-ZÀ-ÿ0-9_\-]+\.[a-zA-Z0-9]{2,5})/i
      ) ||
      text.match(
        /(?:abra o arquivo|abrir o arquivo|arquivo chamado)\s+([a-zA-ZÀ-ÿ0-9_\-]+)/i
      );
    if (namedMatch && namedMatch[1]) {
      const candidate = namedMatch[1].trim().toLowerCase();
      const reservedKeywords = ['os', 'as', 'o', 'a', 'meus', 'minhas', 'lembrete', 'lembretes', 'agenda', 'compromisso', 'compromissos', 'nota', 'notas'];
      if (!reservedKeywords.includes(candidate)) {
        return { toolName: 'read_file', args: { filePath: namedMatch[1].trim() } };
      }
    }

    // 5. Google Chrome ou Sites
    const browserMatch = text.match(
      /(?:abra|abrir|acessar|acessa|navegar para|visitar|iniciar|inicie)\s+(?:uma\s+janela\s+(?:no\s+|do\s+)?)?(?:o\s+)?(?:site\s+)?(https?:\/\/[^\s]+|[a-z0-9-]+\.(?:com|org|net|br|io|dev|ai)[^\s]*|youtube|google|github|chatgpt|google\s*chrome|chrome|navegador)/i
    );
    if (browserMatch) {
      const target = browserMatch[1].toLowerCase().replace(/\s+/g, '');
      if (target === 'chrome' || target === 'googlechrome' || target === 'navegador') {
        return { toolName: 'launch_app', args: { appName: 'chrome' } };
      }
      let url = browserMatch[1];
      if (url.toLowerCase() === 'youtube') url = 'https://youtube.com';
      else if (url.toLowerCase() === 'google') url = 'https://google.com';
      else if (url.toLowerCase() === 'github') url = 'https://github.com';
      else if (url.toLowerCase() === 'chatgpt') url = 'https://chatgpt.com';
      return { toolName: 'open_browser', args: { url } };
    }

    // Spotify — comandos compostos (abrir e listar/tocar)
    if (/(?:abra|abrir|inicie|iniciar|consegue\s+abrir).*spotify.*(?:liste|listar|mostrar|playlists)/i.test(text)) {
      return { toolName: 'spotify_list_playlists', args: {} };
    }

    // 6. Aplicativos locais (Etapa 4.4 - D7 / 4.5 - E2: suporte a apps.json com intent local "abra/abrir/inicie X")
    const appMatch = text.match(
      /^(?:por\s+favor\s+|jarvis\s+)?(?:inici[ae]|iniciar|abr[ae]|abrir|execut[ae]|executar|rod[ae]|rodar|consegue\s+abrir)\s+(?:uma\s+janela\s+(?:no\s+|do\s+)?)?(?:o\s+|a\s+)?(?:app\s+|aplicativo\s+|programa\s+)?([a-zA-ZÀ-ÿ0-9_\-\. ]+)$/i
    );
    if (appMatch) {
      let rawCandidate = appMatch[1].toLowerCase().trim();
      // Limpeza de pontuação e artigos ou prefixos residuais
      rawCandidate = rawCandidate.replace(/[\.,!?;:]+$/g, '').trim();
      rawCandidate = rawCandidate.replace(/^(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+)?(?:app\s+|aplicativo\s+|programa\s+)?/i, '').trim();

      let appName = rawCandidate;
      if (/bloco de notas/i.test(appName)) appName = 'notepad';
      else if (/calculadora/i.test(appName)) appName = 'calc';
      else if (/vscode/i.test(appName)) appName = 'code';
      else if (/chrome/i.test(appName)) appName = 'chrome';

      // Evita colisão com termos reservados não relacionados a aplicativos
      const nonAppKeywords = ['internet', 'web', 'rede', 'tela', 'foco', 'janela'];
      if (appName && !nonAppKeywords.includes(appName)) {
        // (E2.d) A intent "abra X" só vira launch_app se X casar alias do registro, senão segue o fluxo normal
        let isRegistered = false;
        let resolvedAppName = appName;

        if (typeof window !== 'undefined' && typeof (window as any).electronAPI?.findAppByAlias === 'function') {
          try {
            const res = await (window as any).electronAPI.findAppByAlias(rawCandidate) ||
                        await (window as any).electronAPI.findAppByAlias(appName);
            if (res && res.found) {
              isRegistered = true;
              if (res.appName) resolvedAppName = res.appName;
            }
          } catch {}
        }

        if (!isRegistered) {
          if (
            REGISTERED_APP_ALIASES_DEFAULT.has(rawCandidate.toLowerCase()) ||
            REGISTERED_APP_ALIASES_DEFAULT.has(appName.toLowerCase())
          ) {
            isRegistered = true;
          }
        }

        if (isRegistered) {
          return { toolName: 'launch_app', args: { appName: resolvedAppName } };
        }
      }
    }

    // 7. Captura e Leitura Visual da Tela
    if (
      /(?:o que est[áa]|o que tem|leia|ler|veja|ver|olhe|olha|analise|analisar|d[êe] uma olhada|explique|o que voc[êe] v[êe]|print|screenshot)\s+(?:no\s+|na\s+|em\s+)?(?:minha\s+|deste\s+|desse\s+)?(?:tela|monitor|display|erro|c[óo]digo)/i.test(text) ||
      /(?:leia|veja|olhe|analise)\s+(?:a\s+)?(?:minha\s+)?tela/i.test(text) ||
      /(?:veja|olhe|analise|leia|mostre|o que tem de errado com)\s+(?:este|esse|o)?\s*(?:erro|c[óo]digo|bug|problema)\s*(?:na tela)?/i.test(text)
    ) {
      return { toolName: 'capture_screen', args: {} };
    }

    // 7.B. Análise de Janela Ativa (Foco do Usuário)
    if (
      /(?:no que|no que eu|qual|o que)\s+(?:estou|eu estou)\s+(?:trabalhando|focando|fazendo)\s+(?:agora|no momento)?/i.test(text) ||
      /analise\s+(?:meu|o)\s+foco/i.test(text)
    ) {
      return { toolName: 'get_active_window', args: {} };
    }

    // 8. Visualização do Grafo de Memória / Modo HUD
    if (
      /(?:mostre|abrir|abra|ver|visualizar|exibir)\s+(?:a\s+|o\s+)?(?:sua\s+)?(?:mem[oó]ria|grafo|mapa\s*(?:neural|mental|sin[aá]ptico)?|conhecimento)/i.test(text) ||
      /(?:abra|abrir|mostre|mostrar)\s+(?:o\s+)?(?:hud|painel(?!\s+(?:de\s+|da\s+|dos\s+)?(?:notas|lembretes|agenda|compromissos)))/i.test(text)
    ) {
      return { toolName: 'open_memory_graph', args: {} };
    }

    // 9. Criação ou Edição de Arquivo / Script
    const writeMatch = text.match(
      /(?:crie|criar|escreva|escrever|salve|salvar|gere|gerar|grave|gravar)\s+(?:um\s+)?(?:arquivo|script|c[óo]digo|nota)\s*(?:chamado|com o nome de|em)?\s*([a-zA-Z0-9_\-\.\/\\]+\.[a-zA-Z0-9]+)/i
    );
    if (writeMatch) {
      return { toolName: 'write_file', args: { filePath: writeMatch[1], content: '' } };
    }

    // 10. Gestão Autônoma do Ciclo de Memória de 30 Dias (Preservar vs Limpar)
    if (/(?:preserv(?:e|ar)|mant(?:enha|er)|renov(?:e|ar)|n[aã]o\s+apagu?e)\s+(?:a\s+|o\s+)?(?:mem[oó]ria|hist[oó]rico|conversa)/i.test(text)) {
      return { toolName: 'extend_memory', args: {} };
    }
    if (/(?:confirm(?:ar|e)|pode\s+apagar|limp(?:ar|e)|exclu(?:ir|a))\s+(?:a\s+|o\s+)?(?:mem[oó]ria|hist[oó]rico|conversa)/i.test(text)) {
      return { toolName: 'purge_memory', args: {} };
    }

    // Intenção de consultar memória
    if (/(?:o que|o que você|você)\s+(?:sabe|lembra|anotou|guardou)\s+(?:sobre|de)\s+(.+)/i.test(text) ||
        /(?:consulte|busque|procure)\s+(?:na\s+)?(?:sua\s+)?mem[oó]ria\s+(?:sobre|por)?\s*(.+)/i.test(text)) {
      const m = text.match(/(?:sobre|de|por)\s+(.+)/i);
      return { toolName: 'search_memory', args: { query: (m?.[1] || text).trim() } };
    }

    // Intenção de gravar memória (Etapa 3.2.5: chave única via generateSemanticKey, não 'nota_explicita')
    const saveMatch = text.match(/(?:lembre(?:-se)?\s+(?:de\s+)?que|anote\s+que|guarde\s+que|memorize\s+que)\s+(.+)/i);
    if (saveMatch) {
      const val = saveMatch[1].trim();
      const uniqueKey = memoryCompressor.generateSemanticKey('nota', val);
      return { toolName: 'save_memory', args: { key: uniqueKey, value: val, weight: 10, pinned: true } };
    }

    // Intenção de descartar scratchpad / memória temporária
    if (/(?:deixa\s+pra\s+depois|esquece(?:-se)?|muda\s+de\s+assunto|n[aã]o\s+interessa\s+mais|limp(?:e|ar)\s+sess[aã]o)/i.test(text)) {
      return { toolName: 'clear_scratchpad', args: {} };
    }

    // Spotify — autenticação
    if (/(?:autorize|conecte|login|logar|entrar)\s+(?:o\s+)?spotify/i.test(text)) {
      return { toolName: 'spotify_auth', args: {} };
    }

    // Spotify — listar playlists (Aceita "poderia listar", "liste", "ver", "quais", etc)
    if (/(?:poderia|pode|consegue|quero|gostaria|preciso)\s+(?:me\s+)?(?:listar|ver|mostrar|exibir)\s+(?:as\s+|minhas\s+)?playlists?/i.test(text) ||
        /(?:liste|listar|mostre|mostrar|quais|ver)\s+(?:as\s+|minhas\s+)?playlists?\s+(?:do\s+|no\s+)?spotify/i.test(text) ||
        /(?:minhas|quais)\s+playlists?/i.test(text)) {
      return { toolName: 'spotify_list_playlists', args: {} };
    }

    // Spotify — tocar faixa N de uma playlist
    const spotifyPlaylistTrack = text.match(
      /(?:toque|tocar|play|coloque|colocar|bote|botar)\s+(?:a\s+)?(?:faixa|m[uú]sica)\s+(?:n[uú]mero\s+)?(\d+)\s+(?:da|na|de)\s+(?:playlist\s+)?["']?(.+?)["']?(?:\s+(?:no|do)\s+spotify)?$/i
    );
    if (spotifyPlaylistTrack) {
      return {
        toolName: 'spotify_play_playlist',
        args: { name: spotifyPlaylistTrack[2].trim(), position: parseInt(spotifyPlaylistTrack[1], 10) },
      };
    }

    // Spotify — tocar playlist
    const spotifyPlaylist = text.match(
      /(?:toque|tocar|play|coloque|colocar|bote|botar)\s+(?:a\s+)?playlist\s+["']?(.+?)["']?(?:\s+(?:no|do)\s+spotify)?$/i
    );
    if (spotifyPlaylist) {
      return { toolName: 'spotify_play_playlist', args: { name: spotifyPlaylist[1].trim() } };
    }

    // Spotify — busca/play de música (Aceita "poderia tocar...")
    const spotifyPlay = text.match(
      /(?:toque|tocar|play|coloque|colocar|bote|botar|poderia|pode|consegue)\s+(?:a\s+|o\s+)?(?:m[uú]sica\s+|faixa\s+)?["']?(.+?)["']?\s+(?:no|do)\s+spotify/i
    ) || text.match(
      /(?:toque|tocar|play|coloque|colocar|bote|botar)\s+(?:a\s+|o\s+)?(?:m[uú]sica\s+|faixa\s+)?["']?(.+?)["']?$/i
    );
    if (spotifyPlay) {
      return { toolName: 'spotify_play', args: { query: spotifyPlay[1].trim() } };
    }

    // Spotify — controles
    if (/(?:paus[ae]|pause)\s+(?:a\s+)?m[uú]sica/i.test(text)) {
      return { toolName: 'spotify_control', args: { action: 'pause' } };
    }
    if (/(?:retom[ae]|continu[ae]|d[eê]\s+play|volte\s+a\s+tocar)\s+(?:a\s+)?m[uú]sica/i.test(text)) {
      return { toolName: 'spotify_control', args: { action: 'resume' } };
    }
    if (/(?:pr[oó]xima|pula|pular|avan[çc]a)\s+(?:faixa|m[uú]sica)/i.test(text)) {
      return { toolName: 'spotify_control', args: { action: 'next' } };
    }
    if (/(?:anterior|volta|voltar)\s+(?:faixa|m[uú]sica)/i.test(text)) {
      return { toolName: 'spotify_control', args: { action: 'previous' } };
    }

    return null;
  }

  /**
   * Converte um inteiro positivo em texto por extenso em português.
   * Usado para blindar o TTS contra leituras erradas de números grandes
   * (ex: "6199" sendo lido como "6 199" em vez de "seis mil cento e noventa e nove").
   */
  private numeroPorExtenso(n: number): string {
    if (n === 0) return 'zero';
    if (n < 0) return 'menos ' + this.numeroPorExtenso(-n);
    if (!isFinite(n)) return String(n);

    const unidades = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
    const especiais = ['dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
    const dezenas = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
    const centenas = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

    if (n === 100) return 'cem';
    if (n < 10) return unidades[n];
    if (n < 20) return especiais[n - 10];
    if (n < 100) {
      const d = Math.floor(n / 10);
      const u = n % 10;
      return u === 0 ? dezenas[d] : `${dezenas[d]} e ${unidades[u]}`;
    }
    if (n < 1000) {
      const c = Math.floor(n / 100);
      const rest = n % 100;
      return rest === 0 ? centenas[c] : `${centenas[c]} e ${this.numeroPorExtenso(rest)}`;
    }
    if (n < 1000000) {
      const mil = Math.floor(n / 1000);
      const rest = n % 1000;
      const milStr = mil === 1 ? 'mil' : `${this.numeroPorExtenso(mil)} mil`;
      return rest === 0 ? milStr : `${milStr} e ${this.numeroPorExtenso(rest)}`;
    }
    if (n < 1000000000) {
      const mi = Math.floor(n / 1000000);
      const rest = n % 1000000;
      const miStr = mi === 1 ? 'um milhão' : `${this.numeroPorExtenso(mi)} milhões`;
      return rest === 0 ? miStr : `${miStr} e ${this.numeroPorExtenso(rest)}`;
    }
    // Fallback para números absurdamente grandes (raríssimo)
    return String(n);
  }

  /**
   * Parseia um valor monetário em texto para { reais, cents }.
   * Aceita os formatos:
   *   BR: "1.234,56"  | "1.234"  | "1234,56"
   *   US: "1,234.56"  | "1,234"  | "1234.56"
   *   Simples: "1234"
   */
  private parseMonetario(numStr: string): { reais: number; cents: number } {
    const s = (numStr || '').trim();
    if (!s) return { reais: 0, cents: 0 };

    // BR com milhar por ponto: 1.234,56 ou 1.234.567,89
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) {
      const [i, d] = s.split(',');
      return {
        reais: parseInt(i.replace(/\./g, ''), 10) || 0,
        cents: d ? parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0 : 0,
      };
    }
    // US com milhar por vírgula: 1,234.56 ou 1,234,567.89
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) {
      const [i, d] = s.split('.');
      return {
        reais: parseInt(i.replace(/,/g, ''), 10) || 0,
        cents: d ? parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0 : 0,
      };
    }
    // Só vírgula: 1234,56 ou 1234,5
    if (/^\d+,\d{1,2}$/.test(s)) {
      const [i, d] = s.split(',');
      return {
        reais: parseInt(i, 10) || 0,
        cents: parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0,
      };
    }
    // Só ponto: "1234.56" (decimal) ou "1.234" (milhar simples)
    if (/^\d+\.\d+$/.test(s)) {
      const [i, d] = s.split('.');
      if (d.length === 3) {
        // 1.234 → milhar
        return { reais: parseInt(i + d, 10) || 0, cents: 0 };
      }
      return {
        reais: parseInt(i, 10) || 0,
        cents: parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0,
      };
    }
    // Número puro: 1234
    return { reais: parseInt(s.replace(/[.,]/g, ''), 10) || 0, cents: 0 };
  }

  /**
   * Sanitiza texto para envio ao ElevenLabs WebSocket.
   * O caractere ':' é tratado como boundary de geração pela ElevenLabs
   * e corta a fala ("São 3:37" vira "São três" e para).
   * Este método reescreve horários/decimais como fala natural.
   */
  private sanitizeForTts(text: string): string {
    if (!text) return '';
    let out = text;

    // === 1. Moeda: R$ 1.234,56 / R$ 1,234.56 / R$ 3,50 / R$ 6.199 / R$ 6199 ===
    // Aceita QUALQUER combinação razoável de ponto/vírgula e normaliza por extenso.
    out = out.replace(/R\$\s*([\d.,]+)/g, (_m, numStr) => {
      const { reais, cents } = this.parseMonetario(numStr);
      const reaisStr = reais === 1 ? '1 real' : `${this.numeroPorExtenso(reais)} reais`;
      if (cents === 0) return reaisStr;
      const centsStr = cents === 1 ? '1 centavo' : `${this.numeroPorExtenso(cents)} centavos`;
      if (reais === 0) return centsStr;
      return `${reaisStr} e ${centsStr}`;
    });

    // === 2. Horários HH:MM[:SS] ===
    out = out.replace(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/g, (_m, h, m, s) => {
      const hh = parseInt(h, 10);
      const mm = parseInt(m, 10);
      const ss = s ? parseInt(s, 10) : null;
      const hStr = hh === 1 ? '1 hora' : `${hh} horas`;
      if (ss !== null) {
        const mStr = mm === 1 ? '1 minuto' : `${mm} minutos`;
        const sStr = ss === 1 ? '1 segundo' : `${ss} segundos`;
        return `${hStr}, ${mStr} e ${sStr}`;
      }
      if (mm === 0) return `${hStr} em ponto`;
      const mStr = mm === 1 ? '1 minuto' : `${mm} minutos`;
      return `${hStr} e ${mStr}`;
    });

    // === 3. HHh[MM] ===
    out = out.replace(/\b(\d{1,2})h(\d{2})?\b/gi, (_m, h, m) => {
      const hh = parseInt(h, 10);
      const hStr = hh === 1 ? '1 hora' : `${hh} horas`;
      if (!m) return hStr;
      const mm = parseInt(m, 10);
      if (mm === 0) return `${hStr} em ponto`;
      const mStr = mm === 1 ? '1 minuto' : `${mm} minutos`;
      return `${hStr} e ${mStr}`;
    });

    // === 4. Separador de milhar BR (mas preserva IPs, versões e identificadores) ===
    out = out.replace(/\b(\d{1,3})((?:\.\d{3})+)(?![.\d])/g, (match, first, rest, offset, str) => {
      const before = (str as string).slice(Math.max(0, offset - 40), offset);
      // Preserva identificadores (decreto/lei/processo/cep/cpf) que usam '.' como separador
      if (/(?:n[º°o]|#|decreto|lei|portaria|artigo|art\.|item|processo|cep|cpf|cnpj|rg)\s*$/i.test(before)) {
        return match;
      }
      return first + rest.replace(/\./g, '');
    });

    // === 5. Decimal com ponto: 3.14 → "3 vírgula 14" ===
    out = out.replace(/\b(\d+)\.(\d{1,3})(?!\d)(?!\.\d)/g, (_m, intPart, decPart) => {
      return `${intPart} vírgula ${decPart}`;
    });

    // === 6. Decimal com vírgula: 3,14 → "3 vírgula 14" ===
    // (após regra 1 não sobram vírgulas de R$; só decimais "soltos")
    out = out.replace(/\b(\d+),(\d{1,3})(?!\d)/g, (_m, intPart, decPart) => {
      return `${intPart} vírgula ${decPart}`;
    });

    // === 7. Números grandes por extenso, MAS só quando NÃO for identificador ===
    // Ex: 2026 (ano) → "dois mil e vinte e seis" ✓
    // Ex: decreto nº 12.797/2025 → mantém 12.797 e 2025 como estão (não vira extenso) ✓
    out = out.replace(/\b(\d{4,})\b/g, (match, numStr, offset, str) => {
      const before = (str as string).slice(Math.max(0, offset - 40), offset);
      const after = (str as string).slice(offset + match.length, offset + match.length + 10);

      // Não converter se vier depois de identificador comum
      if (/(?:n[º°o]|#|decreto|lei|portaria|artigo|art\.|item|vers[ãa]o|v\.|rev\.|p[áa]g\.|p[áa]gina|cep|cpf|cnpj|rg|processo|id|ordem|nota|fiscal|protocolo)\s*$/i.test(before)) {
        return numStr;
      }

      // Não converter se faz parte de "1234/5678" (identificador composto)
      if (/^\s*\/\s*\d/.test(after)) return numStr;
      if (/\/\s*$/.test(before)) return numStr;

      const n = parseInt(numStr, 10);
      if (!isNaN(n) && n >= 1000 && n < 1000000000) return this.numeroPorExtenso(n);
      return numStr;
    });

    // === 8. ":" restantes entre alfanuméricos → vírgula ===
    out = out.replace(/([a-zA-ZÀ-ÿ0-9])\s*:\s*([a-zA-ZÀ-ÿ0-9])/g, '$1, $2');

    // === 9. Blocos de Código Markdown (```...```) para TTS (Etapa 4.3.B2) ===
    // O código completo é visualizado no HUD; na síntese de voz, resume elegantemente a solução
    out = out.replace(/```[a-zA-Z0-9_\-]*\n[\s\S]*?```/g, ' O código correspondente foi exibido no painel, senhor. ');
    out = out.replace(/```[\s\S]*?```/g, ' O código correspondente foi exibido no painel, senhor. ');
    out = out.replace(/`([^`]+)`/g, '$1');

    return out;
  }

  private async *getStreamResponse(
    ai: GoogleGenAI | null,
    contents: any[],
    fallbackTextPrompt?: string,
    maxTokens = 2048,
    preferredModel?: string
  ): AsyncGenerator<{ text: string }> {
    // Se a requisição contiver imagem multimodal, filtra modelos para os que suportam visão
    const hasImage = contents.some((c) =>
      c.parts?.some((p: any) => p.inlineData?.mimeType?.startsWith('image/'))
    );

    // 0. Motor Prioritário de Texto: Apinex AI com 11 modelos gratuitos em cascata e prompt ultra-comprimido (<120 tokens entrada)
    const apinexCooldown = (this.modelCooldownUntil['apinex'] || 0) > Date.now();
    if (!hasImage && this.apinexApiKey && !apinexCooldown) {
      console.log(`[Jarvis] Acionando motor prioritário Apinex AI (${preferredModel || 'padrão'}, maxTokens=${maxTokens})...`);
      try {
        yield* this.streamFromApinex(contents, fallbackTextPrompt, maxTokens, preferredModel);
        return;
      } catch (apxErr: any) {
        const errStr = `${apxErr?.message || ''}`.toLowerCase();
        if (errStr.includes('429') || errStr.includes('rate') || errStr.includes('limit')) {
          this.modelCooldownUntil['apinex'] = Date.now() + 60000;
          console.warn('[Jarvis] Apinex entrou em cooldown de 60s.');
        }
        console.warn('[Jarvis] Motor Apinex falhou, acionando fallback para outros provedores:', apxErr);
      }
    }

    // Modelos oficiais do Google GenAI com suporte multimodal e alta disponibilidade
    const allCandidateModels = [
      'gemini-3.8-flash',
      'gemini-3-flash-preview',
      'gemini-3.5-flash',
      'gemini-3.7-flash',
      'gemini-3.1-flash-lite-preview',
      'gemini-3.1-flash-lite',
    ];

    const candidateModels = allCandidateModels;
    const now = Date.now();
    let lastError: any = null;

    if (ai && this.geminiKey) {
      for (const model of candidateModels) {
        if ((this.modelCooldownUntil[model] || 0) > now) {
          continue;
        }

      try {
        // Sub-tarefa 3.1.6: Garantir maxOutputTokens >= 2048 no Gemini SDK com orçamento de thinking
        const effectiveGeminiTokens = Math.max(maxTokens || 2048, 2048);
        const stream = await ai.models.generateContentStream({
          model,
          contents,
          config: {
            maxOutputTokens: effectiveGeminiTokens,
          },
        });

        // Validação real: consome o primeiro chunk para capturar erro 429 antes de iterar
        const iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();

        if (first.done && !first.value) {
          continue;
        }

        console.log(`[Jarvis] Respondendo via modelo Gemini: ${model} (maxOutputTokens=${maxTokens})`);
        if (first.value) {
          yield { text: first.value.text || '' };
        }

        while (true) {
          const next = await iterator.next();
          if (next.done) break;
          yield { text: next.value?.text || '' };
        }
        return;
      } catch (err: any) {
        lastError = err;
        this.modelCooldownUntil[model] = Date.now() + 120000;
        console.warn(`[Jarvis] Modelo Gemini ${model} falhou ou cota excedida (${err?.status || err?.message}). Cooldown de 120s ativado.`);
      }
    }
  }

    // 1. Se TODOS os modelos Gemini estiverem em cooldown ou falharem, aciona Cloudflare Workers AI com contexto ultra-comprimido!
    const cfCooldown = (this.modelCooldownUntil['cloudflare'] || 0) > Date.now();
    if (this.cloudflareApiToken && this.cloudflareAccountId && !cfCooldown) {
      console.log(`[Jarvis] Modelos Gemini em cooldown/falha. Acionando Cloudflare Workers AI (${this.cloudflareModel || '@cf/meta/llama-3.1-8b-instruct'}, maxTokens=${maxTokens})...`);
      try {
        yield* this.streamFromCloudflare(contents, fallbackTextPrompt, maxTokens);
        return;
      } catch (cfErr: any) {
        const errStr = `${cfErr?.message || ''}`.toLowerCase();
        if (errStr.includes('429') || errStr.includes('rate') || errStr.includes('limit')) {
          this.modelCooldownUntil['cloudflare'] = Date.now() + 60000;
          console.warn('[Jarvis] Cloudflare entrou em cooldown de 60s.');
        }
        console.warn('[Jarvis] Fallback Cloudflare falhou:', cfErr);
      }
    }

    // 2. Se Cloudflare falhar ou não configurado, aciona OpenAI GPT-4o Mini!
    const openAiCooldown = (this.modelCooldownUntil['openai'] || 0) > Date.now();
    if (this.openaiKey && !openAiCooldown) {
      console.log(`[Jarvis] Acionando OpenAI (${this.openaiModel || 'gpt-4o-mini'}, maxTokens=${maxTokens})...`);
      try {
        yield* this.streamFromOpenAI(contents, fallbackTextPrompt, maxTokens);
        return;
      } catch (openAiErr: any) {
        const errStr = `${openAiErr?.message || ''}`.toLowerCase();
        if (errStr.includes('429') || errStr.includes('402') || errStr.includes('quota') || errStr.includes('insufficient_quota')) {
          this.modelCooldownUntil['openai'] = Date.now() + 120000;
          console.warn(`[Jarvis] OpenAI entrou em cooldown de 120s.`);
        }
        console.warn('[Jarvis] Fallback OpenAI falhou:', openAiErr);
      }
    }

    // 3. Se OpenAI falhar ou em cooldown, cai para Hugging Face / Pollinations
    if (fallbackTextPrompt) {
      console.log(`[Jarvis] Acionando Fallback de Texto Inteligente Hugging Face / Pollinations (maxTokens=${maxTokens})...`);
      yield* this.streamFromHuggingFace(fallbackTextPrompt, maxTokens);
      return;
    }

    throw new Error(
      lastError?.message?.includes('429') || lastError?.message?.includes('quota') || lastError?.message?.includes('RESOURCE_EXHAUSTED')
        ? 'Todos os modelos Gemini atingiram a cota e nenhum fallback de texto foi fornecido.'
        : `Erro nos modelos Gemini: ${lastError?.message || 'Indisponibilidade momentânea.'}`
    );
  }

  /**
   * Executa chamada LLM não-streaming para geração pontual de conteúdo (ex: save_note com conteúdo omitido)
   */
  public async generateNonStreaming(promptText: string, maxTokens = 1500): Promise<string> {
    const ai = this.geminiKey ? new GoogleGenAI({ apiKey: this.geminiKey }) : null;
    const contents = [{ role: 'user', parts: [{ text: promptText }] }];
    let full = '';
    try {
      for await (const chunk of this.getStreamResponse(ai, contents, promptText, maxTokens)) {
        if (chunk && chunk.text) {
          full += chunk.text;
        }
      }
    } catch (e: any) {
      console.warn('[Jarvis] Erro em generateNonStreaming:', e?.message || e);
    }
    return full.trim();
  }

  /**
   * Gerador em tempo real (SSE streaming) compatível com OpenAI GPT-4o Mini
   * Suporta texto, visão multimodal (prints de tela em base64) e baixa latência
   */
  private async *streamFromOpenAI(
    contents: any[],
    fallbackTextPrompt?: string,
    maxTokens = 600
  ): AsyncGenerator<{ text: string }> {
    await this.loadKeys();
    if (!this.openaiKey) throw new Error('Chave OpenAI não configurada.');

    const messages: any[] = [];

    // Converte contents do formato multimodal Gemini para o formato da OpenAI
    if (contents && contents.length > 0) {
      for (const c of contents) {
        const role = c.role === 'model' ? 'assistant' : 'user';
        if (Array.isArray(c.parts)) {
          const contentParts: any[] = [];
          for (const p of c.parts) {
            if (p.text) {
              contentParts.push({ type: 'text', text: p.text });
            } else if (p.inlineData?.data) {
              const mime = p.inlineData.mimeType || 'image/jpeg';
              contentParts.push({
                type: 'image_url',
                image_url: { url: `data:${mime};base64,${p.inlineData.data}` },
              });
            }
          }
          if (contentParts.length === 1 && contentParts[0].type === 'text') {
            messages.push({ role, content: contentParts[0].text });
          } else if (contentParts.length > 0) {
            messages.push({ role, content: contentParts });
          }
        } else if (typeof c.text === 'string') {
          messages.push({ role, content: c.text });
        }
      }
    }

    if (messages.length === 0 && fallbackTextPrompt) {
      messages.push({ role: 'user', content: fallbackTextPrompt });
    }

    const model = this.openaiModel || 'gpt-4o-mini';
    console.log(`[Jarvis] Transmitindo via OpenAI (${model}, maxTokens=${maxTokens})...`);

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.openaiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.6,
        max_tokens: maxTokens,
        stream: true,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenAI API falhou (Status ${response.status}): ${errText}`);
    }

    if (!response.body) {
      throw new Error('Corpo de resposta vazio da OpenAI.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'data: [DONE]') continue;
        if (trimmed.startsWith('data: ')) {
          try {
            const parsed = JSON.parse(trimmed.slice(6));
            const delta = parsed.choices?.[0]?.delta?.content;
            if (delta) {
              yield { text: delta };
            }
          } catch {}
        }
      }
    }
  }

  /**
   * Comprime o contexto conversacional para Cloudflare Workers AI (economia de >90% de neurônios/tokens)
   */
  private compressContextForCloudflare(
    contents: any[],
    fallbackTextPrompt?: string
  ): { role: string; content: string }[] {
    const userQuery = (this.currentQuery || '').trim() || 'Olá Jarvis';
    const history = this.getRecentHistory(userQuery);
    console.log(`[Contexto] histórico=${history.length} msgs`);
    const userContent = this.toolContext && this.toolContext.length > 0
      ? `${userQuery.replace(/\s+/g, ' ').slice(0, 600)}\n\n[USE OS DADOS DO RESULTADO DA AÇÃO ACIMA — NÃO DIGA QUE VAI PESQUISAR OU CONSULTAR]`
      : userQuery.replace(/\s+/g, ' ').slice(0, 600);

    return [
      { role: 'system', content: this.buildSystemPrompt(userQuery) },
      ...history,
      { role: 'user', content: userContent },
    ];
  }

  /**
   * Gerador em tempo real (SSE streaming) via Cloudflare Workers AI com contexto ultra-comprimido
   * Utiliza bridge nativo Electron IPC (sem restrições de CORS) e proxy Vite para o navegador
   */
  private async *streamFromCloudflare(
    contents: any[],
    fallbackTextPrompt?: string,
    maxTokens = 600
  ): AsyncGenerator<{ text: string }> {
    await this.loadKeys();
    if (!this.cloudflareApiToken || !this.cloudflareAccountId) {
      throw new Error('Credenciais Cloudflare Workers AI não configuradas.');
    }

    const messages = this.compressContextForCloudflare(contents, fallbackTextPrompt);
    const model = this.cloudflareModel || '@cf/meta/llama-3.1-8b-instruct';

    console.log(`[Jarvis] Transmitindo via Cloudflare Workers AI (${model}, maxTokens=${maxTokens}) com contexto comprimido...`);

    // 1. Caminho primário: Bridge nativo Electron IPC (Processo Node.js com ZERO restrições de CORS)
    if (window.electronAPI?.streamCloudflare) {
      const queue: string[] = [];
      let isDone = false;
      let streamError: string | null = null;
      let notifyResolver: (() => void) | null = null;

      const cleanup = window.electronAPI.streamCloudflare(
        { messages, model, maxTokens },
        (chunk) => {
          if (chunk.error) {
            streamError = chunk.error;
            isDone = true;
          } else if (chunk.done) {
            isDone = true;
          } else if (chunk.text) {
            queue.push(chunk.text);
          }
          if (notifyResolver) {
            notifyResolver();
            notifyResolver = null;
          }
        }
      );

      try {
        while (!isDone || queue.length > 0) {
          if (queue.length > 0) {
            const text = queue.shift()!;
            yield { text };
          } else if (!isDone) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                isDone = true;
                streamError = 'Tempo limite de resposta excedido.';
                resolve();
              }, 12000);
              notifyResolver = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          }
        }
        if (streamError) {
          if (/402|429|quota|cota|balance|insufficient/i.test(streamError)) {
            console.warn('[Apinex Quota] Cota diária esgotada detectada no streamFromApinex.');
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('jarvis:apinex-quota-exhausted'));
            }
          }
          throw new Error(streamError);
        }
        return;
      } finally {
        cleanup();
      }
    }

    // 2. Fallback de navegador web: utiliza proxy local do Vite para contornar CORS
    const proxyBase = typeof window !== 'undefined' && window.location?.origin?.includes('5173')
      ? '/api/cloudflare'
      : 'https://api.cloudflare.com/client/v4';
    const url = `${proxyBase}/accounts/${this.cloudflareAccountId}/ai/run/${model}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.cloudflareApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        stream: true,
        max_tokens: maxTokens,
        temperature: 0.6,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      // Se o modelo principal falhar, tenta fallback rápido no Llama 3.2 3B da Cloudflare
      if (model !== '@cf/meta/llama-3.2-3b-instruct') {
        console.warn(`[Jarvis] Modelo ${model} falhou (${response.status}). Tentando @cf/meta/llama-3.2-3b-instruct...`);
        const fallbackUrl = `${proxyBase}/accounts/${this.cloudflareAccountId}/ai/run/@cf/meta/llama-3.2-3b-instruct`;
        const fallbackRes = await fetch(fallbackUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.cloudflareApiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messages,
            stream: true,
            max_tokens: maxTokens,
            temperature: 0.6,
          }),
        });
        if (fallbackRes.ok && fallbackRes.body) {
          yield* this.readCloudflareSseStream(fallbackRes.body);
          return;
        }
      }
      throw new Error(`Cloudflare API falhou (Status ${response.status}): ${errText}`);
    }

    if (!response.body) {
      throw new Error('Corpo de resposta vazio da Cloudflare.');
    }

    yield* this.readCloudflareSseStream(response.body);
  }

  /**
   * Leitor e parser de Server-Sent Events (SSE) da Cloudflare Workers AI
   */
  private async *readCloudflareSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<{ text: string }> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') return;
        try {
          const parsed = JSON.parse(dataStr);
          const text = parsed.response || parsed.choices?.[0]?.delta?.content || '';
          if (text) {
            yield { text };
          }
        } catch {}
      }
    }
  }

  /**
   * Gerador em tempo real (SSE streaming) via Apinex AI com 11 modelos gratuitos em cascata
   * Utiliza bridge nativo Electron IPC (sem restrições de CORS) e prompt ultra-comprimido (<120 tokens de entrada, 140 de saída)
   */
  private async *streamFromApinex(
    contents: any[],
    fallbackTextPrompt?: string,
    maxTokens = 600,
    model?: string
  ): AsyncGenerator<{ text: string }> {
    await this.loadKeys();
    if (!this.apinexApiKey) {
      throw new Error('Chave da Apinex não configurada.');
    }

    const messages = this.compressContextForCloudflare(contents, fallbackTextPrompt);

    console.log(`[Jarvis] Transmitindo via Apinex (modelo: ${model || 'auto'}, maxTokens=${maxTokens}) com prompt ultra-comprimido...`);

    // 1. Caminho primário: Bridge nativo Electron IPC com rotação automática dos 11 modelos gratuitos
    if (window.electronAPI?.streamApinex) {
      const queue: string[] = [];
      let isDone = false;
      let streamError: string | null = null;
      let notifyResolver: (() => void) | null = null;

      const cleanup = window.electronAPI.streamApinex(
        { messages, model, maxTokens },
        (chunk) => {
          if (chunk.error) {
            streamError = chunk.error;
            isDone = true;
          } else if (chunk.done) {
            isDone = true;
          } else if (chunk.text) {
            queue.push(chunk.text);
          }
          if (notifyResolver) {
            notifyResolver();
            notifyResolver = null;
          }
        }
      );

      try {
        while (!isDone || queue.length > 0) {
          if (queue.length > 0) {
            const text = queue.shift()!;
            yield { text };
          } else if (!isDone) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                isDone = true;
                streamError = 'Tempo limite de resposta da Apinex excedido.';
                resolve();
              }, 12000);
              notifyResolver = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          }
        }
        if (streamError) {
          if (/402|429|quota|cota|balance|insufficient/i.test(streamError)) {
            console.warn('[Apinex Quota] Cota diária esgotada detectada no streamFromApinex.');
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('jarvis:apinex-quota-exhausted'));
            }
          }
          throw new Error(streamError);
        }
        return;
      } finally {
        cleanup();
      }
    }

    // 2. Fallback Web Browser direto
    const baseUrl = (this.apinexBaseUrl || 'https://api.apinex.ai/v1').replace(/\/+$/, '');
    const candidateUrls = [
      `${baseUrl}/chat/completions`,
      'https://api.apinex.bond/v1/chat/completions',
    ];

    const freeModels = [
      'free/gemini-3.8-flash',
      'free/deepseek-v4.1-flash',
      'free/glm-5.3-flash',
      'free/gpt-6-luna',
      'free/minimax-m3.1-flash',
    ];

    let lastError: any = null;

    for (const url of candidateUrls) {
      for (const m of freeModels) {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${this.apinexApiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: m,
              messages,
              stream: true,
              max_tokens: maxTokens,
              temperature: 0.5,
            }),
          });

          if (!res.ok || !res.body) continue;

          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith('data:')) continue;
              const dataStr = trimmed.slice(5).trim();
              if (dataStr === '[DONE]') return;
              try {
                const parsed = JSON.parse(dataStr);
                const text = parsed.choices?.[0]?.delta?.content || '';
                if (text) {
                  yield { text };
                }
              } catch {}
            }
          }
          return;
        } catch (e) {
          lastError = e;
        }
      }
    }

    throw lastError || new Error('Apinex indisponível no navegador.');
  }

  /**
   * Gerador compatível com o loop de streaming do Gemini usando Hugging Face Inference API
   * com rotação em cascata anti-402 e fallback garantido para Pollinations OpenAI (100% gratuito e sem erro 402).
   */
  private async *streamFromHuggingFace(fullPrompt: string, maxTokens = 600): AsyncGenerator<{ text: string }> {
    const candidateHfModels = [
      this.huggingFaceModel || 'Qwen/Qwen2.5-72B-Instruct',
      'Qwen/Qwen2.5-72B-Instruct',
      'meta-llama/Llama-3.2-3B-Instruct',
      'mistralai/Mistral-7B-Instruct-v0.3',
    ];

    const uniqueHfModels = Array.from(new Set(candidateHfModels));

    if (this.huggingFaceKey) {
      for (const hfModel of uniqueHfModels) {
        try {
          console.log(`[Jarvis] Tentando modelo Hugging Face: ${hfModel} (maxTokens=${maxTokens})...`);
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4500);

          const response = await fetch('https://router.huggingface.co/v1/chat/completions', {
            method: 'POST',
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${this.huggingFaceKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: hfModel,
              messages: [{ role: 'user', content: fullPrompt }],
              max_tokens: maxTokens,
              temperature: 0.6,
              stream: false,
            }),
          });
          clearTimeout(timeoutId);

          if (!response.ok) {
            console.warn(`[Jarvis] Hugging Face falha em ${hfModel} (Status: ${response.status}). Tentando próximo...`);
            continue;
          }

          const data = await response.json();
          const reply = data?.choices?.[0]?.message?.content || '';
          if (reply) {
            console.log(`[Jarvis] Resposta recebida via Hugging Face (${hfModel})!`);
            yield { text: reply };
            return;
          }
        } catch (e: any) {
          console.warn(`[Jarvis] Erro na requisição Hugging Face (${hfModel}):`, e?.message);
        }
      }
    }

    // 1º Fallback Livre: Pollinations OpenAI POST
    console.log('[Jarvis] Acionando Fallback Livre Pollinations OpenAI (POST)...');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const pollRes = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai',
          messages: [{ role: 'user', content: fullPrompt }],
        }),
      });
      clearTimeout(timeoutId);

      if (pollRes.ok) {
        const pollData = await pollRes.json();
        const reply = pollData?.choices?.[0]?.message?.content || '';
        if (reply) {
          console.log('[Jarvis] Resposta recebida via Pollinations OpenAI POST!');
          yield { text: reply };
          return;
        }
      }
    } catch (err: any) {
      console.warn('[Jarvis] Falha no fallback Pollinations POST:', err?.message);
    }

    // 2º Fallback Livre Ultrarrápido: Pollinations Direto GET
    console.log('[Jarvis] Acionando Fallback Livre Pollinations Direto (GET)...');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      // Limpa prompt para caber na URL
      const cleanPrompt = fullPrompt.replace(/\s+/g, ' ').slice(0, 800);
      const getUrl = `https://text.pollinations.ai/${encodeURIComponent(cleanPrompt)}?model=openai&cache=false&seed=${Date.now()}`;
      const pollGetRes = await fetch(getUrl, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (pollGetRes.ok) {
        const textReply = await pollGetRes.text();
        if (textReply && textReply.trim()) {
          console.log('[Jarvis] Resposta recebida via Pollinations GET direto!');
          yield { text: textReply.trim() };
          return;
        }
      }
    } catch (err: any) {
      console.warn('[Jarvis] Falha no fallback Pollinations GET:', err?.message);
    }

    // Fallback gracioso final: resposta de contingência vocalizada com elegância
    yield {
      text: 'Senhor, os canais de processamento em nuvem estão temporariamente inacessíveis. Meus sistemas locais continuam operacionais para seus comandos.',
    };
  }

  /**
   * Formata erros de ferramentas para verbalização polida e amigável em português (Hotfix 5.6.2)
   */
  public formatFriendlyToolError(toolName: string, rawError: string): string {
    const FRIENDLY_TOOL_ACTIONS: Record<string, string> = {
      save_note: 'salvar a nota',
      search_and_save_note: 'pesquisar e salvar a nota',
      list_directory: 'listar o diretório',
      open_folder: 'abrir a pasta',
      inspect_project_summary: 'inspecionar o projeto',
      update_project_status: 'atualizar o status do projeto',
      scan_workspace_projects: 'escanear os projetos',
      read_file: 'ler o arquivo',
      write_file: 'gravar o arquivo',
      search_web: 'pesquisar na web',
      search_memory: 'consultar a memória',
      search_images: 'buscar imagens',
      show_reminders: 'abrir a agenda',
      list_reminders: 'listar os lembretes',
      create_reminder: 'criar o lembrete',
      create_appointment: 'agendar o compromisso',
      enroll_voice: 'calibrar o perfil de voz',
      verify_voice_status: 'verificar o status biométrico',
      close_image_panel: 'fechar o painel de imagens',
      close_notes_panel: 'fechar o bloco de notas',
      close_reminders_panel: 'fechar a agenda',
      geração: 'concluir o comando',
    };
    const actionDesc = FRIENDLY_TOOL_ACTIONS[toolName] || toolName.replace(/_/g, ' ');
    const errDetail = (rawError || '')
      .replace(/^(?:Erro|Falha|Exceção)(?:\s*ao\s*|\s*:\s*|\s*)/i, '')
      .replace(/\.+$/, '')
      .trim();
    return `Senhor, não consegui ${actionDesc}: ${errDetail}.`;
  }

  /**
   * Nome amigável de ferramenta para o rastreador de etapas (Hotfix 7.1)
   */
  public formatFriendlyToolName(toolName: string): string {
    const FRIENDLY_NAMES: Record<string, string> = {
      list_directory: 'Listagem de diretório',
      list_folder: 'Listagem de pasta',
      open_folder: 'Explorador de arquivos',
      read_file: 'Leitura de arquivo',
      write_file: 'Gravação de arquivo',
      save_note: 'Salvamento de nota',
      search_and_save_note: 'Pesquisa e nota',
      search_web: 'Pesquisa web',
      search_memory: 'Consulta à memória',
      search_images: 'Busca de imagens',
      scan_workspace_projects: 'Auditoria de projetos',
      inspect_project_summary: 'Inspeção de projeto',
      update_project_status: 'Atualização de status',
      show_reminders: 'Agenda de compromissos',
      list_reminders: 'Listagem de lembretes',
      create_reminder: 'Criação de lembrete',
      create_appointment: 'Agendamento de compromisso',
      enroll_voice: 'Calibração vocal',
      verify_voice_status: 'Status biométrico',
      get_self_knowledge: 'Auto-conhecimento',
      get_active_window: 'Janela ativa',
      capture_screen: 'Captura de tela',
      get_system_time: 'Horário do sistema',
    };
    return FRIENDLY_NAMES[toolName] || toolName.replace(/_/g, ' ');
  }

  /**
   * Guardião Universal contra Promessas Vazias (Hotfix 7.1)
   * Detecta se o LLM prometeu verbalmente executar uma ferramenta sem emitir a tag correspondente.
   */
  public detectGuardedToolFromPromise(userPrompt: string, spokenText: string): { toolName: string; args: Record<string, any> } | null {
    const combined = `${userPrompt} ${spokenText}`;

    // 1. Pastas / Diretórios / Arquivos
    if (
      /(?:listar|verificar|checar|olhar|organizar|mostrar|conte[uú]do|quais\s+s[aã]o).*(?:pastas?|arquivos?|diret[oó]rio|itens?)/i.test(combined) ||
      /(?:vou|indo|irei|j[aá]\s+vou|deixe-me|aguarde\s+enquanto)\s+(?:listar|verificar|checar|olhar|organizar|mostrar).*(?:pastas?|arquivos?|diret[oó]rio|[aá]rea de trabalho|desktop|downloads|documentos)/i.test(spokenText)
    ) {
      let dir = 'desktop';
      if (/downloads?/i.test(combined)) dir = 'downloads';
      else if (/documentos?|documents?/i.test(combined)) dir = 'documents';
      else if (/imagens?|fotos?/i.test(combined)) dir = 'pictures';
      else if (/m[uú]sicas?/i.test(combined)) dir = 'music';
      else if (/v[ií]deos?/i.test(combined)) dir = 'videos';
      return { toolName: 'list_directory', args: { dirPath: dir } };
    }

    // 2. Projetos do Workspace
    if (
      /(?:projetos?|workspace|reposit[oó]rios?|auditoria\s+de\s+projetos)/i.test(combined) &&
      /(?:escanear|verificar|auditar|listar|analisar|status)/i.test(combined)
    ) {
      return { toolName: 'scan_workspace_projects', args: {} };
    }

    // 3. Pesquisa na Web
    if (
      /(?:vou|indo|irei|j[aá]\s+vou|deixe-me)\s+(?:pesquisar|buscar|procurar)/i.test(spokenText) ||
      (/(?:pesquise|busque|procure)\s+(?:na\s+internet|no\s+google|na\s+web)/i.test(userPrompt) && !/salve|guarde|anote/i.test(userPrompt))
    ) {
      const query = userPrompt.replace(/^(?:jarvis|ok jarvis|por favor)?\s*(?:pesquise|busque|procure)\s*(?:sobre|por)?/i, '').trim();
      if (query.length > 2) {
        return { toolName: 'search_web', args: { query } };
      }
    }

    // 4. Salvar / Listar Notas
    const userWantedSave = /(?:salv[ae]|guard[ae]|anot[ae]|registre).*(?:nota|notas|receita|bloco)/i.test(userPrompt) ||
      /(?:coloque|bota|adicione).*(?:nas? notas?|no bloco)/i.test(userPrompt);
    const llmPromisedSave = /(?:vou|indo|irei|já vou|acabei de|vou corrigir e|vou salvar|vou guardar|vou anotar|salvando|guardando|anotando).*(?:salvar|guardar|anotar|nota|receita)/i.test(spokenText) ||
      /(?:salvo|salva) nas notas/i.test(spokenText) ||
      /(?:salvando|anotando) (?:a receita|o conteúdo|a nota)/i.test(spokenText);

    if (userWantedSave || llmPromisedSave) {
      const lastMem = workingMemory.getLastContent();
      const isRecipe = /receita|ingrediente|preparo|bolo|torta|prato/i.test(userPrompt) ||
        (lastMem && /receita|ingrediente|preparo/i.test(lastMem.content + ' ' + (lastMem.title || ''))) ||
        /receita|ingrediente|preparo/i.test(spokenText);

      let contentToSave = '';
      let titleToSave = '';

      const cleanSpokenCandidate = spokenText.replace(/<tool[\s\S]*?<\/tool>/gi, '').replace(/\[\[ACTION:[\s\S]*?\]\]/gi, '').trim();
      if (cleanSpokenCandidate.length > 120 && (!llmPromisedSave || /ingrediente|preparo|passo/i.test(cleanSpokenCandidate))) {
        contentToSave = cleanSpokenCandidate;
        titleToSave = (userPrompt.replace(/^(?:jarvis|ok jarvis|por favor jarvis)[,\s]*/i, '').slice(0, 40) || 'Nota rápida').trim();
      } else if (lastMem?.content) {
        contentToSave = lastMem.content;
        titleToSave = lastMem.title || 'Nota rápida';
      }

      return {
        toolName: 'save_note',
        args: {
          title: titleToSave || 'Nota rápida',
          content: contentToSave,
          kind: isRecipe ? 'recipe' : 'note',
        },
      };
    }

    return null;
  }

  /**
   * Executa o Passo 2 do Loop ReAct (Hotfix 7.1):
   * Alimenta o modelo com os dados reais retornados pelas ferramentas e sintetiza a resposta final.
   */
  public async executeReactStep2(
    userPrompt: string,
    cleanIntroSpoken: string,
    executedResults: Array<{ toolName: string; message: string; ok: boolean }>,
    history: Array<{ role: string; content: string }>,
    systemPrompt: string,
    requestMaxTokens: number,
    preferredModel: string | undefined,
    ai: any,
    cb: StreamCallbacks,
    isCurrent: () => boolean,
    wsPromise: Promise<WebSocket | null>
  ): Promise<{ text: string; cleanSpoken: string }> {
    const toolOutputsBlock = executedResults
      .filter(r => r.ok)
      .map(r => `[Ferramenta ${r.toolName}]:\n${r.message}`)
      .join('\n\n');

    const step2Instruction = `[DADOS REAIS OBTIDOS PELO SISTEMA]:\n${toolOutputsBlock}\n\n[INSTRUÇÃO OBRIGATÓRIA]: O Senhor pediu: "${userPrompt}". Você já executou a ferramenta e os dados reais obtidos do sistema operacional estão acima. Agora entregue IMEDIATAMENTE a resposta final solicitada pelo Senhor (filtrando, ordenando ou listando exatamente como ele pediu, ex: começando pela Lixeira se solicitado). NÃO diga que 'vai listar' ou 'vai fazer' — entregue o resultado pronto, organizado e elegante, tratando sempre o usuário como Senhor.`;

    const reactContents = [
      ...history.map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
      { role: 'user', parts: [{ text: `${systemPrompt}\n\nFala do usuário: "${userPrompt}"` }] },
      ...(cleanIntroSpoken ? [{ role: 'model', parts: [{ text: cleanIntroSpoken }] }] : []),
      { role: 'user', parts: [{ text: step2Instruction }] },
    ];
    const reactFallbackText = `${systemPrompt}\n\n${step2Instruction}`;

    let step2Spoken = '';
    let step2SentenceBuffer = '';
    const step2Actions: Array<{ toolName: string; args: Record<string, any> }> = [];

    if (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) {
      try {
        this.activeWs = await this.connectElevenLabsWs(cb, isCurrent);
      } catch {}
    }

    const step2Stream = this.getStreamResponse(
      ai,
      reactContents,
      reactFallbackText,
      requestMaxTokens,
      preferredModel
    );

    for await (const chunk of step2Stream) {
      if (!isCurrent()) break;
      const text = chunk.text || '';
      if (!text) continue;

      step2Spoken += text;
      step2SentenceBuffer += text;

      const cleanStep2Full = this.extractActionTags(step2Spoken).cleanText;
      const combinedStreamingText = cleanIntroSpoken ? `${cleanIntroSpoken}\n\n${cleanStep2Full}` : cleanStep2Full;
      cb.onToken?.(text, combinedStreamingText);

      const extracted2 = this.extractActionTags(step2SentenceBuffer);
      if (extracted2.actions.length > 0) {
        step2Actions.push(...extracted2.actions);
        step2SentenceBuffer = extracted2.cleanText;
      }

      const boundaryMatches = [...step2SentenceBuffer.matchAll(/[.?!](?=\s)|\n/g)];
      if (boundaryMatches.length > 0) {
        const lastBoundary = boundaryMatches[boundaryMatches.length - 1];
        const cutIndex = lastBoundary.index! + 1;
        const completedRaw = step2SentenceBuffer.slice(0, cutIndex).trim();
        const remainingRaw = step2SentenceBuffer.slice(cutIndex);

        if (completedRaw.length > 3) {
          await this.sendTtsChunk(completedRaw, cb, isCurrent, wsPromise);
        }
        step2SentenceBuffer = remainingRaw;
      }
    }

    const finalCleanSentence2 = this.sanitizeForTts(this.extractActionTags(step2SentenceBuffer).cleanText.trim());
    if (finalCleanSentence2 && this.activeWs?.readyState === WebSocket.OPEN) {
      this.activeWs.send(JSON.stringify({ text: `${finalCleanSentence2} `, try_trigger_generation: true, flush: true }));
      this.activeWs.send(JSON.stringify({ text: '' }));
    } else if (finalCleanSentence2 && (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) && isCurrent()) {
      await this.speakTextFallback(finalCleanSentence2, cb);
    }

    const finalExtracted2 = this.extractActionTags(step2Spoken);
    if (finalExtracted2.actions.length > 0) {
      for (const act of finalExtracted2.actions) {
        cb.onToolCall?.(act.toolName, act.args);
        await this.executeOsTool(act.toolName, act.args);
      }
    }

    const cleanStep2Final = finalExtracted2.cleanText.trim();
    const finalCombinedText = cleanIntroSpoken ? `${cleanIntroSpoken}\n\n${cleanStep2Final}` : cleanStep2Final;

    return {
      text: finalCombinedText,
      cleanSpoken: cleanStep2Final,
    };
  }

  /**
   * Pipeline de texto: Gemini Flash + ElevenLabs PCM WebSocket
   */
  public async streamQuery(prompt: string, callbacks: StreamCallbacks) {
    const tStart = performance.now();
    let tFirstToken: number | null = null;
    let tFirstAudio: number | null = null;

    const cb: StreamCallbacks = {
      ...callbacks,
      onToken: (chunk, full) => {
        if (tFirstToken === null && chunk) {
          tFirstToken = performance.now();
          console.log(`[PERF] 1º Token LLM: ${(tFirstToken - tStart).toFixed(1)}ms (Modo Texto)`);
        }
        callbacks.onToken?.(chunk, full);
      },
      onAudioStart: () => {
        if (tFirstAudio === null) {
          tFirstAudio = performance.now();
          console.log(`[PERF] 1º Áudio Tocando: ${(tFirstAudio - tStart).toFixed(1)}ms (Modo Texto, ponta a ponta)`);
        }
        callbacks.onAudioStart?.();
      },
    };

    this.stopCurrent();
    const myTurn = this.turnId;
    const isCurrent = () => myTurn === this.turnId;
    this.segments = [];
    this.isAborted = false;
    this.toolContext = '';

    const steps: AgentStep[] = [];
    const addStep = (label: string, detail?: string): AgentStep => {
      const prev = steps.find(s => s.status === 'running');
      if (prev) {
        prev.status = 'done';
      }
      const step: AgentStep = {
        id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label,
        detail,
        status: 'running',
        timestamp: Date.now(),
      };
      steps.push(step);
      cb.onStep?.([...steps]);
      return step;
    };

    const completeStep = (stepId?: string, detail?: string) => {
      const target = stepId ? steps.find(s => s.id === stepId) : steps.find(s => s.status === 'running');
      if (target) {
        target.status = 'done';
        if (detail) target.detail = detail;
        cb.onStep?.([...steps]);
      }
    };

    const failStep = (stepId?: string, errorMsg?: string) => {
      const target = stepId ? steps.find(s => s.id === stepId) : steps.find(s => s.status === 'running');
      if (target) {
        target.status = 'error';
        if (errorMsg) target.detail = errorMsg;
        cb.onStep?.([...steps]);
      }
    };

    addStep('Compreendendo solicitação do Senhor...');

    const isSystemMessage = prompt.trim().startsWith('[SISTEMA:');

    // FASE -1: Confirmação vocal de ações sensíveis pendentes (Etapa 5 - SDD v2 §T3)
    if (!isSystemMessage && toolRegistry.hasPendingConfirmation()) {
      if (toolRegistry.isConfirmationAffirmative(prompt)) {
        const outcome = await toolRegistry.executePendingConfirmation({
          origin: 'user',
          currentQuery: prompt,
          electronAPI: typeof window !== 'undefined' ? window.electronAPI : undefined,
          workingMemory,
          memoryCompressor,
          chatHistoryService,
        });
        const ackMsg = outcome.ok
          ? `Ação confirmada e executada com sucesso, senhor: ${outcome.message}`
          : `Senhor, houve uma falha ao executar a ação confirmada: ${outcome.message}`;
        this.toolContext = '';
        cb.onToken?.(ackMsg, ackMsg);
        callbacks.onComplete?.(ackMsg, this.currentQuery);
        await this.speakTextFallback(ackMsg, cb);
        return;
      } else if (toolRegistry.isConfirmationNegative(prompt)) {
        toolRegistry.clearPendingConfirmation();
        const cancelMsg = 'Entendido, senhor. Ação cancelada conforme solicitado.';
        this.toolContext = '';
        cb.onToken?.(cancelMsg, cancelMsg);
        callbacks.onComplete?.(cancelMsg, this.currentQuery);
        await this.speakTextFallback(cancelMsg, cb);
        return;
      }
    }

    await this.loadKeys();

    if (!this.geminiKey && !this.cloudflareApiToken && !this.openaiKey && !this.huggingFaceKey && !this.apinexApiKey) {
      cb.onError?.('Nenhum provedor de IA configurado (Gemini / Cloudflare / Apinex).');
      return;
    }

    this.currentQuery = prompt;
    this.currentSpokenAnswer = '';
    this.interruptionBlock = this.buildInterruptionDirective(this.currentQuery);
    await this.loadRemindersContext(prompt);

    this.audioPlayer.beginStream();
    const wsPromise = this.connectElevenLabsWs(cb, isCurrent);

    const localTool = isSystemMessage ? null : await this.detectLocalToolIntent(prompt);
    let toolPrefixMessage = '';
    let screenImagePart: { inlineData: { mimeType: string; data: string } } | null = null;

    // FASE 0.0: Loop Encadeado Pesquisa + Salvamento em Notas (Etapa 7)
    if (localTool?.toolName === 'search_and_save_note') {
      callbacks.onToolCall?.('search_and_save_note', localTool.args);
      const isRecipe = localTool.args.kind === 'recipe' || /receita/i.test(localTool.args.title || '');
      const introMsg = isRecipe
        ? `Vou pesquisar a receita de ${localTool.args.title?.replace(/^receita de /i, '') || 'bolo'} e salvá-la nas suas notas rápidas, senhor.`
        : `Vou pesquisar sobre ${localTool.args.title || 'o assunto'} e salvá-la nas suas notas rápidas, senhor.`;
      cb.onToken?.(introMsg, introMsg);
      await this.speakTextFallback(introMsg, cb);

      const outcome = await this.executeOsTool('search_and_save_note', localTool.args, 'user');
      const finalMsg = outcome.ok
        ? `Receita "${outcome.data?.title || localTool.args.title}" pesquisada e salva com sucesso no bloco de notas, com ingredientes, modo de preparo e fontes consultadas, senhor.`
        : `Senhor, não consegui salvar a nota da pesquisa: ${outcome.message}`;

      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0.0b: Salvar receita + Agendar lembrete (Etapa 8 - SDD T6)
    if (localTool?.toolName === 'save_and_schedule_recipe') {
      callbacks.onToolCall?.('save_and_schedule_recipe', localTool.args);
      const outcome = await this.executeOsTool('save_and_schedule_recipe', localTool.args, 'user');
      const finalMsg = outcome.ok
        ? (outcome.message || `Salvei a receita completa nas Notas Rápidas e agendei um lembrete para ${localTool.args.dateText || 'o horário solicitado'}, senhor.`)
        : `Senhor, não consegui salvar a receita e agendar o lembrete: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0.0c: Limpar memória de trabalho / scratchpad (Etapa 8 - SDD T6)
    if (localTool?.toolName === 'clear_scratchpad') {
      callbacks.onToolCall?.('clear_scratchpad', localTool.args);
      this.clearScratchpad();
      const finalMsg = 'Entendido, senhor. Descartei as informações temporárias e cancelei qualquer ação pendente.';
      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0: Horário local do sistema (resposta imediata sem latência e 100% precisa)
    if (localTool?.toolName === 'get_system_time') {
      const msg = this.formatSpokenTime();
      this.toolContext = '';
      cb.onToken?.(msg, msg);
      callbacks.onComplete?.(msg, this.currentQuery);
      await this.speakTextFallback(msg, cb);
      return;
    }

    // FASE 0.1: save_note determinístico local (Etapa 4.4 - D5)
    if (localTool?.toolName === 'save_note') {
      const outcome = await this.executeOsTool('save_note', localTool.args, 'user');
      const ackMsg = outcome.ok
        ? `Nota "${outcome.data?.title || 'anotação'}" salva no bloco de notas, senhor.`
        : `Senhor, não consegui salvar a nota: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(ackMsg, ackMsg);
      callbacks.onComplete?.(ackMsg, this.currentQuery);
      await this.speakTextFallback(ackMsg, cb);
      return;
    }

    // FASE 0.2: Autenticação biométrica e calibração de voz imediata (Hotfix 5.6.1)
    if (localTool?.toolName === 'verify_voice_status' || localTool?.toolName === 'enroll_voice') {
      callbacks.onToolCall?.(localTool.toolName, localTool.args);
      const outcome = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
      const responseMsg = outcome.ok
        ? (outcome.message || 'Comando biométrico executado com sucesso, senhor.')
        : `Senhor, não consegui executar o comando biométrico: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(responseMsg, responseMsg);
      callbacks.onComplete?.(responseMsg, this.currentQuery);
      await this.speakTextFallback(responseMsg, cb);
      return;
    }

    // FASE 0.3: Fechamento de painéis visuais imediatos (Hotfix 5.6.1)
    if (localTool?.toolName === 'close_image_panel' || localTool?.toolName === 'close_notes_panel' || localTool?.toolName === 'close_reminders_panel') {
      callbacks.onToolCall?.(localTool.toolName, localTool.args);
      const outcome = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
      const responseMsg = outcome.ok
        ? (outcome.message || 'Painel fechado, senhor.')
        : `Senhor, não consegui fechar o painel: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(responseMsg, responseMsg);
      callbacks.onComplete?.(responseMsg, this.currentQuery);
      await this.speakTextFallback(responseMsg, cb);
      return;
    }

    // FASE 1: se for busca, listagem ou consulta, avisar o usuário EM VOZ antes de chamar a ferramenta
    if (
      localTool?.toolName === 'search_web' ||
      localTool?.toolName === 'search_memory' ||
      localTool?.toolName === 'search_images' ||
      localTool?.toolName === 'list_directory' ||
      localTool?.toolName === 'list_folder' ||
      localTool?.toolName === 'scan_workspace_projects'
    ) {
      const query = (localTool.args.query || '').trim();
      const isLinkRequest = localTool.toolName === 'search_web' && /(?:abra|abrir|acesse|acessar|pesquise\s+no\s+google|pesquisar\s+no\s+google|jog[ae]\s+no\s+google|busque\s+no\s+google)/i.test(this.currentQuery);

      if (isLinkRequest) {
        // Abrir no Chrome em vez de trazer resposta
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
        await window.electronAPI?.openBrowser(searchUrl);
        const msg = `Janela do Google Chrome aberta com a pesquisa sobre "${query}", senhor.`;
        this.toolContext = '';
        cb.onToken?.(msg, msg);
        await this.speakTextFallback(msg, cb);
        callbacks.onComplete?.(msg, this.currentQuery);
        return;
      }

      // Pesquisa rica, listagem ou memória: falar intro e depois chamar LLM com o resultado
      const introMsg = localTool?.toolName === 'search_images'
        ? 'Vou buscar imagens para o senhor.'
        : localTool?.toolName === 'search_web'
        ? 'Vou pesquisar isso para o senhor.'
        : (localTool?.toolName === 'list_directory' || localTool?.toolName === 'list_folder')
        ? 'Vou verificar os arquivos e pastas para o senhor.'
        : localTool?.toolName === 'scan_workspace_projects'
        ? 'Vou escanear os projetos do workspace para o senhor.'
        : 'Vou consultar minha memória.';
      cb.onToken?.(introMsg, introMsg);
      // CRÍTICO: NÃO passar onAudioEnd — só o início. Caso contrário o término do intro
      // dispara onAudioEnd do turno principal e mata a fala real que está começando.
      this.speakTextFallback(introMsg, { onAudioStart: cb.onAudioStart }).catch(() => {});
    }

    if (localTool) {
      addStep(`Executando: ${this.formatFriendlyToolName(localTool.toolName)}...`);
      callbacks.onToolCall?.(localTool.toolName, localTool.args);
      if (localTool.toolName === 'capture_screen') {
        if (window.electronAPI) {
          const cap = await window.electronAPI.captureScreen();
          if (cap.success && cap.data?.base64Image) {
            screenImagePart = {
              inlineData: {
                mimeType: 'image/jpeg',
                data: cap.data.base64Image,
              },
            };
            const toolResult = 'Tela capturada; imagem anexada.';
            this.toolContext = toolResult.slice(0, 500);
            toolPrefixMessage = `[Ação do Sistema]: Tela do usuário capturada com sucesso (${cap.data.width}x${cap.data.height}). A imagem da tela está anexada visualmente abaixo para sua análise direta.\n\n`;
            completeStep(undefined, 'Tela capturada');
          } else {
            const toolResult = `Falha ao capturar a tela: ${cap.error}`;
            this.toolContext = toolResult.slice(0, 500);
            toolPrefixMessage = `[Ação do Sistema]: Falha ao capturar a tela: ${cap.error}\n\n`;
            failStep(undefined, cap.error);
          }
        }
      } else {
        const toolResult = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
        const maxToolCtx = (
          localTool?.toolName === 'search_web' ||
          localTool?.toolName === 'search_images' ||
          localTool?.toolName === 'list_directory' ||
          localTool?.toolName === 'list_folder' ||
          localTool?.toolName === 'scan_workspace_projects'
        ) ? 4000 : 1500;
        this.toolContext = toolResult.slice(0, maxToolCtx);
        toolPrefixMessage = `[Resultado da Ação / Sistema]:\n${toolResult}\n\n`;
        completeStep(undefined, toolResult.slice(0, 80));
      }
    }

    try {
      const pendingDoubt = this.getAndClearPendingDoubt();
      if (pendingDoubt && /^(sim|quero|pode|claro|responda|manda|fala|yes)/i.test(prompt.trim())) {
        this.toolContext = `${this.toolContext}\n[DÚVIDA AMBIENTE ANTERIOR DO USUÁRIO]: "${pendingDoubt}". Responda-a agora em 2 frases.`.trim();
      }

      const ai = this.geminiKey ? new GoogleGenAI({ apiKey: this.geminiKey }) : null;

      const systemPrompt = this.buildSystemPrompt(prompt);
      const history = this.getRecentHistory(prompt);
      const contents = [
        ...history.map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
        { role: 'user', parts: [{ text: `${systemPrompt}\n\nFala do usuário: "${prompt}"` }, ...(screenImagePart ? [screenImagePart] : [])] },
      ];
      const fallbackText = `${systemPrompt}\n\n[HISTÓRICO]\n${history.map(h => `${h.role === 'user' ? 'Senhor' : 'Jarvis'}: ${h.content}`).join('\n')}\n\nPergunta do usuário: "${prompt}"`;

      const modelDecision = await systemOneClient.selectModel(prompt);
      const isProg = isProgrammingIntent(prompt) || modelDecision.taskProfile === 'code_architecture';
      const isLongContent = isProg || /(?:receita|guia|documento|artigo|relat[oó]rio|redija|escreva|salve|anote|nota|resumo longo|passo a passo|tutorial)/i.test(prompt);
      const requestMaxTokens = isProg ? Math.max(4096, 1500) : (isLongContent ? 4096 : (modelDecision.recommendedMaxTokens || 2048));
      const preferredModel = isProg ? (this.apinexCodeModel || modelDecision.primaryModel || 'free/qwen-3.8-max') : modelDecision.primaryModel;

      // Se for dúvida de programação, garante abertura e foco no modo HUD para visualização do código (Etapa 4.3.B2)
      if (isProg && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('jarvis:set-mode', { detail: { mode: 'hud' } }));
        try { await window.electronAPI?.setWindowMode?.('hud'); } catch {}
      }

      const responseStream = this.getStreamResponse(
        ai,
        contents,
        fallbackText,
        requestMaxTokens,
        preferredModel
      );

      let fullText = '';
      let sentenceBuffer = '';
      const pendingActions: Array<{ toolName: string; args: Record<string, any> }> = [];
      let spokenAnswer = '';

      for await (const chunk of responseStream) {
        if (!isCurrent()) break;
        const text = chunk.text || '';
        if (!text) continue;

        fullText += text;
        sentenceBuffer += text;
        spokenAnswer += text;
        this.currentSpokenAnswer = spokenAnswer;

        const cleanStreamingText = this.extractActionTags(fullText).cleanText;
        cb.onToken?.(text, cleanStreamingText);

        // 1) Extrai TAGS COMPLETAS antes do splitter (protege conteúdo multi-linha e markdown)
        const extracted = this.extractActionTags(sentenceBuffer);
        if (extracted.actions.length > 0) {
          pendingActions.push(...extracted.actions);
          sentenceBuffer = extracted.cleanText;
        }

        // 1.5) Se houver bloco de código markdown aberto (``` sem fechamento), retém no buffer antes do splitter TTS
        const codeFencesCount = (sentenceBuffer.match(/```/g) || []).length;
        if (codeFencesCount % 2 === 1) {
          const firstFenceIdx = sentenceBuffer.indexOf('```');
          if (firstFenceIdx > 0) {
            const proseBefore = sentenceBuffer.slice(0, firstFenceIdx).trim();
            if (proseBefore.length > 3) {
              await this.sendTtsChunk(proseBefore, callbacks, isCurrent, wsPromise);
            }
            sentenceBuffer = sentenceBuffer.slice(firstFenceIdx);
          }
          continue; // Aguarda fechamento do bloco de código
        }

        // 2) Etapa 3.2.2: Se sentenceBuffer contiver tag aberta, envia a prosa anterior imediatamente ao TTS e retém só a tag
        const actionIdx = sentenceBuffer.indexOf('[[ACTION:');
        const toolMatch = sentenceBuffer.match(/<tool[\s>]/i);
        const toolIdx = toolMatch && toolMatch.index !== undefined ? toolMatch.index : -1;
        let tagStartIdx = -1;
        if (actionIdx !== -1 && toolIdx !== -1) {
          tagStartIdx = Math.min(actionIdx, toolIdx);
        } else if (actionIdx !== -1) {
          tagStartIdx = actionIdx;
        } else if (toolIdx !== -1) {
          tagStartIdx = toolIdx;
        }

        if (tagStartIdx !== -1) {
          const proseBefore = sentenceBuffer.slice(0, tagStartIdx).trim();
          if (proseBefore.length > 3) {
            await this.sendTtsChunk(proseBefore, callbacks, isCurrent, wsPromise);
          }
          sentenceBuffer = sentenceBuffer.slice(tagStartIdx);
          continue; // Retém a tag até seu fechamento
        }

        // 3) Splitter agora só vê texto puro
        const boundaryMatches = [...sentenceBuffer.matchAll(/[.?!](?=\s)|\n/g)];
        if (boundaryMatches.length > 0) {
          const lastBoundary = boundaryMatches[boundaryMatches.length - 1];
          const cutIndex = lastBoundary.index! + 1;
          const completedRaw = sentenceBuffer.slice(0, cutIndex).trim();
          const remainingRaw = sentenceBuffer.slice(cutIndex);

          if (completedRaw.length > 3) {
            await this.sendTtsChunk(completedRaw, callbacks, isCurrent, wsPromise);
          }
          sentenceBuffer = remainingRaw;
        }
      }

      if (!isCurrent()) return;

      if (!this.activeWs) {
        this.activeWs = await wsPromise;
      }

      // Se o WS expirou durante a execução de uma tool (search_web/memory), reconecta
      // antes de enviar o primeiro chunk — evita perder streaming e cair no REST.
      if (!this.activeWs && isCurrent() && !this.isAborted) {
        console.log('[Jarvis] WS expirou durante tool — reconectando para streaming...');
        this.activeWs = await this.connectElevenLabsWs(callbacks, isCurrent);
      }

      const finalExtracted = this.extractActionTags(sentenceBuffer);
      if (finalExtracted.actions.length > 0) {
        pendingActions.push(...finalExtracted.actions);
      }
      const finalCleanSentenceRaw = finalExtracted.cleanText.trim();
      const finalCleanSentence = this.sanitizeForTts(finalCleanSentenceRaw);
      if (finalCleanSentence !== finalCleanSentenceRaw) {
        console.log('[TTS WS] original:', finalCleanSentenceRaw.slice(0, 120), '| sanitizado:', finalCleanSentence.slice(0, 120));
      }
      if (finalCleanSentence && this.activeWs?.readyState === WebSocket.OPEN) {
        this.activeWs.send(
          JSON.stringify({
            text: `${finalCleanSentence} `,
            try_trigger_generation: true,
            flush: true,
          })
        );
      }

      if (this.activeWs?.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ text: '' }));
      }

      // Executa ações extraídas com rastreamento real de erros (H4)
      const toolErrors: Array<{ toolName: string; error: string }> = [];
      const executedResults: Array<{ toolName: string; message: string; ok: boolean }> = [];
      for (const act of pendingActions) {
        addStep(`Executando: ${this.formatFriendlyToolName(act.toolName)}...`);
        callbacks.onToolCall?.(act.toolName, act.args);
        const result = await this.executeOsTool(act.toolName, act.args);
        if (this.isToolFailure(result)) {
          failStep(undefined, result.message || String(result));
          console.error(`[Jarvis Tool Error] ${act.toolName} falhou:`, result);
          toolErrors.push({ toolName: act.toolName, error: result.message || String(result) });
        } else if (result?.message) {
          completeStep(undefined, result.message.slice(0, 80));
          executedResults.push({ toolName: act.toolName, message: result.message, ok: true });
        }
      }

      // Executa ações declaradas por tags em spokenAnswer
      const extractedFinal = this.extractActionTags(spokenAnswer);
      const { cleanText: cleanSpoken, actions, hasUnclosedTag, unclosedTagSnippet } = extractedFinal;

      // Se a geração terminou com tag aberta, tratar como falha por truncamento e verbalizar (Etapa 3.1.2)
      if (hasUnclosedTag) {
        console.warn('[Jarvis Truncation Warning] Geração terminou com tag de ação aberta:', unclosedTagSnippet);
        toolErrors.push({
          toolName: 'geração',
          error: 'resposta truncada antes do fechamento da tag de ação',
        });
      }

      const executedInStreamQuery = new Set(pendingActions.map(a => `${a.toolName}:${JSON.stringify(a.args)}`));
      for (const act of actions) {
        if (!executedInStreamQuery.has(`${act.toolName}:${JSON.stringify(act.args)}`)) {
          addStep(`Executando: ${this.formatFriendlyToolName(act.toolName)}...`);
          callbacks.onToolCall?.(act.toolName, act.args);
          const result = await this.executeOsTool(act.toolName, act.args);
          if (this.isToolFailure(result)) {
            failStep(undefined, result.message || String(result));
            console.error(`[Jarvis Tool Error] ${act.toolName} falhou:`, result);
            toolErrors.push({ toolName: act.toolName, error: result.message || String(result) });
          } else if (result?.message) {
            completeStep(undefined, result.message.slice(0, 80));
            executedResults.push({ toolName: act.toolName, message: result.message, ok: true });
          }
        }
      }

      // Guardião Universal contra Promessas Vazias (Hotfix 7.1)
      const allExecutedTools = new Set([
        ...pendingActions.map(a => a.toolName),
        ...actions.map(a => a.toolName),
        ...executedResults.map(r => r.toolName),
      ]);

      if (allExecutedTools.size === 0 && toolErrors.length === 0) {
        const guardedTool = this.detectGuardedToolFromPromise(prompt, spokenAnswer);
        if (guardedTool) {
          console.log(`[Guardião Universal] Promessa/pedido de ${guardedTool.toolName} detectado sem tag. Executando...`);
          addStep(`Executando: ${this.formatFriendlyToolName(guardedTool.toolName)}...`);
          callbacks.onToolCall?.(guardedTool.toolName, guardedTool.args);
          const guardRes = await this.executeOsTool(guardedTool.toolName, guardedTool.args);
          if (this.isToolFailure(guardRes)) {
            failStep(undefined, guardRes.message || String(guardRes));
            toolErrors.push({ toolName: guardedTool.toolName, error: guardRes.message || String(guardRes) });
          } else if (guardRes?.message) {
            completeStep(undefined, guardRes.message.slice(0, 80));
            executedResults.push({ toolName: guardedTool.toolName, message: guardRes.message, ok: true });
          }
        }
      }

      // 2º Passo Obrigatório do Loop ReAct (Hotfix 7.1)
      const QUERY_TOOLS = new Set([
        'list_directory',
        'list_folder',
        'read_file',
        'search_web',
        'fetch_url',
        'search_memory',
        'search_notes',
        'list_notes',
        'list_reminders',
        'scan_workspace_projects',
        'inspect_project_summary',
        'get_active_window',
        'read_logs',
        'runtime_status',
        'diagnose_last_failure',
      ]);

      const hasQueryTool = executedResults.some(r => QUERY_TOOLS.has(r.toolName));
      const isShortIntro = cleanSpoken.length < 220 && /(?:vou|indo|irei|j[aá]\s+vou|deixe-me|aguarde|verificando|buscando|listando|consultando|pesquisando)/i.test(cleanSpoken);
      const userRequestedInfo = /(?:liste|mostre|quais|o que|como|onde|quanto|quem|busque|procure|verifique|organize|filtre|começando|comece)/i.test(prompt);

      const needsReactStep2 = (hasQueryTool || isShortIntro || userRequestedInfo) && executedResults.some(r => r.ok);

      let outputText = cleanSpoken;

      if (needsReactStep2 && isCurrent()) {
        addStep('Organizando resultados e preparando resposta...', 'Sintetizando informações obtidas pelo sistema');
        const reactRes = await this.executeReactStep2(
          prompt,
          cleanSpoken,
          executedResults,
          history,
          systemPrompt,
          requestMaxTokens,
          preferredModel,
          ai,
          cb,
          isCurrent,
          wsPromise
        );
        outputText = reactRes.text;
        completeStep(undefined, 'Resposta entregue ao Senhor');
      } else {
        if (!outputText.trim() && executedResults.length > 0) {
          outputText = executedResults.map(r => r.message).join(' ').trim();
        }
        if (!outputText.trim()) {
          outputText = this.extractActionTags(fullText).cleanText.trim();
        }
        if (!outputText.trim() && (actions.length > 0 || pendingActions.length > 0 || executedResults.length > 0)) {
          const firstAct = actions[0] || pendingActions[0];
          const toolName = firstAct ? firstAct.toolName : executedResults[0]?.toolName;
          outputText = `Comando ${toolName} executado com sucesso, senhor.`;
        }
        if (!cleanSpoken.trim() && outputText.trim()) {
          cb.onToken?.(outputText, outputText);
        }

        if (toolErrors.length > 0) {
          const firstErr = toolErrors[0];
          const errorFeedback = this.formatFriendlyToolError(firstErr.toolName, firstErr.error);
          console.warn(`[Jarvis Tool Failure Verbalization] ${errorFeedback}`);
          outputText = cleanSpoken ? `${cleanSpoken} (${errorFeedback})` : errorFeedback;

          if (isCurrent()) {
            await this.speakTextFallback(errorFeedback, callbacks);
          }
        } else {
          // Fallback para REST somente se o WebSocket da ElevenLabs não estiver conectado
          const textToSpeak = cleanSpoken.trim() || outputText.trim();
          if (isCurrent() && (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) && textToSpeak) {
            await this.speakTextFallback(textToSpeak, callbacks);
          }
        }
      }

      completeStep();
      cb.onStep?.([...steps]);

      if (!isCurrent()) return;

      // Etapa 3.2.4: Guardar só a saída do modelo sem tags (cleanModelSpoken), nunca fullText/toolPrefixMessage;
      // não sobrescrever um search_result pela fala curta de confirmação
      const cleanModelSpoken = this.extractActionTags(spokenAnswer).cleanText.trim();
      const existingLast = workingMemory.getLastContent();
      const isExistingSearchResult = existingLast?.type === 'search_result';

      const noteAction = actions.find(a => a.toolName === 'save_note');
      if (noteAction && noteAction.args?.content) {
        workingMemory.setLastContent(noteAction.args.content, {
          title: noteAction.args.title,
          kind: noteAction.args.kind || 'note',
          type: 'generated_content',
        });
      } else if (!isExistingSearchResult && cleanModelSpoken.length >= 100) {
        const isRecipeOrDoc = /receita|ingrediente|preparo|modo de fazer|passo a passo|código|instrução|tutorial/i.test(cleanModelSpoken);
        if (isRecipeOrDoc || cleanModelSpoken.length >= 250) {
          workingMemory.setLastContent(cleanModelSpoken, {
            title: prompt.slice(0, 40),
            kind: isRecipeOrDoc ? 'recipe' : 'note',
            type: 'generated_content',
          });
        }
      }

      memoryCompressor.ingestInteraction(prompt, outputText);
      callbacks.onComplete?.(outputText, prompt);

      // Fallback de segurança: só chama onAudioEnd se nenhum áudio foi recebido e o player não está tocando
      setTimeout(() => {
        if (this.receivedAudioChunks === 0 && !this.audioPlayer.playing && isCurrent()) {
          callbacks.onAudioEnd?.();
        }
      }, 6000);
    } catch (error: any) {
      if (!isCurrent()) return;
      console.error('[Jarvis] Erro:', error);
      callbacks.onError?.(error?.message || String(error));
      await this.speakOfflineAlert(callbacks);
    }
  }

  /**
   * Transcreve áudio gravado em texto usando Cloudflare Workers AI (@cf/openai/whisper)
   */
  public async transcribeAudioBlob(blob: Blob): Promise<string> {
    try {
      if (!blob || blob.size < 500) {
        return '';
      }

      let audioBufferToSend: ArrayBuffer | null = null;

      // 1. Tenta converter para WAV 16kHz mono para máxima acurácia
      try {
        const wavBuffer = await convertBlobTo16kWav(blob);
        if (wavBuffer && wavBuffer.byteLength > 200) {
          audioBufferToSend = wavBuffer;
        }
      } catch (wavErr) {
        console.warn('[Jarvis STT] Conversão para WAV falhou, usando WebM original:', wavErr);
      }

      // 2. Se a conversão para WAV falhou ou retornou vazio, usa o ArrayBuffer do próprio Blob original
      if (!audioBufferToSend || audioBufferToSend.byteLength < 200) {
        audioBufferToSend = await blob.arrayBuffer();
      }

      if (!audioBufferToSend || audioBufferToSend.byteLength < 500) {
        return '';
      }

      // 3. Tenta via Electron IPC nativo (sem restrições de CORS e com buffer binário direto)
      if (window.electronAPI?.transcribeAudio) {
        const res = await window.electronAPI.transcribeAudio(audioBufferToSend, 'active');
        if (res.speakerVerification) {
          this.lastSpeakerVerification = res.speakerVerification;
          if (res.speakerVerification.ownerEnrolled !== undefined) {
            memoryCompressor.syncBiometricProfileAtom({
              enrolled: !!res.speakerVerification.ownerEnrolled,
              speaker: res.speakerVerification.speaker || 'Senhor',
              score: res.speakerVerification.score,
            });
          }
        }
        this.lastAudioBuffer = audioBufferToSend;
        if (res.success && res.text) {
          return res.text.trim();
        }
        if (res.error) {
          console.warn('[Jarvis STT] Whisper IPC erro:', res.error);
        }
      }

      // 4. Fallback via proxy Vite (/api/cloudflare) usando @cf/openai/whisper-large-v3-turbo com Base64 e vad_filter
      await this.loadKeys();
      const accountId = this.cloudflareAccountId || '';
      const token = this.cloudflareApiToken || '';
      if (!token || !accountId) return '';

      const url = `/api/cloudflare/accounts/${accountId}/ai/run/@cf/openai/whisper-large-v3-turbo`;
      const bytes = new Uint8Array(audioBufferToSend);
      let binaryStr = '';
      const len = bytes.byteLength;
      for (let i = 0; i < len; i += 8192) {
        binaryStr += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, Math.min(i + 8192, len))));
      }
      const base64Audio = btoa(binaryStr);

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          audio: base64Audio,
          task: 'transcribe',
          language: 'pt',
          vad_filter: true,
          initial_prompt: 'Conversa em português brasileiro.',
        }),
      });

      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        console.warn('[Jarvis STT] Whisper fetch falhou com status:', res.status, errTxt);
        return '';
      }

      const data: any = await res.json();
      let t = data?.result?.text?.trim() || '';
      if (
        t &&
        (t.toLowerCase().includes('conversa em portugues brasileiro') ||
          t.toLowerCase().includes('conversa em português brasileiro') ||
          t.toLowerCase().includes('assistente jarvis'))
      ) {
        console.warn('[Jarvis STT] Transcrição continha alucinação do initial_prompt. Descartada.');
        t = '';
      }
      return t;
    } catch (err) {
      console.error('[Jarvis STT] Exceção ao transcrever voz:', err);
      return '';
    }
  }

  public getCurrentQuery(): string {
    return this.currentQuery;
  }

  /**
   * Pipeline de Voz: Áudio do Microfone -> Cloudflare Whisper (STT) -> Llama 3.1 / Gemini -> ElevenLabs PCM Streaming
   */
  private async transcribeClean(blob: Blob): Promise<string> {
    let rawText = voiceRecorder.lastTranscript?.trim() || '';
    voiceRecorder.lastTranscript = '';

    if (!rawText && blob && blob.size > 500) {
      try {
        console.log('[Jarvis] Transcrevendo áudio via Cloudflare Whisper...');
        const rawStt = await this.transcribeAudioBlob(blob);
        rawText = (rawStt || '').trim();
      } catch (sttErr) {
        console.warn('[Jarvis] Falha na transcrição Whisper:', sttErr);
      }
    }

    let cleaned = (rawText || '').trim();
    if (!cleaned) return '';

    // 1. Rejeita scripts não-latinos (Coreano, Chinês, Japonês, Cirílico, Árabe)
    if (/[\uac00-\ud7a3\u4e00-\u9fff\u3040-\u30ff\u0400-\u04ff\u0600-\u06ff]/.test(cleaned)) {
      cleaned = '';
    }

    // 2. Rejeita repetições patológicas em loop (ex: "4444444", ".....", frases repetidas)
    const repetitionRegex = /(.{2,30}?)(?:,\s*|\s+)\1(?:(?:,\s*|\s+)\1)+/i;
    if (cleaned && repetitionRegex.test(cleaned)) {
      cleaned = '';
    }

    // 3. Rejeita transcrições sem nenhuma letra alfabética
    if (cleaned && !/[a-zA-ZÀ-ÿ]/.test(cleaned)) {
      cleaned = '';
    }

    // 4. Rejeita alucinações clássicas de ruído/silêncio em inglês
    if (
      /^(?:i don't|i'm sure|it's kind of sad|thank you for watching|thanks for watching|subtitles by|legendas por|transcrito por|amara\.org|mbc|you|bye|silence|watching|here is|characters)/i.test(cleaned) ||
      /^(?:i'm sorry|thank you|thanks|goodbye|see you|please subscribe|welcome back)/i.test(cleaned)
    ) {
      cleaned = '';
    }

    // 5. Normaliza variações fonéticas comuns (ex: 'Jervis' -> 'Jarvis')
    if (cleaned) {
      cleaned = cleaned.replace(/\b(?:jervis|jarve|jarviz|iarvis|yarvis)\b/gi, 'Jarvis');
    }

    const spoken = cleaned.trim();
    console.log(`[Jarvis] Fala reconhecida pelo Whisper: ${spoken ? `${spoken.length} chars` : '(silêncio)'}`);
    return spoken;
  }

  /**
   * Pipeline de Voz: Áudio do Microfone -> Cloudflare Whisper (STT) -> Llama 3.1 / Gemini -> ElevenLabs PCM Streaming
   */
  public async streamAudioQuery(audioBlob: Blob | null, callbacks: StreamCallbacks) {
    const tAudioStart = performance.now();
    let tSttDone: number | null = null;
    let tFirstToken: number | null = null;
    let tFirstAudio: number | null = null;

    this.stopCurrent();
    const myTurn = this.turnId;
    const isCurrent = () => myTurn === this.turnId;
    this.committed = false;
    this.toolContext = '';
    this.audioPlayer.beginStream();
    let committedLocal = false;
    const cb: StreamCallbacks = {
      ...callbacks,
      onToken: (chunk, full) => {
        if (tFirstToken === null && chunk) {
          tFirstToken = performance.now();
          const llmTime = tSttDone ? (tFirstToken - tSttDone).toFixed(1) : '0';
          console.log(`[PERF] 1º Token LLM: ${(tFirstToken - tAudioStart).toFixed(1)}ms (STT: ${(tSttDone ? tSttDone - tAudioStart : 0).toFixed(1)}ms, LLM: ${llmTime}ms) (Modo Voz)`);
        }
        callbacks.onToken?.(chunk, full);
      },
      onAudioStart: () => {
        if (!isCurrent()) return;
        if (tFirstAudio === null) {
          tFirstAudio = performance.now();
          console.log(`[PERF] 1º Áudio Tocando: ${(tFirstAudio - tAudioStart).toFixed(1)}ms (Modo Voz, ponta a ponta)`);
        }
        committedLocal = true;
        this.committed = true;
        this.segments = [];
        callbacks.onAudioStart?.();
      },
      onAudioEnd: () => {
        if (!isCurrent()) return;
        callbacks.onAudioEnd?.();
      },
    };

    // STT em ordem
    if (audioBlob && audioBlob.size > 500) {
      const seq = this.nextSeq++;
      const p = (async () => {
        const t = await this.transcribeClean(audioBlob); // ver A3
        if (t) this.segments.push({ seq, text: t });
      })();
      this.sttInflight.add(p);
      try {
        await p;
      } finally {
        this.sttInflight.delete(p);
      }
    }
    await Promise.all([...this.sttInflight]); // espera STTs anteriores ainda em voo
    tSttDone = performance.now();
    console.log(`[PERF] STT Transcrição: ${(tSttDone - tAudioStart).toFixed(1)}ms (Modo Voz)`);

    if (!isCurrent()) {
      console.log(`[Turn ${myTurn}] obsoleto após STT, descartado`);
      return;
    }
    const merged = [...this.segments].sort((a, b) => a.seq - b.seq).map(s => s.text).join(' ').trim();
    if (!merged) {
      cb.onAudioEnd?.();
      return;
    } // NÃO chamar onComplete('')
    console.log(`[Acumulo] Segmentos combinados: ${merged.length} chars`);
    this.currentQuery = merged;
    this.currentSpokenAnswer = '';

    const steps: AgentStep[] = [];
    const addStep = (label: string, detail?: string): AgentStep => {
      const prev = steps.find(s => s.status === 'running');
      if (prev) {
        prev.status = 'done';
      }
      const step: AgentStep = {
        id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label,
        detail,
        status: 'running',
        timestamp: Date.now(),
      };
      steps.push(step);
      cb.onStep?.([...steps]);
      return step;
    };

    const completeStep = (stepId?: string, detail?: string) => {
      const target = stepId ? steps.find(s => s.id === stepId) : steps.find(s => s.status === 'running');
      if (target) {
        target.status = 'done';
        if (detail) target.detail = detail;
        cb.onStep?.([...steps]);
      }
    };

    const failStep = (stepId?: string, errorMsg?: string) => {
      const target = stepId ? steps.find(s => s.id === stepId) : steps.find(s => s.status === 'running');
      if (target) {
        target.status = 'error';
        if (errorMsg) target.detail = errorMsg;
        cb.onStep?.([...steps]);
      }
    };

    addStep('Compreendendo comando de voz do Senhor...');

    // FASE -1: Confirmação vocal de ações sensíveis pendentes (Etapa 5 - SDD v2 §T3)
    if (toolRegistry.hasPendingConfirmation()) {
      if (toolRegistry.isConfirmationAffirmative(merged)) {
        const outcome = await toolRegistry.executePendingConfirmation({
          origin: 'user',
          currentQuery: merged,
          electronAPI: typeof window !== 'undefined' ? window.electronAPI : undefined,
          workingMemory,
          memoryCompressor,
          chatHistoryService,
          speakerVerification: this.lastSpeakerVerification,
          lastAudioBuffer: this.lastAudioBuffer,
        });
        const ackMsg = outcome.ok
          ? `Ação confirmada e executada com sucesso, senhor: ${outcome.message}`
          : `Senhor, houve uma falha ao executar a ação confirmada: ${outcome.message}`;
        this.toolContext = '';
        cb.onToken?.(ackMsg, ackMsg);
        cb.onComplete?.(ackMsg, this.currentQuery);
        await this.speakTextFallback(ackMsg, cb);
        return;
      } else if (toolRegistry.isConfirmationNegative(merged)) {
        toolRegistry.clearPendingConfirmation();
        const cancelMsg = 'Entendido, senhor. Ação cancelada conforme solicitado.';
        this.toolContext = '';
        cb.onToken?.(cancelMsg, cancelMsg);
        cb.onComplete?.(cancelMsg, this.currentQuery);
        await this.speakTextFallback(cancelMsg, cb);
        return;
      }
    }

    this.interruptionBlock = this.buildInterruptionDirective(this.currentQuery);
    await this.loadRemindersContext(merged);
    const wsPromise = this.connectElevenLabsWs(cb, isCurrent); // SÓ AGORA abre o WebSocket

    await this.loadKeys();
    if (!this.geminiKey && !this.cloudflareApiToken && !this.openaiKey && !this.huggingFaceKey && !this.apinexApiKey) {
      cb.onError?.('Nenhum provedor de IA configurado (Gemini / Cloudflare / Apinex).');
      return;
    }

    const localTool = await this.detectLocalToolIntent(merged);
    let toolPrefixMessage = '';
    let screenImagePart: { inlineData: { mimeType: string; data: string } } | null = null;

    // FASE 0.0: Loop Encadeado Pesquisa + Salvamento em Notas (Etapa 7)
    if (localTool?.toolName === 'search_and_save_note') {
      callbacks.onToolCall?.('search_and_save_note', localTool.args);
      const isRecipe = localTool.args.kind === 'recipe' || /receita/i.test(localTool.args.title || '');
      const introMsg = isRecipe
        ? `Vou pesquisar a receita de ${localTool.args.title?.replace(/^receita de /i, '') || 'bolo'} e salvá-la nas suas notas rápidas, senhor.`
        : `Vou pesquisar sobre ${localTool.args.title || 'o assunto'} e salvá-la nas suas notas rápidas, senhor.`;
      cb.onToken?.(introMsg, introMsg);
      await this.speakTextFallback(introMsg, cb);

      const outcome = await this.executeOsTool('search_and_save_note', localTool.args, 'user');
      const finalMsg = outcome.ok
        ? `Receita "${outcome.data?.title || localTool.args.title}" pesquisada e salva com sucesso no bloco de notas, com ingredientes, modo de preparo e fontes consultadas, senhor.`
        : `Senhor, não consegui salvar a nota da pesquisa: ${outcome.message}`;

      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0.0b: Salvar receita + Agendar lembrete (Etapa 8 - SDD T6)
    if (localTool?.toolName === 'save_and_schedule_recipe') {
      callbacks.onToolCall?.('save_and_schedule_recipe', localTool.args);
      const outcome = await this.executeOsTool('save_and_schedule_recipe', localTool.args, 'user');
      const finalMsg = outcome.ok
        ? (outcome.message || `Salvei a receita completa nas Notas Rápidas e agendei um lembrete para ${localTool.args.dateText || 'o horário solicitado'}, senhor.`)
        : `Senhor, não consegui salvar a receita e agendar o lembrete: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0.0c: Limpar memória de trabalho / scratchpad (Etapa 8 - SDD T6)
    if (localTool?.toolName === 'clear_scratchpad') {
      callbacks.onToolCall?.('clear_scratchpad', localTool.args);
      this.clearScratchpad();
      const finalMsg = 'Entendido, senhor. Descartei as informações temporárias e cancelei qualquer ação pendente.';
      this.toolContext = '';
      cb.onToken?.(finalMsg, finalMsg);
      callbacks.onComplete?.(finalMsg, this.currentQuery);
      await this.speakTextFallback(finalMsg, cb);
      return;
    }

    // FASE 0: Horário local do sistema (resposta imediata sem latência e 100% precisa)
    if (localTool?.toolName === 'get_system_time') {
      const msg = this.formatSpokenTime();
      this.toolContext = '';
      cb.onToken?.(msg, msg);
      cb.onComplete?.(msg, this.currentQuery);
      await this.speakTextFallback(msg, cb);
      return;
    }

    // FASE 0.1: save_note determinístico local (Etapa 4.4 - D5)
    if (localTool?.toolName === 'save_note') {
      const outcome = await this.executeOsTool('save_note', localTool.args, 'user');
      const ackMsg = outcome.ok
        ? `Nota "${outcome.data?.title || 'anotação'}" salva no bloco de notas, senhor.`
        : `Senhor, não consegui salvar a nota: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(ackMsg, ackMsg);
      cb.onComplete?.(ackMsg, this.currentQuery);
      await this.speakTextFallback(ackMsg, cb);
      return;
    }

    // FASE 0.2: Autenticação biométrica e calibração de voz imediata (Hotfix 5.6.1)
    if (localTool?.toolName === 'verify_voice_status' || localTool?.toolName === 'enroll_voice') {
      cb.onToolCall?.(localTool.toolName, localTool.args);
      const outcome = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
      const responseMsg = outcome.ok
        ? (outcome.message || 'Comando biométrico executado com sucesso, senhor.')
        : `Senhor, não consegui executar o comando biométrico: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(responseMsg, responseMsg);
      cb.onComplete?.(responseMsg, this.currentQuery);
      await this.speakTextFallback(responseMsg, cb);
      return;
    }

    // FASE 0.3: Fechamento de painéis visuais imediatos (Hotfix 5.6.1)
    if (localTool?.toolName === 'close_image_panel' || localTool?.toolName === 'close_notes_panel' || localTool?.toolName === 'close_reminders_panel') {
      cb.onToolCall?.(localTool.toolName, localTool.args);
      const outcome = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
      const responseMsg = outcome.ok
        ? (outcome.message || 'Painel fechado, senhor.')
        : `Senhor, não consegui fechar o painel: ${outcome.message}`;
      this.toolContext = '';
      cb.onToken?.(responseMsg, responseMsg);
      cb.onComplete?.(responseMsg, this.currentQuery);
      await this.speakTextFallback(responseMsg, cb);
      return;
    }

    // FASE 1: se for busca, listagem ou consulta, avisar o usuário EM VOZ antes de chamar a ferramenta
    if (
      localTool?.toolName === 'search_web' ||
      localTool?.toolName === 'search_memory' ||
      localTool?.toolName === 'search_images' ||
      localTool?.toolName === 'list_directory' ||
      localTool?.toolName === 'list_folder' ||
      localTool?.toolName === 'scan_workspace_projects'
    ) {
      const query = (localTool.args.query || '').trim();
      const isLinkRequest = localTool.toolName === 'search_web' && /(?:abra|abrir|acesse|acessar|pesquise\s+no\s+google|pesquisar\s+no\s+google|jog[ae]\s+no\s+google|busque\s+no\s+google)/i.test(this.currentQuery);

      if (isLinkRequest) {
        // Abrir no Chrome em vez de trazer resposta
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
        await window.electronAPI?.openBrowser(searchUrl);
        const msg = `Janela do Google Chrome aberta com a pesquisa sobre "${query}", senhor.`;
        this.toolContext = '';
        cb.onToken?.(msg, msg);
        await this.speakTextFallback(msg, cb);
        cb.onComplete?.(msg, this.currentQuery);
        return;
      }

      // Pesquisa rica, listagem ou memória: falar intro e depois chamar LLM com o resultado
      const introMsg = localTool?.toolName === 'search_images'
        ? 'Vou buscar imagens para o senhor.'
        : localTool?.toolName === 'search_web'
        ? 'Vou pesquisar isso para o senhor.'
        : (localTool?.toolName === 'list_directory' || localTool?.toolName === 'list_folder')
        ? 'Vou verificar os arquivos e pastas para o senhor.'
        : localTool?.toolName === 'scan_workspace_projects'
        ? 'Vou escanear os projetos do workspace para o senhor.'
        : 'Vou consultar minha memória.';
      cb.onToken?.(introMsg, introMsg);
      // CRÍTICO: NÃO passar onAudioEnd — só o início. Caso contrário o término do intro
      // dispara onAudioEnd do turno principal e mata a fala real que está começando.
      this.speakTextFallback(introMsg, { onAudioStart: cb.onAudioStart }).catch(() => {});
    }

    if (localTool) {
      addStep(`Executando: ${this.formatFriendlyToolName(localTool.toolName)}...`);
      cb.onToolCall?.(localTool.toolName, localTool.args);
      if (localTool.toolName === 'capture_screen') {
        if (window.electronAPI) {
          const cap = await window.electronAPI.captureScreen();
          if (cap.success && cap.data?.base64Image) {
            screenImagePart = {
              inlineData: {
                mimeType: 'image/jpeg',
                data: cap.data.base64Image,
              },
            };
            const toolResult = 'Tela capturada; imagem anexada.';
            this.toolContext = toolResult.slice(0, 500);
            toolPrefixMessage = `[Ação do Sistema]: Tela do usuário capturada com sucesso (${cap.data.width}x${cap.data.height}). A imagem da tela está anexada visualmente abaixo para sua análise direta.\n\n`;
            completeStep(undefined, 'Tela capturada');
          } else {
            const toolResult = `Falha ao capturar a tela: ${cap.error}`;
            this.toolContext = toolResult.slice(0, 500);
            toolPrefixMessage = `[Ação do Sistema]: Falha ao capturar a tela: ${cap.error}\n\n`;
            failStep(undefined, cap.error);
          }
        }
      } else {
        // Para search_memory, search_web, search_images, list_directory, scan_workspace_projects
        const toolResult = await this.executeOsTool(localTool.toolName, localTool.args, 'user');
        const maxToolCtx = (localTool?.toolName === 'search_web' || localTool?.toolName === 'search_images' || localTool?.toolName === 'list_directory' || localTool?.toolName === 'list_folder' || localTool?.toolName === 'scan_workspace_projects') ? 4000 : 600;
        this.toolContext = toolResult.slice(0, maxToolCtx);
        toolPrefixMessage = `[Resultado da Ação / Sistema]:\n${toolResult}\n\n`;
        completeStep(undefined, this.formatFriendlyToolName(localTool.toolName));
      }
    }

    try {
      const pendingDoubt = this.getAndClearPendingDoubt();
      if (pendingDoubt && /^(sim|quero|pode|claro|responda|manda|fala|yes)/i.test(merged.trim())) {
        this.toolContext = `${this.toolContext}\n[DÚVIDA AMBIENTE ANTERIOR DO USUÁRIO]: "${pendingDoubt}". Responda-a agora em 2 frases.`.trim();
      }

      const ai = this.geminiKey ? new GoogleGenAI({ apiKey: this.geminiKey }) : null;

      const systemPrompt = this.buildSystemPrompt(merged);
      const history = this.getRecentHistory(merged);
      const contents = [
        ...history.map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
        { role: 'user', parts: [{ text: `${systemPrompt}\n\nFala do usuário: "${merged}"` }, ...(screenImagePart ? [screenImagePart] : [])] },
      ];
      const fallbackText = `${systemPrompt}\n\n[HISTÓRICO]\n${history.map(h => `${h.role === 'user' ? 'Senhor' : 'Jarvis'}: ${h.content}`).join('\n')}\n\nPergunta do usuário: "${merged}"`;

      const modelDecision = await systemOneClient.selectModel(merged);
      const isProg = isProgrammingIntent(merged) || modelDecision.taskProfile === 'code_architecture';
      const isLongContent = isProg || /(?:receita|guia|documento|artigo|relat[oó]rio|redija|escreva|salve|anote|nota|resumo longo|passo a passo|tutorial)/i.test(merged);
      const requestMaxTokens = isProg ? Math.max(4096, 1500) : (isLongContent ? 4096 : (modelDecision.recommendedMaxTokens || 2048));
      const preferredModel = isProg ? (this.apinexCodeModel || modelDecision.primaryModel || 'free/qwen-3.8-max') : modelDecision.primaryModel;

      if (isProg && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('jarvis:set-mode', { detail: { mode: 'hud' } }));
        try { await window.electronAPI?.setWindowMode?.('hud'); } catch {}
      }

      const responseStream = this.getStreamResponse(
        ai,
        contents,
        fallbackText,
        requestMaxTokens,
        preferredModel
      );

      let spokenAnswer = '';
      let sentenceBuffer = '';
      const pendingActions: Array<{ toolName: string; args: Record<string, any> }> = [];

      for await (const chunk of responseStream) {
        if (!isCurrent()) break;
        const text = chunk.text || '';
        if (!text) continue;

        spokenAnswer += text;
        sentenceBuffer += text;
        this.currentSpokenAnswer = spokenAnswer;

        const cleanStreamingText = this.extractActionTags(spokenAnswer).cleanText;
        cb.onToken?.(text, cleanStreamingText);

        // 1) Extrai TAGS COMPLETAS antes do splitter (protege conteúdo multi-linha e markdown)
        const extracted = this.extractActionTags(sentenceBuffer);
        if (extracted.actions.length > 0) {
          pendingActions.push(...extracted.actions);
          sentenceBuffer = extracted.cleanText;
        }

        // 1.5) Se houver bloco de código markdown aberto (``` sem fechamento), retém no buffer antes do splitter TTS
        const codeFencesCount = (sentenceBuffer.match(/```/g) || []).length;
        if (codeFencesCount % 2 === 1) {
          const firstFenceIdx = sentenceBuffer.indexOf('```');
          if (firstFenceIdx > 0) {
            const proseBefore = sentenceBuffer.slice(0, firstFenceIdx).trim();
            if (proseBefore.length > 3) {
              await this.sendTtsChunk(proseBefore, cb, isCurrent, wsPromise);
            }
            sentenceBuffer = sentenceBuffer.slice(firstFenceIdx);
          }
          continue; // Aguarda fechamento do bloco de código
        }

        // 2) Etapa 3.2.2: Se sentenceBuffer contiver tag aberta, envia a prosa anterior imediatamente ao TTS e retém só a tag
        const actionIdx = sentenceBuffer.indexOf('[[ACTION:');
        const toolMatch = sentenceBuffer.match(/<tool[\s>]/i);
        const toolIdx = toolMatch && toolMatch.index !== undefined ? toolMatch.index : -1;
        let tagStartIdx = -1;
        if (actionIdx !== -1 && toolIdx !== -1) {
          tagStartIdx = Math.min(actionIdx, toolIdx);
        } else if (actionIdx !== -1) {
          tagStartIdx = actionIdx;
        } else if (toolIdx !== -1) {
          tagStartIdx = toolIdx;
        }

        if (tagStartIdx !== -1) {
          const proseBefore = sentenceBuffer.slice(0, tagStartIdx).trim();
          if (proseBefore.length > 3) {
            await this.sendTtsChunk(proseBefore, cb, isCurrent, wsPromise);
          }
          sentenceBuffer = sentenceBuffer.slice(tagStartIdx);
          continue; // Retém a tag até seu fechamento
        }

        // 3) Splitter agora só vê texto puro
        const boundaryMatches = [...sentenceBuffer.matchAll(/[.?!](?=\s)|\n/g)];
        if (boundaryMatches.length > 0) {
          const lastBoundary = boundaryMatches[boundaryMatches.length - 1];
          const cutIndex = lastBoundary.index! + 1;
          const completedRaw = sentenceBuffer.slice(0, cutIndex).trim();
          const remainingRaw = sentenceBuffer.slice(cutIndex);

          if (completedRaw.length > 3) {
            await this.sendTtsChunk(completedRaw, cb, isCurrent, wsPromise);
          }
          sentenceBuffer = remainingRaw;
        }
      }

      if (!isCurrent()) {
        if (committedLocal) { // interrompido DEPOIS de falar: salva o parcial
          const { cleanText } = this.extractActionTags(spokenAnswer);
          callbacks.onComplete?.(cleanText.trim() || spokenAnswer.trim(), merged);
        }
        return; // obsoleto antes do commit: silêncio total
      }

      if (!this.activeWs) {
        this.activeWs = await wsPromise;
      }

      // Se o WS expirou durante a execução de uma tool (search_web/memory), reconecta
      // antes de enviar o primeiro chunk — evita perder streaming e cair no REST.
      if (!this.activeWs && isCurrent() && !this.isAborted) {
        console.log('[Jarvis] WS expirou durante tool — reconectando para streaming...');
        this.activeWs = await this.connectElevenLabsWs(cb, isCurrent);
      }

      const finalExtracted = this.extractActionTags(sentenceBuffer);
      if (finalExtracted.actions.length > 0) {
        pendingActions.push(...finalExtracted.actions);
      }
      const finalCleanSentenceRaw = finalExtracted.cleanText.trim();
      const finalCleanSentence = this.sanitizeForTts(finalCleanSentenceRaw);
      if (finalCleanSentence !== finalCleanSentenceRaw) {
        console.log('[TTS WS] original:', finalCleanSentenceRaw.slice(0, 120), '| sanitizado:', finalCleanSentence.slice(0, 120));
      }
      if (finalCleanSentence && this.activeWs?.readyState === WebSocket.OPEN) {
        this.activeWs.send(
          JSON.stringify({
            text: `${finalCleanSentence} `,
            try_trigger_generation: true,
            flush: true,
          })
        );
      }

      if (this.activeWs?.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ text: '' }));
      }

      // Executa ações extraídas com rastreamento real de erros (H4)
      const toolErrors: Array<{ toolName: string; error: string }> = [];
      const executedResults: Array<{ toolName: string; message: string; ok: boolean }> = [];
      for (const act of pendingActions) {
        addStep(`Executando: ${this.formatFriendlyToolName(act.toolName)}...`);
        cb.onToolCall?.(act.toolName, act.args);
        const result = await this.executeOsTool(act.toolName, act.args);
        if (this.isToolFailure(result)) {
          failStep(undefined, result.message || String(result));
          console.error(`[Jarvis Tool Error] ${act.toolName} falhou:`, result);
          toolErrors.push({ toolName: act.toolName, error: result.message || String(result) });
        } else if (result?.message) {
          completeStep(undefined, this.formatFriendlyToolName(act.toolName));
          executedResults.push({ toolName: act.toolName, message: result.message, ok: true });
        }
      }

      // Executa ações emitidas por tags válidas
      const extractedFinal = this.extractActionTags(spokenAnswer);
      const { cleanText: cleanSpoken, actions, hasUnclosedTag, unclosedTagSnippet } = extractedFinal;

      // Se a geração terminou com tag aberta, tratar como falha por truncamento e verbalizar (Etapa 3.1.2)
      if (hasUnclosedTag) {
        console.warn('[Jarvis Truncation Warning] Geração terminou com tag de ação aberta:', unclosedTagSnippet);
        toolErrors.push({
          toolName: 'geração',
          error: 'resposta truncada antes do fechamento da tag de ação',
        });
      }

      const executedInStreamAudio = new Set(pendingActions.map(a => `${a.toolName}:${JSON.stringify(a.args)}`));
      for (const act of actions) {
        if (!executedInStreamAudio.has(`${act.toolName}:${JSON.stringify(act.args)}`)) {
          addStep(`Executando: ${this.formatFriendlyToolName(act.toolName)}...`);
          cb.onToolCall?.(act.toolName, act.args);
          const result = await this.executeOsTool(act.toolName, act.args);
          if (this.isToolFailure(result)) {
            failStep(undefined, result.message || String(result));
            console.error(`[Jarvis Tool Error] ${act.toolName} falhou:`, result);
            toolErrors.push({ toolName: act.toolName, error: result.message || String(result) });
          } else if (result?.message) {
            completeStep(undefined, this.formatFriendlyToolName(act.toolName));
            executedResults.push({ toolName: act.toolName, message: result.message, ok: true });
          }
        }
      }

      // Guardião Universal de Promessas Verbais (Hotfix 7.1)
      const allExecutedToolsAudio = new Set([
        ...pendingActions.map(a => a.toolName),
        ...actions.map(a => a.toolName),
        ...executedResults.map(r => r.toolName),
      ]);
      const guardedTool = this.detectGuardedToolFromPromise(merged, spokenAnswer);
      if (guardedTool && !allExecutedToolsAudio.has(guardedTool.toolName)) {
        console.log(`[Guardião Universal Audio] Ação prometida verbalmente sem emissão de tag: ${guardedTool.toolName}. Executando...`);
        addStep(`Executando ação prometida: ${this.formatFriendlyToolName(guardedTool.toolName)}...`);
        cb.onToolCall?.(guardedTool.toolName, guardedTool.args);
        const guardRes = await this.executeOsTool(guardedTool.toolName, guardedTool.args, 'user');
        if (this.isToolFailure(guardRes)) {
          failStep(undefined, guardRes.message || String(guardRes));
          toolErrors.push({ toolName: guardedTool.toolName, error: guardRes.message || String(guardRes) });
        } else if (guardRes?.message) {
          completeStep(undefined, guardRes.message.slice(0, 80));
          executedResults.push({ toolName: guardedTool.toolName, message: guardRes.message, ok: true });
        }
      }

      // 2º Passo Obrigatório do Loop ReAct (Hotfix 7.1)
      const QUERY_TOOLS = new Set([
        'list_directory',
        'list_folder',
        'read_file',
        'search_web',
        'fetch_url',
        'search_memory',
        'search_notes',
        'list_notes',
        'list_reminders',
        'scan_workspace_projects',
        'inspect_project_summary',
        'get_active_window',
        'read_logs',
        'runtime_status',
        'diagnose_last_failure',
      ]);

      const hasQueryTool = executedResults.some(r => QUERY_TOOLS.has(r.toolName));
      const isShortIntro = cleanSpoken.length < 220 && /(?:vou|indo|irei|j[aá]\s+vou|deixe-me|aguarde|verificando|buscando|listando|consultando|pesquisando)/i.test(cleanSpoken);
      const userRequestedInfo = /(?:liste|mostre|quais|o que|como|onde|quanto|quem|busque|procure|verifique|organize|filtre|começando|comece)/i.test(merged);

      const needsReactStep2 = (hasQueryTool || isShortIntro || userRequestedInfo) && executedResults.some(r => r.ok);

      let outputSpoken = cleanSpoken;

      if (needsReactStep2 && isCurrent()) {
        addStep('Organizando resultados e preparando resposta...', 'Sintetizando informações obtidas pelo sistema');
        const reactRes = await this.executeReactStep2(
          merged,
          cleanSpoken,
          executedResults,
          history,
          systemPrompt,
          requestMaxTokens,
          preferredModel,
          ai,
          cb,
          isCurrent,
          wsPromise
        );
        outputSpoken = reactRes.text;
        completeStep(undefined, 'Resposta entregue ao Senhor');
      } else {
        if (!outputSpoken.trim() && executedResults.length > 0) {
          outputSpoken = executedResults.map(r => r.message).join(' ').trim();
        }
        if (!outputSpoken.trim()) {
          outputSpoken = this.extractActionTags(spokenAnswer).cleanText.trim();
        }
        if (!outputSpoken.trim() && (actions.length > 0 || pendingActions.length > 0 || executedResults.length > 0)) {
          const firstAct = actions[0] || pendingActions[0];
          const toolName = firstAct ? firstAct.toolName : executedResults[0]?.toolName;
          outputSpoken = `Comando ${toolName} executado com sucesso, senhor.`;
        }
        if (!cleanSpoken.trim() && outputSpoken.trim()) {
          cb.onToken?.(outputSpoken, outputSpoken);
        }

        if (toolErrors.length > 0) {
          const firstErr = toolErrors[0];
          const errorFeedback = this.formatFriendlyToolError(firstErr.toolName, firstErr.error);
          console.warn(`[Jarvis Tool Failure Verbalization] ${errorFeedback}`);
          outputSpoken = cleanSpoken ? `${cleanSpoken} (${errorFeedback})` : errorFeedback;

          if (isCurrent()) {
            await this.speakTextFallback(errorFeedback, cb);
          }
        } else {
          // Fallback para REST somente se o WebSocket da ElevenLabs não estiver conectado
          const textToSpeak = cleanSpoken.trim() || outputSpoken.trim();
          if (isCurrent() && (!this.activeWs || this.activeWs.readyState !== WebSocket.OPEN) && textToSpeak) {
            await this.speakTextFallback(textToSpeak, cb);
          }
        }
      }

      completeStep();
      cb.onStep?.([...steps]);

      if (!isCurrent()) return;

      // Etapa 3.2.4: Guardar só a saída do modelo sem tags (cleanModelSpokenAudio), nunca fullText/toolPrefixMessage;
      // não sobrescrever um search_result pela fala curta de confirmação
      const cleanModelSpokenAudio = this.extractActionTags(spokenAnswer).cleanText.trim();
      const existingLastAudio = workingMemory.getLastContent();
      const isExistingSearchResultAudio = existingLastAudio?.type === 'search_result';

      const noteAction = actions.find(a => a.toolName === 'save_note');
      if (noteAction && noteAction.args?.content) {
        workingMemory.setLastContent(noteAction.args.content, {
          title: noteAction.args.title,
          kind: noteAction.args.kind || 'note',
          type: 'generated_content',
        });
      } else if (!isExistingSearchResultAudio && cleanModelSpokenAudio.length >= 100) {
        const isRecipeOrDoc = /receita|ingrediente|preparo|modo de fazer|passo a passo|código|instrução|tutorial/i.test(cleanModelSpokenAudio);
        if (isRecipeOrDoc || cleanModelSpokenAudio.length >= 250) {
          workingMemory.setLastContent(cleanModelSpokenAudio, {
            title: merged.slice(0, 40),
            kind: isRecipeOrDoc ? 'recipe' : 'note',
            type: 'generated_content',
          });
        }
      }

      const cleanSafeFinal = outputSpoken.trim() || this.extractActionTags(spokenAnswer).cleanText.trim();
      const transcriptForMemory = merged;
      memoryCompressor.ingestInteraction(transcriptForMemory, cleanSafeFinal);
      callbacks.onComplete?.(cleanSafeFinal, merged);
      this.segments = [];

      // Fallback de segurança: só chama onAudioEnd se nenhum áudio foi recebido e o player não está tocando
      setTimeout(() => {
        if (this.receivedAudioChunks === 0 && !this.audioPlayer.playing && isCurrent()) {
          cb.onAudioEnd?.();
        }
      }, 6000);
    } catch (error: any) {
      if (!isCurrent()) return;
      console.error('[Jarvis] Erro no stream de áudio:', error);
      cb.onError?.(error?.message || String(error));
      await this.speakOfflineAlert(cb);
    }
  }

  /**
   * Suporte para síntese via Fish Audio (reproduz com visualização dinâmica no orbe)
   */
  public async speakWithFishAudio(text: string, callbacks?: StreamCallbacks, voiceReferenceId?: string): Promise<boolean> {
    await this.loadKeys();
    const fishKey = this.fishAudioKey || process.env.FISH_AUDIO_API_KEY;
    const refId = voiceReferenceId || this.fishAudioVoiceId || process.env.FISH_AUDIO_VOICE_ID;
    if (!fishKey || !text.trim()) return false;

    try {
      this.audioPlayer.init();
      if (callbacks?.onAudioEnd) {
        this.audioPlayer.setOnEnd(callbacks.onAudioEnd);
      }
      if (callbacks?.onAudioStart) callbacks.onAudioStart();

      const sanitizedText = this.sanitizeForTts(text.trim());
      console.log('[TTS Fish] original:', text.trim().slice(0, 120), '| sanitizado:', sanitizedText.slice(0, 120));

      const response = await fetch('https://api.fish.audio/v1/tts', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${fishKey}`,
          'Content-Type': 'application/json',
          'model': 's2.1-pro-free',
        },
        body: JSON.stringify({
          text: sanitizedText,
          reference_id: refId,
          format: 'mp3',
        }),
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        console.warn(`[Jarvis Fish Audio] Erro ${response.status}:`, errorBody);
        if (response.status === 402) {
          console.warn('[Jarvis Fish Audio] Status 402: Insufficient API credit. Recarregue créditos de API em https://fish.audio/app/developers para utilizar a voz da Fish Audio.');
        }
        return false;
      }

      const audioBlob = await response.blob();
      const success = await this.audioPlayer.playAudioBlob(audioBlob);
      return success;
    } catch (e) {
      console.warn('[Jarvis Fish Audio] Erro ao reproduzir:', e);
      return false;
    }
  }
}

export const jarvisStreamService = new JarvisStreamService();
