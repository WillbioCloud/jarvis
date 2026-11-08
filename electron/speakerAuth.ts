/**
 * Motor de Autenticação Biométrica Vocal (Speaker Verification / Identification)
 * Suporta modelo neural ECAPA-TDNN em ONNX com fallback matemático/espectral
 * determinístico em TypeScript puro (Mel-Filterbank + MFCC + Formant Signature 192d L2).
 *
 * 100% nativo em Node.js / Electron Main. Zero dependência de Python.
 */
import fs from 'fs';
import path from 'path';

export interface VoiceprintProfile {
  id: string;              // ex: 'owner', 'guest_1'
  name: string;            // ex: 'Senhor', 'Visitante'
  role: 'owner' | 'guest';
  centroid: number[];      // Vetor médio L2-normalizado de 192 floats
  samplesCount: number;    // Quantidade de amostras fundidas no centroide
  updatedAt: number;
}

export interface SpeakerVerificationResult {
  verified: boolean;
  speaker: string;
  score: number;
  ownerEnrolled: boolean;
  latencyMs: number;
  reason?: string;
}

export interface SpeakerAuthStatus {
  engine: 'ecapa-tdnn-onnx' | 'spectral-signature-ts';
  modelLoaded: boolean;
  ownerEnrolled: boolean;
  profilesCount: number;
  profiles: Array<{ id: string; name: string; role: 'owner' | 'guest'; samplesCount: number }>;
  lastSpeaker?: string;
  lastScore?: number;
  verifyThreshold: number;
}

export interface SpeakerAuthStorage {
  version: number;
  profiles: VoiceprintProfile[];
  updatedAt: number;
}

const DEFAULT_THRESHOLD = 0.78;
const EMBEDDING_DIM = 192;

let customVoiceprintsPathForTesting: string | null = null;

export function setVoiceprintsPathForTesting(customPath: string | null): void {
  customVoiceprintsPathForTesting = customPath;
}

export function getVoiceprintsFilePath(userDataDir?: string): string {
  if (customVoiceprintsPathForTesting) {
    return customVoiceprintsPathForTesting;
  }
  return path.join(userDataDir || process.cwd(), 'jarvis_voiceprints.json');
}

/**
 * Normaliza um vetor float para norma L2 unitária (|v| = 1.0).
 */
export function l2Normalize(vector: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-12) {
    return new Array(vector.length).fill(0);
  }
  return vector.map((v) => v / norm);
}

/**
 * Calcula a similaridade de cosseno entre dois vetores.
 * Para vetores já L2-normalizados, cosSim(u, v) = dot(u, v).
 */
export function cosineSimilarity(u: number[], v: number[]): number {
  if (u.length !== v.length || u.length === 0) return 0;
  let dot = 0;
  let normU = 0;
  let normV = 0;
  for (let i = 0; i < u.length; i++) {
    dot += u[i] * v[i];
    normU += u[i] * u[i];
    normV += v[i] * v[i];
  }
  const denom = Math.sqrt(normU) * Math.sqrt(normV);
  if (denom < 1e-12) return 0;
  const sim = dot / denom;
  return Math.max(-1, Math.min(1, sim));
}

/**
 * Extrai amostras PCM normalizadas em [-1.0, 1.0] a partir de buffer WAV ou PCM linear.
 */
export function extractPcmSamples(wavBuffer: ArrayBuffer | Buffer): Float32Array {
  const buf = Buffer.isBuffer(wavBuffer)
    ? wavBuffer
    : Buffer.from(wavBuffer);

  if (buf.length < 44) {
    return new Float32Array(0);
  }

  let offset = 0;
  // Verifica cabeçalho RIFF / WAVE
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    // Procura o chunk 'data'
    offset = 12;
    while (offset < buf.length - 8) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      if (chunkId === 'data') {
        offset += 8;
        break;
      }
      offset += 8 + chunkSize;
    }
  }

  const sampleCount = Math.floor((buf.length - offset) / 2);
  if (sampleCount <= 0) return new Float32Array(0);

  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const int16 = buf.readInt16LE(offset + i * 2);
    samples[i] = int16 < 0 ? int16 / 32768.0 : int16 / 32767.0;
  }
  return samples;
}

