import * as path from 'path';
import * as fs from 'fs';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const POCKET_RSS_LIMIT = 600 * 1024 * 1024;
const MAX_POCKET_AUDIO_BYTES = 16 * 1024 * 1024;
let pocketProcess: ChildProcess | null = null;
let pocketExited: Promise<void> = Promise.resolve();
let stoppingPocket: ChildProcess | null = null;
let activeSynthesis: AbortController | null = null;
let pocketRetryAfter = 0;

function terminatePocket(child = pocketProcess): void {
  if (!child || child === stoppingPocket || child.killed) return;
  stoppingPocket = child;
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 }, (error) => {
      if (error && pocketProcess === child) child.kill();
    });
  } else {
    child.kill();
  }
}

export function cancelPocketTts(): void {
  if (!activeSynthesis) return;
  activeSynthesis.abort(new Error('Síntese local cancelada.'));
  terminatePocket();
}

export function stopPocketTts(): void {
  cancelPocketTts();
  terminatePocket();
}

async function startManagedPocket(command: string, endpoint: string, signal: AbortSignal): Promise<void> {
  if (pocketProcess && pocketProcess !== stoppingPocket && !pocketProcess.killed) return;
  await pocketExited;
  signal.throwIfAborted();
  const health = new URL('/health', endpoint);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(health.hostname)) {
    throw new Error('Pocket TTS gerenciado requer endereço de loopback.');
  }
  lastPocketProbeOfflineUntil = 0;
  if (await isPocketTtsServerActive(endpoint, 500)) {
    throw new Error('A porta do Pocket TTS já está ocupada por um servidor externo.');
  }
  signal.throwIfAborted();
  const args: unknown = JSON.parse(process.env.LOCAL_POCKET_TTS_ARGS || '[]');
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
    throw new Error('LOCAL_POCKET_TTS_ARGS deve conter uma lista JSON de argumentos.');
  }
  const child = spawn(command, args, { windowsHide: true, stdio: 'ignore', shell: false });
  pocketProcess = child;
  let sampling = false;
  let failedSamples = 0;
  const monitor = setInterval(() => {
    if (sampling || !child.pid || child.killed || child === stoppingPocket) return;
    sampling = true;
    const windows = process.platform === 'win32';
    const executable = windows ? 'powershell.exe' : 'ps';
    const commandArgs = windows
      ? [
        '-NoProfile', '-NonInteractive', '-Command',
        '$processes = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize -ErrorAction Stop; ' +
        'function Sum-Tree($root) { foreach ($item in $processes) { ' +
        'if ($item.ProcessId -eq $root) { [long]$item.WorkingSetSize }; ' +
        'if ($item.ParentProcessId -eq $root -and $item.ProcessId -ne $root) { Sum-Tree $item.ProcessId } } }; ' +
        '(Sum-Tree ' + child.pid + ' | Measure-Object -Sum).Sum',
      ]
      : ['-o', 'rss=', '-p', String(child.pid)];
    execFile(executable, commandArgs, { windowsHide: true, timeout: 2500 }, (error, stdout) => {
      sampling = false;
      if (pocketProcess !== child || child.killed || child === stoppingPocket) return;
      const rss = Number(stdout.trim()) * (windows ? 1 : 1024);
      if (error || !Number.isFinite(rss) || rss <= 0) {
        if (++failedSamples < 2) return;
        pocketRetryAfter = Date.now() + 30_000;
        activeSynthesis?.abort(new Error('Não foi possível medir o RSS do Pocket TTS.'));
        terminatePocket(child);
        return;
      }
      failedSamples = 0;
      if (rss <= POCKET_RSS_LIMIT) return;
      pocketRetryAfter = Date.now() + 30_000;
      activeSynthesis?.abort(new Error('Pocket TTS excedeu o limite de RSS de 600 MiB (' + Math.round(rss / 1024 ** 2) + ' MiB).'));
      terminatePocket(child);
    });
  }, 1000);
  monitor.unref();
  child.on('error', (error) => {
    if (pocketProcess === child) activeSynthesis?.abort(error);
  });
  pocketExited = new Promise((resolve) => child.once('close', () => {
    clearInterval(monitor);
    if (pocketProcess === child) pocketProcess = null;
    if (stoppingPocket === child) stoppingPocket = null;
    resolve();
  }));

  while (pocketProcess === child && !child.killed) {
    try {
      const response = await fetch(health, { signal: AbortSignal.any([signal, AbortSignal.timeout(500)]) });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch {
      signal.throwIfAborted();
    }
    await delay(250, undefined, { signal });
  }
  throw new Error('O processo Pocket TTS encerrou durante a inicialização.');
}

