/**
 * Motor de Autenticação Biométrica Vocal (Speaker Verification / Identification)
 * Suporta modelo neural ECAPA-TDNN em ONNX com fallback matemático/espectral
 * determinístico em TypeScript puro (Mel-Filterbank + MFCC + Formant Signature 192d L2).
 *
 * 100% nativo em Node.js / Electron Main. Zero dependência de Python.
 */
import fs from 'fs';
import path from 'path';
import { resampleTo16kMono } from './localStt';
import { findFirstExistingPath } from './localTts';

export type VoiceHint = 'adulta_masculina' | 'adulta_feminina' | 'aguda_infantil_ou_jovem' | 'indefinida';

export interface VoiceCharacteristics {
  f0Hz: number;
  spectralCentroidHz: number;
  voiceHint: VoiceHint;
}

export interface VoiceprintProfile {
  engine?: SpeakerAuthStatus['engine'];
  vault_id?: string;
  id: string;              // ex: 'owner', 'family_patricia', 'guest_joao'
  name: string;            // ex: 'Senhor', 'Patrícia', 'Visitante'
  role: 'owner' | 'family' | 'guest';
  relation?: string;       // ex: 'Mãe', 'Irmão', 'Amigo'
  voiceHint?: VoiceHint | string;
  f0HzAvg?: number;        // F0 médio de referência do perfil (Hz)
  embeddingDim?: number;   // Dimensão do vetor persistido (192 ou 256/512)
  centroid: number[];      // Vetor médio L2-normalizado
  samplesCount: number;    // Quantidade de amostras fundidas no centroide
  updatedAt: number;
}

export interface UnknownVoiceCluster {
  id: string;
  centroid: number[];
  occurrences: number;
  firstSeenAt: number;
  lastSeenAt: number;
  voiceHint: VoiceHint;
  f0HzAvg: number;
  isRecurringHouseholdVoice: boolean;
}

export interface UnknownClusterConfig {
  maxClusters: number;                // padrão: 10
  clusterTtlMs: number;               // padrão: 24h (86_400_000 ms)
  clusterMatchThreshold: number;      // padrão: 0.78
  minOccurrencesForRecurring: number; // padrão: 5
  minSpanMsForRecurring: number;      // padrão: 30 min (1_800_000 ms)
}

export interface SpeakerVerificationResult {
  vault_id?: string;
  verified: boolean;
  speaker: string;
  role?: 'owner' | 'family' | 'guest' | 'unknown';
  relation?: string;
  voiceHint?: VoiceHint | string;
  score: number;
  ownerEnrolled: boolean;
  latencyMs: number;
  reason?: string;
  isRecurringHouseholdVoice?: boolean;
  householdVoiceSummary?: string | null;
}

export interface SpeakerAuthStatus {
  engine: 'sherpa-speaker-onnx' | 'ecapa-tdnn-onnx' | 'spectral-signature-ts';
  modelLoaded: boolean;
  ownerEnrolled: boolean;
  profilesCount: number;
  profiles: Array<{
    vault_id?: string;
    id: string;
    name: string;
    role: 'owner' | 'family' | 'guest';
    relation?: string;
    voiceHint?: string;
    samplesCount: number;
  }>;
  unknownClustersInRam?: number;
  recurringHouseholdVoicesCount?: number;
  lastSpeaker?: string;
  lastScore?: number;
  verifyThreshold: number;
}

export interface SpeakerAuthStorage {
  version: number;
  profiles: VoiceprintProfile[];
  updatedAt: number;
}

const DEFAULT_NATIVE_THRESHOLD = 0.80;
const DEFAULT_NEURAL_THRESHOLD = 0.68;
const MIN_SCORE_MARGIN = 0.05;
const MAX_F0_DIFF_HZ = 35;
const OWNER_EMA_CONFIDENCE_THRESHOLD = 0.84;
const OWNER_EMA_ALPHA = 0.05;
const DEFAULT_THRESHOLD = DEFAULT_NATIVE_THRESHOLD;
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
 * Extrai amostras PCM normalizadas em [-1.0, 1.0] mono a 16kHz a partir de buffer WAV ou PCM linear.
 * Faz parsing dos chunks 'fmt ' e 'data' e re-amostra para 16kHz quando o WAV não estiver em 16kHz.
 */
