import * as fs from 'fs';
import * as path from 'path';
import { detectVoiceRefFormat, wrapPcmWithWavHeader } from './openRouterTts';
import { findFirstExistingPath } from './localTts';

export type TtsProviderId = 'openrouter' | 'fish_audio' | 'elevenlabs' | 'cheaperinference';

export const TTS_PROVIDER_LABELS: Record<TtsProviderId, string> = {
  openrouter: 'OpenRouter',
  fish_audio: 'Fish Audio',
  elevenlabs: 'ElevenLabs',
  cheaperinference: 'CheaperInference',
};

export const CHEAPER_INFERENCE_VOICES = [
  { id: 'onyx', label: 'Onyx (preset)' },
  { id: 'alloy', label: 'Alloy (preset)' },
  { id: 'echo', label: 'Echo (preset)' },
  { id: 'fable', label: 'Fable (preset)' },
  { id: 'nova', label: 'Nova (preset)' },
  { id: 'shimmer', label: 'Shimmer (preset)' },
] as const;

export type CheaperInferenceVoiceId = (typeof CHEAPER_INFERENCE_VOICES)[number]['id'];

export const CHEAPER_INFERENCE_VOICE_IDS: ReadonlySet<string> = new Set(
  CHEAPER_INFERENCE_VOICES.map((v) => v.id)
);

export const CHEAPER_INFERENCE_MODELS = ['s3-pro', 'tts-1', 'tts-1-hd'] as const;

export const FISH_AUDIO_MODELS = [
  's3-pro-free',
  's3-pro',
  's2.1-pro-free',
  's2.1-pro',
  'drama-3',
] as const;

export const ELEVENLABS_MODELS = [
  'eleven_multilingual_v2',
  'eleven_turbo_v2_5',
  'eleven_flash_v2_5',
  'eleven_monolingual_v1',
] as const;

export const OPENROUTER_SUGGESTED_MODELS = [
  'fish-audio/s3-pro:free',
  'fish-audio/s2.1-pro-free:free',
  'openai/gpt-4o-mini-tts',
  'openai/tts-1',
  'openai/tts-1-hd',
] as const;

export const OPENROUTER_PRESET_VOICES = [
  'onyx',
  'alloy',
  'echo',
  'fable',
  'nova',
  'shimmer',
  'coral',
  'sage',
] as const;

export const TEST_VOICE_FIXED_PHRASE =
  'Olá, senhor. Este é um teste isolado de voz do Jarvis.';

const DEFAULT_OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/audio/speech';
const DEFAULT_OPENROUTER_INSTRUCTIONS =
  'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.';
const DEFAULT_TIMEOUT_MS = 15000;

export interface TtsOpenRouterAdvanced {
  endpoint?: string;
  format?: 'mp3' | 'wav' | 'pcm';
  sampleRate?: number;
  speed?: number;
  instructions?: string;
  voiceRefPath?: string;
  refText?: string;
  timeoutMs?: number;
}

export interface TtsProfile {
  id: string;
  name: string;
  provider: TtsProviderId;
  model: string;
  voice: string;
  /** Quando true, prioriza a chave já configurada no .env mesmo se houver chave salva antiga */
  preferEnvKey?: boolean;
  /** Exclusivo para OpenRouter */
  openRouter?: TtsOpenRouterAdvanced;
}

export interface TtsPublicProfile extends TtsProfile {
  hasSavedKey: boolean;
  hasEnvKey: boolean;
  credentialSource: 'saved' | 'env' | 'none';
}

export interface TtsEnvDefaults {
  envKeyAvailable: Record<TtsProviderId, boolean>;
  fishAudioVoiceId: string;
  elevenLabsVoiceId: string;
  cheaperVoice: string;
  openRouter: {
    endpoint: string;
    model: string;
    format: 'mp3' | 'wav' | 'pcm';
    sampleRate: number;
    speed: number;
    instructions: string;
    voiceRefPath: string;
    voiceRefExists: boolean;
    refText: string;
    timeoutMs: number;
  };
}

export interface TtsPublicState {
  profiles: TtsPublicProfile[];
  primaryProfileId: string;
  fallbackEnabled: boolean;
  fallbackProfileId: string | null;
  encryptionAvailable: boolean;
  envDefaults: TtsEnvDefaults;
}

export interface TtsPersistedSettings {
  version: 1;
  profiles: TtsProfile[];
  primaryProfileId: string;
  fallbackEnabled: boolean;
  fallbackProfileId: string | null;
}

interface EncryptedSecretEntry {
  scheme: 'dpapi';
  cipherBase64: string;
  updatedAt: number;
}

interface PersistedSecretsFile {
  version: 1;
  entries: Record<string, EncryptedSecretEntry>;
}

export interface SecretProtector {
  isAvailable(): boolean;
  encrypt(plainText: string): Buffer;
  decrypt(cipher: Buffer): string;
}

export interface TtsFallbackOrigin {
  profileId: string;
  profileName: string;
  provider: TtsProviderId;
  providerLabel: string;
  model: string;
  status: number;
  reason: string;
  error: string;
}

export interface TtsSpeakResponse {
  success: boolean;
  profileId: string;
  profileName: string;
  provider: TtsProviderId;
  providerLabel: string;
  model: string;
  voiceUsed: string;
  voiceLabel: string;
  voiceMode: 'cloned' | 'preset' | 'voice_id';
  status: number;
  audioBase64?: string;
  mimeType: string;
  durationMs: number;
  fallbackUsed: boolean;
  fallbackFrom?: TtsFallbackOrigin;
  error?: string;
  isTest?: boolean;
}

export interface SaveTtsProfilePayload {
  profile: TtsProfile;
  /** Chave write-only enviada pelo HUD; string vazia/undefined mantém a credencial existente */
  apiKey?: string;
  clearSavedKey?: boolean;
}

export interface SaveTtsRoutingPayload {
  primaryProfileId: string;
  fallbackEnabled: boolean;
  fallbackProfileId: string | null;
}

export interface TestTtsProfilePayload {
  profile: TtsProfile;
  /** Chave temporária write-only em edição (não persiste em disco) */
  apiKey?: string;
}