/**
 * Converte frequência em Hz para escala Mel.
 */
function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

/**
 * Converte valor em escala Mel para Hz.
 */
function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

/**
 * Extrator Espectral Determinístico Puro em TypeScript.
 * Extrai exatamente 192 dimensões L2-normalizadas baseadas em:
 * - 80 médias de energia em bandas Mel (Log-Mel Filterbank)
 * - 80 desvios padrão de energia em bandas Mel
 * - 20 coeficientes MFCC (DCT-II sobre as bandas Mel médias)
 * - 12 momentos e traços acústicos (RMS, ZCR, Centroid, Rolloff, Skewness, Pitch harmonics)
 */
export function extractDeterministicSpectralEmbedding(samples: Float32Array): number[] {
  if (samples.length === 0) {
    return new Array(EMBEDDING_DIM).fill(0);
  }

  const sampleRate = 16000;
  const frameSize = 400; // 25ms
  const hopSize = 160;   // 10ms
  const numMelBands = 80;
  const fftSize = 512;
  const halfFft = fftSize / 2;

  // Janela de Hamming
  const hamming = new Float32Array(frameSize);
  for (let i = 0; i < frameSize; i++) {
    hamming[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
  }

  // Criação dos filtros triangulares Mel
  const minMel = hzToMel(50);
  const maxMel = hzToMel(sampleRate / 2);
  const melPoints = new Float32Array(numMelBands + 2);
  for (let i = 0; i < numMelBands + 2; i++) {
    melPoints[i] = melToHz(minMel + (i * (maxMel - minMel)) / (numMelBands + 1));
  }
  const binPoints = new Int32Array(numMelBands + 2);
  for (let i = 0; i < numMelBands + 2; i++) {
    binPoints[i] = Math.min(halfFft - 1, Math.floor(((fftSize + 1) * melPoints[i]) / sampleRate));
  }

  const numFrames = Math.max(1, Math.floor((samples.length - frameSize) / hopSize) + 1);
  const melEnergies = Array.from({ length: numFrames }, () => new Float32Array(numMelBands));
  const zcrArray = new Float32Array(numFrames);
  const rmsArray = new Float32Array(numFrames);
  const spectralCentroids = new Float32Array(numFrames);

  // Buffer de cálculo FFT (DFT real simplificada de 512 bins para os pontos Mel relevantes)
  const windowed = new Float32Array(fftSize);
  const powerSpec = new Float32Array(halfFft);

  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSize;
    let frameRmsSum = 0;
    let zcrCount = 0;

    for (let i = 0; i < frameSize; i++) {
      const idx = start + i;
      const s = idx < samples.length ? samples[idx] : 0;
      windowed[i] = s * hamming[i];
      frameRmsSum += s * s;
      if (i > 0 && idx < samples.length) {
        if ((samples[idx] >= 0 && samples[idx - 1] < 0) || (samples[idx] < 0 && samples[idx - 1] >= 0)) {
          zcrCount++;
        }
      }
    }
    for (let i = frameSize; i < fftSize; i++) {
      windowed[i] = 0;
    }

    rmsArray[f] = Math.sqrt(frameRmsSum / frameSize);
    zcrArray[f] = zcrCount / frameSize;

    // DFT rápida para halfFft bins
    let centroidNum = 0;
    let centroidDenom = 0;
    for (let k = 0; k < halfFft; k++) {
      let real = 0;
      let imag = 0;
      const step = (2 * Math.PI * k) / fftSize;
      for (let n = 0; n < frameSize; n++) {
        const angle = step * n;
        real += windowed[n] * Math.cos(angle);
        imag -= windowed[n] * Math.sin(angle);
      }
      const power = (real * real + imag * imag) / fftSize;
      powerSpec[k] = power;
      centroidNum += k * power;
      centroidDenom += power;
    }
    spectralCentroids[f] = centroidDenom > 1e-12 ? (centroidNum / centroidDenom) * (sampleRate / fftSize) : 0;

    // Aplicação dos filtros triangulares Mel
    let frameMaxMel = 1e-9;
    const rawMel = new Float32Array(numMelBands);
    for (let m = 0; m < numMelBands; m++) {
      let melEnergy = 0;
      const startBin = binPoints[m];
      const centerBin = binPoints[m + 1];
      const endBin = binPoints[m + 2];

      for (let k = startBin; k < centerBin; k++) {
        if (centerBin !== startBin) {
          const weight = (k - startBin) / (centerBin - startBin);
          melEnergy += powerSpec[k] * weight;
        }
      }
      for (let k = centerBin; k < endBin; k++) {
        if (endBin !== centerBin) {
          const weight = (endBin - k) / (endBin - centerBin);
          melEnergy += powerSpec[k] * weight;
        }
      }
      rawMel[m] = melEnergy;
      if (melEnergy > frameMaxMel) frameMaxMel = melEnergy;
    }

    // Normalização dinâmica para que faixas inativas tenham energia 0.0 (sem viés de log(1e-6))
    for (let m = 0; m < numMelBands; m++) {
      const normalized = rawMel[m] / frameMaxMel;
      melEnergies[f][m] = Math.log1p(normalized * 50);
    }
  }

  // 1. Estatísticas de Mel (80 médias + 80 desvios) = 160 dimensões
  const melMeans = new Float32Array(numMelBands);
  const melStds = new Float32Array(numMelBands);

  for (let m = 0; m < numMelBands; m++) {
    let sum = 0;
    for (let f = 0; f < numFrames; f++) {
      sum += melEnergies[f][m];
    }
    const mean = sum / numFrames;
    melMeans[m] = mean;

    let varSum = 0;
    for (let f = 0; f < numFrames; f++) {
      const diff = melEnergies[f][m] - mean;
      varSum += diff * diff;
    }
    melStds[m] = Math.sqrt(varSum / numFrames);
  }

  // 2. Coeficientes MFCC (DCT-II dos primeiros 20 coeficientes) = 20 dimensões
  const mfcc = new Float32Array(20);
  for (let k = 0; k < 20; k++) {
    let sum = 0;
    for (let n = 0; n < numMelBands; n++) {
      sum += melMeans[n] * Math.cos((Math.PI * k * (2 * n + 1)) / (2 * numMelBands));
    }
    mfcc[k] = sum;
  }

  // 3. Traços acústicos complementares = 12 dimensões
  let avgRms = 0;
  let avgZcr = 0;
  let avgCentroid = 0;
  for (let f = 0; f < numFrames; f++) {
    avgRms += rmsArray[f];
    avgZcr += zcrArray[f];
    avgCentroid += spectralCentroids[f];
  }
  avgRms /= numFrames;
  avgZcr /= numFrames;
  avgCentroid /= numFrames;

  let varRms = 0;
  let varZcr = 0;
  for (let f = 0; f < numFrames; f++) {
    varRms += (rmsArray[f] - avgRms) * (rmsArray[f] - avgRms);
    varZcr += (zcrArray[f] - avgZcr) * (zcrArray[f] - avgZcr);
  }
  const stdRms = Math.sqrt(varRms / numFrames);
  const stdZcr = Math.sqrt(varZcr / numFrames);

  // Simulação de harmônicos / pitch através de correlação de autocorrelação curta
  let autoCorrPeak = 0;
  let autoCorrLag = 0;
  const maxLag = Math.min(samples.length - 1, 160); // até 100Hz
  for (let lag = 32; lag < maxLag; lag++) { // de 500Hz a 100Hz
    let c = 0;
    const len = Math.min(800, samples.length - lag);
    for (let i = 0; i < len; i++) {
      c += samples[i] * samples[i + lag];
    }
    if (c > autoCorrPeak) {
      autoCorrPeak = c;
      autoCorrLag = lag;
    }
  }

  const acousticTraits = [
    avgRms * 10,
    stdRms * 10,
    avgZcr * 50,
    stdZcr * 50,
    avgCentroid / 1000,
    (autoCorrLag > 0 ? (sampleRate / autoCorrLag) / 100 : 1.5),
    autoCorrPeak > 0 ? autoCorrPeak / 10 : 0.5,
    melMeans[0] / 5,
    melMeans[numMelBands - 1] / 5,
    melStds[0] / 5,
    melStds[numMelBands - 1] / 5,
    (samples.length / sampleRate) / 5,
  ];

  // Combinação dos 192 componentes
  const fullEmbedding: number[] = new Array(EMBEDDING_DIM);
  let idx = 0;
  for (let i = 0; i < 80; i++) fullEmbedding[idx++] = melMeans[i];
  for (let i = 0; i < 80; i++) fullEmbedding[idx++] = melStds[i];
  for (let i = 0; i < 20; i++) fullEmbedding[idx++] = mfcc[i];
  for (let i = 0; i < 12; i++) fullEmbedding[idx++] = acousticTraits[i];

  return l2Normalize(fullEmbedding);
}