export function extractPcmSamples(wavBuffer: ArrayBuffer | Buffer): Float32Array {
  const buf = Buffer.isBuffer(wavBuffer)
    ? wavBuffer
    : Buffer.from(wavBuffer);

  if (buf.length < 44) {
    return new Float32Array(0);
  }

  let dataOffset = 0;
  let dataLength = buf.length;
  let sampleRate = 16000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;

  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let offset = 12;
    while (offset < buf.length - 8) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const chunkStart = offset + 8;

      if (chunkId === 'fmt ' && chunkSize >= 16 && chunkStart + 16 <= buf.length) {
        audioFormat = buf.readUInt16LE(chunkStart);
        numChannels = Math.max(1, buf.readUInt16LE(chunkStart + 2));
        sampleRate = buf.readUInt32LE(chunkStart + 4) || 16000;
        bitsPerSample = buf.readUInt16LE(chunkStart + 14) || 16;
      } else if (chunkId === 'data') {
        dataOffset = chunkStart;
        dataLength = Math.min(chunkSize, buf.length - chunkStart);
        break;
      }

      offset = chunkStart + chunkSize + (chunkSize % 2);
    }
  }

  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataLength / frameBytes);
  if (totalFrames <= 0) return new Float32Array(0);

  const mono = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    let channelSum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = dataOffset + i * frameBytes + ch * bytesPerSample;
      if (pos + bytesPerSample > buf.length) continue;
      if (audioFormat === 3 && bitsPerSample === 32) {
        channelSum += buf.readFloatLE(pos);
      } else if (bitsPerSample === 16) {
        const int16 = buf.readInt16LE(pos);
        channelSum += int16 < 0 ? int16 / 32768.0 : int16 / 32767.0;
      } else if (bitsPerSample === 8) {
        channelSum += (buf.readUInt8(pos) - 128) / 128.0;
      }
    }
    mono[i] = channelSum / numChannels;
  }

  return sampleRate !== 16000 ? resampleTo16kMono(mono, sampleRate) : mono;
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
 * Extrator Espectral Determinístico Puro em TypeScript (Endurecido — Etapa 14.5).
 * Etapas:
 * 1. Pré-ênfase (α = 0.97) para destacar formantes de alta frequência.
 * 2. Energy VAD frame-a-frame (descarta silêncio para não igualar embeddings).
 * 3. 80 bandas Log-Mel normalizadas por média espectral + 40 dinâmicas temporais (stds).
 * 4. 20 MFCCs (k = 1..20 sem DC) com CMVN (Cepstral Mean & Variance Normalization) + 20 stds.
 * 5. 32 dimensões de assinatura discriminativa de Pitch F0 (mediana, std, P10, P90),
 *    formantes espectrais (F1/F2/F3), ZCR, centroide e rolloff espectral (85%).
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

  // 0. Pré-ênfase (0.97) e verificação de pico de energia
  const preEmph = new Float32Array(samples.length);
  preEmph[0] = samples[0];
  let maxAbs = Math.abs(samples[0]);
  for (let i = 1; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > maxAbs) maxAbs = abs;
    preEmph[i] = samples[i] - 0.97 * samples[i - 1];
  }
  if (maxAbs < 1e-4) {
    return new Array(EMBEDDING_DIM).fill(0);
  }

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

  const totalFrames = Math.max(1, Math.floor((samples.length - frameSize) / hopSize) + 1);
  const frameRmsAll = new Float32Array(totalFrames);
  let peakRms = 0;
  for (let f = 0; f < totalFrames; f++) {
    const start = f * hopSize;
    let sumSq = 0;
    for (let i = 0; i < frameSize; i++) {
      const idx = start + i;
      const s = idx < samples.length ? samples[idx] : 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / frameSize);
    frameRmsAll[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }

  if (peakRms < 1e-4) {
    return new Array(EMBEDDING_DIM).fill(0);
  }

  // VAD frame-a-frame: descarta silêncio (rms abaixo do limiar adaptativo)
  const vadThreshold = Math.max(0.008, peakRms * 0.12);
  const activeFrameIndices: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    if (frameRmsAll[f] >= vadThreshold) {
      activeFrameIndices.push(f);
    }
  }
  if (activeFrameIndices.length === 0) {
    return new Array(EMBEDDING_DIM).fill(0);
  }

  const numFrames = activeFrameIndices.length;
  const melEnergies = Array.from({ length: numFrames }, () => new Float32Array(numMelBands));
  const frameMfccs = Array.from({ length: numFrames }, () => new Float32Array(20));
  const zcrArray = new Float32Array(numFrames);
  const rmsArray = new Float32Array(numFrames);
  const spectralCentroids = new Float32Array(numFrames);
  const spectralRolloffs = new Float32Array(numFrames);
  const frameF0s: number[] = [];
  const avgPowerSpectrum = new Float32Array(halfFft);

  const windowed = new Float32Array(fftSize);
  const powerSpec = new Float32Array(halfFft);
  const minPitchLag = Math.ceil(sampleRate / 300);  // ~54 amostras a 16kHz (<= 300 Hz)
  const maxPitchLag = Math.floor(sampleRate / 70);  // ~228 amostras a 16kHz (>= 70 Hz)

  for (let af = 0; af < numFrames; af++) {
    const f = activeFrameIndices[af];
    const start = f * hopSize;
    let zcrCount = 0;

    for (let i = 0; i < frameSize; i++) {
      const idx = start + i;
      const s = idx < preEmph.length ? preEmph[idx] : 0;
      windowed[i] = s * hamming[i];
      if (i > 0 && idx < samples.length) {
        if ((samples[idx] >= 0 && samples[idx - 1] < 0) || (samples[idx] < 0 && samples[idx - 1] >= 0)) {
          zcrCount++;
        }
      }
    }
    for (let i = frameSize; i < fftSize; i++) {
      windowed[i] = 0;
    }

    rmsArray[af] = frameRmsAll[f];
    zcrArray[af] = zcrCount / frameSize;

    // F0 frame-a-frame via autocorrelação normalizada no sinal original (sem pré-ênfase)
    const pitchWinLen = Math.min(480, Math.max(0, samples.length - start));
    if (pitchWinLen > maxPitchLag + 16) {
      let bestFrameCorr = 0;
      const corrByLag = new Float32Array(maxPitchLag + 1);
      for (let lag = minPitchLag; lag <= maxPitchLag; lag++) {
        let num = 0;
        let denA = 0;
        let denB = 0;
        const limit = pitchWinLen - lag;
        for (let i = 0; i < limit; i++) {
          const a = samples[start + i];
          const b = samples[start + i + lag];
          num += a * b;
          denA += a * a;
          denB += b * b;
        }
        const denom = Math.sqrt(denA * denB);
        const norm = denom > 1e-12 ? num / denom : 0;
        corrByLag[lag] = norm;
        if (norm > bestFrameCorr) bestFrameCorr = norm;
      }
      if (bestFrameCorr >= 0.35) {
        const threshold = bestFrameCorr * 0.85;
        let chosenLag = 0;
        for (let lag = minPitchLag + 1; lag < maxPitchLag; lag++) {
          if (
            corrByLag[lag] >= threshold &&
            corrByLag[lag] >= corrByLag[lag - 1] &&
            corrByLag[lag] >= corrByLag[lag + 1]
          ) {
            chosenLag = lag;
            break;
          }
        }
        if (chosenLag > 0) {
          const frameF0 = sampleRate / chosenLag;
          if (frameF0 >= 70 && frameF0 <= 300) {
            frameF0s.push(frameF0);
          }
        }
      }
    }

    // Espectro de potência via DFT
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
      avgPowerSpectrum[k] += power;
      centroidNum += k * power;
      centroidDenom += power;
    }

    const binHz = sampleRate / fftSize;
    spectralCentroids[af] = centroidDenom > 1e-12 ? (centroidNum / centroidDenom) * binHz : 0;

    // Spectral Rolloff (85% da energia acumulada)
    let cumPower = 0;
    let rolloffBin = halfFft - 1;
    const rolloffTarget = centroidDenom * 0.85;
    for (let k = 0; k < halfFft; k++) {
      cumPower += powerSpec[k];
      if (cumPower >= rolloffTarget && centroidDenom > 1e-12) {
        rolloffBin = k;
        break;
      }
    }
    spectralRolloffs[af] = rolloffBin * binHz;

    // Filtros triangulares Mel
    let frameMaxMel = 1e-9;
    const rawMel = new Float32Array(numMelBands);
    for (let m = 0; m < numMelBands; m++) {
      let melEnergy = 0;
      const startBin = binPoints[m];
      const centerBin = binPoints[m + 1];
      const endBin = binPoints[m + 2];

      for (let k = startBin; k < centerBin; k++) {
        if (centerBin !== startBin) {
          melEnergy += powerSpec[k] * ((k - startBin) / (centerBin - startBin));
        }
      }
      for (let k = centerBin; k < endBin; k++) {
        if (endBin !== centerBin) {
          melEnergy += powerSpec[k] * ((endBin - k) / (endBin - centerBin));
        }
      }
      rawMel[m] = melEnergy;
      if (melEnergy > frameMaxMel) frameMaxMel = melEnergy;
    }

    for (let m = 0; m < numMelBands; m++) {
      melEnergies[af][m] = Math.log1p((rawMel[m] / frameMaxMel) * 50);
    }

    // MFCC por frame (k = 1..20, excluindo DC k = 0 que domina norma)
    for (let k = 1; k <= 20; k++) {
      let sum = 0;
      for (let n = 0; n < numMelBands; n++) {
        sum += melEnergies[af][n] * Math.cos((Math.PI * k * (2 * n + 1)) / (2 * numMelBands));
      }
      frameMfccs[af][k - 1] = sum;
    }
  }

  // 1. Envelope Log-Mel normalizado por média (80 dims) + Std das 40 bandas baixas (40 dims)
  const melMeans = new Float32Array(numMelBands);
  const melStds = new Float32Array(numMelBands);
  let melGrandMean = 0;
  for (let m = 0; m < numMelBands; m++) {
    let sum = 0;
    for (let af = 0; af < numFrames; af++) {
      sum += melEnergies[af][m];
    }
    const mean = sum / numFrames;
    melMeans[m] = mean;
    melGrandMean += mean;

    let varSum = 0;
    for (let af = 0; af < numFrames; af++) {
      const diff = melEnergies[af][m] - mean;
      varSum += diff * diff;
    }
    melStds[m] = Math.sqrt(varSum / numFrames);
  }
  melGrandMean /= numMelBands;

  const melBlock = new Float32Array(80);
  for (let m = 0; m < 80; m++) {
    melBlock[m] = melMeans[m] - melGrandMean;
  }
  const melStdBlock = new Float32Array(40);
  for (let m = 0; m < 40; m++) {
    melStdBlock[m] = melStds[m];
  }

  // 2. CMVN nos 20 MFCCs (médias normalizadas em média e variância + std temporal) = 40 dims
  const mfccMeanRaw = new Float32Array(20);
  const mfccStdTemporal = new Float32Array(20);
  let mfccAcrossCoeffSum = 0;
  for (let k = 0; k < 20; k++) {
    let s = 0;
    for (let af = 0; af < numFrames; af++) {
      s += frameMfccs[af][k];
    }
    const mean = s / numFrames;
    mfccMeanRaw[k] = mean;
    mfccAcrossCoeffSum += mean;

    let v = 0;
    for (let af = 0; af < numFrames; af++) {
      const d = frameMfccs[af][k] - mean;
      v += d * d;
    }
    mfccStdTemporal[k] = Math.sqrt(v / numFrames);
  }
  const mfccAcrossCoeffMean = mfccAcrossCoeffSum / 20;
  let mfccCoeffVar = 0;
  for (let k = 0; k < 20; k++) {
    const d = mfccMeanRaw[k] - mfccAcrossCoeffMean;
    mfccCoeffVar += d * d;
  }
  const mfccCoeffStd = Math.sqrt(mfccCoeffVar / 20) || 1;
  const mfccBlock = new Float32Array(40);
  for (let k = 0; k < 20; k++) {
    mfccBlock[k] = (mfccMeanRaw[k] - mfccAcrossCoeffMean) / mfccCoeffStd;
    mfccBlock[20 + k] = mfccStdTemporal[k];
  }

  // 3. Assinatura discriminativa de F0 (mediana, std, P10, P90) + Formantes (F1/F2/F3) + Rolloff = 32 dims
  let avgZcr = 0;
  let avgCentroid = 0;
  let avgRolloff = 0;
  for (let af = 0; af < numFrames; af++) {
    avgZcr += zcrArray[af];
    avgCentroid += spectralCentroids[af];
    avgRolloff += spectralRolloffs[af];
  }
  avgZcr /= numFrames;
  avgCentroid /= numFrames;
  avgRolloff /= numFrames;

  let f0Median = 0;
  let f0Std = 0;
  let f0P10 = 0;
  let f0P90 = 0;
  if (frameF0s.length > 0) {
    const sorted = [...frameF0s].sort((a, b) => a - b);
    f0Median = sorted[Math.floor(sorted.length / 2)];
    f0P10 = sorted[Math.floor(sorted.length * 0.1)];
    f0P90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))];
    const f0Mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
    const f0Var = sorted.reduce((acc, v) => acc + (v - f0Mean) * (v - f0Mean), 0) / sorted.length;
    f0Std = Math.sqrt(f0Var);
  }

  // Estima F1, F2, F3 como os 3 principais picos espectrais separados (> 250 Hz) no espectro médio
  const binHz = sampleRate / fftSize;
  const smoothedSpec = new Float32Array(halfFft);
  for (let k = 2; k < halfFft - 2; k++) {
    smoothedSpec[k] = (
      avgPowerSpectrum[k - 2] +
      avgPowerSpectrum[k - 1] * 2 +
      avgPowerSpectrum[k] * 3 +
      avgPowerSpectrum[k + 1] * 2 +
      avgPowerSpectrum[k + 2]
    ) / 9;
  }
  const formantPeaksHz: number[] = [];
  const minPeakBin = Math.ceil(200 / binHz);
  const maxPeakBin = Math.min(halfFft - 3, Math.floor(4200 / binHz));
  const minSeparationBins = Math.ceil(280 / binHz);
  const candidatePeaks: Array<{ bin: number; val: number }> = [];
  for (let k = minPeakBin; k <= maxPeakBin; k++) {
    if (smoothedSpec[k] > smoothedSpec[k - 1] && smoothedSpec[k] >= smoothedSpec[k + 1]) {
      candidatePeaks.push({ bin: k, val: smoothedSpec[k] });
    }
  }
  candidatePeaks.sort((a, b) => b.val - a.val);
  for (const cand of candidatePeaks) {
    if (formantPeaksHz.every((hz) => Math.abs(hz - cand.bin * binHz) >= minSeparationBins * binHz)) {
      formantPeaksHz.push(cand.bin * binHz);
      if (formantPeaksHz.length >= 3) break;
    }
  }
  formantPeaksHz.sort((a, b) => a - b);
  const f1Hz = formantPeaksHz[0] ?? avgCentroid * 0.45;
  const f2Hz = formantPeaksHz[1] ?? avgCentroid * 1.1;
  const f3Hz = formantPeaksHz[2] ?? avgRolloff * 0.85;

  const acousticBlock = new Float32Array(32);
  // Codificação RBF suave de F0 (16 bins centrados de 80Hz a 380Hz, sigma=24Hz) para alta resolução de timbre vocal
  const f0Effective = f0Median > 0 ? f0Median : 150;
  for (let b = 0; b < 16; b++) {
    const centerHz = 80 + b * 20;
    const d = (f0Effective - centerHz) / 24;
    acousticBlock[b] = Math.exp(-0.5 * d * d);
  }
  // Codificação RBF de F1/centroide + F2 + Rolloff + estatísticas F0
  for (let b = 0; b < 8; b++) {
    const centerHz = 300 + b * 450;
    const d1 = (f1Hz - centerHz) / 380;
    const d2 = (f2Hz - centerHz) / 480;
    acousticBlock[16 + b] = Math.exp(-0.5 * d1 * d1) + 0.85 * Math.exp(-0.5 * d2 * d2);
  }
  acousticBlock[24] = f0Median / 250;
  acousticBlock[25] = f0P10 / 250;
  acousticBlock[26] = f0P90 / 250;
  acousticBlock[27] = Math.min(1, f0Std / 40);
  acousticBlock[28] = avgCentroid / 2500;
  acousticBlock[29] = avgRolloff / 4500;
  acousticBlock[30] = f3Hz / 4000;
  acousticBlock[31] = Math.min(1, avgZcr * 10);

  // Combinação equilibrada por energia de bloco para os 192 componentes
  const scaleBlock = (arr: Float32Array, targetWeight: number): Float32Array => {
    let normSq = 0;
    for (let i = 0; i < arr.length; i++) normSq += arr[i] * arr[i];
    const norm = Math.sqrt(normSq);
    const out = new Float32Array(arr.length);
    if (norm < 1e-12) return out;
    const factor = targetWeight / norm;
    for (let i = 0; i < arr.length; i++) out[i] = arr[i] * factor;
    return out;
  };

  const wMel = scaleBlock(melBlock, 1.0);
  const wMelStd = scaleBlock(melStdBlock, 0.35);
  const wMfcc = scaleBlock(mfccBlock, 1.0);
  const wAcoustic = scaleBlock(acousticBlock, 1.15);

  const fullEmbedding: number[] = new Array(EMBEDDING_DIM);
  let idx = 0;
  for (let i = 0; i < 80; i++) fullEmbedding[idx++] = wMel[i];
  for (let i = 0; i < 40; i++) fullEmbedding[idx++] = wMelStd[i];
  for (let i = 0; i < 40; i++) fullEmbedding[idx++] = wMfcc[i];
  for (let i = 0; i < 32; i++) fullEmbedding[idx++] = wAcoustic[i];

  return l2Normalize(fullEmbedding);
}

