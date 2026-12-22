import * as fs from 'fs';
import * as path from 'path';
import { findFirstExistingPath } from './localTts';

export interface OpenRouterTtsOptions {
  allowPreset?: boolean;
  endpoint?: string;
  apiKey?: string;
  model?: string;
  format?: 'mp3' | 'wav' | 'pcm';
  speed?: number;
  instructions?: string;
  personaStyle?: string;
  voiceRefPath?: string;
  refText?: string;
  timeoutMs?: number;
}

export interface OpenRouterTtsResult {
  presetAvailable?: boolean;
  success: boolean;
  provider: 'openrouter_s2_pro' | 'cheaper_s3_pro';
  model?: string;
  status: number;
  audioBase64?: string;
  mimeType: string;
  generationId?: string;
  voiceCloneUsed?: boolean;
  voiceMode?: 'cloned' | 'preset';
  voiceId?: string;
  refTextUsed?: boolean;
  fallbackFrom?: {
    provider: 'openrouter_s2_pro';
    status: number;
    reason: string;
  };
  cached?: boolean;
  durationMs?: number;
  error?: string;
}

type OpenRouterTtsMockFn = (
  text: string,
  options?: OpenRouterTtsOptions
) => Promise<OpenRouterTtsResult> | OpenRouterTtsResult;

type OpenRouterFetchImpl = typeof fetch;

let openRouterTtsMockForTesting: OpenRouterTtsMockFn | null = null;
let openRouterFetchForTesting: OpenRouterFetchImpl | null = null;

export function setOpenRouterTtsMockForTesting(mock: OpenRouterTtsMockFn | null) {
  openRouterTtsMockForTesting = mock;
}

export function setOpenRouterFetchForTesting(fn: OpenRouterFetchImpl | null) {
  openRouterFetchForTesting = fn;
}

interface LruCacheEntry {
  audioBase64: string;
  mimeType: string;
  generationId?: string;
}

export type VoiceRefAudioFormat = 'mp3' | 'wav' | 'ogg' | 'flac' | 'm4a';

export interface VoiceReferenceAudio {
  base64: string;
  format: VoiceRefAudioFormat;
  path: string;
}

const DEFAULT_INSTRUCTIONS =
  'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.';
const MAX_LRU_ENTRIES = 25;
const MAX_CACHE_PHRASE_LENGTH = 80;

export function detectVoiceRefFormat(filePath: string): VoiceRefAudioFormat {
  const ext = path.extname(filePath || '').toLowerCase().replace(/^\./, '');
  if (ext === 'mp3' || ext === 'wav' || ext === 'ogg' || ext === 'flac' || ext === 'm4a') {
    return ext;
  }
  return 'wav';
}

/**
 * Embrulha bytes PCM 16-bit signed LE mono com um cabeçalho WAV RIFF padrão de 44 bytes.
 * Se o buffer já começar com "RIFF", devolve intacto.
 */
export function wrapPcmWithWavHeader(
  pcmBuffer: Buffer,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16
): Buffer {
  if (pcmBuffer.length >= 4 && pcmBuffer.subarray(0, 4).toString('ascii') === 'RIFF') {
    return pcmBuffer;
  }

  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 24000;
  const byteRate = safeRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 para PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM linear)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

export class OpenRouterTtsService {
  private cachedReferenceAudio: VoiceReferenceAudio | null | undefined = undefined;
  private cachedReferencePath: string | null = null;
  private referencePayloadSupported: boolean | null = null;
  private lruCache = new Map<string, LruCacheEntry>();
  private lastGenerationId: string | undefined = undefined;
  private lastStatusCode: number | undefined = undefined;
  private consecutiveFailures = 0;
  private retryPrimaryAt = 0;
  private lastPrimaryFailure: { provider: 'openrouter_s2_pro'; status: number; reason: string } | undefined = undefined;

  public resetStateForTesting() {
    this.cachedReferenceAudio = undefined;
    this.cachedReferencePath = null;
    this.referencePayloadSupported = null;
    this.lruCache.clear();
    this.lastGenerationId = undefined;
    this.lastStatusCode = undefined;
    this.consecutiveFailures = 0;
    this.retryPrimaryAt = 0;
    this.lastPrimaryFailure = undefined;
  }