export interface JarvisTtsRuntimeOptions {
  userDataDir?: string;
  env?: Record<string, string | undefined>;
  protector?: SecretProtector;
  fetchImpl?: typeof fetch;
  registerSecretForRedaction?: (secret: string) => void;
  /** Quando false (ex.: testes unitários), nunca busca jarvis_prompt.(wav|mp3) implícito do workspace */
  allowWorkspaceVoiceRefFallback?: boolean;
}

export function openRouterSupportsVoiceCloning(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return true;
  if (m.startsWith('openai/')) return false;
  return true;
}

export function openRouterSupportsSpeed(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return false;
  if (m.startsWith('fish-audio/') || m.includes('heygen')) return false;
  return true;
}

export function openRouterSupportsInstructions(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (m === 'openai/tts-1' || m === 'openai/tts-1-hd') return false;
  return true;
}

function maskVoiceIdentifier(raw: string): string {
  const clean = (raw || '').trim();
  if (!clean) return 'não definida';
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

export function formatVoiceSummaryLabel(
  provider: TtsProviderId,
  model: string,
  voiceUsed: string
): string {
  const pLabel = TTS_PROVIDER_LABELS[provider] || provider;
  const vDisplay = voiceUsed.startsWith('preset:') || voiceUsed.startsWith('clone:')
    ? voiceUsed
    : maskVoiceIdentifier(voiceUsed);
  return `${pLabel} · ${model} · ${vDisplay}`;
}

function writeAtomicJson(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, targetPath);
}

function normalizeOpenRouterFormat(raw?: string): 'mp3' | 'wav' | 'pcm' {
  const f = (raw || '').trim().toLowerCase();
  if (f === 'pcm' || f === 'wav' || f === 'mp3') return f;
  return 'mp3';
}