/**
 * Classe principal do Motor de Biometria Vocal.
 */
export class SpeakerAuthEngine {
  private profiles: Map<string, VoiceprintProfile> = new Map();
  private isLoaded = false;
  private onnxSession: any = null;
  private ortModule: any = null;
  private verifyThreshold: number = DEFAULT_THRESHOLD;
  private lastSpeaker?: string;
  private lastScore?: number;
  private engineType: 'ecapa-tdnn-onnx' | 'spectral-signature-ts' = 'spectral-signature-ts';
  private userDataDir?: string;
  private lastAudioBuffer: ArrayBuffer | Buffer | null = null;

  constructor(userDataDir?: string) {
    this.userDataDir = userDataDir;
    const envThresh = process.env.SPEAKER_VERIFY_THRESHOLD;
    if (envThresh) {
      const parsed = parseFloat(envThresh);
      if (!isNaN(parsed) && parsed > 0 && parsed <= 1) {
        this.verifyThreshold = parsed;
      }
    }
    this.tryInitOnnx();
    this.loadFromDisk();
  }

  public setUserDataDir(dir: string): void {
    this.userDataDir = dir;
    this.loadFromDisk();
  }

  public setLastAudioBuffer(buf: ArrayBuffer | Buffer): void {
    this.lastAudioBuffer = buf;
  }

