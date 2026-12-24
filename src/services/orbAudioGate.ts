export interface VoiceSegmentMetrics {
  rawPeak: number;
  activeRms: number;
  activeDb: number;
  quietFloorDb: number;
  ambientSourceDb: number;
  snrOverQuietDb: number;
  snrOverAmbientDb: number;
  directPresenceRatio: number;
  crestDb: number;
  activeMs?: number;
  modulationDb?: number;
  voicedFrames?: number;
  speechMs: number;
  startedAtEpochMs: number;
  endedAtEpochMs: number;
  startedDuringTts: boolean;
  ttsOutputRms: number;
}

export interface PassiveSpeakerCheckResult {
  verified: boolean;
  ownerEnrolled: boolean;
  score?: number;
  threshold?: number;
  role?: 'owner' | 'family' | 'guest' | 'unknown';
}

// Called only with a completed utterance. Repetition is scoped to one speaker
// and one assistant response, never shared across profiles.
export class InterruptionGate {
  private last?: {turn:number; speaker:string; words:string; at:number};

  decide(turn:number, speaker:string|undefined, final:string, echo:boolean, m:VoiceSegmentMetrics) {
    if (backgroundReason(m) || m.speechMs<220) return 'ruido';
    if (echo) return 'eco';
    if (!speaker) return 'locutor';
    const words=final.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'')
      .replace(/[^\p{L}\d]+/gu,' ').trim();
    if (!words) return 'sem_final';
    if (/^(?:jarvis |por favor )*(?:pare|para|parar|calma|pera|espera|espere|aguarde|interrompa|silencio|chega|pausa|pause)(?: ai| agora| um pouco| um instante| de falar| por favor| jarvis)*$/.test(words))
      return 'ordem';
    if (/^(?:(?:a+h+|o+h+|hum+|u+hum+|hm+|ta|sim|ok|certo|legal|nossa|risos|tosse|espirro|respiracao|ruido|musica|obrigado|entendi|sei|bom|e|opa|oi|beleza) ?)+$/.test(words))
      return 'incerta';
    const prev=this.last;
    this.last={turn,speaker,words,at:Date.now()};
    if (words.length>=3 && prev?.turn===turn && prev.speaker===speaker &&
        prev.words===words && Date.now()-prev.at<4000) return 'repetida';
    if (/^(\p{L}{3,})(?: \1)+$/u.test(words)) return 'repetida';
    const sustained=m.speechMs>=700 && (m.activeMs ?? 0)>=350 && m.snrOverAmbientDb>=12;
    if (sustained && words.split(' ').length>=3 &&
        (m.activeDb>=-24 || /^(?:jarvis|na verdade|nao|corrija|mude|quero|troque|deixa eu)\b/.test(words)))
      return 'incisiva';
    return 'incerta';
  }
}

export type OrbGateReason =
  | 'accepted'
  | 'legacy_mock'
  | 'rejected_tts_echo'
  | 'rejected_background'
  | 'rejected_noise';

export interface OrbGateStats {
  soundDetectedCount: number;
  speechDetectedCount: number;
  acceptedRequestCount: number;
  rejectedBackgroundCount: number;
  rejectedTtsEchoCount: number;
  rejectedNoiseCount: number;
  bargeInAcceptedCount: number;
  bargeInRejectedCount: number;
}

export interface OrbGateEvent {
  stage: 'sound' | 'speech' | 'pre_stt' | 'post_stt' | 'barge_in';
  outcome: 'detected' | 'accepted' | 'rejected';
  reason: OrbGateReason;
  activeDb?: number;
  snrOverAmbientDb?: number;
  timestamp: number;
}

export type OrbDiagnosticStage =
  | 'session_start'
  | 'session_stop'
  | 'mic_open'
  | 'mic_stalled'
  | 'pcm_blocks'
  | 'no_pcm'
  | 'speech_start'
  | 'speech_promoted_post_tts'
  | 'barge_in_confirmed'
  | 'barge_in_rejected'
  | 'vad_discard'
  | 'segment_ready'
  | 'filter_pre_stt'
  | 'filter_post_stt'
  | 'whisper_enter'
  | 'whisper_timeout'
  | 'whisper_skip'
  | 'whisper_deliver';