/**
 * Estimativa Acústica de Perfil Vocal Sem LLM (Etapa 14 — Parte C.1):
 * Estima a frequência fundamental F0 via autocorrelação normalizada (primeiro pico proeminente,
 * imune a erro de sub-harmônico/oitava) + centroide espectral para classificar a hipótese vocal:
 * - F0 ~85–165 Hz  -> 'adulta_masculina'
 * - F0 ~165–255 Hz -> 'adulta_feminina'
 * - F0 > 255 Hz    -> 'aguda_infantil_ou_jovem'
 */
export function estimateVoiceCharacteristics(
  samples: Float32Array,
  sampleRate = 16000
): VoiceCharacteristics {
  if (!samples || samples.length < 400) {
    return { f0Hz: 0, spectralCentroidHz: 0, voiceHint: 'indefinida' };
  }

  // Seleciona janela com maior energia RMS (até 2048 amostras) para análise limpa de voz
  const winLen = Math.min(2048, samples.length);
  let bestStart = 0;
  let bestEnergy = 0;
  const stepScan = Math.max(256, Math.floor(samples.length / 8));
  for (let start = 0; start + winLen <= samples.length; start += stepScan) {
    let e = 0;
    for (let i = 0; i < winLen; i++) {
      const s = samples[start + i];
      e += s * s;
    }
    if (e > bestEnergy) {
      bestEnergy = e;
      bestStart = start;
    }
  }

  const rms = Math.sqrt(bestEnergy / winLen);
  if (rms < 1e-4) {
    return { f0Hz: 0, spectralCentroidHz: 0, voiceHint: 'indefinida' };
  }

  // Autocorrelação normalizada restrita à fundamental humana (70 Hz a 300 Hz; descarta picos > 300 Hz)
  const minLag = Math.max(20, Math.ceil(sampleRate / 300)); // ~54 amostras a 16kHz (<= 300 Hz)
  const maxLag = Math.min(winLen - 32, Math.floor(sampleRate / 70)); // ~228 amostras a 16kHz (>= 70 Hz)
  const corrLen = Math.min(1024, winLen - maxLag);

  if (corrLen < 64 || maxLag <= minLag) {
    return { f0Hz: 0, spectralCentroidHz: 0, voiceHint: 'indefinida' };
  }

  const normCorr = new Float32Array(maxLag + 2);
  let maxCorr = -1;

  let energy0 = 0;
  for (let i = 0; i < corrLen; i++) {
    const x = samples[bestStart + i];
    energy0 += x * x;
  }

  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let sumXY = 0;
    let energyLag = 0;
    for (let i = 0; i < corrLen; i++) {
      const x = samples[bestStart + i];
      const y = samples[bestStart + i + lag];
      sumXY += x * y;
      energyLag += y * y;
    }
    const denom = Math.sqrt(energy0 * energyLag);
    const r = denom > 1e-12 ? sumXY / denom : 0;
    normCorr[lag] = r;
    if (lag <= maxLag && r > maxCorr) {
      maxCorr = r;
    }
  }

  // Primeiro pico local >= 85% do máximo global evita dobramento de período (2*T0)
  let chosenLag = 0;
  const peakThreshold = Math.max(0.25, maxCorr * 0.85);
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (
      normCorr[lag] >= peakThreshold &&
      normCorr[lag] >= normCorr[lag - 1] &&
      normCorr[lag] >= normCorr[lag + 1]
    ) {
      chosenLag = lag;
      break;
    }
  }

  if (chosenLag === 0 && maxCorr > 0.2) {
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (normCorr[lag] === maxCorr) {
        chosenLag = lag;
        break;
      }
    }
  }

  const rawF0Hz = chosenLag > 0 ? Math.round((sampleRate / chosenLag) * 10) / 10 : 0;
  const f0Hz = rawF0Hz >= 70 && rawF0Hz <= 300 ? rawF0Hz : 0;

  // Centroide espectral sobre frame Hamming de 512 amostras
  const fftSize = 512;
  const halfFft = fftSize / 2;
  const frameLen = Math.min(fftSize, winLen);
  let centroidNum = 0;
  let centroidDenom = 0;
  for (let k = 1; k < halfFft; k++) {
    let real = 0;
    let imag = 0;
    const stepAngle = (2 * Math.PI * k) / fftSize;
    for (let n = 0; n < frameLen; n++) {
      const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (frameLen - 1));
      const s = samples[bestStart + n] * w;
      const angle = stepAngle * n;
      real += s * Math.cos(angle);
      imag -= s * Math.sin(angle);
    }
    const power = (real * real + imag * imag) / fftSize;
    centroidNum += k * power;
    centroidDenom += power;
  }
  const spectralCentroidHz =
    centroidDenom > 1e-12
      ? Math.round((centroidNum / centroidDenom) * (sampleRate / fftSize) * 10) / 10
      : 0;

  let voiceHint: VoiceHint = 'indefinida';
  if (f0Hz <= 0) {
    voiceHint = 'indefinida';
  } else if (f0Hz > 255) {
    voiceHint = 'aguda_infantil_ou_jovem';
  } else if (f0Hz >= 165) {
    voiceHint = 'adulta_feminina';
  } else {
    voiceHint = 'adulta_masculina';
  }

  return { f0Hz, spectralCentroidHz, voiceHint };
}

