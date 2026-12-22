import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { findFirstExistingPath } from './localTts';

export interface LocalWhisperResult {
  success: boolean;
  skipped?: boolean;
  text?: string;
  reason: 'sucesso' | 'local_whisper_offline' | 'timeout' | 'erro_transcricao' | 'sem_audio';
  durationMs?: number;
}

export interface LocalSttResult {
  success: boolean;
  skipped?: boolean;
  text?: string;
  engine: 'whisper-local' | 'whisper-cpp-http' | 'mock' | 'none';
  reason:
    | 'sucesso'
    | 'sem_audio'
    | 'low_ram_guard'
    | 'engine_unavailable'
    | 'model_missing'
    | 'local_whisper_offline'
    | 'timeout'
    | 'erro_transcricao';
  durationMs?: number;
  error?: string;
  timings?: { audioMs: number; queueMs: number; loadMs: number; conversionMs: number; inferenceMs: number };
}

export interface DecodeOptions {
  inferenceUrl?: string;
  timeoutMs?: number;
  hardTimeoutMs?: number;
  vocabulary?: string;
  orb?: boolean;
  partial?: boolean;
}

const skipped: LocalSttResult = { success: false, skipped: true, engine: 'whisper-local', reason: 'sem_audio' };

export interface LocalSttStatus {
  engine: 'whisper-local' | 'none';
  modelReady: boolean;
  binReady: boolean;
  serverRunning: boolean;
  port: number;
  binPath: string | null;
  modelPath: string | null;
  missingFiles: string[];
}

type LocalWhisperMockFn = (audioBuffer: ArrayBuffer) => Promise<LocalWhisperResult> | LocalWhisperResult;
let localWhisperMockForTesting: LocalWhisperMockFn | null = null;

export function setLocalWhisperMockForTesting(mock: LocalWhisperMockFn | null) {
  localWhisperMockForTesting = mock;
}

type LocalSttMockFn = (audioBuffer: ArrayBuffer) => Promise<LocalSttResult> | LocalSttResult;
let localSttMockForTesting: LocalSttMockFn | null = null;

export function setLocalSttMockForTesting(mock: LocalSttMockFn | null) {
  localSttMockForTesting = mock;
}

const DEFAULT_WHISPER_PORT = 8085;
const DEFAULT_WHISPER_THREADS = 3;
const DEFAULT_MIN_FREE_RAM_MB = 180;
const DEFAULT_INFERENCE_TIMEOUT_MS = 8000;
const DEFAULT_ORB_HARD_TIMEOUT_MS = 8000;
const DEFAULT_SERVER_BOOT_TIMEOUT_MS = 25000;
const WHISPER_PT_PROMPT =
  'Português do Brasil. Jarvis, Ricardo, senhor, dono, Caldas Novas, Elevatio, Patrícia, WhatsApp, memória, navegador, STT, speech to text, TTS, text to speech, síntese de voz, clonagem de voz, Whisper, ElevenLabs, OpenRouter, API.';
const WHISPER_ORB_PROMPT = 'Português do Brasil. Olá, Jarvis.';

/**
 * Re-amostra sinal PCM Float32 mono para 16000 Hz via interpolação linear.
 * Essencial quando o áudio WAV chega em 44.1kHz, 48kHz, 24kHz ou 8kHz.
 */