export interface OrbDiagnosticEntry {
  sessionId: number;
  tRelMs: number;
  timestamp: number;
  stage: OrbDiagnosticStage;
  utteranceId?: number;
  kind?: 'partial' | 'final';
  outcome?: string;
  reason?: string;
  receivedBlocks?: number;
  speechMs?: number;
  audioMs?: number;
  durationMs?: number;
  charCount?: number;
  activeDb?: number;
  quietFloorDb?: number;
  ambientSourceDb?: number;
  snrOverAmbientDb?: number;
  speakerScore?: number;
  serverRunning?: boolean;
}

export interface OrbDiagnosticSessionSummary {
  sessionId: number;
  startedAt: number;
  micOpenedCount: number;
  micStalledCount: number;
  pcmHeartbeats: number;
  noPcmCount: number;
  totalReceivedBlocks: number;
  speechStartCount: number;
  vadDiscardCount: number;
  preSttAccepted: number;
  preSttRejected: number;
  postSttAccepted: number;
  postSttRejected: number;
  whisperPartialEntered: number;
  whisperPartialDelivered: number;
  whisperPartialTimeouts: number;
  whisperFinalEntered: number;
  whisperFinalDelivered: number;
  whisperFinalTimeouts: number;
  events: OrbDiagnosticEntry[];
}

export interface PcmMetricsContext {
  quietFloorDb: number;
  ambientSourceDb: number;
  speechMs: number;
  startedAtEpochMs: number;
  endedAtEpochMs: number;
  startedDuringTts: boolean;
  ttsOutputRms?: number;
}

function goertzelBandPower(samples: Float32Array, sampleRate: number, start: number, len: number, freqs: number[]): number {
  let total = 0;
  const end = Math.min(samples.length, start + len);
  const actualLen = end - start;
  if (actualLen < 64) return 0;

  for (const freq of freqs) {
    if (freq >= sampleRate / 2) continue;
    const omega = (2 * Math.PI * freq) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let q0 = 0;
    let q1 = 0;
    let q2 = 0;
    for (let i = start; i < end; i++) {
      q0 = coeff * q1 - q2 + samples[i];
      q2 = q1;
      q1 = q0;
    }
    const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
    total += Math.max(0, power) / (actualLen * actualLen);
  }
  return total;
}

// Correlação normalizada em períodos de voz (80–400 Hz). A amplitude sozinha
// não distingue fala baixa de ruído intermitente amplificado pelo microfone.
function hasPitch(pcm: Float32Array, start: number, size: number, rate: number) {
  const stride = Math.max(1, Math.floor(rate / 8000));
  const last = Math.min(size / 2, rate / 80);
  for (let lag = Math.ceil(rate / 400); lag <= last; lag += stride) {
    let cross = 0, left = 0, right = 0;
    for (let i = start; i < start + size - lag; i += stride) {
      const a = pcm[i], b = pcm[i + lag];
      cross += a * b;
      left += a * a;
      right += b * b;
    }
    if (cross > .48 * Math.sqrt(left * right)) return true;
  }
  return false;
}

const LOW_MID_FREQS = [180, 260, 360, 480, 620, 780];
const PRESENCE_FREQS = [1900, 2350, 2850, 3400, 4100, 4900];

/**
 * Calcula métricas acústicas puras sobre buffers PCM brutos (antes de qualquer ganho automático).
 * Determinístico tanto no Web Audio em tempo real quanto em WAVs sintéticos de bancada.
 */