  public isReferencePayloadSupported(): boolean | null {
    return this.referencePayloadSupported;
  }

  private fallbackKey() {
    return process.env.CHEAPER_TTS_ENABLED === 'false' ? '' : process.env.CHEAPER_INFERENCE_API_KEY?.trim() || '';
  }

  public getStatus() {
    const refPath = this.resolveVoiceReferencePath();
    return {
      configured: Boolean(process.env.OPENROUTER_API_KEY?.trim() || this.fallbackKey()),
      cheaperAvailable: Boolean(this.fallbackKey()),
      retryPrimaryAt: this.retryPrimaryAt,
      model: process.env.OPENROUTER_TTS_MODEL?.trim() || 'fish-audio/s2.1-pro-free:free',
      endpoint: process.env.OPENROUTER_TTS_URL?.trim() || 'https://openrouter.ai/api/v1/audio/speech',
      format: (process.env.OPENROUTER_TTS_FORMAT?.trim() || 'mp3').toLowerCase(),
      voiceRefFound: Boolean(refPath),
      voiceRefPath: refPath,
      referencePayloadSupported: this.referencePayloadSupported,
      lruEntries: this.lruCache.size,
      lastStatusCode: this.lastStatusCode,
      lastGenerationId: this.lastGenerationId,
    };
  }

  public resolveVoiceReferencePath(customPath?: string): string | null {
    if (this.cachedReferencePath && !customPath && fs.existsSync(this.cachedReferencePath)) {
      return this.cachedReferencePath;
    }

    const candidates = [
      customPath || '',
      process.env.OPENROUTER_VOICE_REF_PATH?.trim() || '',
      'resources/voice/jarvis_prompt.wav',
      'resources/voice/jarvis_prompt.mp3',
      'electron/assets/voice/jarvis_prompt.wav',
      'electron/assets/voice/jarvis_prompt.mp3',
    ].filter(Boolean);

    const found = findFirstExistingPath(candidates);
    if (found && !customPath) {
      this.cachedReferencePath = found;
    }
    return found;
  }

  /**
   * Lê o áudio de referência (ex.: resources/voice/jarvis_prompt.wav ou .mp3) em cache de memória
   * como base64 puro (sem prefixo data:audio/...;base64,) e detecta o formato pela extensão.
   */
  public loadVoiceReferenceAudio(customPath?: string): VoiceReferenceAudio | null {
    if (!customPath && this.cachedReferenceAudio !== undefined) {
      return this.cachedReferenceAudio;
    }

    const resolved = this.resolveVoiceReferencePath(customPath);
    if (!resolved) {
      if (!customPath) {
        this.cachedReferenceAudio = null;
      }
      return null;
    }

    try {
      const buf = fs.readFileSync(resolved);
      if (!buf || buf.length < 64) {
        if (!customPath) this.cachedReferenceAudio = null;
        return null;
      }
      const ref: VoiceReferenceAudio = {
        base64: buf.toString('base64'),
        format: detectVoiceRefFormat(resolved),
        path: resolved,
      };
      if (!customPath) {
        this.cachedReferenceAudio = ref;
        this.cachedReferencePath = resolved;
      }
      return ref;
    } catch (err: any) {
      console.warn('[OpenRouter TTS] Falha ao ler amostra de referência:', err?.message || err);
      if (!customPath) this.cachedReferenceAudio = null;
      return null;
    }
  }

  /**
   * Compatibilidade retroativa: devolve o áudio de referência formatado como Data URI.
   */
  public loadVoiceReferenceDataUri(customPath?: string): string | null {
    const ref = this.loadVoiceReferenceAudio(customPath);
    if (!ref) return null;
    const mime = ref.format === 'mp3' ? 'audio/mpeg' : `audio/${ref.format}`;
    return `data:${mime};base64,${ref.base64}`;
  }

  private getMimeType(format: string): string {
    if (format === 'wav' || format === 'pcm') return 'audio/wav';
    return 'audio/mpeg';
  }