export function resampleTo16kMono(samples: Float32Array, fromSampleRate: number): Float32Array {
  if (!samples || samples.length === 0 || !fromSampleRate || fromSampleRate <= 0 || fromSampleRate === 16000) {
    return samples;
  }
  const targetRate = 16000;
  const ratio = fromSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(samples.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    out[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
  }
  return out;
}

/**
 * Decodifica WAV PCM (16-bit int ou 32-bit float) em Float32Array mono 16kHz normalizado [-1.0, 1.0].
 * Analisa os chunks RIFF/WAVE ('fmt ' e 'data') corretamente com fallback seguro para header de 44 bytes
 * e aplica re-amostragem linear automática quando sampleRate !== 16000.
 */
export function decodeWavToFloat32(audioBuffer: ArrayBuffer): {
  sampleRate: number;
  originalSampleRate: number;
  samples: Float32Array;
} {
  const bytes = new Uint8Array(audioBuffer);
  const view = new DataView(audioBuffer);

  let sampleRate = 16000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataOffset = 44;
  let dataLength = Math.max(0, bytes.byteLength - 44);

  const isRiff =
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46;

  if (isRiff) {
    let offset = 12;
    let foundData = false;
    while (offset + 8 <= bytes.byteLength) {
      const chunkId = String.fromCharCode(
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3]
      );
      const chunkSize = view.getUint32(offset + 4, true);
      const chunkBodyOffset = offset + 8;

      if (chunkId === 'fmt ' && chunkBodyOffset + 16 <= bytes.byteLength) {
        audioFormat = view.getUint16(chunkBodyOffset, true);
        numChannels = Math.max(1, view.getUint16(chunkBodyOffset + 2, true));
        sampleRate = view.getUint32(chunkBodyOffset + 4, true) || 16000;
        bitsPerSample = view.getUint16(chunkBodyOffset + 14, true) || 16;
      } else if (chunkId === 'data') {
        dataOffset = chunkBodyOffset;
        dataLength = Math.min(chunkSize, Math.max(0, bytes.byteLength - chunkBodyOffset));
        foundData = true;
        break;
      }

      offset = chunkBodyOffset + chunkSize + (chunkSize % 2);
    }

    if (!foundData) {
      dataOffset = Math.min(44, bytes.byteLength);
      dataLength = Math.max(0, bytes.byteLength - dataOffset);
    }
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const totalFrames = Math.floor(dataLength / (bytesPerSample * numChannels));
  const rawMono = new Float32Array(totalFrames);

  for (let frame = 0; frame < totalFrames; frame++) {
    let monoSum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = dataOffset + (frame * numChannels + ch) * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32 && pos + 4 <= bytes.byteLength) {
        monoSum += Math.max(-1, Math.min(1, view.getFloat32(pos, true)));
      } else if (bitsPerSample === 16 && pos + 2 <= bytes.byteLength) {
        monoSum += view.getInt16(pos, true) / 32768.0;
      } else if (bitsPerSample === 32 && pos + 4 <= bytes.byteLength) {
        monoSum += view.getInt32(pos, true) / 2147483648.0;
      } else if (bitsPerSample === 8 && pos + 1 <= bytes.byteLength) {
        monoSum += (bytes[pos] - 128) / 128.0;
      }
    }
    rawMono[frame] = monoSum / numChannels;
  }

  const originalSampleRate = sampleRate;
  const samples = originalSampleRate !== 16000 ? resampleTo16kMono(rawMono, originalSampleRate) : rawMono;

  return { sampleRate: 16000, originalSampleRate, samples };
}

/**
 * Garante um buffer WAV PCM 16-bit mono 16kHz limpo para envio ao whisper-server.exe.
 */
export function ensureWav16kMonoBuffer(audioBuffer: ArrayBuffer): Buffer {
  const { originalSampleRate, samples } = decodeWavToFloat32(audioBuffer);
  const bytes = new Uint8Array(audioBuffer);
  const view = new DataView(audioBuffer);
  const isAlreadyWav16kMono16Bit =
    bytes.byteLength >= 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    originalSampleRate === 16000 &&
    view.getUint16(22, true) === 1 &&
    view.getUint16(34, true) === 16;

  if (isAlreadyWav16kMono16Bit || samples.length === 0) {
    return Buffer.from(audioBuffer);
  }

  const dataByteLength = samples.length * 2;
  const wav = Buffer.alloc(44 + dataByteLength);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataByteLength, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataByteLength, 40);

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    wav.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  return wav;
}

/**
 * Filtra alucinações clássicas de silêncio/ruído do Whisper em Português e geral.
 */