const DEFAULT_CLUSTER_CONFIG: UnknownClusterConfig = {
  maxClusters: 10,
  clusterTtlMs: 24 * 60 * 60 * 1000, // 24 horas
  clusterMatchThreshold: 0.78,
  minOccurrencesForRecurring: 5,
  minSpanMsForRecurring: 30 * 60 * 1000, // 30 minutos
};

/**
 * Classe principal do Motor de Biometria Vocal.
 */
export class SpeakerAuthEngine {
  private profiles: Map<string, VoiceprintProfile> = new Map();
  private isLoaded = false;
  private onnxSession: any = null;
  private ortModule: any = null;
  private sherpaSpeakerExtractor: any = null;
  private activeEmbeddingDim: number = EMBEDDING_DIM;
  private verifyThreshold: number = DEFAULT_THRESHOLD;
  private hasCustomThreshold = false;
  private lastSpeaker?: string;
  private lastScore?: number;
  private engineType: 'sherpa-speaker-onnx' | 'ecapa-tdnn-onnx' | 'spectral-signature-ts' = 'spectral-signature-ts';
  private userDataDir?: string;
  private lastAudioBuffer: ArrayBuffer | Buffer | null = null;
  // Sala de espera 100% em RAM com filtro Anti-TV (NUNCA persistida em disco)
  private unknownVoiceClusters: UnknownVoiceCluster[] = [];
  private clusterConfig: UnknownClusterConfig = { ...DEFAULT_CLUSTER_CONFIG };