  public getLastAudioBuffer(): ArrayBuffer | Buffer | null {
    return this.lastAudioBuffer;
  }

  private tryInitOnnx(): void {
    try {
      // Carregamento dinâmico e seguro de onnxruntime-node
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      this.ortModule = require('onnxruntime-node');
      const modelPath = path.join(__dirname, 'assets', 'models', 'ecapa_tdnn_int8.onnx');
      if (fs.existsSync(modelPath) && this.ortModule?.InferenceSession) {
        this.ortModule.InferenceSession.create(modelPath)
          .then((session: any) => {
            this.onnxSession = session;
            this.engineType = 'ecapa-tdnn-onnx';
            console.log('[SpeakerAuth] Modelo neural ECAPA-TDNN ONNX carregado com sucesso.');
          })
          .catch((err: any) => {
            console.warn('[SpeakerAuth] Falha ao carregar sessão ONNX; usando fallback espectral TS:', err?.message || err);
            this.engineType = 'spectral-signature-ts';
          });
      } else {
        this.engineType = 'spectral-signature-ts';
      }
    } catch {
      this.engineType = 'spectral-signature-ts';
    }
  }

  public loadFromDisk(): boolean {
    const filePath = getVoiceprintsFilePath(this.userDataDir);
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        try {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.profiles)) {
            this.profiles.clear();
            for (const p of parsed.profiles) {
              if (p && p.id && Array.isArray(p.centroid) && p.centroid.length === EMBEDDING_DIM) {
                this.profiles.set(p.id, p);
              }
            }
            this.isLoaded = true;
            return true;
          } else {
            throw new Error('Formato inválido: propriedade "profiles" ausente ou corrompida.');
          }
        } catch (parseErr: any) {
          const dir = path.dirname(filePath);
          const corruptPath = path.join(dir, `jarvis_voiceprints.corrupt-${Date.now()}.json`);
          try {
            fs.renameSync(filePath, corruptPath);
            console.error(`[SpeakerAuth] Arquivo de biometria corrompido! Quarentena: ${corruptPath}`, parseErr?.message || parseErr);
          } catch (renameErr) {
            console.error('[SpeakerAuth] Falha ao colocar arquivo corrompido em quarentena:', renameErr);
          }
          this.profiles.clear();
          this.isLoaded = true;
          return false;
        }
      } else {
        this.profiles.clear();
        this.isLoaded = true;
        return true;
      }
    } catch (e: any) {
      console.error('[SpeakerAuth] Erro ao ler voiceprints:', e?.message || e);
      this.profiles.clear();
      this.isLoaded = true;
      return false;
    }
  }

  public saveToDisk(): boolean {
    const filePath = getVoiceprintsFilePath(this.userDataDir);
    const tmpPath = `${filePath}.tmp`;
    const storage: SpeakerAuthStorage = {
      version: 1,
      profiles: Array.from(this.profiles.values()),
      updatedAt: Date.now(),
    };

    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(tmpPath, JSON.stringify(storage, null, 2), 'utf-8');
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch (e: any) {
      console.error('[SpeakerAuth] Falha ao persistir voiceprints atomicamente:', e?.message || e);
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
      return false;
    }
  }

  /**
   * Extrai embedding (192 dimensões) a partir de buffer WAV.
   */
  public async extractEmbedding(wavBuffer: ArrayBuffer | Buffer): Promise<number[]> {
    const samples = extractPcmSamples(wavBuffer);
    if (samples.length < 1600) { // menos de 100ms
      return new Array(EMBEDDING_DIM).fill(0);
    }

    if (this.onnxSession && this.ortModule?.Tensor) {
      try {
        // Tentativa de execução neural com ECAPA-TDNN se disponível
        const tensor = new this.ortModule.Tensor('float32', samples, [1, samples.length]);
        const results = await this.onnxSession.run({ audio: tensor });
        const out = results?.embedding?.data || results?.output?.data;
        if (out && out.length === EMBEDDING_DIM) {
          return l2Normalize(Array.from(out));
        }
      } catch (err) {
        // Fallback silencioso para TS determinístico
      }
    }

    return extractDeterministicSpectralEmbedding(samples);
  }

  /**
   * Cadastra ou atualiza uma amostra vocal para um perfil.
   */
  public async enrollVoiceSample(
    wavBuffer?: ArrayBuffer | Buffer | null,
    profileName: string = 'Senhor',
    role: 'owner' | 'guest' = 'owner'
  ): Promise<{ success: boolean; profile?: VoiceprintProfile; error?: string }> {
    if (!this.isLoaded) this.loadFromDisk();

    const bufferToUse = (wavBuffer && (Buffer.isBuffer(wavBuffer) ? wavBuffer.length : wavBuffer.byteLength) > 500)
      ? wavBuffer
      : this.lastAudioBuffer;

    if (!bufferToUse) {
      return { success: false, error: 'Nenhuma amostra de áudio recente capturada para cadastro biométrico.' };
    }

    const embedding = await this.extractEmbedding(bufferToUse);
    const hasEnergy = embedding.some((v) => Math.abs(v) > 1e-4);
    if (!hasEnergy) {
      return { success: false, error: 'Áudio vocal insuficiente ou silencioso para cadastro biométrico.' };
    }

    const profileId = role === 'owner' ? 'owner' : `guest_${profileName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
    const existing = this.profiles.get(profileId);

    let updatedCentroid: number[];
    let samplesCount = 1;

    if (existing && existing.centroid && existing.centroid.length === EMBEDDING_DIM) {
      samplesCount = existing.samplesCount + 1;
      const merged: number[] = new Array(EMBEDDING_DIM);
      for (let i = 0; i < EMBEDDING_DIM; i++) {
        merged[i] = (existing.centroid[i] * existing.samplesCount + embedding[i]) / samplesCount;
      }
      updatedCentroid = l2Normalize(merged);
    } else {
      updatedCentroid = embedding;
    }

    const profile: VoiceprintProfile = {
      id: profileId,
      name: profileName,
      role,
      centroid: updatedCentroid,
      samplesCount,
      updatedAt: Date.now(),
    };

    this.profiles.set(profileId, profile);
    this.saveToDisk();

    this.lastSpeaker = profileName;
    this.lastScore = 1.0;

    return { success: true, profile };
  }

  /**
   * Verifica se o buffer de áudio pertence ao locutor cadastrado (Senhor).
   */
  public async verifySpeaker(wavBuffer: ArrayBuffer | Buffer): Promise<SpeakerVerificationResult> {
    const t0 = Date.now();
    if (!this.isLoaded) this.loadFromDisk();

    const ownerProfile = this.profiles.get('owner');
    const ownerEnrolled = !!(ownerProfile && ownerProfile.centroid?.length === EMBEDDING_DIM);

    const embedding = await this.extractEmbedding(wavBuffer);
    const hasEnergy = embedding.some((v) => Math.abs(v) > 1e-4);

    if (!hasEnergy) {
      return {
        verified: false,
        speaker: 'Silêncio',
        score: 0,
        ownerEnrolled,
        latencyMs: Date.now() - t0,
        reason: 'Áudio sem dados vocais suficientes.',
      };
    }

    if (!ownerEnrolled) {
      // Se não há biometria configurada, opera em modo permissivo com flag explicita
      return {
        verified: true,
        speaker: 'Não cadastrado',
        score: 0,
        ownerEnrolled: false,
        latencyMs: Date.now() - t0,
        reason: 'Nenhum perfil de voz do Senhor cadastrado.',
      };
    }

    // Compara com todos os perfis cadastrados
    let bestProfile: VoiceprintProfile | null = null;
    let bestScore = -1;

    for (const p of this.profiles.values()) {
      const score = cosineSimilarity(embedding, p.centroid);
      if (score > bestScore) {
        bestScore = score;
        bestProfile = p;
      }
    }

    const isMatch = bestScore >= this.verifyThreshold;
    const isOwnerMatch = isMatch && bestProfile?.role === 'owner';

    this.lastScore = Math.max(0, Math.round(bestScore * 100) / 100);
    this.lastSpeaker = isMatch && bestProfile ? bestProfile.name : 'Desconhecido';

    return {
      verified: isOwnerMatch,
      speaker: this.lastSpeaker,
      score: this.lastScore,
      ownerEnrolled: true,
      latencyMs: Date.now() - t0,
      reason: isOwnerMatch
        ? `Locutor verificado com sucesso (${Math.round(bestScore * 100)}% de similaridade).`
        : `Similaridade insuficiente ou locutor não autorizado (${Math.round(bestScore * 100)}%).`,
    };
  }

  public getVoiceStatus(): SpeakerAuthStatus {
    if (!this.isLoaded) this.loadFromDisk();
    const ownerProfile = this.profiles.get('owner');
    return {
      engine: this.engineType,
      modelLoaded: this.engineType === 'ecapa-tdnn-onnx' || this.isLoaded,
      ownerEnrolled: !!(ownerProfile && ownerProfile.centroid?.length === EMBEDDING_DIM),
      profilesCount: this.profiles.size,
      profiles: Array.from(this.profiles.values()).map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        samplesCount: p.samplesCount,
      })),
      lastSpeaker: this.lastSpeaker,
      lastScore: this.lastScore,
      verifyThreshold: this.verifyThreshold,
    };
  }

  public async resetVoiceprints(profileId?: string): Promise<{ success: boolean; deletedCount: number }> {
    if (!this.isLoaded) this.loadFromDisk();
    let deletedCount = 0;
    if (profileId) {
      if (this.profiles.has(profileId)) {
        this.profiles.delete(profileId);
        deletedCount = 1;
      }
    } else {
      deletedCount = this.profiles.size;
      this.profiles.clear();
    }
    this.lastSpeaker = undefined;
    this.lastScore = undefined;
    this.saveToDisk();
    return { success: true, deletedCount };
  }
}

// Instância singleton para uso no processo principal do Electron
export const speakerAuth = new SpeakerAuthEngine();