export function filterWhisperHallucinations(rawText: string): string {
  let clean = (rawText || '').trim();
  if (!clean) return '';

  // Remove tags não-verbais entre colchetes ([Música], [Som de ...], [Ruído ...], [BLANK_AUDIO]) e parênteses de palco
  const strippedTags = clean
    .replace(/\[[^\[\]]{1,60}\]/g, '')
    .replace(/\((?:m[uú]sica|music|sil[eê]ncio|silence|aplausos|risos|som\b[^\)]*|noise|ru[ií]do\b[^\)]*|barulho\b[^\)]*|inaud[ií]vel|blank_audio)\)/gi, '')
    .trim();

  if (!strippedTags || /^[.\s…\-_!?*,;:()[\]]+$/.test(strippedTags)) {
    return '';
  }

  clean = strippedTags;

  if (!/[a-zA-ZÀ-ÿ]/.test(clean)) {
    return '';
  }

  if (/[\uac00-\ud7a3\u4e00-\u9fff\u3040-\u30ff\u0400-\u04ff\u0600-\u06ff]/.test(clean)) {
    return '';
  }

  const normalized = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,!?;:()\[\]]/g, '')
    .trim();

  const hallucinationPhrases = [
    /^legendas?\s+pela\s+comunidade/,
    /^legendas?\s+por\b/,
    /^obrigad[oa]\s+por\s+assistir/,
    /^inscreva-se\s+no\s+canal/,
    /^transcrito\s+por\b/,
    /^amara\.org$/,
    /^thank\s+you\s+for\s+watching/,
    /^thanks\s+for\s+watching/,
    /^subtitles\s+by\b/,
    /^you$/,
    /^bye$/,
    /^silence$/,
  ];

  for (const pat of hallucinationPhrases) {
    if (pat.test(normalized)) return '';
  }

  // Filtra eco do próprio prompt contextual quando o áudio estava silencioso
  if (
    /^jarvis,\s*ricardo,\s*senhor,\s*dono/i.test(clean) ||
    /^portugu[eê]s\s+do\s+brasil\.?(?:\s+ol[aá],?\s*jarvis\.?)?$/i.test(clean)
  ) {
    return '';
  }

  // Loops de repetição (ex: "sim, sim, sim, sim")
  const repetitionRegex = /(.{2,30}?)(?:,\s*|\s+)\1(?:(?:,\s*|\s+)\1)+/i;
  if (repetitionRegex.test(clean)) {
    return '';
  }

  return clean;
}

export class LocalSttService {
  private active?: {
    abort: AbortController;
    orb: boolean;
    partial: boolean;
    cancelled?: boolean;
    cancelCaller: () => void;
  };
  private pending?: { run: () => void; skip: () => void; orb: boolean };
  private exiting: Promise<void> = Promise.resolve();
  private orbProfile = false;
  private encodeFailed = false;
  private serverProcess: ChildProcess | null = null;
  private startPromise: Promise<boolean> | null = null;
  private customInferenceUrlForTesting: string | null = null;
  private serverReady = false;
  private diagnostics = {
    partialsEntered: 0,
    partialsDelivered: 0,
    partialsBusySkipped: 0,
    partialsSoftTimedOut: 0,
    finalsEntered: 0,
    finalsDelivered: 0,
    finalsFailedOrTimedOut: 0,
    cancelledCalls: 0,
    serverStarts: 0,
    serverStops: 0,
    lowRamBlocks: 0,
  };

  public getDiagnostics() {
    return {
      ...this.diagnostics,
      serverRunning: this.isLoadedInRam(),
      orbProfile: this.orbProfile,
      hasActiveDecode: Boolean(this.active),
      hasPendingFinal: Boolean(this.pending),
      freeRamMb: Math.round(os.freemem() / (1024 * 1024)),
    };
  }

  public setCustomInferenceUrlForTesting(url: string | null) {
    this.customInferenceUrlForTesting = url;
  }

  public getPort(): number {
    const envPort = Number(process.env.LOCAL_WHISPER_PORT);
    return Number.isFinite(envPort) && envPort > 0 ? envPort : DEFAULT_WHISPER_PORT;
  }

  public getInferenceUrl(urlOverride?: string): string {
    if (urlOverride) return urlOverride;
    if (this.customInferenceUrlForTesting) return this.customInferenceUrlForTesting;
    if (process.env.LOCAL_WHISPER_URL?.trim()) return process.env.LOCAL_WHISPER_URL.trim();
    return `http://127.0.0.1:${this.getPort()}/inference`;
  }

  public resolveWhisperPaths(orb = this.orbProfile): {
    ready: boolean;
    binReady: boolean;
    modelReady: boolean;
    binPath: string | null;
    modelPath: string | null;
    missingFiles: string[];
  } {
    const expectedBinRel =
      process.env.LOCAL_WHISPER_BIN_PATH?.trim() ||
      process.env.LOCAL_WHISPER_BIN?.trim() ||
      'resources/stt/whisper/whisper-server.exe';
    const expectedModelRel =
      process.env.LOCAL_WHISPER_MODEL_PATH?.trim() || 'resources/stt/whisper/ggml-large-v3-turbo-q5_0.bin';

    const binPath = findFirstExistingPath([expectedBinRel]);
    const fastModel = process.env.LOCAL_WHISPER_ORB_MODEL_PATH?.trim() ||
      (path.basename(expectedModelRel) === 'ggml-large-v3-turbo-q5_0.bin' ? 'resources/stt/whisper/ggml-small-q5_1.bin' : '');
    const modelPath = findFirstExistingPath(orb && fastModel ? [fastModel, expectedModelRel] : [expectedModelRel]);

    const missingFiles: string[] = [];
    if (!binPath) missingFiles.push(expectedBinRel);
    if (!modelPath) missingFiles.push(expectedModelRel);

    return {
      ready: Boolean(binPath && modelPath),
      binReady: Boolean(binPath),
      modelReady: Boolean(modelPath),
      binPath,
      modelPath,
      missingFiles,
    };
  }

