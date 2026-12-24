import { voiceChoice } from './voiceChoice';
import { vaults } from './vaults';
import { voiceStyle, assistantPersona } from './assistantPersona';
import { extractHoloCues, hologramEngine } from './hologramEngine';

export interface TtsStreamCallbacks {
  onAudioStart?: () => void;
  onAudioEnd?: () => void;
  onError?: (error: any) => void;
}

export interface TtsSinkConfig {
  hasOpenRouterTts?: boolean;
  preferLocalPocketTts?: boolean;
  audioPlayer?: {
    init: () => void;
    beginStream?: () => void;
    playPcmChunk?: (pcm:string)=>Promise<boolean | void>;
    playAudioBlob: (blob: Blob) => Promise<boolean>;
    waitForCurrentPlaybackEnd?: () => Promise<void>;
    stopAll?: () => void;
    setOnEnd: (cb: () => void) => void;
    markStreamFinished?: () => void;
    playing?: boolean;
  };
}

export const TTS_TRIP_STORAGE_KEYS = {
  openrouter: 'jarvis_tts_trip_openrouter',
} as const;

export type TtsCloudProvider = keyof typeof TTS_TRIP_STORAGE_KEYS;

export type TtsPlaybackProvider =
  | 'openrouter'
  | 'fish_audio'
  | 'elevenlabs'
  | 'cheaperinference'
  | 'openrouter_s2_pro'
  | 'cheaper_s3_pro'
  | 'pocket_tts'
  | 'pocket-tts'
  | 'none';

export interface TtsPlaybackResult {
  success: boolean;
  provider: TtsPlaybackProvider;
  profileId?: string;
  profileName?: string;
  providerLabel?: string;
  model?: string;
  voiceUsed?: string;
  voiceLabel?: string;
  voiceMode?: 'cloned' | 'preset' | 'voice_id';
  fallbackUsed?: boolean;
  latencyMs?: number;
  durationMs?: number;
  openRouterError?: string;
  pocketError?: string;
  error?: string;
}

/**
 * Converte inteiros em texto por extenso em português (0 a 999.999.999)
 */
export function numeroPorExtenso(n: number): string {
  if (n === 0) return 'zero';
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
    return rest === 0 ? centenas[c] : `${centenas[c]} e ${numeroPorExtenso(rest)}`;
  }
  if (n < 1000000) {
    const mil = Math.floor(n / 1000);
    const rest = n % 1000;
    const milStr = mil === 1 ? 'mil' : `${numeroPorExtenso(mil)} mil`;
    return rest === 0 ? milStr : `${milStr} e ${numeroPorExtenso(rest)}`;
  }
  if (n < 1000000000) {
    const mi = Math.floor(n / 1000000);
    const rest = n % 1000000;
    const miStr = mi === 1 ? 'um milhão' : `${numeroPorExtenso(mi)} milhões`;
    return rest === 0 ? miStr : `${miStr} e ${numeroPorExtenso(rest)}`;
  }
  return String(n);
}

/**
 * Parseia um valor monetário em texto para { reais, cents }
 */
export function parseMonetario(numStr: string): { reais: number; cents: number } {
  const s = (numStr || '').trim();
  if (!s) return { reais: 0, cents: 0 };

  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) {
    const [i, d] = s.split(',');
    return {
      reais: parseInt(i.replace(/\./g, ''), 10) || 0,
      cents: d ? parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0 : 0,
    };
  }
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) {
    const [i, d] = s.split('.');
    return {
      reais: parseInt(i.replace(/,/g, ''), 10) || 0,
      cents: d ? parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0 : 0,
    };
  }
  if (/^\d+,\d{1,2}$/.test(s)) {
    const [i, d] = s.split(',');
    return {
      reais: parseInt(i, 10) || 0,
      cents: parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0,
    };
  }
  if (/^\d+\.\d+$/.test(s)) {
    const [i, d] = s.split('.');
    if (d.length === 3) {
      return { reais: parseInt(i + d, 10) || 0, cents: 0 };
    }
    return {
      reais: parseInt(i, 10) || 0,
      cents: parseInt(d.padEnd(2, '0').slice(0, 2), 10) || 0,
    };
  }
  return { reais: parseInt(s.replace(/[.,]/g, ''), 10) || 0, cents: 0 };
}

/**
 * Sanitiza texto para síntese de voz (TTS)
 * Normaliza moedas R$, horários HH:MM, números extensos, e substitui blocos de código por resumo elegante.
 */