export function sanitizeProfileFields(input: TtsProfile): TtsProfile {
  const provider: TtsProviderId =
    input.provider === 'fish_audio' ||
    input.provider === 'elevenlabs' ||
    input.provider === 'cheaperinference' ||
    input.provider === 'openrouter'
      ? input.provider
      : 'openrouter';

  const id = (input.id || '').trim() || `tts-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const name = (input.name || '').trim().slice(0, 80) || `${TTS_PROVIDER_LABELS[provider]} Voz`;
  let model = (input.model || '').trim().slice(0, 120);
  let voice = (input.voice || '').trim().slice(0, 160);

  if (provider === 'fish_audio') {
    if (!model) model = 's3-pro-free';
    return {
      id,
      name,
      provider,
      model,
      voice,
      ...(input.preferEnvKey ? { preferEnvKey: true } : {}),
    };
  }

  if (provider === 'elevenlabs') {
    if (!model) model = 'eleven_multilingual_v2';
    return {
      id,
      name,
      provider,
      model,
      voice,
      ...(input.preferEnvKey ? { preferEnvKey: true } : {}),
    };
  }

  if (provider === 'cheaperinference') {
    if (!model) model = 's3-pro';
    const normalizedVoice = voice.toLowerCase();
    voice = CHEAPER_INFERENCE_VOICE_IDS.has(normalizedVoice) ? normalizedVoice : '';
    return {
      id,
      name,
      provider,
      model,
      voice,
      ...(input.preferEnvKey ? { preferEnvKey: true } : {}),
    };
  }

  // OpenRouter: mantém campos avançados apenas onde aplicável
  if (!model) model = 'fish-audio/s3-pro:free';
  const cloningSupported = openRouterSupportsVoiceCloning(model);
  if (!voice) {
    voice = cloningSupported ? 'clone' : 'onyx';
  } else if (voice === 'clone' && !cloningSupported) {
    voice = 'onyx';
  }

  const rawAdv = input.openRouter || {};
  const format = normalizeOpenRouterFormat(rawAdv.format);
  const endpoint = (rawAdv.endpoint || '').trim() || DEFAULT_OPENROUTER_ENDPOINT;
  const timeoutMs =
    typeof rawAdv.timeoutMs === 'number' && Number.isFinite(rawAdv.timeoutMs)
      ? Math.min(60000, Math.max(50, Math.round(rawAdv.timeoutMs)))
      : DEFAULT_TIMEOUT_MS;

  const openRouter: TtsOpenRouterAdvanced = {
    endpoint,
    format,
    timeoutMs,
  };

  if (format === 'pcm') {
    const sr = Number(rawAdv.sampleRate);
    openRouter.sampleRate = Number.isFinite(sr) && sr >= 8000 && sr <= 96000 ? Math.round(sr) : 44100;
  }

  if (openRouterSupportsSpeed(model) && typeof rawAdv.speed === 'number' && Number.isFinite(rawAdv.speed)) {
    openRouter.speed = Math.min(4, Math.max(0.25, Number(rawAdv.speed.toFixed(2))));
  }

  if (openRouterSupportsInstructions(model) && typeof rawAdv.instructions === 'string') {
    openRouter.instructions = rawAdv.instructions.trim().slice(0, 800);
  }

  if (voice === 'clone') {
    if (typeof rawAdv.voiceRefPath === 'string' && rawAdv.voiceRefPath.trim()) {
      openRouter.voiceRefPath = rawAdv.voiceRefPath.trim().slice(0, 500);
    }
    if (typeof rawAdv.refText === 'string' && rawAdv.refText.trim()) {
      openRouter.refText = rawAdv.refText.trim().slice(0, 600);
    }
  }

  return {
    id,
    name,
    provider,
    model,
    voice,
    ...(input.preferEnvKey ? { preferEnvKey: true } : {}),
    openRouter,
  };
}

export class JarvisTtsService {
  private userDataDir: string;
  private envOverride?: Record<string, string | undefined>;
  private protector: SecretProtector;
  private fetchImpl?: typeof fetch;
  private registerSecretCb?: (secret: string) => void;
  private allowWorkspaceVoiceRefFallback: boolean;

  private loaded = false;
  private settings!: TtsPersistedSettings;
  private secrets: Record<string, EncryptedSecretEntry> = {};

  constructor(options: JarvisTtsRuntimeOptions = {}) {
    this.userDataDir = options.userDataDir || process.cwd();
    this.envOverride = options.env;
    this.protector = options.protector || {
      isAvailable: () => false,
      encrypt: () => {
        throw new Error('Proteção de credenciais do Windows (DPAPI) indisponível neste contexto.');
      },
      decrypt: () => {
        throw new Error('Proteção de credenciais do Windows (DPAPI) indisponível neste contexto.');
      },
    };
    this.fetchImpl = options.fetchImpl;
    this.registerSecretCb = options.registerSecretForRedaction;
    this.allowWorkspaceVoiceRefFallback = options.allowWorkspaceVoiceRefFallback ?? true;
  }

  public configureRuntime(options: JarvisTtsRuntimeOptions): void {
    if (options.userDataDir) this.userDataDir = options.userDataDir;
    if (options.env !== undefined) this.envOverride = options.env;
    if (options.protector) this.protector = options.protector;
    if (options.fetchImpl !== undefined) this.fetchImpl = options.fetchImpl;
    if (options.registerSecretForRedaction) this.registerSecretCb = options.registerSecretForRedaction;
    if (options.allowWorkspaceVoiceRefFallback !== undefined) {
      this.allowWorkspaceVoiceRefFallback = options.allowWorkspaceVoiceRefFallback;
    }
    this.loaded = false;
    this.ensureLoaded();
  }

  private getEnv(): Record<string, string | undefined> {
    return this.envOverride ?? process.env;
  }

  private getSettingsPath(): string {
    return path.join(this.userDataDir, 'jarvis_tts_settings.json');
  }

  private getSecretsPath(): string {
    return path.join(this.userDataDir, 'jarvis_tts_secrets.json');
  }

  private redactSecretValue(val?: string): void {
    const trimmed = (val || '').trim();
    if (trimmed.length >= 6) {
      this.registerSecretCb?.(trimmed);
    }
  }

  private sanitizeLogError(text: string, secretToStrip?: string): string {
    let out = (text || '').trim();
    const s = (secretToStrip || '').trim();
    if (s && s.length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
    const env = this.getEnv();
    for (const k of [
      'OPENROUTER_API_KEY',
      'FISH_AUDIO_API_KEY',
      'ELEVENLABS_API_KEY',
      'CHEAPER_INFERENCE_API_KEY',
    ]) {
      const ek = (env[k] || '').trim();
      if (ek.length >= 4) {
        out = out.split(ek).join('[REDACTED]');
      }
    }
    return out.slice(0, 220);
  }

  private getEnvApiKey(provider: TtsProviderId): string {
    const env = this.getEnv();
    switch (provider) {
      case 'openrouter':
        return (env.OPENROUTER_API_KEY || '').trim();
      case 'fish_audio':
        return (env.FISH_AUDIO_API_KEY || '').trim();
      case 'elevenlabs':
        return (env.ELEVENLABS_API_KEY || '').trim();
      case 'cheaperinference':
        return (env.CHEAPER_INFERENCE_API_KEY || '').trim();
    }
  }

  public resolveOpenRouterVoiceRefPath(customPath?: string): string | null {
    const explicit = (customPath || '').trim();
    if (explicit) {
      const foundExplicit = findFirstExistingPath([explicit]);
      if (foundExplicit) return foundExplicit;
      return fs.existsSync(explicit) ? explicit : null;
    }

    const env = this.getEnv();
    const envRef = (env.OPENROUTER_VOICE_REF_PATH || '').trim();
    if (envRef) {
      const foundEnv = findFirstExistingPath([envRef]);
      if (foundEnv) return foundEnv;
      if (fs.existsSync(envRef)) return envRef;
    }

    if (!this.allowWorkspaceVoiceRefFallback) {
      return null;
    }

    return findFirstExistingPath([
      'resources/voice/jarvis_prompt.wav',
      'resources/voice/jarvis_prompt.mp3',
      'electron/assets/voice/jarvis_prompt.wav',
      'electron/assets/voice/jarvis_prompt.mp3',
    ]);
  }

  public getEnvDefaults(): TtsEnvDefaults {
    const env = this.getEnv();
    const format = normalizeOpenRouterFormat(env.OPENROUTER_TTS_FORMAT || 'pcm');
    const sr = Number(env.OPENROUTER_TTS_PCM_SAMPLE_RATE);
    const sp = Number(env.OPENROUTER_TTS_SPEED);
    const tm = Number(env.OPENROUTER_TTS_TIMEOUT_MS);
    const refResolved = this.resolveOpenRouterVoiceRefPath();
    const rawCheaperVoice = (env.CHEAPER_TTS_VOICE || '').trim().toLowerCase();

    return {
      envKeyAvailable: {
        openrouter: Boolean(this.getEnvApiKey('openrouter')),
        fish_audio: Boolean(this.getEnvApiKey('fish_audio')),
        elevenlabs: Boolean(this.getEnvApiKey('elevenlabs')),
        cheaperinference: Boolean(this.getEnvApiKey('cheaperinference')),
      },
      fishAudioVoiceId: (env.FISH_AUDIO_VOICE_ID || '').trim(),
      elevenLabsVoiceId: (env.ELEVENLABS_VOICE_ID || '').trim(),
      cheaperVoice: CHEAPER_INFERENCE_VOICE_IDS.has(rawCheaperVoice) ? rawCheaperVoice : 'onyx',
      openRouter: {
        endpoint: (env.OPENROUTER_TTS_URL || '').trim() || DEFAULT_OPENROUTER_ENDPOINT,
        model: (env.OPENROUTER_TTS_MODEL || '').trim() || 'fish-audio/s3-pro:free',
        format,
        sampleRate: Number.isFinite(sr) && sr > 0 ? Math.round(sr) : 44100,
        speed: Number.isFinite(sp) && sp >= 0.25 && sp <= 4 ? sp : 1,
        instructions: (env.OPENROUTER_TTS_INSTRUCTIONS || '').trim() || DEFAULT_OPENROUTER_INSTRUCTIONS,
        voiceRefPath: (env.OPENROUTER_VOICE_REF_PATH || '').trim(),
        voiceRefExists: Boolean(refResolved),
        refText: (env.OPENROUTER_TTS_REF_TEXT || '').trim(),
        timeoutMs: Number.isFinite(tm) && tm >= 2000 ? Math.round(tm) : DEFAULT_TIMEOUT_MS,
      },
    };
  }

  private buildInitialSettingsFromEnv(): TtsPersistedSettings {
    const d = this.getEnvDefaults();
    const profiles: TtsProfile[] = [];

    const openRouterProfile = sanitizeProfileFields({
      id: 'openrouter-default',
      name: 'OpenRouter — Jarvis',
      provider: 'openrouter',
      model: d.openRouter.model,
      voice: openRouterSupportsVoiceCloning(d.openRouter.model) && d.openRouter.voiceRefExists ? 'clone' : 'onyx',
      openRouter: {
        endpoint: d.openRouter.endpoint,
        format: d.openRouter.format,
        sampleRate: d.openRouter.sampleRate,
        speed: d.openRouter.speed,
        instructions: d.openRouter.instructions,
        voiceRefPath: d.openRouter.voiceRefPath || undefined,
        refText: d.openRouter.refText || undefined,
        timeoutMs: d.openRouter.timeoutMs,
      },
    });
    profiles.push(openRouterProfile);

    if (d.envKeyAvailable.fish_audio || d.fishAudioVoiceId) {
      profiles.push(
        sanitizeProfileFields({
          id: 'fish-audio-default',
          name: 'Fish Audio — s3-pro-free',
          provider: 'fish_audio',
          model: 's3-pro-free',
          voice: d.fishAudioVoiceId,
        })
      );
    }

    if (d.envKeyAvailable.elevenlabs || d.elevenLabsVoiceId) {
      profiles.push(
        sanitizeProfileFields({
          id: 'elevenlabs-default',
          name: 'ElevenLabs — Jarvis',
          provider: 'elevenlabs',
          model: 'eleven_multilingual_v2',
          voice: d.elevenLabsVoiceId,
        })
      );
    }

    if (d.envKeyAvailable.cheaperinference) {
      profiles.push(
        sanitizeProfileFields({
          id: 'cheaper-default',
          name: `CheaperInference — ${d.cheaperVoice}`,
          provider: 'cheaperinference',
          model: 's3-pro',
          voice: d.cheaperVoice,
        })
      );
    }

    let primaryId = openRouterProfile.id;
    if (!d.envKeyAvailable.openrouter) {
      const firstConfigured = profiles.find((p) => d.envKeyAvailable[p.provider]);
      if (firstConfigured) primaryId = firstConfigured.id;
    }

    return {
      version: 1,
      profiles,
      primaryProfileId: primaryId,
      fallbackEnabled: false, // Obrigatório: desligado por padrão!
      fallbackProfileId: null,
    };
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;

    // 1. Carrega cofre criptografado
    this.secrets = {};
    const secretsPath = this.getSecretsPath();
    if (fs.existsSync(secretsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf-8')) as PersistedSecretsFile;
        if (parsed && typeof parsed.entries === 'object' && parsed.entries !== null) {
          for (const [k, v] of Object.entries(parsed.entries)) {
            if (v && v.scheme === 'dpapi' && typeof v.cipherBase64 === 'string' && v.cipherBase64.length > 0) {
              this.secrets[k] = v;
              // Registra segredo descriptografado no redator de logs sem expor fora do main process
              if (this.protector.isAvailable()) {
                try {
                  const plain = this.protector.decrypt(Buffer.from(v.cipherBase64, 'base64'));
                  this.redactSecretValue(plain);
                } catch {}
              }
            }
          }
        }
      } catch (err: any) {
        console.warn('[TTS] Falha ao ler cofre de chaves de voz:', err?.message || err);
      }
    }

    // 2. Carrega preferências de perfis e roteamento
    const settingsPath = this.getSettingsPath();
    if (fs.existsSync(settingsPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Partial<TtsPersistedSettings>;
        if (raw && Array.isArray(raw.profiles) && raw.profiles.length > 0) {
          const cleanProfiles = raw.profiles.map((p) => sanitizeProfileFields(p));
          const primaryExists = cleanProfiles.some((p) => p.id === raw.primaryProfileId);
          const primaryProfileId = primaryExists ? String(raw.primaryProfileId) : cleanProfiles[0].id;
          const fallbackEnabled = raw.fallbackEnabled === true;
          const rawFallbackId = typeof raw.fallbackProfileId === 'string' ? raw.fallbackProfileId : null;
          const fallbackValid =
            rawFallbackId &&
            rawFallbackId !== primaryProfileId &&
            cleanProfiles.some((p) => p.id === rawFallbackId);

          this.settings = {
            version: 1,
            profiles: cleanProfiles,
            primaryProfileId,
            fallbackEnabled: fallbackEnabled && Boolean(fallbackValid),
            fallbackProfileId: fallbackValid ? rawFallbackId : null,
          };
          return;
        }
      } catch (err: any) {
        console.warn('[TTS] Falha ao ler preferências de voz, recriando padrões:', err?.message || err);
      }
    }

    this.settings = this.buildInitialSettingsFromEnv();
  }

  private persistSettings(): void {
    writeAtomicJson(this.getSettingsPath(), this.settings);
  }

  private persistSecrets(): void {
    const payload: PersistedSecretsFile = {
      version: 1,
      entries: this.secrets,
    };
    writeAtomicJson(this.getSecretsPath(), payload);
  }

  private setEncryptedSecret(profileId: string, apiKey: string): void {
    const clean = apiKey.trim();
    if (!clean) return;
    this.redactSecretValue(clean);
    if (!this.protector.isAvailable()) {
      throw new Error(
        'A proteção de credenciais do Windows (safeStorage / DPAPI) não está disponível para salvar a chave.'
      );
    }
    const encrypted = this.protector.encrypt(clean);
    this.secrets[profileId] = {
      scheme: 'dpapi',
      cipherBase64: encrypted.toString('base64'),
      updatedAt: Date.now(),
    };
    this.persistSecrets();
  }

  private getDecryptedSecret(profileId: string): string {
    const entry = this.secrets[profileId];
    if (!entry || !entry.cipherBase64) return '';
    if (!this.protector.isAvailable()) return '';
    try {
      const plain = this.protector.decrypt(Buffer.from(entry.cipherBase64, 'base64')).trim();
      this.redactSecretValue(plain);
      return plain;
    } catch {
      return '';
    }
  }

  private resolveCredentialForProfile(profile: TtsProfile, transientApiKey?: string): string {
    const transient = (transientApiKey || '').trim();
    if (transient) {
      this.redactSecretValue(transient);
      return transient;
    }
    const envKey = this.getEnvApiKey(profile.provider);
    if (profile.preferEnvKey && envKey) {
      return envKey;
    }
    const savedKey = this.getDecryptedSecret(profile.id);
    if (savedKey) return savedKey;
    return envKey;
  }

  private toPublicProfile(profile: TtsProfile): TtsPublicProfile {
    const hasSavedKey = Boolean(this.secrets[profile.id]?.cipherBase64);
    const hasEnvKey = Boolean(this.getEnvApiKey(profile.provider));
    let credentialSource: 'saved' | 'env' | 'none' = 'none';
    if (profile.preferEnvKey && hasEnvKey) {
      credentialSource = 'env';
    } else if (hasSavedKey) {
      credentialSource = 'saved';
    } else if (hasEnvKey) {
      credentialSource = 'env';
    }
    return {
      ...profile,
      hasSavedKey,
      hasEnvKey,
      credentialSource,
    };
  }

  public getPublicState(): TtsPublicState {
    this.ensureLoaded();
    return {
      profiles: this.settings.profiles.map((p) => this.toPublicProfile(p)),
      primaryProfileId: this.settings.primaryProfileId,
      fallbackEnabled: this.settings.fallbackEnabled,
      fallbackProfileId: this.settings.fallbackProfileId,
      encryptionAvailable: this.protector.isAvailable(),
      envDefaults: this.getEnvDefaults(),
    };
  }

  public saveProfile(payload: SaveTtsProfilePayload): {
    success: boolean;
    state: TtsPublicState;
    savedProfileId?: string;
    error?: string;
  } {
    this.ensureLoaded();
    try {
      const clean = sanitizeProfileFields(payload.profile);

      if (clean.provider === 'cheaperinference' && !CHEAPER_INFERENCE_VOICE_IDS.has(clean.voice)) {
        return {
          success: false,
          state: this.getPublicState(),
          error: 'Escolha uma das vozes suportadas pelo CheaperInference.',
        };
      }

      if ((clean.provider === 'fish_audio' || clean.provider === 'elevenlabs') && !clean.voice.trim()) {
        return {
          success: false,
          state: this.getPublicState(),
          error: `Informe o Voice ID para o perfil ${TTS_PROVIDER_LABELS[clean.provider]}.`,
        };
      }

      if (payload.clearSavedKey) {
        delete this.secrets[clean.id];
        this.persistSecrets();
      }

      const incomingKey = (payload.apiKey || '').trim();
      if (incomingKey) {
        this.setEncryptedSecret(clean.id, incomingKey);
        clean.preferEnvKey = false;
      }

      const existingIdx = this.settings.profiles.findIndex((p) => p.id === clean.id);
      if (existingIdx >= 0) {
        this.settings.profiles[existingIdx] = clean;
      } else {
        this.settings.profiles.push(clean);
      }

      if (!this.settings.profiles.some((p) => p.id === this.settings.primaryProfileId)) {
        this.settings.primaryProfileId = clean.id;
      }

      this.persistSettings();
      return {
        success: true,
        savedProfileId: clean.id,
        state: this.getPublicState(),
      };
    } catch (err: any) {
      return {
        success: false,
        state: this.getPublicState(),
        error: this.sanitizeLogError(err?.message || String(err), payload.apiKey),
      };
    }
  }

  public clearSavedKey(profileId: string): { success: boolean; state: TtsPublicState } {
    this.ensureLoaded();
    if (this.secrets[profileId]) {
      delete this.secrets[profileId];
      this.persistSecrets();
    }
    const prof = this.settings.profiles.find((p) => p.id === profileId);
    if (prof) {
      prof.preferEnvKey = true;
      this.persistSettings();
    }
    return { success: true, state: this.getPublicState() };
  }

  public deleteProfile(profileId: string): {
    success: boolean;
    state: TtsPublicState;
    error?: string;
  } {
    this.ensureLoaded();
    if (this.settings.profiles.length <= 1) {
      return {
        success: false,
        state: this.getPublicState(),
        error: 'Mantenha ao menos um perfil de voz configurado.',
      };
    }

    const nextProfiles = this.settings.profiles.filter((p) => p.id !== profileId);
    if (nextProfiles.length === this.settings.profiles.length) {
      return { success: true, state: this.getPublicState() };
    }

    this.settings.profiles = nextProfiles;
    if (this.secrets[profileId]) {
      delete this.secrets[profileId];
      this.persistSecrets();
    }

    if (this.settings.primaryProfileId === profileId) {
      this.settings.primaryProfileId = nextProfiles[0].id;
    }
    if (
      this.settings.fallbackProfileId === profileId ||
      this.settings.fallbackProfileId === this.settings.primaryProfileId
    ) {
      this.settings.fallbackProfileId = null;
      this.settings.fallbackEnabled = false;
    }

    this.persistSettings();
    return { success: true, state: this.getPublicState() };
  }

  public saveRouting(payload: SaveTtsRoutingPayload): {
    success: boolean;
    state: TtsPublicState;
    error?: string;
  } {
    this.ensureLoaded();
    const primary = this.settings.profiles.find((p) => p.id === payload.primaryProfileId);
    if (!primary) {
      return {
        success: false,
        state: this.getPublicState(),
        error: 'Selecione um perfil válido como voz principal.',
      };
    }

    if (payload.fallbackEnabled) {
      if (!payload.fallbackProfileId || payload.fallbackProfileId === primary.id) {
        return {
          success: false,
          state: this.getPublicState(),
          error: 'Para habilitar o fallback, escolha um perfil alternativo diferente da voz principal.',
        };
      }
      const fallback = this.settings.profiles.find((p) => p.id === payload.fallbackProfileId);
      if (!fallback) {
        return {
          success: false,
          state: this.getPublicState(),
          error: 'O perfil alternativo selecionado não foi encontrado.',
        };
      }
      this.settings.primaryProfileId = primary.id;
      this.settings.fallbackEnabled = true;
      this.settings.fallbackProfileId = fallback.id;
    } else {
      this.settings.primaryProfileId = primary.id;
      this.settings.fallbackEnabled = false;
      this.settings.fallbackProfileId =
        payload.fallbackProfileId &&
        payload.fallbackProfileId !== primary.id &&
        this.settings.profiles.some((p) => p.id === payload.fallbackProfileId)
          ? payload.fallbackProfileId
          : null;
    }

    this.persistSettings();
    return { success: true, state: this.getPublicState() };
  }

  /**
   * Executa uma única chamada HTTP ao provedor do perfil, sem retries e sem sondar outros provedores.
   */
  private async synthesizeSingleProfile(
    rawProfile: TtsProfile,
    text: string,
    options?: { personaStyle?: string; transientApiKey?: string; observe?: (name:string,model:string,key?:string)=>void }
  ): Promise<Omit<TtsSpeakResponse, 'fallbackUsed' | 'fallbackFrom' | 'isTest'>> {
    const profile = sanitizeProfileFields(rawProfile);
    const providerLabel = TTS_PROVIDER_LABELS[profile.provider];
    const sanitizedText = (text || '').trim();
    const t0 = Date.now();

    if (!sanitizedText) {
      return {
        success: false,
        profileId: profile.id,
        profileName: profile.name,
        provider: profile.provider,
        providerLabel,
        model: profile.model,
        voiceUsed: profile.voice || 'none',
        voiceLabel: formatVoiceSummaryLabel(profile.provider, profile.model, profile.voice || 'none'),
        voiceMode: 'preset',
        status: 400,
        mimeType: 'audio/mpeg',
        durationMs: 0,
        error: 'Texto vazio para síntese de voz.',
      };
    }

    const apiKey = this.resolveCredentialForProfile(profile, options?.transientApiKey);
    if (!apiKey) {
      return {
        success: false,
        profileId: profile.id,
        profileName: profile.name,
        provider: profile.provider,
        providerLabel,
        model: profile.model,
        voiceUsed: profile.voice || 'none',
        voiceLabel: formatVoiceSummaryLabel(profile.provider, profile.model, profile.voice || 'none'),
        voiceMode: 'preset',
        status: 401,
        mimeType: 'audio/mpeg',
        durationMs: 0,
        error: `Chave de API ausente para ${providerLabel}.`,
      };
    }

    // Validações específicas antes de disparar rede
    let endpoint = '';
    let headers: Record<string, string> = {};
    let body: Record<string, unknown> = {};
    let timeoutMs = DEFAULT_TIMEOUT_MS;
    let voiceUsed = profile.voice;
    let voiceMode: 'cloned' | 'preset' | 'voice_id' = 'voice_id';
    let expectedPcmSampleRate = 0;

    if (profile.provider === 'fish_audio') {
      const voiceId = profile.voice.trim();
      if (!voiceId) {
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed: 'none',
          voiceLabel: `${providerLabel} · ${profile.model} · sem Voice ID`,
          voiceMode: 'voice_id',
          status: 422,
          mimeType: 'audio/mpeg',
          durationMs: 0,
          error: 'Voice ID da Fish Audio não configurado no perfil.',
        };
      }
      endpoint = 'https://api.fish.audio/v1/tts';
      headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        model: profile.model || 's3-pro-free',
      };
      body = {
        text: sanitizedText,
        reference_id: voiceId,
        format: 'mp3',
      };
      voiceUsed = voiceId;
      voiceMode = 'voice_id';
    } else if (profile.provider === 'elevenlabs') {
      const voiceId = profile.voice.trim();
      if (!voiceId) {
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed: 'none',
          voiceLabel: `${providerLabel} · ${profile.model} · sem Voice ID`,
          voiceMode: 'voice_id',
          status: 422,
          mimeType: 'audio/mpeg',
          durationMs: 0,
          error: 'Voice ID da ElevenLabs não configurado no perfil.',
        };
      }
      endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;
      headers = {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      };
      body = {
        text: sanitizedText,
        model_id: profile.model || 'eleven_multilingual_v2',
        voice_settings: { stability: 0.5, similarity_boost: 0.8 },
      };
      voiceUsed = voiceId;
      voiceMode = 'voice_id';
    } else if (profile.provider === 'cheaperinference') {
      const presetVoice = profile.voice.trim().toLowerCase();
      if (!CHEAPER_INFERENCE_VOICE_IDS.has(presetVoice)) {
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed: 'none',
          voiceLabel: `${providerLabel} · ${profile.model} · voz inválida`,
          voiceMode: 'preset',
          status: 422,
          mimeType: 'audio/mpeg',
          durationMs: 0,
          error: 'Voz selecionada não é suportada pelo CheaperInference.',
        };
      }
      endpoint = 'https://api.cheaperinference.com/v1/audio/speech';
      headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      };
      body = {
        model: profile.model || 's3-pro',
        input: sanitizedText,
        voice: presetVoice,
        response_format: 'mp3',
      };
      voiceUsed = `preset:${presetVoice}`;
      voiceMode = 'preset';
      timeoutMs = 20000;
    } else {
      // OpenRouter
      const adv = profile.openRouter || {};
      const isHeyGen = profile.model.toLowerCase().includes('heygen');
      const format: 'mp3' | 'wav' | 'pcm' = isHeyGen ? 'pcm' : normalizeOpenRouterFormat(adv.format);
      endpoint = (adv.endpoint || '').trim() || DEFAULT_OPENROUTER_ENDPOINT;
      timeoutMs =
        typeof adv.timeoutMs === 'number' && Number.isFinite(adv.timeoutMs)
          ? Math.min(60000, Math.max(100, Math.round(adv.timeoutMs)))
          : DEFAULT_TIMEOUT_MS;

      headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://jarvis.local',
        'X-Title': 'JARVIS Desktop Assistant',
      };

      const payload: Record<string, unknown> = {
        model: profile.model,
        input: sanitizedText,
        response_format: format,
      };

      if (openRouterSupportsInstructions(profile.model)) {
        const baseInst =
          typeof adv.instructions === 'string' ? adv.instructions.trim() : DEFAULT_OPENROUTER_INSTRUCTIONS;
        const combinedInst = [baseInst, options?.personaStyle?.slice(0, 350)].filter(Boolean).join(' ').trim();
        if (combinedInst) {
          payload.instructions = combinedInst;
        }
      }

      if (
        openRouterSupportsSpeed(profile.model) &&
        typeof adv.speed === 'number' &&
        Number.isFinite(adv.speed) &&
        adv.speed !== 1
      ) {
        payload.speed = adv.speed;
      }

      if (profile.voice === 'clone') {
        const refPath = this.resolveOpenRouterVoiceRefPath(adv.voiceRefPath);
        if (!refPath || !fs.existsSync(refPath)) {
          return {
            success: false,
            profileId: profile.id,
            profileName: profile.name,
            provider: profile.provider,
            providerLabel,
            model: profile.model,
            voiceUsed: 'clone:ausente',
            voiceLabel: `${providerLabel} · ${profile.model} · referência ausente`,
            voiceMode: 'cloned',
            status: 422,
            mimeType: 'audio/mpeg',
            durationMs: 0,
            error: 'Áudio de referência para clonagem não encontrado no caminho configurado.',
          };
        }
        let refBuf: Buffer;
        try {
          refBuf = fs.readFileSync(refPath);
        } catch (readErr: any) {
          return {
            success: false,
            profileId: profile.id,
            profileName: profile.name,
            provider: profile.provider,
            providerLabel,
            model: profile.model,
            voiceUsed: 'clone:erro',
            voiceLabel: `${providerLabel} · ${profile.model} · erro na referência`,
            voiceMode: 'cloned',
            status: 422,
            mimeType: 'audio/mpeg',
            durationMs: 0,
            error: `Não foi possível ler o áudio de referência (${readErr?.message || 'erro'}).`,
          };
        }
        if (!refBuf || refBuf.length < 64) {
          return {
            success: false,
            profileId: profile.id,
            profileName: profile.name,
            provider: profile.provider,
            providerLabel,
            model: profile.model,
            voiceUsed: 'clone:invalido',
            voiceLabel: `${providerLabel} · ${profile.model} · referência inválida`,
            voiceMode: 'cloned',
            status: 422,
            mimeType: 'audio/mpeg',
            durationMs: 0,
            error: 'Arquivo de áudio de referência vazio ou inválido.',
          };
        }
        const refFormat = detectVoiceRefFormat(refPath);
        const refText = (adv.refText ?? '').trim();
        payload.input_references = [
          { type: 'input_audio', input_audio: { data: refBuf.toString('base64'), format: refFormat } },
          ...(refText ? [{ type: 'text', text: refText }] : []),
        ];
        voiceUsed = `clone:${path.basename(refPath)}`;
        voiceMode = 'cloned';
      } else {
        payload.voice = profile.voice;
        voiceUsed = `preset:${profile.voice}`;
        voiceMode = 'preset';
      }

      if (format === 'pcm') {
        expectedPcmSampleRate =
          (typeof adv.sampleRate === 'number' && adv.sampleRate > 0 ? adv.sampleRate : 0) ||
          (isHeyGen ? 44100 : 24000);
      }

      body = payload;
    }

    const voiceLabel = formatVoiceSummaryLabel(profile.provider, profile.model, voiceUsed);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const doFetch = this.fetchImpl || fetch;

    try {
      options?.observe?.(providerLabel,profile.model,
        profile.provider==='openrouter' && endpoint===DEFAULT_OPENROUTER_ENDPOINT ? apiKey : undefined);
      const response = await doFetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify(body),
      });

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const durationMs = Date.now() - t0;

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const cleanBody = this.sanitizeLogError(errBody, apiKey);
        const statusLabel = response.status === 429 ? 'HTTP 429 (limite excedido)' : `HTTP ${response.status}`;
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed,
          voiceLabel,
          voiceMode,
          status: response.status,
          mimeType: 'audio/mpeg',
          durationMs,
          error: `${providerLabel} ${statusLabel}${cleanBody ? `: ${cleanBody.slice(0, 120)}` : ''}`,
        };
      }

      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        const unexpectedText = await response.text().catch(() => '');
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed,
          voiceLabel,
          voiceMode,
          status: 502,
          mimeType: 'audio/mpeg',
          durationMs,
          error: `${providerLabel} retornou ${contentType || 'texto'} em vez de áudio: ${this.sanitizeLogError(unexpectedText, apiKey).slice(0, 120)}`,
        };
      }

      const arrayBuffer = await response.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength <= 256) {
        return {
          success: false,
          profileId: profile.id,
          profileName: profile.name,
          provider: profile.provider,
          providerLabel,
          model: profile.model,
          voiceUsed,
          voiceLabel,
          voiceMode,
          status: 502,
          mimeType: 'audio/mpeg',
          durationMs,
          error: `${providerLabel} retornou áudio vazio ou truncado (${arrayBuffer?.byteLength || 0} bytes).`,
        };
      }

      let finalBuffer: Buffer = Buffer.from(arrayBuffer);
      let mimeType = 'audio/mpeg';

      if (expectedPcmSampleRate > 0) {
        const rateMatch = contentType.match(/(?:rate|sample_rate)=(\d+)/i);
        const channelsMatch = contentType.match(/channels=(\d+)/i);
        const detectedRate = rateMatch ? Number(rateMatch[1]) : 0;
        const detectedChannels = channelsMatch ? Number(channelsMatch[1]) : 1;
        const pcmSampleRate =
          Number.isFinite(detectedRate) && detectedRate > 0 ? detectedRate : expectedPcmSampleRate;
        const pcmChannels =
          Number.isFinite(detectedChannels) && detectedChannels >= 1 && detectedChannels <= 2
            ? detectedChannels
            : 1;
        finalBuffer = wrapPcmWithWavHeader(finalBuffer, pcmSampleRate, pcmChannels, 16);
        mimeType = 'audio/wav';
      } else if (
        (finalBuffer.length >= 12 &&
          finalBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
          finalBuffer.subarray(8, 12).toString('ascii') === 'WAVE') ||
        contentType.includes('wav')
      ) {
        mimeType = 'audio/wav';
      } else if (
        (finalBuffer.length >= 4 && finalBuffer.subarray(0, 4).toString('ascii') === 'OggS') ||
        contentType.includes('ogg')
      ) {
        mimeType = 'audio/ogg';
      }

      return {
        success: true,
        profileId: profile.id,
        profileName: profile.name,
        provider: profile.provider,
        providerLabel,
        model: profile.model,
        voiceUsed,
        voiceLabel,
        voiceMode,
        status: response.status,
        audioBase64: finalBuffer.toString('base64'),
        mimeType,
        durationMs,
      };
    } catch (err: any) {
      const durationMs = Date.now() - t0;
      const isAbort =
        controller.signal.aborted ||
        err?.name === 'AbortError' ||
        String(err?.message || '').toLowerCase().includes('abort');
      const rawErr = isAbort
        ? `Timeout (${timeoutMs}ms) em ${providerLabel}`
        : `${providerLabel}: ${this.sanitizeLogError(err?.message || String(err), apiKey)}`;

      return {
        success: false,
        profileId: profile.id,
        profileName: profile.name,
        provider: profile.provider,
        providerLabel,
        model: profile.model,
        voiceUsed,
        voiceLabel,
        voiceMode,
        status: isAbort ? 504 : 503,
        mimeType: 'audio/mpeg',
        durationMs,
        error: rawErr,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fala normal: chama SOMENTE o perfil principal (1 requisição).
   * Se falhar e fallback estiver desligado, retorna o erro sem sondar outros provedores.
   * Se fallback estiver ligado com perfil alternativo configurado, faz no máximo 1 tentativa nele.
   */
  public async speak(text: string, options?: { personaStyle?: string },
    observe?: (name:string,model:string,key?:string)=>void): Promise<TtsSpeakResponse> {
    this.ensureLoaded();
    const primary =
      this.settings.profiles.find((p) => p.id === this.settings.primaryProfileId) ||
      this.settings.profiles[0];

    const primaryRes = await this.synthesizeSingleProfile(primary, text, {
      observe,
      personaStyle: options?.personaStyle,
    });

    if (primaryRes.success) {
      console.info(`[TTS] Voz principal usada: ${primaryRes.voiceLabel} (${primaryRes.durationMs}ms)`);
      return {
        ...primaryRes,
        fallbackUsed: false,
      };
    }

    const reason =
      primaryRes.status === 429
        ? 'rate_limit_429'
        : primaryRes.status === 504
        ? 'timeout'
        : `http_${primaryRes.status}`;

    console.warn(`[TTS] Falha na voz principal (${primary.name} / ${primaryRes.voiceLabel}): ${primaryRes.error}`);

    const fallbackProfile =
      this.settings.fallbackEnabled &&
      this.settings.fallbackProfileId &&
      this.settings.fallbackProfileId !== primary.id
        ? this.settings.profiles.find((p) => p.id === this.settings.fallbackProfileId) || null
        : null;

    if (!fallbackProfile) {
      return {
        ...primaryRes,
        fallbackUsed: false,
      };
    }

    const fallbackOrigin: TtsFallbackOrigin = {
      profileId: primary.id,
      profileName: primary.name,
      provider: primary.provider,
      providerLabel: primaryRes.providerLabel,
      model: primary.model,
      status: primaryRes.status,
      reason,
      error: primaryRes.error || `HTTP ${primaryRes.status}`,
    };

    const fallbackRes = await this.synthesizeSingleProfile(fallbackProfile, text, {
      observe,
      personaStyle: options?.personaStyle,
    });

    if (fallbackRes.success) {
      console.info(
        `[TTS] Fallback usado: ${fallbackRes.voiceLabel} (${fallbackRes.durationMs}ms) após falha em ${primary.name} (${reason})`
      );
      return {
        ...fallbackRes,
        fallbackUsed: true,
        fallbackFrom: fallbackOrigin,
      };
    }

    console.warn(`[TTS] Fallback também falhou (${fallbackProfile.name}): ${fallbackRes.error}`);
    return {
      ...fallbackRes,
      fallbackUsed: true,
      fallbackFrom: fallbackOrigin,
      error: `Principal (${primary.name}): ${primaryRes.error} | Fallback (${fallbackProfile.name}): ${fallbackRes.error}`,
    };
  }

  /**
   * Testa SOMENTE o perfil em edição com frase fixa, sem ativá-lo, sem alterar preferências
   * e sem acionar fallback.
   */
  public async testProfile(payload: TestTtsProfilePayload): Promise<TtsSpeakResponse> {
    this.ensureLoaded();
    const res = await this.synthesizeSingleProfile(payload.profile, TEST_VOICE_FIXED_PHRASE, {
      transientApiKey: payload.apiKey,
    });
    return {
      ...res,
      fallbackUsed: false,
      isTest: true,
    };
  }

  public hasActiveConfiguredVoice(): boolean {
    this.ensureLoaded();
    const primary =
      this.settings.profiles.find((p) => p.id === this.settings.primaryProfileId) ||
      this.settings.profiles[0];
    if (!primary) return false;
    return Boolean(this.resolveCredentialForProfile(primary));
  }
}

export const jarvisTts = new JarvisTtsService();