  public isWhisperLocalReady(orb = this.orbProfile): boolean {
    if (localSttMockForTesting || this.customInferenceUrlForTesting) return true;
    return this.resolveWhisperPaths(orb).ready;
  }

  public isLoadedInRam(): boolean {
    return this.serverReady && this.serverProcess !== null && !this.serverProcess.killed;
  }

  public getStatus(): LocalSttStatus {
    const paths = this.resolveWhisperPaths();
    return {
      engine: paths.ready ? 'whisper-local' : 'none',
      modelReady: paths.modelReady,
      binReady: paths.binReady,
      serverRunning: this.isLoadedInRam(),
      port: this.getPort(),
      binPath: paths.binPath,
      modelPath: paths.modelPath,
      missingFiles: paths.missingFiles,
    };
  }

  public hasSufficientFreeRam(smallOrb = false): { ok: boolean; freeRamMb: number; minRequiredMb: number } {
    const freeRamMb = Math.round(os.freemem() / (1024 * 1024));
    // Small medido em ~352 MiB nesta máquina. Mantenha margem para o renderer.
    const envMin = smallOrb ? Number(process.env.LOCAL_WHISPER_ORB_MIN_FREE_RAM_MB || 600)
      : Number(process.env.LOCAL_STT_MIN_FREE_RAM_MB);
    const minRequiredMb =
      Number.isFinite(envMin) && envMin > 0 ? envMin : DEFAULT_MIN_FREE_RAM_MB;
    if (process.env.LOCAL_STT_FORCE_LOW_RAM === 'true') {
      return { ok: true, freeRamMb, minRequiredMb };
    }
    return { ok: freeRamMb >= minRequiredMb, freeRamMb, minRequiredMb };
  }