export function computePcmSegmentMetrics(
  buffers: Float32Array[],
  sampleRate: number,
  ctx: PcmMetricsContext
): VoiceSegmentMetrics {
  let totalLength = 0;
  for (let i = 0; i < buffers.length; i++) totalLength += buffers[i].length;

  const safeRate = sampleRate > 0 ? sampleRate : 16000;
  const ttsOutputRms = ctx.ttsOutputRms ?? 0;

  if (totalLength === 0) {
    return {
      rawPeak: 0,
      activeRms: 0,
      activeDb: -100,
      quietFloorDb: ctx.quietFloorDb,
      ambientSourceDb: ctx.ambientSourceDb,
      snrOverQuietDb: -100 - ctx.quietFloorDb,
      snrOverAmbientDb: -100 - ctx.ambientSourceDb,
      directPresenceRatio: 0,
      crestDb: 0,
      speechMs: ctx.speechMs,
      startedAtEpochMs: ctx.startedAtEpochMs,
      endedAtEpochMs: ctx.endedAtEpochMs,
      startedDuringTts: ctx.startedDuringTts,
      ttsOutputRms,
    };
  }

  const merged = new Float32Array(totalLength);
  let offset = 0;
  let rawPeak = 0;
  for (let i = 0; i < buffers.length; i++) {
    const b = buffers[i];
    merged.set(b, offset);
    offset += b.length;
    for (let j = 0; j < b.length; j++) {
      const a = Math.abs(b[j]);
      if (a > rawPeak) rawPeak = a;
    }
  }

  const frameSize = Math.max(128, Math.round(safeRate * 0.025)); // 25ms
  const frameCount = Math.max(1, Math.floor(totalLength / frameSize));
  const frameRmsList: Array<{ start: number; rms: number }> = [];
  let maxFrameRms = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSize;
    const end = Math.min(totalLength, start + frameSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      sumSq += merged[i] * merged[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    frameRmsList.push({ start, rms });
    if (rms > maxFrameRms) maxFrameRms = rms;
  }

  // Seleciona apenas quadros ativos (>= 30% do RMS máximo ou >= piso mínimo) para evitar diluição por pausas
  const activeThreshold = Math.max(0.0015, maxFrameRms * 0.30);
  const activeFrames = frameRmsList.filter((fr) => fr.rms >= activeThreshold);
  const levels = activeFrames.map(frame => frame.rms).sort((a,b) => a-b);
  const p = (q: number) => levels[Math.floor(levels.length * q)] || 1;
  const framesToUse = activeFrames.length > 0 ? activeFrames : frameRmsList;

  let activePowerSum = 0;
  for (const fr of framesToUse) {
    activePowerSum += fr.rms * fr.rms;
  }
  const activeRms = Math.sqrt(activePowerSum / Math.max(1, framesToUse.length));
  const activeDb = 20 * Math.log10(Math.max(activeRms, 0.00001));
  const peakDb = 20 * Math.log10(Math.max(rawPeak, 0.00001));
  const crestDb = Math.max(0, peakDb - activeDb);

  // Razão de energia direta de presença (1.9–4.9kHz) sobre corpo grave/médio de sala (180–780Hz)
  // Amostra até 20 quadros ativos distribuídos uniformemente para manter custo mínimo
  const stride = Math.max(1, Math.floor(framesToUse.length / 20));
  let lowMidSum = 0;
  let presenceSum = 0;
  let voicedFrames = 0;
  for (let i = 0; i < framesToUse.length; i += stride) {
    const start = framesToUse[i].start;
    if (start + frameSize <= merged.length && hasPitch(merged,start,frameSize,safeRate)) voicedFrames++;
    lowMidSum += goertzelBandPower(merged, safeRate, start, frameSize, LOW_MID_FREQS);
    presenceSum += goertzelBandPower(merged, safeRate, start, frameSize, PRESENCE_FREQS);
  }
  const directPresenceRatio = lowMidSum > 1e-12 ? presenceSum / lowMidSum : 0;

  return {
    voicedFrames,
    activeMs: activeFrames.length * frameSize * 1000 / safeRate,
    modulationDb: 20 * Math.log10(p(.9) / p(.1)),
    rawPeak: Math.round(rawPeak * 10000) / 10000,
    activeRms: Math.round(activeRms * 100000) / 100000,
    activeDb: Math.round(activeDb * 10) / 10,
    quietFloorDb: Math.round(ctx.quietFloorDb * 10) / 10,
    ambientSourceDb: Math.round(ctx.ambientSourceDb * 10) / 10,
    snrOverQuietDb: Math.round((activeDb - ctx.quietFloorDb) * 10) / 10,
    snrOverAmbientDb: Math.round((activeDb - ctx.ambientSourceDb) * 10) / 10,
    directPresenceRatio: Math.round(directPresenceRatio * 1000) / 1000,
    crestDb: Math.round(crestDb * 10) / 10,
    speechMs: Math.round(ctx.speechMs),
    startedAtEpochMs: ctx.startedAtEpochMs,
    endedAtEpochMs: ctx.endedAtEpochMs,
    startedDuringTts: ctx.startedDuringTts,
    ttsOutputRms: Math.round(ttsOutputRms * 10000) / 10000,
  };
}

/**
 * Portão acústico e de aceitação do Orb:
 * Diferencia estritamente:
 *   1) som detectado (soundDetectedCount)
 *   2) fala detectada (speechDetectedCount)
 *   3) pedido aceito (acceptedRequestCount)
 * Nunca armazena áudio ambiente nem texto de conversa nos eventos ou contadores.
 */
export function backgroundReason(m: VoiceSegmentMetrics) {
  // A duração estimada pelo VAD não substitui a energia sustentada no PCM.
  if (!Number.isFinite(m.activeDb) || m.speechMs >= 200 &&
      ((m.activeMs ?? Infinity) < 125 || (m.modulationDb ?? Infinity) < 1.5 || (m.voicedFrames ?? 2) < 2))
    return 'rejected_stationary_or_transient';
  const softSpeech = m.activeDb >= -51 && m.snrOverQuietDb >= 12 &&
    m.snrOverAmbientDb >= 8 && (m.modulationDb ?? 0) >= 4 && m.crestDb >= 7;
  if (!softSpeech && (m.activeDb < -46 || m.rawPeak < .010 ||
      ((m.activeDb < -42 || m.rawPeak < .015) && m.snrOverQuietDb < 12)))
    return 'rejected_background_low_level';
  const ambient = m.ambientSourceDb > m.quietFloorDb + 5.5 && m.ambientSourceDb > -53;
  if (m.snrOverAmbientDb < (ambient ? 5.5 : 4)) return 'rejected_background_ambient_snr';
  if (!softSpeech && ((m.activeDb < -35 && m.directPresenceRatio < .11 && (ambient || m.crestDb < 8)) ||
      (m.activeDb < -36 && m.crestDb < 6.8))) return 'rejected_background_far_field';
}

export class OrbAudioGate {
  private stats: OrbGateStats = {
    soundDetectedCount: 0,
    speechDetectedCount: 0,
    acceptedRequestCount: 0,
    rejectedBackgroundCount: 0,
    rejectedTtsEchoCount: 0,
    rejectedNoiseCount: 0,
    bargeInAcceptedCount: 0,
    bargeInRejectedCount: 0,
  };

  private listeners = new Set<(event: OrbGateEvent) => void>();
  private currentDiagSessionId = 0;
  private currentDiagStartedAt = 0;
  private diagSummary: OrbDiagnosticSessionSummary = this.createEmptyDiagnosticSummary(0, 0);

  private createEmptyDiagnosticSummary(sessionId: number, startedAt: number): OrbDiagnosticSessionSummary {
    return {
      sessionId,
      startedAt,
      micOpenedCount: 0,
      micStalledCount: 0,
      pcmHeartbeats: 0,
      noPcmCount: 0,
      totalReceivedBlocks: 0,
      speechStartCount: 0,
      vadDiscardCount: 0,
      preSttAccepted: 0,
      preSttRejected: 0,
      postSttAccepted: 0,
      postSttRejected: 0,
      whisperPartialEntered: 0,
      whisperPartialDelivered: 0,
      whisperPartialTimeouts: 0,
      whisperFinalEntered: 0,
      whisperFinalDelivered: 0,
      whisperFinalTimeouts: 0,
      events: [],
    };
  }

  public startDiagnosticSession(sessionId: number): void {
    const now = Date.now();
    this.currentDiagSessionId = sessionId;
    this.currentDiagStartedAt = now;
    this.diagSummary = this.createEmptyDiagnosticSummary(sessionId, now);
    this.recordDiagnostic('session_start', { outcome: 'started' });
  }

  public recordDiagnostic(
    stage: OrbDiagnosticStage,
    fields: Omit<OrbDiagnosticEntry, 'sessionId' | 'tRelMs' | 'timestamp' | 'stage'> = {}
  ): void {
    const now = Date.now();
    if (!this.currentDiagStartedAt) {
      this.currentDiagStartedAt = now;
    }
    // Privacidade estrita: apenas contadores, tempos e níveis acústicos; jamais áudio ou texto
    const entry: OrbDiagnosticEntry = {
      sessionId: this.currentDiagSessionId,
      tRelMs: Math.max(0, now - this.currentDiagStartedAt),
      timestamp: now,
      stage,
      ...(fields.utteranceId !== undefined ? { utteranceId: fields.utteranceId } : {}),
      ...(fields.kind !== undefined ? { kind: fields.kind } : {}),
      ...(fields.outcome !== undefined ? { outcome: String(fields.outcome).slice(0, 40) } : {}),
      ...(fields.reason !== undefined ? { reason: String(fields.reason).slice(0, 60) } : {}),
      ...(typeof fields.receivedBlocks === 'number' ? { receivedBlocks: fields.receivedBlocks } : {}),
      ...(typeof fields.speechMs === 'number' ? { speechMs: Math.round(fields.speechMs) } : {}),
      ...(typeof fields.audioMs === 'number' ? { audioMs: Math.round(fields.audioMs) } : {}),
      ...(typeof fields.durationMs === 'number' ? { durationMs: Math.round(fields.durationMs) } : {}),
      ...(typeof fields.charCount === 'number' ? { charCount: Math.max(0, Math.round(fields.charCount)) } : {}),
      ...(typeof fields.activeDb === 'number' ? { activeDb: fields.activeDb } : {}),
      ...(typeof fields.quietFloorDb === 'number' ? { quietFloorDb: fields.quietFloorDb } : {}),
      ...(typeof fields.ambientSourceDb === 'number' ? { ambientSourceDb: fields.ambientSourceDb } : {}),
      ...(typeof fields.snrOverAmbientDb === 'number' ? { snrOverAmbientDb: fields.snrOverAmbientDb } : {}),
      ...(typeof fields.speakerScore === 'number' ? { speakerScore: fields.speakerScore } : {}),
      ...(typeof fields.serverRunning === 'boolean' ? { serverRunning: fields.serverRunning } : {}),
    };

    const s = this.diagSummary;
    s.events.push(entry);
    if (s.events.length > 300) {
      s.events.shift();
    }

    switch (stage) {
      case 'mic_open':
        s.micOpenedCount += 1;
        break;
      case 'mic_stalled':
        s.micStalledCount += 1;
        break;
      case 'pcm_blocks':
        s.pcmHeartbeats += 1;
        s.totalReceivedBlocks += fields.receivedBlocks ?? 0;
        break;
      case 'no_pcm':
        s.noPcmCount += 1;
        break;
      case 'speech_start':
        s.speechStartCount += 1;
        break;
      case 'vad_discard':
        s.vadDiscardCount += 1;
        break;
      case 'filter_pre_stt':
        if (fields.outcome === 'accepted') s.preSttAccepted += 1;
        else s.preSttRejected += 1;
        break;
      case 'filter_post_stt':
        if (fields.outcome === 'accepted') s.postSttAccepted += 1;
        else s.postSttRejected += 1;
        break;
      case 'whisper_enter':
        if (fields.kind === 'partial') s.whisperPartialEntered += 1;
        else s.whisperFinalEntered += 1;
        break;
      case 'whisper_timeout':
        if (fields.kind === 'partial') s.whisperPartialTimeouts += 1;
        else s.whisperFinalTimeouts += 1;
        break;
      case 'whisper_deliver':
        if (fields.kind === 'partial') s.whisperPartialDelivered += 1;
        else s.whisperFinalDelivered += 1;
        break;
    }

    if (
      stage !== 'pcm_blocks' ||
      s.pcmHeartbeats === 1 ||
      s.pcmHeartbeats % 6 === 0
    ) {
      console.info('[Orb][Diag]', entry);
    }
  }

  public getDiagnosticSummary(): OrbDiagnosticSessionSummary {
    return {
      ...this.diagSummary,
      events: this.diagSummary.events.map((e) => ({ ...e })),
    };
  }

  public subscribe(listener: (event: OrbGateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getStats(): OrbGateStats {
    return { ...this.stats };
  }

  public resetStats(): void {
    this.stats = {
      soundDetectedCount: 0,
      speechDetectedCount: 0,
      acceptedRequestCount: 0,
      rejectedBackgroundCount: 0,
      rejectedTtsEchoCount: 0,
      rejectedNoiseCount: 0,
      bargeInAcceptedCount: 0,
      bargeInRejectedCount: 0,
    };
  }

  private emit(event: OrbGateEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('jarvis:orb-audio-gate', { detail: event }));
      } catch {}
    }
  }

  public recordSoundDetected(activeDb?: number): void {
    this.stats.soundDetectedCount += 1;
    this.emit({
      stage: 'sound',
      outcome: 'detected',
      reason: 'accepted',
      activeDb,
      timestamp: Date.now(),
    });
  }

  public recordBargeIn(accepted: boolean, activeDb?: number, snrOverAmbientDb?: number): void {
    if (accepted) {
      this.stats.bargeInAcceptedCount += 1;
      this.emit({
        stage: 'barge_in',
        outcome: 'accepted',
        reason: 'accepted',
        activeDb,
        snrOverAmbientDb,
        timestamp: Date.now(),
      });
    } else {
      this.stats.bargeInRejectedCount += 1;
      this.emit({
        stage: 'barge_in',
        outcome: 'rejected',
        reason: 'rejected_tts_echo',
        activeDb,
        snrOverAmbientDb,
        timestamp: Date.now(),
      });
    }
  }

  public evaluatePreStt(
    metrics: VoiceSegmentMetrics | undefined,
    wasBargeIn: boolean
  ): { acceptForStt: boolean; reason: OrbGateReason } {
    this.stats.speechDetectedCount += 1;
    const now = Date.now();

    if (metrics === undefined) {
      this.recordDiagnostic('filter_pre_stt', { outcome: 'accepted', reason: 'legacy_mock' });
      return { acceptForStt: true, reason: 'legacy_mock' };
    }

    if (metrics.startedDuringTts && !wasBargeIn) {
      this.stats.rejectedTtsEchoCount += 1;
      this.recordDiagnostic('filter_pre_stt', {
        outcome: 'rejected',
        reason: 'rejected_tts_echo',
        activeDb: metrics.activeDb,
        snrOverAmbientDb: metrics.snrOverAmbientDb,
        speechMs: metrics.speechMs,
      });
      this.emit({
        stage: 'pre_stt',
        outcome: 'rejected',
        reason: 'rejected_tts_echo',
        activeDb: metrics.activeDb,
        snrOverAmbientDb: metrics.snrOverAmbientDb,
        timestamp: now,
      });
      return { acceptForStt: false, reason: 'rejected_tts_echo' };
    }

    const reason = backgroundReason(metrics);
    if (reason) {
      this.stats.rejectedBackgroundCount += 1;
      this.recordDiagnostic('filter_pre_stt', {
        outcome: 'rejected',
        reason,
        activeDb: metrics.activeDb,
        quietFloorDb: metrics.quietFloorDb,
        ambientSourceDb: metrics.ambientSourceDb,
        snrOverAmbientDb: metrics.snrOverAmbientDb,
        speechMs: metrics.speechMs,
      });
      this.emit({
        stage: 'pre_stt',
        outcome: 'rejected',
        reason: 'rejected_background',
        activeDb: metrics.activeDb,
        snrOverAmbientDb: metrics.snrOverAmbientDb,
        timestamp: now,
      });
      return { acceptForStt: false, reason: 'rejected_background' };
    }

    this.recordDiagnostic('filter_pre_stt', {
      outcome: 'accepted',
      reason: 'accepted',
      activeDb: metrics.activeDb,
      quietFloorDb: metrics.quietFloorDb,
      ambientSourceDb: metrics.ambientSourceDb,
      snrOverAmbientDb: metrics.snrOverAmbientDb,
      speechMs: metrics.speechMs,
    });
    this.emit({
      stage: 'pre_stt',
      outcome: 'accepted',
      reason: 'accepted',
      activeDb: metrics.activeDb,
      snrOverAmbientDb: metrics.snrOverAmbientDb,
      timestamp: now,
    });
    return { acceptForStt: true, reason: 'accepted' };
  }

  public evaluatePostStt(params: {
    transcript: string;
    metrics?: VoiceSegmentMetrics;
    isEcho: boolean;
    passiveSpeaker?: PassiveSpeakerCheckResult;
    matchedSecondary?: boolean;
  }): { accept: boolean; reason: OrbGateReason } {
    const now = Date.now();
    const clean = (params.transcript || '').trim();

    if (!clean) {
      this.stats.rejectedNoiseCount += 1;
      this.recordDiagnostic('filter_post_stt', {
        outcome: 'rejected',
        reason: 'rejected_noise',
        charCount: 0,
        activeDb: params.metrics?.activeDb,
        snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
      });
      this.emit({
        stage: 'post_stt',
        outcome: 'rejected',
        reason: 'rejected_noise',
        activeDb: params.metrics?.activeDb,
        snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
        timestamp: now,
      });
      return { accept: false, reason: 'rejected_noise' };
    }

    if (params.isEcho) {
      this.stats.rejectedTtsEchoCount += 1;
      this.recordDiagnostic('filter_post_stt', {
        outcome: 'rejected',
        reason: 'rejected_tts_echo',
        charCount: clean.length,
        activeDb: params.metrics?.activeDb,
        snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
      });
      this.emit({
        stage: 'post_stt',
        outcome: 'rejected',
        reason: 'rejected_tts_echo',
        activeDb: params.metrics?.activeDb,
        snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
        timestamp: now,
      });
      return { accept: false, reason: 'rejected_tts_echo' };
    }

    const passive = params.passiveSpeaker;
    if (passive?.ownerEnrolled === true && !params.matchedSecondary) {
      if (passive.verified === true) {
        this.stats.acceptedRequestCount += 1;
        this.recordDiagnostic('filter_post_stt', {
          outcome: 'accepted',
          reason: 'accepted_verified_owner',
          charCount: clean.length,
          activeDb: params.metrics?.activeDb,
          snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
          speakerScore: passive.score,
        });
        this.emit({
          stage: 'post_stt',
          outcome: 'accepted',
          reason: 'accepted',
          activeDb: params.metrics?.activeDb,
          snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
          timestamp: now,
        });
        return { accept: true, reason: 'accepted' };
      }

      const threshold = passive.threshold ?? 0.80;
      const score = passive.score ?? 0;
      const m = params.metrics;
      const hasContinuousAmbient = Boolean(
        m && m.ambientSourceDb > m.quietFloorDb + 5.5 && m.ambientSourceDb > -53
      );
      const hasDirectVocative = /\b(?:jarvis|djarvis|javis|jarves)\b/i.test(clean);
      const strongForegroundOverAmbient = Boolean(
        m &&
          m.activeDb >= -32.5 &&
          m.snrOverAmbientDb >= 6.5 &&
          score >= threshold - 0.16
      );
      const clearForegroundInQuietRoom = Boolean(
        m &&
          !hasContinuousAmbient &&
          ((m.snrOverQuietDb >= 11 && m.activeDb >= -43 && score >= threshold - 0.28) ||
            (hasDirectVocative && m.snrOverQuietDb >= 10 && score >= threshold - 0.36))
      );

      if (strongForegroundOverAmbient || clearForegroundInQuietRoom) {
        this.stats.acceptedRequestCount += 1;
        this.recordDiagnostic('filter_post_stt', {
          outcome: 'accepted',
          reason: strongForegroundOverAmbient ? 'accepted_foreground_over_ambient' : 'accepted_foreground_quiet_room',
          charCount: clean.length,
          activeDb: m?.activeDb,
          snrOverAmbientDb: m?.snrOverAmbientDb,
          speakerScore: score,
        });
        this.emit({
          stage: 'post_stt',
          outcome: 'accepted',
          reason: 'accepted',
          activeDb: params.metrics?.activeDb,
          snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
          timestamp: now,
        });
        return { accept: true, reason: 'accepted' };
      }

      this.stats.rejectedBackgroundCount += 1;
      this.recordDiagnostic('filter_post_stt', {
        outcome: 'rejected',
        reason: 'rejected_background_speaker_mismatch',
        charCount: clean.length,
        activeDb: m?.activeDb,
        snrOverAmbientDb: m?.snrOverAmbientDb,
        speakerScore: score,
      });
      this.emit({
        stage: 'post_stt',
        outcome: 'rejected',
        reason: 'rejected_background',
        activeDb: params.metrics?.activeDb,
        snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
        timestamp: now,
      });
      return { accept: false, reason: 'rejected_background' };
    }

    this.stats.acceptedRequestCount += 1;
    this.recordDiagnostic('filter_post_stt', {
      outcome: 'accepted',
      reason: 'accepted',
      charCount: clean.length,
      activeDb: params.metrics?.activeDb,
      snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
    });
    this.emit({
      stage: 'post_stt',
      outcome: 'accepted',
      reason: 'accepted',
      activeDb: params.metrics?.activeDb,
      snrOverAmbientDb: params.metrics?.snrOverAmbientDb,
      timestamp: now,
    });
    return { accept: true, reason: 'accepted' };
  }
}

export const orbAudioGate = new OrbAudioGate();