  private getFromLru(key: string): LruCacheEntry | null {
    const entry = this.lruCache.get(key);
    if (!entry) return null;
    // Atualiza ordem LRU
    this.lruCache.delete(key);
    this.lruCache.set(key, entry);
    return entry;
  }

  private setInLru(key: string, entry: LruCacheEntry) {
    if (this.lruCache.has(key)) {
      this.lruCache.delete(key);
    } else if (this.lruCache.size >= MAX_LRU_ENTRIES) {
      const oldestKey = this.lruCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.lruCache.delete(oldestKey);
      }
    }
    this.lruCache.set(key, entry);
  }

  private async executeFetch(
    endpoint: string,
    apiKey: string,
    payload: Record<string, any>,
    timeoutMs: number
  ): Promise<{
    ok: boolean;
    status: number;
    generationId?: string;
    contentType: string;
    arrayBuffer?: ArrayBuffer;
    errorText?: string;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const doFetch = openRouterFetchForTesting || fetch;
      const response = await doFetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://jarvis.local',
          'X-Title': 'JARVIS Desktop Assistant',
        },
        body: JSON.stringify(payload),
      });

      const generationId = response.headers.get('x-generation-id') || undefined;
      const contentType = (response.headers.get('content-type') || '').toLowerCase();

      // Verificação estrita antes de ler bytes de áudio
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        return {
          ok: false,
          status: response.status,
          generationId,
          contentType,
          errorText: errBody,
        };
      }

      if (contentType.includes('application/json')) {
        const jsonErrText = await response.text().catch(() => '');
        return {
          ok: false,
          status: 502,
          generationId,
          contentType,
          errorText: `Resposta JSON inesperada em vez de áudio binário: ${jsonErrText.slice(0, 200)}`,
        };
      }

      const arrayBuffer = await response.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength <= 256) {
        return {
          ok: false,
          status: 502,
          generationId,
          contentType,
          errorText: `Áudio binário inválido ou truncado (${arrayBuffer?.byteLength || 0} bytes).`,
        };
      }

      return {
        ok: true,
        status: response.status,
        generationId,
        contentType,
        arrayBuffer,
      };
    } catch (err: any) {
      const isAbort =
        err?.name === 'AbortError' ||
        String(err?.message || '').toLowerCase().includes('abort');
      return {
        ok: false,
        status: isAbort ? 504 : 503,
        contentType: '',
        errorText: isAbort ? `Timeout de ${timeoutMs}ms excedido no OpenRouter TTS` : err?.message || String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async speak(text: string, options?: OpenRouterTtsOptions): Promise<OpenRouterTtsResult> {
    const key = this.fallbackKey();
    if (!text?.trim() || openRouterTtsMockForTesting) return this.primary(text, options);
    const start = Date.now();
    let fallbackTrigger = this.lastPrimaryFailure || {
      provider: 'openrouter_s2_pro' as const,
      status: 429,
      reason: 'cooldown_active',
    };
    if (start >= this.retryPrimaryAt) {
      const result = await this.primary(text, options);
      if (result.success) {
        this.lastPrimaryFailure = undefined;
        return { ...result, model: options?.model || this.getStatus().model };
      }
      fallbackTrigger = {
        provider: 'openrouter_s2_pro',
        status: result.status,
        reason: result.status === 429 ? 'rate_limit_429' : `http_${result.status}`,
      };
      this.lastPrimaryFailure = fallbackTrigger;
      if ([401, 402, 403, 429].includes(result.status)) {
        this.retryPrimaryAt = Date.now() + (result.status === 429 ? 120000 : 900000);
      }
      console.warn(
        `[TTS] OpenRouter HTTP ${result.status} (${fallbackTrigger.reason}) `
      );
    }
    if (!key || options?.allowPreset !== true) {
      return {
        success: false, provider: 'openrouter_s2_pro', status: fallbackTrigger.status,
        mimeType: 'audio/mpeg', presetAvailable: Boolean(key), error: 'jarvis_voice_unavailable',
      };
    }
    const model = 's3-pro';
    const cheaperVoice = process.env.CHEAPER_TTS_VOICE?.trim() || 'alloy';
    // Only the preset is documented for this gateway.
    const response = await this.executeFetch(
      'https://api.cheaperinference.com/v1/audio/speech',
      key,
      {
        model,
        input: text.trim(),
        voice: cheaperVoice,
        response_format: 'mp3',
      },
      20000
    );
    const audio = response.arrayBuffer && Buffer.from(response.arrayBuffer);
    const wav = audio?.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE';
    const mp3 = audio && (audio.toString('ascii', 0, 3) === 'ID3' || (audio[0] === 255 && (audio[1] & 224) === 224));
    const meta = {
      provider: 'cheaper_s3_pro' as const,
      model,
      durationMs: Date.now() - start,
      mimeType: wav ? 'audio/wav' : 'audio/mpeg',
      voiceCloneUsed: false,
      voiceMode: 'preset' as const,
      voiceId: `preset:${cheaperVoice}`,
      refTextUsed: false,
      fallbackFrom: fallbackTrigger,
    };
    if (!response.ok || !audio || !(wav || mp3)) {
      const status = response.ok ? 502 : response.status;
      console.warn('[TTS] CheaperInference falhou', status);
      return { ...meta, success: false, status, error: 'CheaperInference TTS HTTP ' + status };
    }
    console.info(
      `[TTS] CheaperInference s3-pro (${meta.durationMs} ms) | voiceMode=preset | voiceId=${meta.voiceId} (clonagem ausente no fallback; origem=${fallbackTrigger.reason})`
    );
    return { ...meta, success: true, status: response.status, audioBase64: audio.toString('base64') };
  }

  private async primary(text: string, options?: OpenRouterTtsOptions): Promise<OpenRouterTtsResult> {
    if (openRouterTtsMockForTesting) {
      return openRouterTtsMockForTesting(text, options);
    }

    const sanitizedText = (text || '').trim();
    const model =
      options?.model ||
      process.env.OPENROUTER_TTS_MODEL?.trim() ||
      'fish-audio/s2.1-pro-free:free';
    const isHeyGen = model.toLowerCase().includes('heygen');
    const rawFormat = (options?.format || process.env.OPENROUTER_TTS_FORMAT?.trim() || 'mp3').toLowerCase();
    const format: 'mp3' | 'wav' | 'pcm' =
      isHeyGen || rawFormat === 'pcm' ? 'pcm' : rawFormat === 'wav' ? 'wav' : 'mp3';
    const mimeType = this.getMimeType(format);

    if (!sanitizedText) {
      return {
        success: false,
        provider: 'openrouter_s2_pro',
        status: 400,
        mimeType,
        error: 'Texto vazio para síntese OpenRouter TTS.',
      };
    }

    const baseInstructions =
      options?.instructions ??
      (process.env.OPENROUTER_TTS_INSTRUCTIONS?.trim() || DEFAULT_INSTRUCTIONS);
    const instructions = [baseInstructions,options?.personaStyle?.slice(0,350)].filter(Boolean).join(" ");

    const apiKey = (options?.apiKey || process.env.OPENROUTER_API_KEY || '').trim();
    if (!apiKey) {
      return {
        success: false,
        provider: 'openrouter_s2_pro',
        status: 401,
        mimeType,
        error: 'OPENROUTER_API_KEY não configurada.',
      };
    }

    const endpoint =
      options?.endpoint ||
      process.env.OPENROUTER_TTS_URL?.trim() ||
      'https://openrouter.ai/api/v1/audio/speech';
    const timeoutMs =
      options?.timeoutMs ?? (Number(process.env.OPENROUTER_TTS_TIMEOUT_MS) || 15000);
    const activeRef = this.loadVoiceReferenceAudio(options?.voiceRefPath);
    const refText = (options?.refText ?? process.env.OPENROUTER_TTS_REF_TEXT ?? '').trim();
    if (!activeRef) return {
      success: false, provider: 'openrouter_s2_pro', status: 422, mimeType, error: 'missing_reference',
    };
    const expectedVoiceId = `clone:${path.basename(activeRef.path)}`;

    const normalizedCacheKey = `${model}::${format}::${expectedVoiceId}::${Boolean(activeRef && refText)}::${instructions}::${sanitizedText.toLowerCase()}`;
    if (sanitizedText.length <= MAX_CACHE_PHRASE_LENGTH) {
      const cachedEntry = this.getFromLru(normalizedCacheKey);
      if (cachedEntry) {
        return {
          success: true,
          provider: 'openrouter_s2_pro',
          model,
          status: 200,
          audioBase64: cachedEntry.audioBase64,
          mimeType: cachedEntry.mimeType,
          generationId: cachedEntry.generationId,
          voiceCloneUsed: Boolean(activeRef),
          voiceMode: 'cloned',
          voiceId: expectedVoiceId,
          refTextUsed: Boolean(activeRef && refText),
          cached: true,
          durationMs: 0,
        };
      }
    }

    const requestPayload = {
      model, input: sanitizedText, instructions, response_format: format,
      input_references: [
        { type: 'input_audio', input_audio: { data: activeRef.base64, format: activeRef.format } },
        ...(refText ? [{ type: 'text', text: refText }] : []),
      ],
    };
    const tStart = Date.now();
    const res = await this.executeFetch(endpoint, apiKey, requestPayload, timeoutMs);
    if (res.ok) this.referencePayloadSupported = true;
    if (res.status === 400 || res.status === 422) this.referencePayloadSupported = false;

    const durationMs = Date.now() - tStart;
    this.lastStatusCode = res.status;
    if (res.generationId) this.lastGenerationId = res.generationId;

    if (!res.ok || !res.arrayBuffer) {
      this.consecutiveFailures += 1;
      console.warn(
        `[OpenRouter TTS] Falha HTTP ${res.status} (falhas consecutivas: ${this.consecutiveFailures}, x-generation-id: ${res.generationId || 'n/a'})`
      );
      return {
        success: false,
        provider: 'openrouter_s2_pro',
        status: res.status,
        mimeType,
        generationId: res.generationId,
        voiceCloneUsed: false,
        durationMs,
        error: `Erro HTTP ${res.status} no OpenRouter TTS`,
      };
    }

    this.consecutiveFailures = 0;

    const rawBuffer = Buffer.from(res.arrayBuffer);
    let finalBuffer: Buffer = rawBuffer;
    if (format === 'pcm') {
      const rateMatch = res.contentType.match(/(?:rate|sample_rate)=(\d+)/i);
      const channelsMatch = res.contentType.match(/channels=(\d+)/i);
      const detectedRate = rateMatch ? Number(rateMatch[1]) : 0;
      const detectedChannels = channelsMatch ? Number(channelsMatch[1]) : 1;
      const envRate = Number(process.env.OPENROUTER_TTS_PCM_SAMPLE_RATE);
      const pcmSampleRate =
        (Number.isFinite(detectedRate) && detectedRate > 0 ? detectedRate : 0) ||
        (isHeyGen ? 44100 : 0) ||
        (Number.isFinite(envRate) && envRate > 0 ? envRate : 24000);
      const pcmChannels =
        Number.isFinite(detectedChannels) && detectedChannels >= 1 && detectedChannels <= 2
          ? detectedChannels
          : 1;
      console.log(
        `[OpenRouter TTS] PCM->WAV header: rate=${pcmSampleRate}Hz (contentType="${res.contentType}"), channels=${pcmChannels}, bytes=${rawBuffer.length}`
      );
      finalBuffer = wrapPcmWithWavHeader(rawBuffer, pcmSampleRate, pcmChannels, 16);
    }

    const audioBase64 = finalBuffer.toString('base64');
    if (sanitizedText.length <= MAX_CACHE_PHRASE_LENGTH) {
      this.setInLru(normalizedCacheKey, {
        audioBase64,
        mimeType,
        generationId: res.generationId,
      });
    }

    return {
      success: true,
      provider: 'openrouter_s2_pro',
      model,
      status: res.status,
      audioBase64,
      mimeType,
      generationId: res.generationId,
      voiceCloneUsed: true,
      voiceMode: 'cloned',
      voiceId: expectedVoiceId,
      refTextUsed: Boolean(refText),
      cached: false,
      durationMs,
    };
  }
}

export const openRouterTts = new OpenRouterTtsService();