  private async probeServerHealth(port: number, timeoutMs = 800): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, {
        method: 'GET',
        signal: controller.signal,
      });
      return res.status < 500;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Inicia o servidor gerenciado whisper-server.exe sob demanda e aguarda ficar saudável.
   */
  public async ensureServerRunning(orb = this.orbProfile): Promise<{ ok: boolean; reason?: LocalSttResult['reason']; error?: string }> {
    if (this.customInferenceUrlForTesting) {
      return { ok: true };
    }

    if (this.startPromise && !(await this.startPromise)) return { ok: false, reason: 'local_whisper_offline' };
    // Preserva o servidor Small aquecido na RAM caso uma chamada não-Orb ocorra em máquina de <= 8GB
    // ou quando a RAM livre não comporta subir o modelo grande (evita matar o Small e cair em low_ram_guard).
    if (this.serverProcess && this.orbProfile !== orb) {
      const canSwitchToLarge =
        !orb &&
        process.env.LOCAL_WHISPER_FORCE_LARGE === 'true' &&
        this.hasSufficientFreeRam(false).ok;
      if (orb || canSwitchToLarge) {
        this.stopServer();
      } else if (this.isLoadedInRam()) {
        return { ok: true };
      }
    }
    await this.exiting;
    const port = this.getPort();
    if (this.isLoadedInRam()) {
      return { ok: true };
    }

    // Reutiliza caso já esteja escutando na porta (ex: inicialização externa)
    if (await this.probeServerHealth(port, 500)) {
      this.serverReady = true;
      return { ok: true };
    }

    const paths = this.resolveWhisperPaths(orb);
    if (!paths.ready || !paths.binPath || !paths.modelPath) {
      const msg = `Arquivo(s) do Whisper Local ausente(s): ${paths.missingFiles.join(', ')}`;
      console.error(`[STT][Whisper Local] ERRO: ${msg}`);
      return {
        ok: false,
        reason: paths.binPath ? 'model_missing' : 'engine_unavailable',
        error: msg,
      };
    }

    const smallOrb = orb && path.basename(paths.modelPath) === 'ggml-small-q5_1.bin';
    const ramCheck = this.hasSufficientFreeRam(smallOrb);
    // No Windows, os.freemem() exclui páginas reclamáveis em Standby Cache (~300–550 MB livres com Electron aberto).
    // Para o modelo Small quantizado do Orb (~181 MiB em disco), permite iniciar com >= 220 MB físicos livres.
    const canReclaimStandbyForSmall =
      smallOrb &&
      process.platform === 'win32' &&
      process.env.LOCAL_STT_STRICT_RAM_GUARD !== 'true' &&
      ramCheck.freeRamMb >= 220 &&
      ramCheck.minRequiredMb <= 1024;
    if (!ramCheck.ok && !canReclaimStandbyForSmall && (smallOrb || Number(process.env.LOCAL_STT_MIN_FREE_RAM_MB) > 0)) {
      this.diagnostics.lowRamBlocks += 1;
      const msg = `RAM livre (${ramCheck.freeRamMb} MB) abaixo do mínimo (${ramCheck.minRequiredMb} MB).`;
      console.warn(`[STT][Whisper Local] ${msg}`);
      return { ok: false, reason: 'low_ram_guard', error: msg };
    }

    if (this.startPromise) {
      const started = await this.startPromise;
      return started
        ? { ok: true }
        : { ok: false, reason: 'local_whisper_offline', error: 'Falha ao iniciar whisper-server.exe.' };
    }

    this.startPromise = (async () => {
      this.orbProfile = orb;
      const threads = orb ? Number(process.env.LOCAL_WHISPER_ORB_THREADS) || Math.min(6, os.availableParallelism())
        : Number(process.env.LOCAL_WHISPER_THREADS) || DEFAULT_WHISPER_THREADS;
      const args = [
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '-m',
        paths.modelPath!,
        '-l',
        'pt',
        '-t',
        String(threads),
        '-bs',
        orb ? '2' : '1',
        '-bo',
        orb ? '2' : '1',
        ...(orb ? ['-nf', '-sns', '-mc', '0', '--carry-initial-prompt'] : ['-nt']),
        '--prompt',
        orb ? WHISPER_ORB_PROMPT : WHISPER_PT_PROMPT,
      ];

      console.log(
        `[STT][Whisper Local] Iniciando whisper-server.exe (porta=${port}, threads=${threads}, idioma=pt, modelo=${path.basename(paths.modelPath!)})...`
      );

      try {
        const child = spawn(paths.binPath!, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.serverProcess = child;
        // Drain both pipes continuously so a full log buffer cannot block inference.
        child.stdout?.resume();
        child.stderr?.on('data', data => {
          for (const line of String(data).split(/\r?\n/)) {
            if (this.serverProcess === child && /failed to encode/i.test(line)) {
              this.encodeFailed = true;
              console.warn('[Whisper] encode falhou, RAM livre (MiB):', this.hasSufficientFreeRam().freeRamMb);
              this.active?.abort.abort();
            }
            if (/^(?:whisper_\w+|ggml_\w+|error|failed|fatal|server)\b.*(?:error|fail|alloc|invalid|exception|bind)/i.test(line)) console.warn('[Whisper]',line.slice(0,300));
          }
        });

        child.on('exit', (code, signal) => {
          console.log(`[STT][Whisper Local] whisper-server.exe encerrado (code=${code}, signal=${signal}).`);
          if (this.serverProcess === child) {
            this.serverReady = false;
            this.serverProcess = null;
          }
        });

        child.on('error', (err) => {
          console.error('[STT][Whisper Local] Erro ao spawnar whisper-server.exe:', err?.message || err);
          this.serverReady = false;
        });

        const deadline = Date.now() + DEFAULT_SERVER_BOOT_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if (!this.serverProcess || this.serverProcess.killed) {
            return false;
          }
          if (await this.probeServerHealth(port, 400)) {
            this.serverReady = true;
            this.diagnostics.serverStarts += 1;
            console.log(`[STT][Whisper Local] Servidor pronto em http://127.0.0.1:${port}/inference.`);
            return true;
          }
          await new Promise((r) => setTimeout(r, 250));
        }

        console.error(`[STT][Whisper Local] Timeout (${DEFAULT_SERVER_BOOT_TIMEOUT_MS}ms) aguardando whisper-server.exe.`);
        this.stopServer();
        return false;
      } catch (err: any) {
        console.error('[STT][Whisper Local] Exceção ao iniciar servidor:', err?.message || err);
        this.stopServer();
        return false;
      }
    })();

    try {
      const ok = await this.startPromise;
      return ok
        ? { ok: true }
        : { ok: false, reason: 'local_whisper_offline', error: 'Servidor whisper-server.exe não respondeu a tempo.' };
    } finally {
      this.startPromise = null;
    }
  }

  public async warmup(orb = false): Promise<boolean> {
    if (!this.isWhisperLocalReady(orb)) {
      const paths = this.resolveWhisperPaths(orb);
      console.warn(`[STT][Whisper Local] Warmup ignorado — ausente(s): ${paths.missingFiles.join(', ')}`);
      return false;
    }
    const res = await this.ensureServerRunning(orb);
    if (!res.ok) console.warn('[Whisper] Inicialização:',res.reason,res.error);
    return res.ok;
  }

  /**
   * Encerra o processo filho whisper-server.exe com segurança (before-quit / will-quit).
   */
  public stopServer(): void {
    this.serverReady = false;
    if (this.serverProcess) {
      this.diagnostics.serverStops += 1;
      const proc = this.serverProcess;
      this.serverProcess = null;
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        this.exiting = new Promise(resolve => proc.once('exit', () => resolve()));
      }
      try {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGTERM');
          if (process.platform === 'win32' && proc.pid) {
            // Garante encerramento limpo no Windows se SIGTERM não terminar rápido
            setTimeout(() => {
              try {
                if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
              } catch {}
            }, 600).unref?.();
          }
        }
      } catch {}
    }
  }

  public cancelOrb() {
    if (this.pending?.orb) {
      this.diagnostics.cancelledCalls += 1;
      this.pending.skip();
      this.pending = undefined;
    }
    if (this.active?.orb) {
      this.diagnostics.cancelledCalls += 1;
      this.active.cancelled = true;
      // Libera o chamador imediatamente sem matar o whisper-server.exe aquecido;
      // a requisição curta (~300–500ms no Small) drena naturalmente sob proteção do hardLimit.
      this.active.cancelCaller();
    }
  }

  private resolveHardLimitMs(options: DecodeOptions): number {
    if (typeof options.hardTimeoutMs === 'number' && options.hardTimeoutMs > 0) {
      return options.hardTimeoutMs;
    }
    if (options.orb) {
      return Number(process.env.LOCAL_WHISPER_ORB_TIMEOUT_MS) || DEFAULT_ORB_HARD_TIMEOUT_MS;
    }
    return Number(process.env.LOCAL_WHISPER_TIMEOUT_MS) || DEFAULT_INFERENCE_TIMEOUT_MS;
  }

  // Um único encoder. Descarte prévias ocupadas e guarde, no máximo, o último final.
  public transcribeBuffer(audioBuffer: ArrayBuffer, options: DecodeOptions = {}): Promise<LocalSttResult> {
    const queuedAt = performance.now();
    if (this.active && options.partial) {
      this.diagnostics.partialsBusySkipped += 1;
      return Promise.resolve(skipped);
    }
    return new Promise((resolve, reject) => {
      const orb = Boolean(options.orb);
      const partial = Boolean(options.partial);
      const run = () => {
        if (partial) this.diagnostics.partialsEntered += 1;
        else this.diagnostics.finalsEntered += 1;
        const abort = new AbortController();
        let settled = false;
        let softPreviewTimer: ReturnType<typeof setTimeout> | null = null;
        const clearSoftTimer = () => {
          if (softPreviewTimer) {
            clearTimeout(softPreviewTimer);
            softPreviewTimer = null;
          }
        };
        const settle = (res: LocalSttResult) => {
          if (settled) return;
          settled = true;
          clearSoftTimer();
          resolve(res);
        };

        this.active = {
          abort,
          orb,
          partial,
          cancelCaller: () => settle(skipped),
        };

        if (partial) {
          const queueMs = Math.round(performance.now() - queuedAt);
          const hardLimit = this.resolveHardLimitMs(options);
          const previewBudget = Math.max(1, Math.min(options.timeoutMs ?? 2500, hardLimit) - queueMs);
          softPreviewTimer = setTimeout(() => {
            softPreviewTimer = null;
            if (!settled) {
              this.diagnostics.partialsSoftTimedOut += 1;
              console.warn(`[STT][Whisper Local] Prévia atrasada descartada (${previewBudget}ms) sem reiniciar servidor saudável.`);
              settle({
                success: false,
                skipped: true,
                engine: 'whisper-local',
                reason: 'timeout',
                durationMs: previewBudget,
                error: `Prazo de prévia (${previewBudget}ms) excedido; descartada sem reiniciar servidor`,
              });
            }
          }, previewBudget);
        }

        let finishedDecode = false;
        const releaseActiveSlot = () => {
          if (finishedDecode) return;
          finishedDecode = true;
          clearSoftTimer();
          this.active = undefined;
          const next = this.pending;
          this.pending = undefined;
          next?.run();
        };

        this.decode(audioBuffer, options, abort, queuedAt, () => settled).then(
          (res) => {
            if (res.success) {
              if (partial) {
                if (!settled) this.diagnostics.partialsDelivered += 1;
              } else {
                this.diagnostics.finalsDelivered += 1;
              }
            } else if (!partial && !settled) {
              this.diagnostics.finalsFailedOrTimedOut += 1;
            }
            releaseActiveSlot();
            settle(res);
          },
          (err) => {
            if (!partial) this.diagnostics.finalsFailedOrTimedOut += 1;
            releaseActiveSlot();
            if (!settled) {
              settled = true;
              reject(err);
            }
          }
        );
      };
      if (!this.active) return run();
      if (!orb && (this.pending?.orb || (this.active.orb && !this.active.cancelled))) return resolve(skipped);
      this.pending?.skip();
      this.pending = { run, orb, skip: () => resolve(skipped) };
    });
  }

  private async decode(
    audioBuffer: ArrayBuffer,
    options: DecodeOptions,
    controller: AbortController,
    queuedAt: number,
    isCallerSettled?: () => boolean
  ): Promise<LocalSttResult> {
    const queueMs = Math.round(performance.now() - queuedAt);
    if (localSttMockForTesting) {
      return localSttMockForTesting(audioBuffer);
    }

    const tStart = Date.now();
    if (!audioBuffer || audioBuffer.byteLength < 500) {
      return {
        success: false,
        skipped: true,
        engine: 'none',
        reason: 'sem_audio',
      };
    }

    const inferenceUrl = this.getInferenceUrl(options?.inferenceUrl);
    if (options.orb && !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(inferenceUrl)) {
      return { ...skipped, reason: 'local_whisper_offline' };
    }
    const hasCustomUrl = Boolean(options?.inferenceUrl || this.customInferenceUrlForTesting ||
      inferenceUrl !== `http://127.0.0.1:${this.getPort()}/inference`);

    if (!hasCustomUrl) {
      const boot = await this.ensureServerRunning(Boolean(options.orb));
      if (!boot.ok) {
        return {
          success: false,
          skipped: true,
          engine: 'whisper-local',
          reason: boot.reason || 'local_whisper_offline',
          durationMs: Date.now() - tStart,
          error: boot.error,
        };
      }
    }

    if (controller.signal.aborted) return skipped;
    const loadMs = Date.now() - tStart;
    const hardLimit = this.resolveHardLimitMs(options);
    const limit = options.partial
      ? hardLimit
      : (options.timeoutMs ?? hardLimit);
    const timeoutMs = Math.max(1, limit - queueMs);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    this.encodeFailed = false;

    try {
      const wav16k = ensureWav16kMonoBuffer(audioBuffer);
      const audioMs = Math.round((wav16k.length - 44) / 32);
      const conversionMs = Date.now() - tStart - loadMs;
      const blob = new Blob([new Uint8Array(wav16k)], { type: 'audio/wav' });
      const formData = new FormData();
      formData.append('file', blob, 'audio.wav');
      formData.append('language', 'pt');
      if (!options.orb && options.vocabulary) formData.append('prompt', options.vocabulary);
      formData.append('response_format', 'json');
      formData.append('temperature', '0.0');
      if (options.orb) {
        formData.append('temperature_inc', '0.0');
        // whisper.cpp usa 50 posições por segundo (1500 = 30s). Inclui margem sem inflar silêncio final.
        formData.append('audio_ctx', String(Math.min(1500, Math.max(192, Math.ceil(audioMs / 20) + 12))));
      }

      const started = Date.now();
      const res = await fetch(inferenceUrl, {
        method: 'POST',
        redirect: 'error',
        body: formData,
        signal: controller.signal,
      });

      const durationMs = Date.now() - tStart;
      if (!res.ok || this.encodeFailed) {
        const msg = this.encodeFailed ? 'Whisper encode' : `HTTP ${res.status}`;
        if (this.encodeFailed && !hasCustomUrl) this.stopServer();
        console.warn(`[STT][Whisper Local] Falha ${msg} (${durationMs}ms)`);
        return {
          success: false,
          skipped: false,
          engine: 'whisper-local',
          reason: 'erro_transcricao',
          durationMs,
          error: msg,
        };
      }

      const data: any = await res.json();
      const rawText = String(data?.text || '').trim();
      const cleanText = filterWhisperHallucinations(rawText);
      if (options.orb && !options.partial) {
        console.info('[Orb][STT]', {
          audioMs, outcome: !rawText ? 'empty' : !cleanText ? 'filtered' : 'decoded',
          joinedSuffix: /\p{L}jarvis[.!?,\s]*$/iu.test(cleanText),
          wakeStart: /^jarvis\b/i.test(cleanText), wakeEnd: /\bjarvis[.!?,\s]*$/i.test(cleanText),
        });
      }

      const timings = { audioMs, queueMs, loadMs, conversionMs, inferenceMs: Date.now() - started };
      console.log(
        '[STT][Whisper Local]',
        options.partial ? (isCallerSettled?.() ? 'parcial-descartada-drenada' : 'parcial') : 'final',
        timings
      );
      return {
        timings,
        success: true,
        text: cleanText,
        engine: 'whisper-local',
        reason: 'sucesso',
        durationMs,
      };
    } catch (err: any) {
      const durationMs = Date.now() - tStart;
      const isAbort =
        err?.name === 'AbortError' ||
        String(err?.message || '').toLowerCase().includes('abort') ||
        String(err?.message || '').toLowerCase().includes('timeout');
      // Abortar fetch não garante que whisper.cpp liberou a CPU. Só encerramos o filho próprio.
      if ((isAbort || this.encodeFailed) && !hasCustomUrl && this.serverProcess) this.stopServer();
      if (this.encodeFailed) return { ...skipped, reason: 'erro_transcricao', error: 'Whisper encode', durationMs };
      if (controller.signal.reason?.message === 'Sessão encerrada') return skipped;
      const errMsg = isAbort
        ? `Timeout de ${timeoutMs}ms excedido no Whisper Local`
        : err?.message || String(err);
      console.warn(`[STT][Whisper Local] ${errMsg} (${durationMs}ms)`);
      return {
        success: false,
        skipped: true,
        engine: 'whisper-local',
        reason: isAbort ? 'timeout' : 'local_whisper_offline',
        durationMs,
        error: errMsg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async transcribe(audioBuffer: ArrayBuffer): Promise<LocalSttResult> {
    return this.transcribeBuffer(audioBuffer);
  }
}

export const localStt = new LocalSttService();

/**
 * Tentativa não-bloqueante de transcrição local via servidor whisper.cpp HTTP
 * Mantida para compatibilidade com a Etapa 10.
 */
export async function tryLocalWhisperStt(
  audioBuffer: ArrayBuffer,
  urlOverride?: string
): Promise<LocalWhisperResult> {
  if (localWhisperMockForTesting) {
    return localWhisperMockForTesting(audioBuffer);
  }

  if (!audioBuffer || audioBuffer.byteLength < 500) {
    return { success: false, skipped: true, reason: 'sem_audio' };
  }

  const endpoint =
    urlOverride ||
    process.env.LOCAL_WHISPER_URL ||
    `http://127.0.0.1:${localStt.getPort()}/inference`;
  const tStart = Date.now();

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1000);

    const formData = new FormData();
    const blob = new Blob([audioBuffer], { type: 'audio/wav' });
    formData.append('file', blob, 'audio.wav');
    formData.append('temperature', '0.0');
    formData.append('language', 'pt');
    formData.append('response_format', 'json');

    const res = await fetch(endpoint, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    }).finally(() => clearTimeout(timeoutId));

    if (!res.ok) {
      return {
        success: false,
        skipped: false,
        reason: 'erro_transcricao',
        durationMs: Date.now() - tStart,
      };
    }

    const data: any = await res.json().catch(() => ({}));
    const text = filterWhisperHallucinations(data?.text || '');

    return {
      success: true,
      text,
      reason: 'sucesso',
      durationMs: Date.now() - tStart,
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError' || err?.message?.includes('timeout') || err?.message?.includes('aborted');
    return {
      success: false,
      skipped: true,
      reason: isAbort ? 'timeout' : 'local_whisper_offline',
      durationMs: Date.now() - tStart,
    };
  }
}