export interface LocalTtsOptions {
  model?: string;
  voice?: string;
  rate?: number;
  pitch?: number;
  skipPocketTts?: boolean;
  pocketTtsUrl?: string;
  pocketTtsVoice?: string;
  timeoutMs?: number;
}

export interface LocalTtsResult {
  success: boolean;
  provider: 'pocket-tts' | 'pocket_tts' | 'mock';
  voiceModelUsed?: string;
  audioBase64?: string;
  mimeType: string;
  latencyMs?: number;
  durationMs?: number;
  status?: number;
  error?: string;
}

type LocalTtsMockFn = (text: string, options?: LocalTtsOptions) => Promise<LocalTtsResult> | LocalTtsResult;
let localTtsMockForTesting: LocalTtsMockFn | null = null;
let pocketTtsMockForTesting: LocalTtsMockFn | null = null;

let lastPocketProbeOfflineUntil = 0;
let lastPocketProbeUrl = '';

const DEFAULT_POCKET_TTS_URL = 'http://127.0.0.1:8030/tts';
const DEFAULT_POCKET_TTS_SYNTH_TIMEOUT_MS = 25000;

/**
 * Remove markdown, asteriscos, emojis e caracteres de controle para evitar falhas no Pocket TTS.
 */
export function sanitizeTextForPocketTts(raw: string): string {
  return (raw || '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`~#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Valida tamanho mínimo (>= 1024 bytes) e cabeçalho mágico binário real (RIFF/WAV, MP3 ID3/sync, OggS).
 */
export function validateAudioMagicHeader(buf: Buffer): {
  valid: boolean;
  format: 'wav' | 'mp3' | 'ogg' | 'unknown';
  hexHeader: string;
} {
  if (!buf || buf.length < 4) {
    return { valid: false, format: 'unknown', hexHeader: buf ? buf.toString('hex') : '' };
  }
  const hexHeader = buf.subarray(0, 4).toString('hex');
  const ascii4 = buf.subarray(0, 4).toString('ascii');

  let format: 'wav' | 'mp3' | 'ogg' | 'unknown' = 'unknown';
  if (ascii4 === 'RIFF') {
    format = 'wav';
  } else if (ascii4 === 'OggS') {
    format = 'ogg';
  } else if (
    ascii4.startsWith('ID3') ||
    (buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2 || (buf[1] & 0xe0) === 0xe0))
  ) {
    format = 'mp3';
  }

  return {
    valid: buf.length >= 1024 && format !== 'unknown',
    format,
    hexHeader,
  };
}

export function setLocalTtsMockForTesting(mock: LocalTtsMockFn | null) {
  localTtsMockForTesting = mock;
}

export function setPocketTtsMockForTesting(mock: LocalTtsMockFn | null) {
  pocketTtsMockForTesting = mock;
}

export function resetPocketTtsCacheForTesting() {
  lastPocketProbeOfflineUntil = 0;
  lastPocketProbeUrl = '';
}

/**
 * Busca o primeiro caminho existente entre process.cwd(), path.resolve(__dirname, '..') e resourcesPath
 */
export function findFirstExistingPath(relativeCandidates: string[]): string | null {
  const roots = [
    process.cwd(),
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '../..'),
    (process as any).resourcesPath || '',
  ].filter(Boolean);

  for (const root of roots) {
    for (const rel of relativeCandidates) {
      if (!rel) continue;
      const full = path.isAbsolute(rel) ? rel : path.resolve(root, rel);
      if (fs.existsSync(full)) {
        return full;
      }
    }
  }
  return null;
}

/**
 * Resolve o clipe de referência vocal do Pocket TTS (jarvis_prompt.wav)
 */
export function resolvePocketTtsVoicePrompt(customVoice?: string): string {
  const explicit = (customVoice || process.env.LOCAL_POCKET_TTS_VOICE || '').trim();
  if (explicit) {
    const foundExplicit = findFirstExistingPath([explicit]);
    if (foundExplicit) return foundExplicit;
    return explicit;
  }

  const foundRef = findFirstExistingPath([
    'resources/voice/jarvis_prompt.wav',
    'electron/assets/voice/jarvis_prompt.wav',
  ]);
  return foundRef || 'resources/voice/jarvis_prompt.wav';
}

export function getPocketTtsUrl(customUrl?: string): string {
  return (
    customUrl ||
    process.env.LOCAL_POCKET_TTS_URL ||
    DEFAULT_POCKET_TTS_URL
  ).trim();
}