export function sanitizeForTts(text: string): string {
  if (!text) return '';
  let out = text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think\b[^>]*>[\s\S]*$/gi, ' ')
    .replace(/<\/think>/gi, ' ')
    .replace(/<holo\b[^>]*>[\s\S]*?<\/holo>/gi, ' ')
    .replace(/<holo\b[^>]*>[\s\S]*$/gi, ' ')
    .replace(/<\/holo>/gi, ' ');

  out = out.replace(/R\$\s*([\d.,]+)/g, (_m, numStr) => {
    const { reais, cents } = parseMonetario(numStr);
    const reaisStr = reais === 1 ? '1 real' : `${numeroPorExtenso(reais)} reais`;
    if (cents === 0) return reaisStr;
    const centsStr = cents === 1 ? '1 centavo' : `${numeroPorExtenso(cents)} centavos`;
    if (reais === 0) return centsStr;
    return `${reaisStr} e ${centsStr}`;
  });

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

  out = out.replace(/\b(\d{1,2})h(\d{2})?\b/gi, (_m, h, m) => {
    const hh = parseInt(h, 10);
    const hStr = hh === 1 ? '1 hora' : `${hh} horas`;
    if (!m) return hStr;
    const mm = parseInt(m, 10);
    if (mm === 0) return `${hStr} em ponto`;
    const mStr = mm === 1 ? '1 minuto' : `${mm} minutos`;
    return `${hStr} e ${mStr}`;
  });

  out = out.replace(/\b(\d{1,3})((?:\.\d{3})+)(?![.\d])/g, (match, first, rest, offset, str) => {
    const before = (str as string).slice(Math.max(0, offset - 40), offset);
    if (/(?:n[º°o]|#|decreto|lei|portaria|artigo|art\.|item|processo|cep|cpf|cnpj|rg)\s*$/i.test(before)) {
      return match;
    }
    return first + rest.replace(/\./g, '');
  });

  out = out.replace(/\b(\d+)\.(\d{1,3})(?!\d)(?!\.\d)/g, (_m, intPart, decPart) => {
    return `${intPart} vírgula ${decPart}`;
  });

  out = out.replace(/\b(\d+),(\d{1,3})(?!\d)/g, (_m, intPart, decPart) => {
    return `${intPart} vírgula ${decPart}`;
  });

  out = out.replace(/\b(\d{4,})\b/g, (match, numStr, offset, str) => {
    const before = (str as string).slice(Math.max(0, offset - 40), offset);
    const after = (str as string).slice(offset + match.length, offset + match.length + 10);

    if (/(?:n[º°o]|#|decreto|lei|portaria|artigo|art\.|item|vers[ãa]o|v\.|rev\.|p[áa]g\.|p[áa]gina|cep|cpf|cnpj|rg|processo|id|ordem|nota|fiscal|protocolo)\s*$/i.test(before)) {
      return numStr;
    }
    if (/^\s*\/\s*\d/.test(after) || /\/\s*$/.test(before)) return numStr;

    const n = parseInt(numStr, 10);
    if (!isNaN(n) && n >= 1000 && n < 1000000000) return numeroPorExtenso(n);
    return numStr;
  });

  out = out.replace(/([a-zA-ZÀ-ÿ0-9])\s*:\s*([a-zA-ZÀ-ÿ0-9])/g, '$1, $2');

  out = out.replace(/```[a-zA-Z0-9_\-]*\n[\s\S]*?```/g, ' O código correspondente foi exibido no painel, senhor. ');
  out = out.replace(/```[\s\S]*?```/g, ' O código correspondente foi exibido no painel, senhor. ');
  out = out.replace(/`([^`]+)`/g, '$1');

  return out.trim();
}

/**
 * TtsSink (Etapa 14.5 — Saneamento de Áudio Sem Fallbacks Ocultos)
 *
 * Únicos 2 motores permitidos:
 * 1. OpenRouter (fish-audio/s2.1-pro-free:free)
 * 2. Kyutai Pocket TTS local (http://127.0.0.1:8030/tts, modelo portuguese_24l)
 *
 * Ordem configurável por PREFER_LOCAL_POCKET_TTS:
 * - PREFER_LOCAL_POCKET_TTS === 'true': 1º Pocket TTS (8030) -> 2º OpenRouter Fish S2.1 Pro Free
 * - Caso contrário:                     1º OpenRouter Fish S2.1 Pro Free -> 2º Pocket TTS (8030)
 *
 * Se ambos falharem, NENHUM fallback oculto (Piper, SAPI, ElevenLabs, SpeechSynthesis) é acionado.
 */
/**
 * Estado global de fala ativa entre instâncias de TtsSink para bloqueio estrito do microfone no WakeWordService.
 */
let globalActiveSpeakingCount = 0;
let globalLastTtsEndedAt = 0;

export function isAnyTtsSpeaking(): boolean {
  return globalActiveSpeakingCount > 0;
}

export function getLastTtsEndedAt(): number {
  return globalLastTtsEndedAt;
}

/**
 * Divide respostas longas (> 350 chars) em blocos maiores (>= 180 chars ou parágrafos inteiros)
 * para reprodução sequencial sem picotar frases curtas.
 * Respostas curtas (<= 350 chars) seguem em 1 único áudio contínuo.
 */
export function splitIntoPlaybackSentences(text: string): string[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  if (trimmed.length <= 350) return [trimmed];

  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rawParts: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= 350) {
      rawParts.push(para);
    } else {
      const sentences = para
        .split(/(?<=[.!?…])\s+/)
        .map((p) => p.trim())
        .filter(Boolean);
      rawParts.push(...sentences);
    }
  }

  if (rawParts.length <= 1) return [trimmed];

  const merged: string[] = [];
  for (const part of rawParts) {
    if (merged.length > 0 && merged[merged.length - 1].length < 180) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

export class TtsSink {
  private config: TtsSinkConfig;
  private openRouterDisabledUntil = 0;
  private openRouterTripReason = '';
  private openRouterConsecutiveTransientFailures = 0;
  private lastPlaybackResult: TtsPlaybackResult | null = null;
  public audibleText = '';
  private contextId?: string;
  public diagnosticId?: string;
  private playbackGeneration = 0;
  private activeHtmlAudio: HTMLAudioElement | null = null;
  private speaking = false;
  private lastSpeakingEndedAt = 0;
  private finishHtmlAudio: ((ok: boolean) => void) | null = null;

  constructor(config?: TtsSinkConfig) {
    this.config = config || {};
    this.syncTripsFromStorage();
  }

  private setSpeakingState(next: boolean) {
    if (this.speaking === next) return;
    this.speaking = next;
    if (next) {
      globalActiveSpeakingCount += 1;
    } else {
      globalActiveSpeakingCount = Math.max(0, globalActiveSpeakingCount - 1);
      const now = Date.now();
      this.lastSpeakingEndedAt = now;
      globalLastTtsEndedAt = now;
    }
  }

  public isSpeaking(): boolean {
    return this.speaking || this.activeHtmlAudio !== null || this.config.audioPlayer?.playing === true;
  }

  public getLastSpeakingEndedAt(): number {
    return Math.max(this.lastSpeakingEndedAt, globalLastTtsEndedAt);
  }

  public stop(reason = 'manual_stop') {
    console.warn('[TTS][STOP]', reason, new Error().stack?.split('\n')[2]);
    this.playbackGeneration += 1;
    if (this.contextId) window.electronAPI?.cancelOrbTts?.(this.contextId);
    this.contextId=undefined;
    this.setSpeakingState(false);
    hologramEngine.onInterrupted();
    this.finishHtmlAudio?.(false);
    if (typeof window !== 'undefined') window.electronAPI?.cancelLocalTts?.();
    this.config.audioPlayer?.stopAll?.();
  }

  public interrupt(reason = 'manual_interrupt') {
    this.stop(reason);
  }

  public updateConfig(newConfig: Partial<TtsSinkConfig>) {
    this.config = { ...this.config, ...newConfig };
  }

  private readStorageTrip(key: string): { until: number; reason: string } {
    try {
      if (typeof localStorage === 'undefined') return { until: 0, reason: '' };
      const raw = localStorage.getItem(key);
      if (!raw) return { until: 0, reason: '' };
      if (/^\d+$/.test(raw.trim())) {
        const ts = Number(raw.trim());
        if (Date.now() >= ts) {
          localStorage.removeItem(key);
          return { until: 0, reason: '' };
        }
        return { until: ts, reason: 'Circuit breaker ativo' };
      }
      const parsed = JSON.parse(raw);
      const until = Number(parsed?.disabledUntil || parsed?.until || 0);
      if (!until || Date.now() >= until) {
        localStorage.removeItem(key);
        return { until: 0, reason: '' };
      }
      return { until, reason: String(parsed?.reason || 'Circuit breaker ativo') };
    } catch {
      return { until: 0, reason: '' };
    }
  }

  private writeStorageTrip(key: string, disabledUntil: number, reason: string) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(
        key,
        JSON.stringify({
          disabledUntil,
          reason,
          trippedAt: Date.now(),
        })
      );
    } catch {}
  }

  private syncTripsFromStorage() {
    const orTrip = this.readStorageTrip(TTS_TRIP_STORAGE_KEYS.openrouter);
    if (orTrip.until > this.openRouterDisabledUntil) {
      this.openRouterDisabledUntil = orTrip.until;
      this.openRouterTripReason = orTrip.reason;
    }
  }

  public tripProvider(provider: TtsCloudProvider, minutes = 60, reason = 'Quota/Auth error') {
    const until = Date.now() + Math.max(1, minutes) * 60 * 1000;
    if (provider === 'openrouter') {
      this.openRouterDisabledUntil = until;
      this.openRouterTripReason = reason;
      this.writeStorageTrip(TTS_TRIP_STORAGE_KEYS.openrouter, until, reason);
      console.warn(`[TtsSink Circuit Breaker] OpenRouter TTS desabilitado temporariamente por ${minutes}min: ${reason}`);
    }
  }

  public disableOpenRouterTemporarily(reason: string, minutes = 2) {
    this.tripProvider('openrouter', minutes, reason);
  }

  public isOpenRouterAvailable(): boolean {
    const stored = this.readStorageTrip(TTS_TRIP_STORAGE_KEYS.openrouter);
    if (stored.until > this.openRouterDisabledUntil) {
      this.openRouterDisabledUntil = stored.until;
      this.openRouterTripReason = stored.reason;
    }
    return Date.now() >= this.openRouterDisabledUntil;
  }

  public resetCircuitBreakers() {
    this.openRouterDisabledUntil = 0;
    this.openRouterTripReason = '';
    this.openRouterConsecutiveTransientFailures = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(TTS_TRIP_STORAGE_KEYS.openrouter);
      }
    } catch {}
  }

  public isPocketTtsPreferred(): boolean {
    if (typeof this.config.preferLocalPocketTts === 'boolean') {
      return this.config.preferLocalPocketTts;
    }
    if (typeof process !== 'undefined' && process.env) {
      return String(process.env.PREFER_LOCAL_POCKET_TTS).toLowerCase() === 'true';
    }
    return false;
  }

  public getLastPlaybackResult(): TtsPlaybackResult | null {
    return this.lastPlaybackResult;
  }

  private base64ToBlob(audioBase64: string, mimeType: string): Blob {
    const byteChars = atob(audioBase64);
    const byteNumbers = new Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) {
      byteNumbers[i] = byteChars.charCodeAt(i);
    }
    return new Blob([new Uint8Array(byteNumbers)], { type: mimeType || 'audio/mpeg' });
  }

  /**
   * Decodifica áudio base64 (MP3 ou WAV), reproduz sequencialmente e aguarda o término real antes da próxima frase.
   * Quando usa HTMLAudioElement, revoga URL.revokeObjectURL apenas após 'ended' ou 'error'.
   */
  private async playAudioSequentialChunk(
    audioBase64: string,
    mimeType: string,
    generation: number,
    callbacks: TtsStreamCallbacks | undefined,
    emitAudioStartOnce: () => void,
    dispatchAudioEndOnce: () => void,
    isFinalChunk: boolean
  ): Promise<boolean> {
    if (generation !== this.playbackGeneration) return false;
    let audioBlob: Blob | null = this.base64ToBlob(audioBase64, mimeType);
    audioBase64 = '';
    if (!audioBlob || audioBlob.size === 0) {
      console.error(`[TTS][Player] Blob de áudio decodificado está vazio (0 bytes, mimeType=${mimeType}).`);
      return false;
    }

    if (this.config.audioPlayer) {
      const playback = this.config.audioPlayer.playAudioBlob(audioBlob);
      audioBlob = null;
      const played = await playback;
      if (!played || generation !== this.playbackGeneration) {
        return false;
      }
      emitAudioStartOnce();

      if (typeof this.config.audioPlayer.waitForCurrentPlaybackEnd === 'function') {
        await this.config.audioPlayer.waitForCurrentPlaybackEnd();
      }

      if (generation !== this.playbackGeneration) return false;
      if (isFinalChunk) {
        this.config.audioPlayer.markStreamFinished?.();
        const hasWebAudioContext =
          typeof window !== 'undefined' &&
          Boolean((window as any).AudioContext || (window as any).webkitAudioContext);
        if (this.config.audioPlayer.playing !== true || !hasWebAudioContext) {
          dispatchAudioEndOnce();
        }
      }
      return true;
    }

    if (typeof Audio !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return await new Promise<boolean>((resolve) => {
        if (!audioBlob) { resolve(false); return; }
        let objectUrl: string | null = URL.createObjectURL(audioBlob);
        audioBlob = null;
        const audio = new Audio(objectUrl);
        this.activeHtmlAudio = audio;
        let settled = false;

        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          if (this.activeHtmlAudio === audio) {
            this.activeHtmlAudio = null;
          }
          this.finishHtmlAudio = null;
          audio.onended = null;
          audio.onerror = null;
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = null;
          if (isFinalChunk && generation === this.playbackGeneration) {
            dispatchAudioEndOnce();
          }
          resolve(ok);
        };

        this.finishHtmlAudio = finish;
        audio.onended = () => finish(true);
        audio.onerror = () => finish(false);

        audio.play().then(() => {
          if (!settled && generation === this.playbackGeneration) emitAudioStartOnce();
        }).catch((playErr: any) => {
          console.error('[TTS][Player] Falha ao iniciar reprodução no HTMLAudioElement:', playErr?.message || playErr);
          finish(false);
        });
      });
    }

    emitAudioStartOnce();
    if (isFinalChunk) {
      dispatchAudioEndOnce();
    }
    return true;
  }

  private async synthesizeOpenRouterChunk(
    sanitized: string
  ): Promise<{
    provider?: 'openrouter_s2_pro' | 'cheaper_s3_pro';
    model?: string;
    voiceId?: string;
    voiceMode?: 'cloned' | 'preset';
    fallbackFrom?: { provider: string; status: number; reason: string };
    ok: boolean;
    audioBase64?: string;
    mimeType: string;
    latencyMs: number;
    errorReason: string;
  }> {
    if (this.config.hasOpenRouterTts === false) {
      return { ok: false, mimeType: 'audio/mpeg', latencyMs: 0, errorReason: 'hasOpenRouterTts=false (chave ausente ou desativada)' };
    }
    if (!this.isOpenRouterAvailable()) {
      return {
        ok: false,
        mimeType: 'audio/mpeg',
        latencyMs: 0,
        errorReason: `circuit breaker ativo (${this.openRouterTripReason || 'cooldown recente'})`,
      };
    }

    const api = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
    if (typeof api?.speakOpenRouterTts !== 'function') {
      return { ok: false, mimeType: 'audio/mpeg', latencyMs: 0, errorReason: 'bridge IPC speakOpenRouterTts indisponível' };
    }

    try {
      const tOr0 = Date.now();
      const orRes = await api.speakOpenRouterTts(sanitized, {
        personaStyle: voiceStyle(assistantPersona()), allowPreset: voiceChoice.snapshot().allowPreset,
      });
      const cloned = Boolean(orRes?.success && orRes.voiceMode === 'cloned');
      voiceChoice.update({
        unavailable: !cloned,
        availablePreset: Boolean(orRes?.presetAvailable || orRes?.provider === 'cheaper_s3_pro'),
      });
      if (orRes?.error === 'jarvis_voice_unavailable') {
        // Main owns the cooldown. Allow immediate opt-in without a second circuit breaker.
        return { ok: false, mimeType: 'audio/mpeg', latencyMs: Date.now() - tOr0, errorReason: orRes.error };
      }
      if (orRes?.success && orRes?.audioBase64) {
        this.openRouterConsecutiveTransientFailures = 0;
        const synthLatency = orRes.latencyMs ?? orRes.durationMs ?? (Date.now() - tOr0);
        return {
          ok: true,
          provider: orRes.provider,
          model: orRes.model,
          voiceId: orRes.voiceId,
          voiceMode: orRes.voiceMode ?? (orRes.voiceCloneUsed ? 'cloned' : 'preset'),
          fallbackFrom: orRes.fallbackFrom,
          audioBase64: orRes.audioBase64,
          mimeType: orRes.mimeType || 'audio/mpeg',
          latencyMs: synthLatency,
          errorReason: '',
        };
      }

      const status = Number(orRes?.status || 0);
      const errMsg = String(orRes?.error || 'resposta vazia ou inválida').trim();
      if (status === 401 || status === 402 || /unauthorized|payment|credit|balance/i.test(errMsg)) {
        this.openRouterConsecutiveTransientFailures = 0;
        this.tripProvider('openrouter', 60, `HTTP ${status}: ${errMsg.slice(0, 100)}`);
      } else if (status === 429 || /rate|limit/i.test(errMsg)) {
        this.openRouterConsecutiveTransientFailures = 0;
        this.tripProvider('openrouter', 2, `HTTP ${status}: ${errMsg.slice(0, 100)}`);
      } else if (status === 502 || status === 503 || status === 504 || /timeout|abort/i.test(errMsg)) {
        this.openRouterConsecutiveTransientFailures += 1;
        if (this.openRouterConsecutiveTransientFailures >= 2) {
          this.openRouterConsecutiveTransientFailures = 0;
          this.tripProvider('openrouter', 2, `HTTP ${status}: ${errMsg.slice(0, 100)}`);
        } else {
          console.warn(
            `[TTS][OpenRouter] Timeout/erro transitório 1/2 (circuit breaker preservado): HTTP ${status}: ${errMsg.slice(0, 100)}`
          );
        }
      }
      const formatted = status ? `HTTP ${status}: ${errMsg}` : errMsg;
      console.error(`[TTS][OpenRouter] FALHA: ${formatted}`);
      return { ok: false, mimeType: 'audio/mpeg', latencyMs: 0, errorReason: formatted };
    } catch (orErr: any) {
      const formatted = orErr?.message || String(orErr);
      console.error(`[TTS][OpenRouter] FALHA: ${formatted}`);
      this.openRouterConsecutiveTransientFailures += 1;
      if (this.openRouterConsecutiveTransientFailures >= 2) {
        this.openRouterConsecutiveTransientFailures = 0;
        this.tripProvider('openrouter', 2, formatted);
      } else {
        console.warn(`[TTS][OpenRouter] Exceção transitória 1/2 (circuit breaker preservado): ${formatted}`);
      }
      return { ok: false, mimeType: 'audio/mpeg', latencyMs: 0, errorReason: formatted };
    }
  }

  private async synthesizePocketChunk(
    sanitized: string
  ): Promise<{ ok: boolean; audioBase64?: string; mimeType: string; voiceUsed?: string; latencyMs: number; errorReason: string }> {
    const api = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
    const invokePocket =
      typeof api?.speakPocketTts === 'function'
        ? api.speakPocketTts
        : typeof api?.speakLocalTts === 'function'
        ? api.speakLocalTts
        : null;

    if (!invokePocket) {
      return { ok: false, mimeType: 'audio/wav', latencyMs: 0, errorReason: 'bridge IPC speakPocketTts indisponível' };
    }

    try {
      const tPocket0 = Date.now();
      const pocketRes = await invokePocket(sanitized);
      if (pocketRes?.success && pocketRes?.audioBase64) {
        const synthLatency = pocketRes.latencyMs ?? pocketRes.durationMs ?? (Date.now() - tPocket0);
        return {
          ok: true,
          audioBase64: pocketRes.audioBase64,
          mimeType: pocketRes.mimeType || 'audio/wav',
          voiceUsed: pocketRes.voiceModelUsed || 'portuguese_24l',
          latencyMs: synthLatency,
          errorReason: '',
        };
      }

      const errReason = String(pocketRes?.error || 'servidor offline ou resposta vazia em 127.0.0.1:8030/tts');
      return { ok: false, mimeType: 'audio/wav', latencyMs: 0, errorReason: errReason };
    } catch (pocketErr: any) {
      const errReason = pocketErr?.message || String(pocketErr);
      console.error(`[TTS][Pocket] FALHA: ${errReason}`);
      return { ok: false, mimeType: 'audio/wav', latencyMs: 0, errorReason: errReason };
    }
  }

  private async synthesizeChunkWithPolicy(
    sentence: string,
    preferPocket: boolean,
    generation: number
  ): Promise<{
    ok: boolean;
    provider: TtsPlaybackProvider;
    profileId?: string;
    profileName?: string;
    providerLabel?: string;
    model?: string;
    voiceUsed?: string;
    voiceLabel?: string;
    voiceMode?: 'cloned' | 'preset' | 'voice_id';
    fallbackUsed?: boolean;
    audioBase64?: string;
    mimeType: string;
    latencyMs: number;
    openRouterError: string;
    pocketError: string;
  }> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;

    // Caminho unificado por perfis locais (Voz principal + Fallback opcional explícito)
    if (typeof api?.ttsSpeak === 'function') {
      try {
        const vaultId = vaults.active.vault_id;
        const res = await api.ttsSpeak(sentence, {
          personaStyle: voiceStyle(assistantPersona()),
        });
        if (res?.success && res.audioBase64) {
          voiceChoice.update({
            unavailable: false,
            lastError: null,
            lastUsed: {
              vaultId,
              profileId: res.profileId,
              profileName: res.profileName,
              provider: res.provider,
              providerLabel: res.providerLabel,
              model: res.model,
              voiceUsed: res.voiceUsed,
              voiceLabel: res.voiceLabel,
              fallbackUsed: Boolean(res.fallbackUsed),
              fallbackReason: res.fallbackFrom?.error || res.fallbackFrom?.reason,
              fallbackFromLabel: res.fallbackFrom
                ? `${res.fallbackFrom.profileName} (${res.fallbackFrom.providerLabel})`
                : undefined,
              timestamp: Date.now(),
            },
          });
          if (
            res.fallbackUsed &&
            typeof window !== 'undefined' &&
            typeof window.dispatchEvent === 'function' &&
            typeof CustomEvent !== 'undefined'
          ) {
            try {
              window.dispatchEvent(
                new CustomEvent('jarvis:tts-voice-fallback', {
                  detail: {
                    profileId: res.profileId,
                    profileName: res.profileName,
                    provider: res.provider,
                    providerLabel: res.providerLabel,
                    model: res.model,
                    voiceUsed: res.voiceUsed,
                    voiceLabel: res.voiceLabel,
                    voiceMode: res.voiceMode,
                    fallbackFrom: res.fallbackFrom,
                  },
                })
              );
            } catch {}
          }
          return {
            ok: true,
            provider: res.provider,
            profileId: res.profileId,
            profileName: res.profileName,
            providerLabel: res.providerLabel,
            model: res.model,
            voiceUsed: res.voiceUsed,
            voiceLabel: res.voiceLabel,
            voiceMode: res.voiceMode,
            fallbackUsed: Boolean(res.fallbackUsed),
            audioBase64: res.audioBase64,
            mimeType: res.mimeType || 'audio/mpeg',
            latencyMs: res.durationMs || 0,
            openRouterError: '',
            pocketError: '',
          };
        }

        const errMsg = res?.error || 'Falha na síntese de voz.';
        voiceChoice.update({
          unavailable: true,
          lastError: {
            profileName: res?.profileName,
            providerLabel: res?.providerLabel,
            model: res?.model,
            status: res?.status,
            message: errMsg,
            fallbackAttempted: Boolean(res?.fallbackUsed),
            timestamp: Date.now(),
          },
        });
        return {
          ok: false,
          provider: res?.provider || 'none',
          profileId: res?.profileId,
          profileName: res?.profileName,
          providerLabel: res?.providerLabel,
          model: res?.model,
          voiceUsed: res?.voiceUsed,
          voiceLabel: res?.voiceLabel,
          voiceMode: res?.voiceMode,
          fallbackUsed: Boolean(res?.fallbackUsed),
          mimeType: 'audio/mpeg',
          latencyMs: res?.durationMs || 0,
          openRouterError: errMsg,
          pocketError: '',
        };
      } catch (err: any) {
        const errMsg = err?.message || String(err);
        voiceChoice.update({
          unavailable: true,
          lastError: {
            message: errMsg,
            timestamp: Date.now(),
          },
        });
        return {
          ok: false,
          provider: 'none',
          mimeType: 'audio/mpeg',
          latencyMs: 0,
          openRouterError: errMsg,
          pocketError: '',
        };
      }
    }

    let openRouterError = '';
    let pocketError = '';

    const orSynth = await this.synthesizeOpenRouterChunk(sentence);
    if (orSynth.ok && orSynth.audioBase64) {
      const appliedProvider = orSynth.provider || 'openrouter_s2_pro';
      const fallbackUsed = appliedProvider === 'cheaper_s3_pro' || Boolean(orSynth.fallbackFrom);
      const voiceMode = orSynth.voiceMode ?? (appliedProvider === 'cheaper_s3_pro' ? 'preset' : undefined);
      const voiceUsed =
        orSynth.voiceId ||
        (appliedProvider === 'cheaper_s3_pro' ? 'preset:alloy' : (orSynth.model || 'fish-audio/s3-pro:free'));
      if (fallbackUsed && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
        try {
          window.dispatchEvent(
            new CustomEvent('jarvis:tts-voice-fallback', {
              detail: {
                provider: appliedProvider,
                model: orSynth.model,
                voiceUsed,
                voiceMode: voiceMode || 'preset',
                fallbackFrom: orSynth.fallbackFrom,
              },
            })
          );
        } catch {}
      }
      return {
        ok: true,
        provider: appliedProvider,
        voiceUsed,
        voiceMode,
        fallbackUsed,
        audioBase64: orSynth.audioBase64,
        mimeType: orSynth.mimeType,
        latencyMs: orSynth.latencyMs,
        openRouterError,
        pocketError,
      };
    }
    openRouterError = orSynth.errorReason;

    return {
      ok: false,
      provider: 'none',
      mimeType: 'audio/wav',
      latencyMs: 0,
      openRouterError,
      pocketError,
    };
  }

  /**
   * Executa síntese estritamente com 2 motores em fila sequencial com uma frase por vez:
   * - Se PREFER_LOCAL_POCKET_TTS === 'true': 1º Pocket TTS (8030) -> 2º OpenRouter Fish S2.1 Pro Free
   * - Caso contrário:                      1º OpenRouter Fish S2.1 Pro Free -> 2º Pocket TTS (8030)
   * Sem Piper, sem Windows SAPI, sem ElevenLabs, sem fallback oculto.
   */
  /**
   * Reproduz um único áudio base64 de teste sem alterar o perfil ativo nem o estado de voz principal.
   */
  public async playBase64AudioOnce(
    audioBase64: string,
    mimeType: string,
    callbacks?: TtsStreamCallbacks
  ): Promise<boolean> {
    if (!audioBase64) return false;
    this.stop('teste_voz_perfil');
    const generation = this.playbackGeneration;
    let startDispatched = false;
    let endDispatched = false;

    const emitAudioStartOnce = () => {
      if (!startDispatched) {
        startDispatched = true;
        this.setSpeakingState(true);
        callbacks?.onAudioStart?.();
      }
    };
    const dispatchAudioEndOnce = () => {
      if (!endDispatched && generation === this.playbackGeneration) {
        endDispatched = true;
        this.setSpeakingState(false);
        callbacks?.onAudioEnd?.();
      }
    };

    if (this.config.audioPlayer) {
      if (typeof this.config.audioPlayer.beginStream === 'function') {
        this.config.audioPlayer.beginStream();
      } else {
        this.config.audioPlayer.init();
      }
      this.config.audioPlayer.setOnEnd(dispatchAudioEndOnce);
    }

    const played = await this.playAudioSequentialChunk(
      audioBase64,
      mimeType || 'audio/mpeg',
      generation,
      callbacks,
      emitAudioStartOnce,
      dispatchAudioEndOnce,
      true
    );
    if (!played) {
      dispatchAudioEndOnce();
    }
    return played;
  }

  public async speak(text: string, callbacks?: TtsStreamCallbacks): Promise<TtsPlaybackResult> {
    const rawInput = (text || '').trim();
    const holoExtracted = extractHoloCues(rawInput);
    const sanitized = sanitizeForTts(holoExtracted.cleanText);
    if (!sanitized) {
      return { success: false, provider: 'none', latencyMs: 0, error: 'Texto vazio.' };
    }

    this.stop('nova fala');
    if (holoExtracted.cues.length > 0) hologramEngine.enqueueCues(holoExtracted.cues);
    return this.speakQueuedInternal(sanitized, this.playbackGeneration, callbacks);
  }

  private async speakQueuedInternal(
    sanitized: string,
    generation: number,
    callbacks?: TtsStreamCallbacks
  ): Promise<TtsPlaybackResult> {
    if (generation !== this.playbackGeneration) {
      return {
        success: false,
        provider: 'none',
        latencyMs: 0,
        error: 'Reprodução interrompida.',
      };
    }

    const sentences = splitIntoPlaybackSentences(sanitized);

    let startDispatched = false;
    const emitAudioStartOnce = () => {
      if (!startDispatched) {
        startDispatched = true;
        this.setSpeakingState(true);
        callbacks?.onAudioStart?.();
      }
    };

    let endDispatched = false;
    const dispatchAudioEndOnce = () => {
      if (!endDispatched && generation === this.playbackGeneration) {
        endDispatched = true;
        this.setSpeakingState(false);
        hologramEngine.onSpeechEnded(3000);
        callbacks?.onAudioEnd?.();
      }
    };

    const recordAndReturn = (res: TtsPlaybackResult): TtsPlaybackResult => {
      if (generation === this.playbackGeneration) this.lastPlaybackResult = res;
      return res;
    };

    if (this.config.audioPlayer) {
      if (typeof this.config.audioPlayer.beginStream === 'function') {
        this.config.audioPlayer.beginStream();
      } else {
        this.config.audioPlayer.init();
      }
      this.config.audioPlayer.setOnEnd(dispatchAudioEndOnce);
    }

    const api=typeof window==='undefined' ? undefined : window.electronAPI;
    const player=this.config.audioPlayer;
    if (api?.streamOrbTts && player?.playPcmChunk) {
      const context=this.contextId=crypto.randomUUID();
      const diagnosticId=this.diagnosticId;
      const start=performance.now();
      const current=()=>generation===this.playbackGeneration;
      const interrupted:TtsPlaybackResult={success:false,provider:'none',error:'Reprodução interrompida.'};
      let queue=Promise.resolve();
      let failed=false;
      // Only approved speech enters the sink. Strip control blocks before the wire.
      const prose=sanitized.replace(/\[\[[\s\S]*?(?:\]\]|$)/g,' ')
        .replace(/<(reasoning|analysis|tool_call|action)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,' ')
        .replace(/<[^>]*>/g,' ').trim();
      const result=await api.streamOrbTts(context,prose,pcm=>{
        queue=queue.then(async()=>{
          if (!current() || failed) return;
          if (await player.playPcmChunk!(pcm)===false) throw Error();
          if (!current()) return;
          if (!startDispatched) {
            if (diagnosticId) api.orbTrace?.(diagnosticId,'audio.primeira_reproducao');
            this.audibleText=prose.slice(-1500);
            emitAudioStartOnce();
          }
        }).catch(()=>{failed=true;api.cancelOrbTts?.(context)});
      },diagnosticId).catch(()=>({error:'Conexão TTS indisponível.',model:'',voice:''}));
      await queue;
      if (!current()) return interrupted;
      this.contextId=undefined;
      if (result) {
        if (failed || result.error || !startDispatched) {
          player.stopAll?.();
          dispatchAudioEndOnce();
          const error=result.error || 'Não consegui reproduzir a voz Inworld.';
          voiceChoice.update({unavailable:true,lastError:{message:error,timestamp:Date.now()}});
          return recordAndReturn({success:false,provider:'openrouter',error});
        }
        player.markStreamFinished?.();
        await player.waitForCurrentPlaybackEnd?.();
        if (!current()) return interrupted;
        dispatchAudioEndOnce();
        voiceChoice.update({unavailable:false,lastError:null,lastUsed:{
          vaultId:vaults.active.vault_id,profileId:result.model ?? '',profileName:'Inworld',provider:'openrouter',providerLabel:'OpenRouter · Inworld',
          model:result.model ?? "",voiceUsed:result.voice ?? "",voiceLabel:result.voice ?? "",
          fallbackUsed:false,timestamp:Date.now()
        }});
        return recordAndReturn({success:true,provider:'openrouter',model:result.model,
          voiceUsed:result.voice,latencyMs:Math.round(performance.now()-start)});
      }
    }

    const preferPocket = this.isPocketTtsPreferred();
    let totalLatency = 0;
    let lastProvider: TtsPlaybackProvider = 'none';
    let lastProfileId: string | undefined;
    let lastProfileName: string | undefined;
    let lastProviderLabel: string | undefined;
    let lastModel: string | undefined;
    let lastVoiceUsed: string | undefined;
    let lastVoiceLabel: string | undefined;
    let lastVoiceMode: 'cloned' | 'preset' | 'voice_id' | undefined;
    let anyFallbackUsed = false;
    let openRouterError = '';
    let pocketError = '';
    let playedAny = false;

    for (let i = 0; i < sentences.length; i++) {
      if (generation !== this.playbackGeneration) {
        dispatchAudioEndOnce();
        break;
      }

      const synth = await this.synthesizeChunkWithPolicy(sentences[i], preferPocket, generation);
      if (generation !== this.playbackGeneration) {
        dispatchAudioEndOnce();
        break;
      }

      if (!synth.ok || !synth.audioBase64) {
        openRouterError = synth.openRouterError || openRouterError;
        pocketError = synth.pocketError || pocketError;
        lastProvider = synth.provider || lastProvider;
        lastProfileId = synth.profileId ?? lastProfileId;
        lastProfileName = synth.profileName ?? lastProfileName;
        lastProviderLabel = synth.providerLabel ?? lastProviderLabel;
        lastModel = synth.model ?? lastModel;
        lastVoiceUsed = synth.voiceUsed ?? lastVoiceUsed;
        lastVoiceLabel = synth.voiceLabel ?? lastVoiceLabel;
        if (synth.fallbackUsed) anyFallbackUsed = true;
        // Interrompe imediatamente na primeira falha para não repetir chamadas ao provedor
        break;
      }

      // Etapa 15: Aciona a coreografia holográfica (<holo> ou gesto semântico) sincronizada com o início da frase falada
      this.audibleText = sentences.slice(0,i+1).join(' ').slice(-1500);
      hologramEngine.triggerForSpokenSentence(sentences[i]);

      const isFinalChunk = i === sentences.length - 1;
      const playback = this.playAudioSequentialChunk(
        synth.audioBase64,
        synth.mimeType,
        generation,
        callbacks,
        emitAudioStartOnce,
        dispatchAudioEndOnce,
        isFinalChunk
      );
      synth.audioBase64 = undefined;
      const played = await playback;

      if (played) {
        playedAny = true;
        totalLatency += synth.latencyMs;
        lastProvider = synth.provider;
        lastProfileId = synth.profileId;
        lastProfileName = synth.profileName;
        lastProviderLabel = synth.providerLabel;
        lastModel = synth.model;
        lastVoiceUsed = synth.voiceUsed;
        lastVoiceLabel = synth.voiceLabel;
        lastVoiceMode = synth.voiceMode;
        if (synth.fallbackUsed) anyFallbackUsed = true;
      } else if (!isFinalChunk && generation === this.playbackGeneration) {
        // Continua se uma única sentença falhou no player
      }

    }

    if (playedAny && generation === this.playbackGeneration) {
      if (!endDispatched && this.config.audioPlayer) {
        this.config.audioPlayer.markStreamFinished?.();
        const hasWebAudioContext =
          typeof window !== 'undefined' &&
          Boolean((window as any).AudioContext || (window as any).webkitAudioContext);
        if (this.config.audioPlayer.playing !== true || !hasWebAudioContext) {
          dispatchAudioEndOnce();
        }
      }
      return recordAndReturn({
        success: true,
        provider: lastProvider,
        profileId: lastProfileId,
        profileName: lastProfileName,
        providerLabel: lastProviderLabel,
        model: lastModel,
        voiceUsed: lastVoiceUsed,
        voiceLabel: lastVoiceLabel,
        voiceMode: lastVoiceMode,
        fallbackUsed: anyFallbackUsed,
        latencyMs: totalLatency,
        durationMs: totalLatency,
      });
    }

    if (generation !== this.playbackGeneration) {
      return recordAndReturn({
        success: false,
        provider: lastProvider,
        latencyMs: totalLatency,
        error: 'Reprodução interrompida.',
      });
    }

    if (openRouterError === 'jarvis_voice_unavailable') {
      dispatchAudioEndOnce();
      return recordAndReturn({ success: false, provider: 'none', latencyMs: totalLatency, error: openRouterError });
    }

    const usesUnifiedProfiles =
      typeof window !== 'undefined' && typeof window.electronAPI?.ttsSpeak === 'function';
    const criticalMsg = usesUnifiedProfiles
      ? `Erro de voz: ${openRouterError || 'falha na síntese'}.`
      : `[TTS][ERRO CRÍTICO] OpenRouter falhou (${openRouterError || 'erro desconhecido'}). Nenhum fallback oculto acionado.`;
    console.error(criticalMsg);

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('jarvis:tts-critical-error', {
            detail: {
              message: criticalMsg,
              openRouterError,
              pocketError,
            },
          })
        );
      } catch {}
    }

    callbacks?.onError?.(criticalMsg);
    dispatchAudioEndOnce();
    return recordAndReturn({
      success: false,
      provider: lastProvider,
      profileId: lastProfileId,
      profileName: lastProfileName,
      providerLabel: lastProviderLabel,
      model: lastModel,
      voiceUsed: lastVoiceUsed,
      voiceLabel: lastVoiceLabel,
      fallbackUsed: anyFallbackUsed,
      latencyMs: 0,
      openRouterError,
      pocketError,
      error: criticalMsg,
    });
  }
}