  constructor(userDataDir?: string) {
    this.userDataDir = userDataDir;
    const envThresh = process.env.SPEAKER_VERIFY_THRESHOLD;
    if (envThresh) {
      const parsed = parseFloat(envThresh);
      if (!isNaN(parsed) && parsed > 0 && parsed <= 1) {
        this.verifyThreshold = parsed;
        this.hasCustomThreshold = true;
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

  private resolveSherpaSpeakerModelPath(): string | null {
    const knownCandidates = [
      'nemo_en_titanet_small.onnx',
      '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx',
      '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
    ];
    const baseDirs = [
      process.cwd(),
      path.join(__dirname, '..'),
      (process as any).resourcesPath || '',
    ].filter(Boolean);

    for (const base of baseDirs) {
      const speakerDir = path.join(base, 'resources', 'stt', 'speaker');
      for (const fileName of knownCandidates) {
        const candidate = path.join(speakerDir, fileName);
        if (fs.existsSync(candidate)) return candidate;
      }
      if (fs.existsSync(speakerDir)) {
        try {
          const anyOnnx = fs.readdirSync(speakerDir).find((f) => f.toLowerCase().endsWith('.onnx'));
          if (anyOnnx) return path.join(speakerDir, anyOnnx);
        } catch {
          // ignore
        }
      }
    }
    return findFirstExistingPath(knownCandidates.map((c) => path.join('resources', 'stt', 'speaker', c)));
  }

  private neuralReady?: Promise<void>;

  private tryInitOnnx(): void {
    // 1. Prioridade máxima: sherpa-onnx-node SpeakerEmbeddingExtractor em resources/stt/speaker/
    try {
      const speakerModelPath = this.resolveSherpaSpeakerModelPath();
      if (speakerModelPath) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sherpaOnnx = require('sherpa-onnx-node');
        if (sherpaOnnx?.SpeakerEmbeddingExtractor) {
          this.sherpaSpeakerExtractor = new sherpaOnnx.SpeakerEmbeddingExtractor({
            model: speakerModelPath,
            numThreads: 2,
            debug: 0,
            provider: 'cpu',
          });
          const dim = Number(this.sherpaSpeakerExtractor?.dim);
          if (dim > 0) this.activeEmbeddingDim = dim;
          if (!this.hasCustomThreshold) {
            this.verifyThreshold = DEFAULT_NEURAL_THRESHOLD;
          }
          this.engineType = 'sherpa-speaker-onnx';
          console.log(
            `[SpeakerAuth] Extrator neural sherpa-onnx carregado (${path.basename(speakerModelPath)}, dim=${this.activeEmbeddingDim}, threshold=${this.verifyThreshold}).`
          );
          return;
        }
      }
    } catch (err: any) {
      console.warn('[SpeakerAuth] Falha ao iniciar SpeakerEmbeddingExtractor sherpa-onnx:', err?.message || err);
      this.sherpaSpeakerExtractor = null;
    }

    // 2. Fallback: ECAPA-TDNN via onnxruntime-node (caso presente em assets/models)
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      this.ortModule = require('onnxruntime-node');
      const modelPath = path.join(__dirname, 'assets', 'models', 'ecapa_tdnn_int8.onnx');
      if (fs.existsSync(modelPath) && this.ortModule?.InferenceSession) {
        this.neuralReady = this.ortModule.InferenceSession.create(modelPath)
          .then((session: any) => {
            this.onnxSession = session;
            this.engineType = 'ecapa-tdnn-onnx';
            if (!this.hasCustomThreshold) {
              this.verifyThreshold = DEFAULT_NEURAL_THRESHOLD;
            }
            console.log('[SpeakerAuth] Modelo neural ECAPA-TDNN ONNX carregado com sucesso.');
          })
          .catch((err: any) => {
            console.warn('[SpeakerAuth] Falha ao carregar sessão ONNX; usando extrator espectral TS:', err?.message || err);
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
              if (p && p.id && Array.isArray(p.centroid) && p.centroid.length >= 64) {
                p.vault_id ??= p.id;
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
   * Extrai embedding (192 dimensões ou dimensão do modelo ONNX de speaker) a partir de buffer WAV.
   */
  public async extractEmbedding(wavBuffer: ArrayBuffer | Buffer): Promise<number[]> {
    await this.neuralReady;
    const samples = extractPcmSamples(wavBuffer);
    if (samples.length < 1600) { // menos de 100ms
      return new Array(this.activeEmbeddingDim).fill(0);
    }

    if (this.sherpaSpeakerExtractor) {
      try {
        const stream = this.sherpaSpeakerExtractor.createStream();
        stream.acceptWaveform({ sampleRate: 16000, samples });
        stream.inputFinished();
        if (this.sherpaSpeakerExtractor.isReady(stream)) {
          const out = this.sherpaSpeakerExtractor.compute(stream);
          if (out && out.length >= 64) {
            return l2Normalize(Array.from(out));
          }
        }
      } catch (err: any) {
        console.warn('[SpeakerAuth] Falha na extração sherpa-onnx, amostra descartada:', err?.message || err);
      }
    }

    if (this.onnxSession && this.ortModule?.Tensor) {
      try {
        // Tentativa de execução neural com ECAPA-TDNN se disponível
        const tensor = new this.ortModule.Tensor('float32', samples, [1, samples.length]);
        const results = await this.onnxSession.run({ audio: tensor });
        const out = results?.embedding?.data || results?.output?.data;
        if (out && out.length >= 64) {
          return l2Normalize(Array.from(out));
        }
      } catch {
        // Fallback silencioso para TS determinístico
      }
    }

    // Não compare embeddings de extratores diferentes, mesmo com dimensão idêntica.
    if (this.engineType !== 'spectral-signature-ts') return new Array(this.activeEmbeddingDim).fill(0);
    return extractDeterministicSpectralEmbedding(samples);
  }

  /**
   * Configura opções da sala de espera de vozes desconhecidas em RAM (útil para testes determinísticos)
   */
  public configureClusterOptions(partial: Partial<UnknownClusterConfig>): void {
    this.clusterConfig = { ...this.clusterConfig, ...partial };
  }

  public clearUnknownVoiceClusters(): void {
    this.unknownVoiceClusters = [];
  }

  private pruneExpiredClusters(now: number, ttlMs: number): void {
    this.unknownVoiceClusters = this.unknownVoiceClusters.filter((c) => now - c.lastSeenAt <= ttlMs);
  }

  public getUnknownVoiceClusters(now: number = Date.now()): UnknownVoiceCluster[] {
    this.pruneExpiredClusters(now, this.clusterConfig.clusterTtlMs);
    return this.unknownVoiceClusters.map((c) => ({ ...c, centroid: [...c.centroid] }));
  }

  /**
   * Gera o resumo consolidado das hipóteses de vozes recorrentes da casa (apenas clusters promovidos pelo filtro Anti-TV)
   */
  public getRecurringHouseholdSummary(now: number = Date.now()): {
    recurringCount: number;
    byHint: Record<VoiceHint, number>;
    summaryText: string | null;
    clusters: UnknownVoiceCluster[];
  } {
    this.pruneExpiredClusters(now, this.clusterConfig.clusterTtlMs);
    const recurring = this.unknownVoiceClusters.filter((c) => c.isRecurringHouseholdVoice);
    const byHint: Record<VoiceHint, number> = {
      adulta_masculina: 0,
      adulta_feminina: 0,
      aguda_infantil_ou_jovem: 0,
      indefinida: 0,
    };

    for (const c of recurring) {
      byHint[c.voiceHint] = (byHint[c.voiceHint] || 0) + 1;
    }

    if (recurring.length === 0) {
      return { recurringCount: 0, byHint, summaryText: null, clusters: [] };
    }

    const parts: string[] = [];
    if (byHint.adulta_feminina > 0) {
      parts.push(
        byHint.adulta_feminina === 1
          ? '1 voz adulta feminina'
          : `${byHint.adulta_feminina} vozes adultas femininas`
      );
    }
    if (byHint.adulta_masculina > 0) {
      parts.push(
        byHint.adulta_masculina === 1
          ? '1 voz adulta masculina'
          : `${byHint.adulta_masculina} vozes adultas masculinas`
      );
    }
    if (byHint.aguda_infantil_ou_jovem > 0) {
      parts.push(
        byHint.aguda_infantil_ou_jovem === 1
          ? '1 voz mais aguda/jovem'
          : `${byHint.aguda_infantil_ou_jovem} vozes mais agudas/jovens`
      );
    }
    if (byHint.indefinida > 0) {
      parts.push(
        byHint.indefinida === 1
          ? '1 voz de perfil indefinido'
          : `${byHint.indefinida} vozes de perfil indefinido`
      );
    }

    const prefix =
      recurring.length === 1
        ? 'Detectada 1 voz recorrente no ambiente doméstico'
        : `Detectadas ${recurring.length} vozes recorrentes no ambiente doméstico`;
    const detail = parts.length > 1
      ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`
      : parts[0] || '';
    const summaryText = `${prefix}: ${detail}.`;

    return {
      recurringCount: recurring.length,
      byHint,
      summaryText,
      clusters: recurring.map((c) => ({ ...c, centroid: [...c.centroid] })),
    };
  }

  private registerUnknownVoiceInRam(
    embedding: number[],
    voiceChars: VoiceCharacteristics,
    now: number,
    overrideConfig?: Partial<UnknownClusterConfig>
  ): UnknownVoiceCluster {
    const cfg: UnknownClusterConfig = overrideConfig
      ? { ...this.clusterConfig, ...overrideConfig }
      : this.clusterConfig;

    this.pruneExpiredClusters(now, cfg.clusterTtlMs);

    let bestCluster: UnknownVoiceCluster | null = null;
    let bestSim = -1;
    for (const cluster of this.unknownVoiceClusters) {
      const sim = cosineSimilarity(embedding, cluster.centroid);
      if (sim > bestSim) {
        bestSim = sim;
        bestCluster = cluster;
      }
    }

    if (bestCluster && bestSim >= cfg.clusterMatchThreshold) {
      const prevCount = bestCluster.occurrences;
      const nextCount = prevCount + 1;
      const merged: number[] = new Array(EMBEDDING_DIM);
      for (let i = 0; i < EMBEDDING_DIM; i++) {
        merged[i] = (bestCluster.centroid[i] * prevCount + embedding[i]) / nextCount;
      }
      bestCluster.centroid = l2Normalize(merged);
      bestCluster.occurrences = nextCount;
      bestCluster.lastSeenAt = Math.max(bestCluster.lastSeenAt, now);
      if (voiceChars.f0Hz > 0) {
        bestCluster.f0HzAvg =
          bestCluster.f0HzAvg > 0
            ? Math.round(((bestCluster.f0HzAvg * prevCount + voiceChars.f0Hz) / nextCount) * 10) / 10
            : voiceChars.f0Hz;
        if (bestCluster.f0HzAvg > 255) bestCluster.voiceHint = 'aguda_infantil_ou_jovem';
        else if (bestCluster.f0HzAvg >= 165) bestCluster.voiceHint = 'adulta_feminina';
        else bestCluster.voiceHint = 'adulta_masculina';
      }

      const spanMs = bestCluster.lastSeenAt - bestCluster.firstSeenAt;
      if (
        !bestCluster.isRecurringHouseholdVoice &&
        bestCluster.occurrences >= cfg.minOccurrencesForRecurring &&
        spanMs >= cfg.minSpanMsForRecurring
      ) {
        bestCluster.isRecurringHouseholdVoice = true;
      }
      return bestCluster;
    }

    // Evicção em RAM caso atinja o limite máximo de 10 clusters
    if (this.unknownVoiceClusters.length >= cfg.maxClusters) {
      // Prioriza descartar cluster não-recorrente mais antigo
      const nonRecurringIdx = this.unknownVoiceClusters.reduce((oldestIdx, c, idx, arr) => {
        if (c.isRecurringHouseholdVoice) return oldestIdx;
        if (oldestIdx === -1 || c.lastSeenAt < arr[oldestIdx].lastSeenAt) return idx;
        return oldestIdx;
      }, -1);

      if (nonRecurringIdx !== -1) {
        this.unknownVoiceClusters.splice(nonRecurringIdx, 1);
      } else {
        this.unknownVoiceClusters.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
        this.unknownVoiceClusters.shift();
      }
    }

    const newCluster: UnknownVoiceCluster = {
      id: `unknown_${now}_${Math.random().toString(36).slice(2, 6)}`,
      centroid: embedding,
      occurrences: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      voiceHint: voiceChars.voiceHint,
      f0HzAvg: voiceChars.f0Hz,
      isRecurringHouseholdVoice: false,
    };
    this.unknownVoiceClusters.push(newCluster);
    return newCluster;
  }

  private removeMatchingUnknownClusters(centroid: number[]): void {
    this.unknownVoiceClusters = this.unknownVoiceClusters.filter(
      (c) => cosineSimilarity(centroid, c.centroid) < this.clusterConfig.clusterMatchThreshold
    );
  }

  /**
   * Cadastra ou atualiza uma amostra vocal para um perfil.
   */
  public async enrollVoiceSample(
    wavBuffer?: ArrayBuffer | Buffer | null,
    profileName: string = 'Senhor',
    role: 'owner' | 'family' | 'guest' = 'owner',
    relation?: string
  ): Promise<{ success: boolean; profile?: VoiceprintProfile; error?: string }> {
    if (!this.isLoaded) this.loadFromDisk();

    const bufferToUse = (wavBuffer && (Buffer.isBuffer(wavBuffer) ? wavBuffer.length : wavBuffer.byteLength) > 500)
      ? wavBuffer
      : this.lastAudioBuffer;

    if (!bufferToUse) {
      return { success: false, error: 'Nenhuma amostra de áudio recente capturada para cadastro biométrico.' };
    }

    return this.enrollMultipleSamples([bufferToUse], profileName, role, relation);
  }

  /**
   * Funde múltiplas amostras de áudio (ex: as 3 respostas do onboarding social) em um único centroide L2
   * e persiste atomicamente em jarvis_voiceprints.json (Etapa 14 — Parte D.1).
   */
  public async enrollMultipleSamples(
    samplesBuffers: Array<ArrayBuffer | Buffer>,
    profileName: string,
    role: 'owner' | 'family' | 'guest' = 'guest',
    relation?: string,
    vaultId?: string
  ): Promise<{ success: boolean; profile?: VoiceprintProfile; error?: string }> {
    if (!this.isLoaded) this.loadFromDisk();

    if (!Array.isArray(samplesBuffers) || samplesBuffers.length === 0) {
      return { success: false, error: 'Nenhuma amostra de áudio fornecida para fusão biométrica.' };
    }

    const validEmbeddings: number[][] = [];
    const f0Values: number[] = [];
    let detectedHint: VoiceHint = 'indefinida';

    for (const buf of samplesBuffers) {
      if (!buf) continue;
      const byteLen = Buffer.isBuffer(buf) ? buf.length : buf.byteLength;
      if (byteLen < 500) continue;

      const pcm = extractPcmSamples(buf);
      if (pcm.length >= 400) {
        const chars = estimateVoiceCharacteristics(pcm);
        if (detectedHint === 'indefinida') {
          detectedHint = chars.voiceHint;
        }
        if (chars.f0Hz > 0) {
          f0Values.push(chars.f0Hz);
        }
      }

      const emb = await this.extractEmbedding(buf);
      if (emb.some((v) => Math.abs(v) > 1e-4)) {
        validEmbeddings.push(emb);
      }
    }

    if (validEmbeddings.length === 0) {
      return { success: false, error: 'Áudio vocal insuficiente ou silencioso para cadastro biométrico.' };
    }

    const dim = validEmbeddings[0].length;
    const batchMean: number[] = new Array(dim).fill(0);
    for (const emb of validEmbeddings) {
      if (emb.length !== dim) continue;
      for (let i = 0; i < dim; i++) {
        batchMean[i] += emb[i] / validEmbeddings.length;
      }
    }
    const batchNormalized = l2Normalize(batchMean);
    const avgBatchF0 = f0Values.length > 0
      ? Math.round((f0Values.reduce((a, b) => a + b, 0) / f0Values.length) * 10) / 10
      : undefined;

    const slug = profileName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'locutor';

    const profileId = vaultId ?? (
      role === 'owner'
        ? 'owner'
        : role === 'family'
        ? `family_${slug}`
        : `guest_${slug}`);

    const stored = this.profiles.get(profileId);
    const existing = stored?.engine && stored.engine !== this.engineType ? undefined : stored;
    if (vaultId) {
      if (validEmbeddings.length !== samplesBuffers.length ||
          validEmbeddings.some(e => e.length !== dim || !e.every(Number.isFinite) ||
            cosineSimilarity(e, batchNormalized) < this.verifyThreshold ||
            (existing && existing.centroid.length === dim && cosineSimilarity(e, existing.centroid) < this.verifyThreshold))) {
        return { success: false, error: 'Amostras inconsistentes. Grave novamente em ambiente silencioso.' };
      }
      for (const p of this.profiles.values()) {
        if (p.id !== profileId && p.centroid.length === dim && cosineSimilarity(p.centroid,batchNormalized) >= this.verifyThreshold)
          return { success:false, error:'Voz semelhante à de outro perfil. Confira o cadastro.' };
      }
    }
    let updatedCentroid: number[];
    let samplesCount = validEmbeddings.length;

    if (existing && existing.centroid && existing.centroid.length === dim) {
      samplesCount = existing.samplesCount + validEmbeddings.length;
      const merged: number[] = new Array(dim);
      for (let i = 0; i < dim; i++) {
        merged[i] =
          (existing.centroid[i] * existing.samplesCount + batchNormalized[i] * validEmbeddings.length) /
          samplesCount;
      }
      updatedCentroid = l2Normalize(merged);
    } else {
      updatedCentroid = batchNormalized;
    }

    const updatedF0 = avgBatchF0 && existing?.f0HzAvg
      ? Math.round(((existing.f0HzAvg * existing.samplesCount + avgBatchF0 * validEmbeddings.length) / samplesCount) * 10) / 10
      : (avgBatchF0 ?? existing?.f0HzAvg);

    const profile: VoiceprintProfile = {
      id: profileId,
      vault_id: vaultId || stored?.vault_id || profileId,
      engine: this.engineType,
      name: profileName,
      role,
      relation: relation ?? existing?.relation,
      voiceHint: detectedHint !== 'indefinida' ? detectedHint : existing?.voiceHint,
      f0HzAvg: updatedF0,
      embeddingDim: dim,
      centroid: updatedCentroid,
      samplesCount,
      updatedAt: Date.now(),
    };

    this.profiles.set(profileId, profile);
    if (role === 'owner') {
      for (const [otherId, otherProfile] of Array.from(this.profiles.entries())) {
        if (otherId === 'owner' || vaultId) continue;
        const sim =
          otherProfile.centroid?.length === updatedCentroid.length
            ? cosineSimilarity(updatedCentroid, otherProfile.centroid)
            : 0;
        const otherNormName = (otherProfile.name || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        const isOwnerAliasLeak =
          /\b(?:ricardo|dono|criador|desenvolvedor|voce\s+esta)\b/.test(otherNormName);
        if (sim >= 0.80 || isOwnerAliasLeak) {
          this.profiles.delete(otherId);
          console.log(
            `[SpeakerAuth] Perfil conflitante removido ao cadastrar owner: ${otherProfile.name} (${otherId}, sim=${sim.toFixed(3)})`
          );
        }
      }
    }
    this.removeMatchingUnknownClusters(updatedCentroid);
    if (!this.saveToDisk()) {
      if (stored) this.profiles.set(profileId,stored);
      else this.profiles.delete(profileId);
      return { success:false, error:'Falha ao salvar a assinatura de voz.' };
    }

    this.lastSpeaker = profileName;
    this.lastScore = 1.0;

    return { success: true, profile };
  }

  /**
   * Verifica se o buffer de áudio pertence a algum locutor cadastrado (owner, family ou guest)
   * ou alimenta a sala de espera em RAM com filtro Anti-TV para vozes desconhecidas.
   */
  public async verifySpeaker(
    wavBuffer: ArrayBuffer | Buffer,
    options?: { now?: number; clusterConfig?: Partial<UnknownClusterConfig>; skipClusterRegistration?: boolean }
  ): Promise<SpeakerVerificationResult> {
    const t0 = Date.now();
    const now = options?.now ?? t0;
    if (!this.isLoaded) this.loadFromDisk();

    const ownerProfile = this.profiles.get('owner');
    const ownerEnrolled = !!(ownerProfile && ownerProfile.centroid?.length >= 64);

    const pcmSamples = extractPcmSamples(wavBuffer);
    const voiceChars = estimateVoiceCharacteristics(pcmSamples);
    const embedding = await this.extractEmbedding(wavBuffer);
    const hasEnergy = embedding.some((v) => Math.abs(v) > 1e-4);

    if (!hasEnergy) {
      return {
        verified: false,
        speaker: 'Silêncio',
        role: 'unknown',
        voiceHint: 'indefinida',
        score: 0,
        ownerEnrolled,
        latencyMs: Date.now() - t0,
        reason: 'Áudio sem dados vocais suficientes.',
      };
    }

    if (!ownerEnrolled && this.profiles.size === 0) {
      if (options?.skipClusterRegistration) {
        return {
          verified: false,
          speaker: 'Não cadastrado',
          role: 'unknown',
          voiceHint: voiceChars.voiceHint,
          score: 0,
          ownerEnrolled: false,
          latencyMs: Date.now() - t0,
          reason: 'Nenhum perfil de voz do Senhor cadastrado.',
        };
      }
      // Registra em RAM caso opções de descoberta estejam ativas, sem jamais tocar o disco
      const cluster = this.registerUnknownVoiceInRam(embedding, voiceChars, now, options?.clusterConfig);
      const household = this.getRecurringHouseholdSummary(now);
      return {
        verified: false, speaker: 'Não cadastrado', role: 'unknown',
        voiceHint: voiceChars.voiceHint,
        score: 0,
        ownerEnrolled: false,
        latencyMs: Date.now() - t0,
        isRecurringHouseholdVoice: cluster.isRecurringHouseholdVoice,
        householdVoiceSummary: household.summaryText,
        reason: 'Nenhum perfil de voz do Senhor cadastrado.',
      };
    }

    // Compara com todos os perfis cadastrados (owner, family, guest)
    let bestProfile: VoiceprintProfile | null = null;
    let bestScore = -1;
    let secondBestScore = -1;

    for (const p of this.profiles.values()) {
      if (p.engine && p.engine !== this.engineType) continue;
      const score = p.centroid.length === embedding.length
        ? cosineSimilarity(embedding, p.centroid)
        : 0;
      if (score > bestScore) {
        secondBestScore = bestScore;
        bestScore = score;
        bestProfile = p;
      } else if (score > secondBestScore) {
        secondBestScore = score;
      }
    }

    const thresholdOk = bestScore >= this.verifyThreshold && bestProfile !== null;
    const marginOk = this.profiles.size < 2 || (bestScore - Math.max(0, secondBestScore)) >= MIN_SCORE_MARGIN;
    let f0Consistent = true;
    if (
      this.engineType === 'spectral-signature-ts' &&
      bestProfile?.f0HzAvg &&
      bestProfile.f0HzAvg >= 70 &&
      bestProfile.f0HzAvg <= 300 &&
      voiceChars.f0Hz >= 70 &&
      voiceChars.f0Hz <= 300
    ) {
      const f0DiffHz = Math.abs(bestProfile.f0HzAvg - voiceChars.f0Hz);
      const ratio = Math.max(bestProfile.f0HzAvg, voiceChars.f0Hz) / Math.min(bestProfile.f0HzAvg, voiceChars.f0Hz);
      if (f0DiffHz > MAX_F0_DIFF_HZ || ratio > 1.38) {
        f0Consistent = false;
      }
    }

    const isMatch = thresholdOk && marginOk && f0Consistent && bestProfile !== null;
    const isOwnerMatch = isMatch && bestProfile?.role === 'owner';

    // Etapa 14.8: Adaptação suave (EMA 5%) do centroide do owner quando reconhecido com confiança alta (>= 0.84)
    if (
      isOwnerMatch &&
      bestProfile &&
      bestScore >= OWNER_EMA_CONFIDENCE_THRESHOLD &&
      bestProfile.centroid.length === embedding.length
    ) {
      const adapted = new Array<number>(embedding.length);
      for (let i = 0; i < embedding.length; i++) {
        adapted[i] = bestProfile.centroid[i] * (1 - OWNER_EMA_ALPHA) + embedding[i] * OWNER_EMA_ALPHA;
      }
      bestProfile.centroid = l2Normalize(adapted);
      if (voiceChars.f0Hz > 0 && bestProfile.f0HzAvg && bestProfile.f0HzAvg > 0) {
        bestProfile.f0HzAvg =
          Math.round((bestProfile.f0HzAvg * (1 - OWNER_EMA_ALPHA) + voiceChars.f0Hz * OWNER_EMA_ALPHA) * 10) / 10;
      }
      bestProfile.updatedAt = now;
      this.saveToDisk();
    }

    console.log(
      `[SpeakerAuth] score=${bestScore.toFixed(3)} threshold=${this.verifyThreshold.toFixed(2)} f0=${voiceChars.f0Hz}Hz -> ${isMatch && bestProfile ? bestProfile.name : 'DESCONHECIDO'}`
    );

    this.lastScore = Math.max(0, Math.round(bestScore * 100) / 100);
    this.lastSpeaker = isMatch && bestProfile ? bestProfile.name : 'Desconhecido';

    if (isMatch && bestProfile) {
      return {
        verified: isOwnerMatch,
        vault_id: bestProfile.vault_id || bestProfile.id,
        speaker: bestProfile.name,
        role: bestProfile.role,
        relation: bestProfile.relation,
        voiceHint: bestProfile.voiceHint || voiceChars.voiceHint,
        score: this.lastScore,
        ownerEnrolled,
        latencyMs: Date.now() - t0,
        reason: isOwnerMatch
          ? `Locutor verificado com sucesso (${Math.round(bestScore * 100)}% de similaridade).`
          : `Locutor reconhecido como ${bestProfile.name} (${bestProfile.role}, ${Math.round(bestScore * 100)}%).`,
      };
    }

    // Regra de ouro: se ownerEnrolled === true e abaixo do limiar/margem, NUNCA cai para Ricardo/owner
    if (options?.skipClusterRegistration) {
      return {
        verified: false,
        speaker: 'Desconhecido',
        role: 'unknown',
        voiceHint: voiceChars.voiceHint,
        score: Math.max(0, Math.round(bestScore * 100) / 100),
        ownerEnrolled,
        latencyMs: Date.now() - t0,
        reason: `Similaridade insuficiente ou locutor não autorizado (${Math.round(bestScore * 100)}%).`,
      };
    }

    const cluster = this.registerUnknownVoiceInRam(embedding, voiceChars, now, options?.clusterConfig);
    const household = this.getRecurringHouseholdSummary(now);

    return {
      verified: false,
      speaker: 'Desconhecido',
      role: 'unknown',
      voiceHint: cluster.voiceHint,
      score: this.lastScore,
      ownerEnrolled,
      latencyMs: Date.now() - t0,
      isRecurringHouseholdVoice: cluster.isRecurringHouseholdVoice,
      householdVoiceSummary: household.summaryText,
      reason: `Similaridade insuficiente ou locutor não autorizado (${Math.round(bestScore * 100)}%).`,
    };
  }

  public getVoiceStatus(): SpeakerAuthStatus {
    if (!this.isLoaded) this.loadFromDisk();
    const ownerProfile = this.profiles.get('owner');
    const household = this.getRecurringHouseholdSummary();
    return {
      engine: this.engineType,
      modelLoaded:
        this.engineType === 'sherpa-speaker-onnx' ||
        this.engineType === 'ecapa-tdnn-onnx' ||
        this.isLoaded,
      ownerEnrolled: !!(ownerProfile && ownerProfile.centroid?.length >= 64),
      profilesCount: this.profiles.size,
      profiles: Array.from(this.profiles.values()).map((p) => ({
        id: p.id,
        vault_id: p.vault_id || p.id,
        name: p.name,
        role: p.role,
        relation: p.relation,
        voiceHint: p.voiceHint,
        samplesCount: p.samplesCount,
      })),
      unknownClustersInRam: this.unknownVoiceClusters.length,
      recurringHouseholdVoicesCount: household.recurringCount,
      lastSpeaker: this.lastSpeaker,
      lastScore: this.lastScore,
      verifyThreshold: this.verifyThreshold,
    };
  }

  public async resetVoiceprints(profileId?: string): Promise<{ success: boolean; deletedCount: number }> {
    if (!this.isLoaded) this.loadFromDisk();
    const snapshot = new Map(this.profiles);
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
    if (!this.saveToDisk()) {
      this.profiles = snapshot;
      return {success:false,deletedCount:0};
    }
    return { success: true, deletedCount };
  }

  /**
   * Remove um perfil vocal específico por ID ou nome (Etapa 14.6).
   */
  public removeVoiceProfile(nameOrId: string): { success: boolean; removed: string[] } {
    if (!this.isLoaded) this.loadFromDisk();
    const targetRaw = (nameOrId || '').trim();
    if (!targetRaw) return { success: false, removed: [] };

    const norm = (s: string) =>
      (s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const targetNorm = norm(targetRaw);
    const removed: string[] = [];

    for (const [id, profile] of Array.from(this.profiles.entries())) {
      if (id === targetRaw || norm(id) === targetNorm || norm(profile.name) === targetNorm) {
        this.profiles.delete(id);
        removed.push(`${profile.name} (${id})`);
      }
    }

    if (removed.length > 0) {
      this.saveToDisk();
    }
    return { success: removed.length > 0, removed };
  }
}

// Instância singleton para uso no processo principal do Electron
export const speakerAuth = new SpeakerAuthEngine();