/**
 * Detecta rapidamente (timeout curto de 1500ms) se o servidor local Kyutai Pocket TTS está ativo
 */
export async function isPocketTtsServerActive(customUrl?: string, timeoutMs = 1500): Promise<boolean> {
  const speechUrl = getPocketTtsUrl(customUrl);

  if (speechUrl === lastPocketProbeUrl && Date.now() < lastPocketProbeOfflineUntil) {
    return false;
  }

  let healthUrl = speechUrl;
  try {
    const parsed = new URL(speechUrl);
    healthUrl = `${parsed.origin}/health`;
  } catch {
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(healthUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    const alive = res.status < 500;
    await res.body?.cancel();
    if (!alive) {
      lastPocketProbeUrl = speechUrl;
      lastPocketProbeOfflineUntil = Date.now() + 3000;
    } else {
      lastPocketProbeOfflineUntil = 0;
    }
    return alive;
  } catch {
    lastPocketProbeUrl = speechUrl;
    lastPocketProbeOfflineUntil = Date.now() + 3000;
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Síntese via Kyutai Pocket TTS Local (modelo portuguese_24l em http://127.0.0.1:8030/tts).
 * Timeout de síntese: 12000ms.
 * Sem Piper ONNX e sem Windows SAPI: se falhar, retorna erro explícito.
 */
export async function speakPocketTts(text: string, options?: LocalTtsOptions): Promise<LocalTtsResult> {
  const tStart = Date.now();

  const requestedModel = (options?.model || '').toLowerCase();
  if (requestedModel.includes('xtts') || requestedModel === 'xtts_v2') {
    const errorMsg =
      'XTTS-v2 bloqueado por política de proteção de hardware: sistemas com 8GB de RAM (Ryzen 5 5600GT) não suportam XTTS-v2 sem risco crítico de congelamento do sistema.';
    console.error(`[TTS][Pocket] FALHA: ${errorMsg}`);
    return {
      success: false,
      provider: 'pocket-tts',
      mimeType: 'audio/wav',
      latencyMs: 0,
      durationMs: 0,
      error: errorMsg,
    };
  }

  if (pocketTtsMockForTesting) {
    return pocketTtsMockForTesting(text, options);
  }
  if (localTtsMockForTesting) {
    return localTtsMockForTesting(text, options);
  }

  if (options?.skipPocketTts) {
    const errorMsg = 'Pocket TTS local ignorado explicitamente por opção (skipPocketTts=true).';
    console.error(`[TTS][Pocket] FALHA: ${errorMsg}`);
    return {
      success: false,
      provider: 'pocket-tts',
      mimeType: 'audio/wav',
      latencyMs: 0,
      durationMs: 0,
      error: errorMsg,
    };
  }

  const sanitizedText = sanitizeTextForPocketTts(text);
  if (!sanitizedText) {
    const errorMsg = 'Texto vazio fornecido para Pocket TTS.';
    console.error(`[TTS][Pocket] FALHA: ${errorMsg}`);
    return {
      success: false,
      provider: 'pocket-tts',
      mimeType: 'audio/wav',
      latencyMs: 0,
      durationMs: 0,
      error: errorMsg,
    };
  }

  const speechUrl = getPocketTtsUrl(options?.pocketTtsUrl);
  const voicePrompt = resolvePocketTtsVoicePrompt(options?.pocketTtsVoice);
  const modelName = options?.model || process.env.LOCAL_POCKET_TTS_MODEL?.trim() || 'portuguese_24l';
  const timeoutMs =
    options?.timeoutMs ?? (Number(process.env.LOCAL_POCKET_TTS_TIMEOUT_MS) || DEFAULT_POCKET_TTS_SYNTH_TIMEOUT_MS);

  let pathname = '';
  try {
    pathname = new URL(speechUrl).pathname.toLowerCase();
  } catch {
    const errorMsg = `URL inválida para Pocket TTS: ${speechUrl}`;
    console.error(`[TTS][Pocket] FALHA: ${errorMsg}`);
    return {
      success: false,
      provider: 'pocket-tts',
      mimeType: 'audio/wav',
      latencyMs: Date.now() - tStart,
      durationMs: Date.now() - tStart,
      error: errorMsg,
    };
  }

  const controller = new AbortController();
  cancelPocketTts();
  activeSynthesis = controller;
  const synthTimer = setTimeout(() => {
    controller.abort(new Error('Tempo limite do Pocket TTS excedido.'));
    terminatePocket();
  }, timeoutMs);

  try {
    if (Date.now() < pocketRetryAfter) throw new Error('Pocket TTS em pausa após falha do processo local.');
    const command = process.env.LOCAL_POCKET_TTS_EXECUTABLE?.trim();
    if (command) {
      if (speechUrl !== getPocketTtsUrl()) throw new Error('URL divergente do Pocket TTS gerenciado.');
      try {
        await startManagedPocket(command, speechUrl, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) pocketRetryAfter = Date.now() + 30_000;
        throw error;
      }
    }
    controller.signal.throwIfAborted();
    let fetchInit: RequestInit;
    if (pathname.endsWith('/tts')) {
      const formData = new FormData();
      formData.append('text', Buffer.from(sanitizedText, 'utf8').toString('utf8'));
      fetchInit = {
        method: 'POST',
        signal: controller.signal,
        body: formData,
      };
    } else {
      fetchInit = {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify({
          model: modelName,
          input: sanitizedText,
          voice: voicePrompt,
          response_format: 'wav',
          speed: options?.rate ?? 1.0,
        }),
      };
    }

    const res = await fetch(speechUrl, fetchInit);
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body) throw new Error('Pocket TTS retornou um corpo vazio.');
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    let buf: Buffer;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        byteLength += chunk.value.byteLength;
        if (byteLength > MAX_POCKET_AUDIO_BYTES) {
          await reader.cancel();
          throw new Error('Áudio do Pocket TTS excedeu 16 MiB por frase.');
        }
        chunks.push(chunk.value);
      }
      buf = Buffer.concat(chunks, byteLength);
    } finally {
      chunks.length = 0;
      reader.releaseLock();
    }
    const latencyMs = Date.now() - tStart;

    console.log(
      `[TTS][Pocket] HTTP ${res.status} | content-type=${contentType || 'none'} | bytes=${buf.length} | ${latencyMs}ms`
    );

    if (!res.ok || contentType.includes('application/json') || contentType.includes('text/html')) {
      const errBody = buf.toString('utf8').slice(0, 240);
      const errorMsg = `HTTP ${res.status}${errBody ? ` — ${errBody}` : ''}`;
      console.error(`[TTS][Pocket] FALHA: ${errorMsg} (${speechUrl})`);
      return {
        success: false,
        provider: 'pocket-tts',
        mimeType: 'audio/wav',
        status: res.status,
        latencyMs,
        durationMs: latencyMs,
        error: errorMsg,
      };
    }

    const magic = validateAudioMagicHeader(buf);
    if (buf.length < 1024 || !magic.valid) {
      const errorMsg = `Resposta inválida ou áudio vazio (${buf.length} bytes, header=0x${magic.hexHeader || 'none'}).`;
      console.error(`[TTS][Pocket] FALHA: ${errorMsg} (${speechUrl})`);
      return {
        success: false,
        provider: 'pocket-tts',
        mimeType: 'audio/wav',
        status: res.status,
        latencyMs,
        durationMs: latencyMs,
        error: errorMsg,
      };
    }

    const mimeType =
      magic.format === 'mp3' || contentType.includes('mpeg') || contentType.includes('mp3')
        ? 'audio/mpeg'
        : magic.format === 'ogg' || contentType.includes('ogg')
        ? 'audio/ogg'
        : 'audio/wav';

    return {
      success: true,
      provider: 'pocket_tts',
      voiceModelUsed: modelName,
      audioBase64: buf.toString('base64'),
      mimeType,
      status: res.status,
      latencyMs,
      durationMs: latencyMs,
    };
  } catch (err: any) {
    const latencyMs = Date.now() - tStart;
    const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
    const causeMsg = err?.cause?.code ? `${err.cause.code} (${err.cause.message || err.message})` : (err?.message || String(err));
    const errorMsg = controller.signal.reason instanceof Error ? controller.signal.reason.message : isAbort
      ? `Timeout de ${timeoutMs}ms excedido em ${speechUrl}`
      : `Erro de rede em ${speechUrl}: ${causeMsg}`;
    console.error(`[TTS][Pocket] FALHA: ${errorMsg}`);
    return {
      success: false,
      provider: 'pocket-tts',
      mimeType: 'audio/wav',
      latencyMs,
      durationMs: latencyMs,
      error: errorMsg,
    };
  } finally {
    clearTimeout(synthTimer);
    if (activeSynthesis === controller) activeSynthesis = null;
  }
}

/**
 * Síntese vocal local dedicada exclusivamente ao Kyutai Pocket TTS (portuguese_24l).
 * Piper ONNX e Windows SAPI foram extirpados na Etapa 14.5.
 */
export async function speakLocalTts(text: string, options?: LocalTtsOptions): Promise<LocalTtsResult> {
  return speakPocketTts(text, options);
}
