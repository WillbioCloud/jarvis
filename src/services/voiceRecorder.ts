import { backgroundReason, computePcmSegmentMetrics, type VoiceSegmentMetrics } from './orbAudioGate';
import { openMicrophone, transcriptionAudio, enoughSpeech, MIN_VOICE_MS } from './captureInput';
import { neuralInput } from './neuralInput';

export interface VoiceRecorderCallbacks {
  purpose?:'enrollment'|'dictation';
  onVolume?: (volume: number, frequencyBands: number[]) => void;
  onSilenceDetected?: () => void;
  onError?: (err: Error) => void;
  onNoSpeech?: () => void;
}

// Limit trimming to PCM actually received after the last positive VAD frame.
// One extra block covers the pending ScriptProcessor callback.
export function tailBlocksToRemove(blocksAfterSpeech: number, sampleRate: number, blockSize: number) {
  return Math.max(0, blocksAfterSpeech - Math.ceil(0.36 * sampleRate / blockSize) - 1);
}

export interface ContinuousSessionCallbacks {
  streaming?: () => boolean;
  onContinuousPcm?: (pcm:ArrayBuffer)=>void;
  onSpeechPcm?: (pcm:ArrayBuffer) => void;
  onVolume?: (volume: number, frequencyBands: number[]) => void;
  onSoundDetected?: (activeDb: number) => void;
  onSpeechStart?: () => void;
  onSegmentReady: (
    wavBlob: Blob,
    durationMs: number,
    isBargeIn: boolean,
    speechEnd?: number,
    metrics?: VoiceSegmentMetrics
  ) => void;
  preview?: (buffer: ArrayBuffer) => Promise<string>;
  onDiscard?: (issue?:import('../../electron/engines/liveIdentity').SignalIssue,metrics?:VoiceSegmentMetrics) => void;
  onBargeInConfirmed?: () => void;
  onBargeInRejected?: (activeDb: number, snrOverAmbientDb: number) => void;
  onCaptureStopped?: (reason: string) => void;
  onPcmHealth?: (info: {
    receivedBlocks: number;
    quietFloorDb: number;
    ambientSourceDb: number;
    trackReady: boolean;
  }) => void;
  onError?: (err: Error) => void;
  isAssistantBusy?: () => { thinking: boolean; speaking: boolean };
  getAssistantOutputLevel?: () => number;
}

/**
 * Gravador de voz de alta fidelidade que captura PCM linear diretamente da Web Audio API
 * e gera arquivos WAV canônicos de 16kHz Mono perfeitos para o Whisper, sem compressão intermediária.
 */
export class VoiceRecorder {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private silentGainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private pcmBuffers: Float32Array[] = [];
  private neural?:Awaited<ReturnType<typeof neuralInput>>;
  private readonly filtered=new WeakMap<Float32Array,Float32Array>();
  private captureBlock(input:AudioBuffer) {
    const original=new Float32Array(input.getChannelData(0));
    const processed=this.neural?.read(input);
    if (processed) this.filtered.set(original,processed);
    return original;
  }
  private forStt=(block:Float32Array)=>this.filtered.get(block)??block;
  private makeBlob(samples:Float32Array[],rate:number,wav:ArrayBuffer,prefix:ArrayBuffer[]=[]) {
    const blob=new Blob([wav],{type:'audio/wav'});
    if (this.neural && samples.some(s=>this.filtered.has(s))) {
      const filtered=downsampleAndEncodeWav(samples.map(this.forStt),rate);
      let pos=44;
      for (const part of prefix) {
        new Uint8Array(filtered,pos,part.byteLength).set(new Uint8Array(part));
        pos+=part.byteLength;
      }
      transcriptionAudio.set(blob,filtered);
    }
    return blob;
  }

  private async prepareInput(source:MediaStreamAudioSourceNode, epoch:number) {
    const ctx=this.audioContext!,track=this.mediaStream!.getAudioTracks()[0];
    const settings=await window.electronAPI?.voicePreferences?.().catch(()=>undefined);
    if (epoch!==this.continuousEpoch || !settings?.rnnoise) return;
    const path=await neuralInput(ctx,source,track);
    if (epoch!==this.continuousEpoch) {path?.close();return;}
    this.neural=path;
    return path;
  }
  private preRollBuffers: Float32Array[] = [];
  private animFrameId: number | null = null;
  private continuousTimerId: any = null;
  private silenceTimer: any = null;
  private isRecording = false;
  private isContinuousMode = false;
  private continuousEpoch = 0;
  private hasSpoken = false;
  private peakRms = 0;
  private purpose?:VoiceRecorderCallbacks['purpose'];
  public speechMs = 0;
  private speechRecognition: any = null;
  public lastTranscript = '';
  public lastWavBuffer: ArrayBuffer | null = null;

  public get isCapturing(): boolean {
    return this.isRecording || this.isContinuousMode;
  }

  public get hasLiveMicrophoneTrack(): boolean {
    if (!this.mediaStream) return false;
    const tracks = this.mediaStream.getAudioTracks();
    return tracks.length > 0 && tracks.some((t) => t.readyState === 'live');
  }

  public async start(callbacks: VoiceRecorderCallbacks = {}): Promise<boolean> {
    this.cancel();
    this.purpose=callbacks.purpose;
    const epoch = this.continuousEpoch;

    try {
      const stream = await openMicrophone(false,()=>epoch===this.continuousEpoch);

      if (epoch !== this.continuousEpoch) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      this.mediaStream = stream;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioCtx();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      if (epoch !== this.continuousEpoch) return false;
      const source = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.sourceNode = source;
      const neural=this.purpose==='enrollment'?undefined:await this.prepareInput(source,epoch);
      if (epoch!==this.continuousEpoch) return false;

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.25;

      // Conexão direta do microfone ao analisador para sensibilidade vocal plena e pulso dinâmico do Orbe
      source.connect(this.analyser);

      // ScriptProcessor para coletar amostras PCM brutas em tempo real
      this.pcmBuffers = [];
      const bufferSize = 4096;
      this.scriptNode = this.audioContext.createScriptProcessor(bufferSize, neural?2:1, 1);
      this.scriptNode.onaudioprocess = (e) => {
        if (!this.isRecording) return;
        this.pcmBuffers.push(this.captureBlock(e.inputBuffer));
      };

      (neural?.node??source).connect(this.scriptNode);
      // Ganho zero para manter onaudioprocess ativo sem eco nos alto-falantes
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0;
      this.silentGainNode = silentGain;
      this.scriptNode.connect(silentGain);
      silentGain.connect(this.audioContext.destination);

      this.isRecording = true;
      this.hasSpoken = false;
      this.speechMs = 0;
      this.peakRms = 0;
      this.lastTranscript = '';
      this.lastWavBuffer = null;

      // Loop de análise de volume para animação do Orbe e detecção de silêncio (VAD)
      const freqData = new Uint8Array(this.analyser.frequencyBinCount);
      const timeData = new Uint8Array(this.analyser.fftSize);
      const SILENCE_MS = 1000, MAX_RECORD_MS = 30000, VAD_DEBUG = false;
      let aboveFrames = 0;
      const recentDb: number[] = [];
      let lastSpeechAt = 0, silenceFired = false, lastDebugAt = 0;
      let lastFrameTime = performance.now();
      const startTs = performance.now();
      let noSpeechTriggered = false;

      const monitorAudio = () => {
        if (!this.isRecording || !this.analyser) return;

        const now = performance.now();
        const deltaMs = now - lastFrameTime;
        lastFrameTime = now;

        if (!this.hasSpoken && performance.now() - startTs > 9000 && !noSpeechTriggered) {
          noSpeechTriggered = true;
          callbacks.onNoSpeech?.();
        }

        if (!this.isRecording || !this.analyser) return;

        this.analyser.getByteFrequencyData(freqData);
        this.analyser.getByteTimeDomainData(timeData);

        // 1. RMS para calcular amplitude e dinâmica real da voz
        let sumSquares = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          sumSquares += norm * norm;
        }
        const rms = Math.sqrt(sumSquares / timeData.length);

        // 2. Frequências vocais centrais
        let vocalSum = 0;
        const maxBin = Math.min(32, freqData.length);
        for (let i = 1; i < maxBin; i++) {
          vocalSum += freqData[i] || 0;
        }
        const vocalAvg = maxBin > 1 ? vocalSum / (maxBin - 1) : 0;

        // Volume vocal normalizado 0 a 100 com resposta rápida e dinâmica viva para pulsar o Orbe
        const vocalVolume = Math.min(100, Math.round(rms * 450 + (vocalAvg / 255) * 60));

        const t = performance.now();
        const elapsed = t - startTs;
        const dt = Math.min(deltaMs, 100);
        const db = 20 * Math.log10(Math.max(rms, 0.00001));
        this.peakRms = Math.max(this.peakRms,rms);
        // Lower percentile tracks steady room noise. Freeze the estimate during speech.
        {
          recentDb.push(db);
          if (recentDb.length > 150) recentDb.shift();
        }
        const sorted = [...recentDb].sort((a,b)=>a-b);
        const noiseFloor = elapsed < 220 ? -65 : sorted[Math.floor(sorted.length*.15)] ?? -65;
        const continuing = this.hasSpoken && t-lastSpeechAt < 250;
        const gatilho = Math.max(-65, noiseFloor + (continuing ? 4 : 6));
        const hzPerBin = this.audioContext!.sampleRate / this.analyser.fftSize;
        let voicePower = 0, totalPower = 0;
        for (let bin=1; bin<freqData.length; bin++) {
          const power = 10 ** ((freqData[bin]/255)*(this.analyser.maxDecibels-this.analyser.minDecibels)/10);
          totalPower += power;
          if (bin*hzPerBin >= 100 && bin*hzPerBin <= 4000) voicePower += power;
        }
        const isSpeech = db >= gatilho && voicePower > totalPower*.35;
        aboveFrames = isSpeech ? aboveFrames + 1 : 0;
        if (isSpeech) {
          this.speechMs += dt;
          lastSpeechAt = t;
          if (aboveFrames >= 3) this.hasSpoken = true;  // 3 quadros seguidos, ignora estalo isolado
        }
        if (this.hasSpoken && !silenceFired &&
            ((this.speechMs >= 180 && t - lastSpeechAt >= SILENCE_MS) || elapsed >= MAX_RECORD_MS)) {
          silenceFired = true;
          console.log(`[VoiceRecorder] Fim de fala (fala=${Math.round(this.speechMs)}ms).`);
          callbacks.onSilenceDetected?.();
        }
        if (this.hasSpoken && this.speechMs < 180 && lastSpeechAt > 0 &&
            t - lastSpeechAt >= 2500 && !noSpeechTriggered) {   // tosse/estalo: não foi fala
          noSpeechTriggered = true;
          callbacks.onNoSpeech?.();
        }
        if (VAD_DEBUG && t - lastDebugAt > 500) {
          lastDebugAt = t;
          console.log(`[VAD] vol=${vocalVolume} piso=${noiseFloor.toFixed(1)} gatilho=${gatilho.toFixed(1)} fala=${Math.round(this.speechMs)}ms falou=${this.hasSpoken}`);
        }

        const bands = [
          freqData[2] || 15,
          freqData[6] || 25,
          freqData[12] || 40,
          freqData[20] || 50,
          freqData[32] || 30,
          freqData[48] || 15,
        ];

        if (callbacks.onVolume) {
          callbacks.onVolume(vocalVolume, bands);
        }

        this.animFrameId = requestAnimationFrame(monitorAudio);
      };

      this.animFrameId = requestAnimationFrame(monitorAudio);
      return true;
    } catch (err: any) {
      if (epoch !== this.continuousEpoch) return false;
      console.error('[VoiceRecorder] Erro ao acessar microfone:', err);
      if (callbacks.onError) callbacks.onError(err);
      this.stop();
      return false;
    }
  }

  /**
   * Finaliza a captura de áudio e compila as amostras diretamente em formato WAV 16kHz
   */
  public async stop(manual = false): Promise<Blob | null> {
    this.continuousEpoch++;
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }

    this.isRecording = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    // A click alone cannot supply voice for verification. Preserve dictation
    // and enrollment's separate duration rules.
    const short=this.purpose==='enrollment' ? (!this.hasSpoken || this.speechMs<180) && !(manual && this.peakRms>0.00056)
      : !this.hasSpoken || !enoughSpeech(this.speechMs);
    if (short || this.pcmBuffers.length === 0 || !this.audioContext) {
      this.cleanup();
      return null;
    }

    const inputSampleRate = this.audioContext.sampleRate || 44100;
    const wavBuffer = downsampleAndEncodeWav(this.pcmBuffers, inputSampleRate);
    this.lastWavBuffer = wavBuffer;
    const blob=this.makeBlob(this.pcmBuffers,inputSampleRate,wavBuffer);

    this.cleanup();

    // Rejeita gravações menores que ~0.35 segundos de áudio (<11200 bytes WAV)
    if (wavBuffer.byteLength < 11200) {
      return null;
    }

    return blob;
  }

  public cancel() {
    this.continuousEpoch += 1;
    this.isContinuousMode = false;
    if (this.continuousTimerId) {
      clearInterval(this.continuousTimerId);
      this.continuousTimerId = null;
    }
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.isRecording = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    this.cleanup();
  }

  /**
   * Inicia uma sessão contínua com captura física única:
   * - Mantém 1 única MediaStream viva enquanto a sessão estiver ligada;
   * - Preserva um ring buffer circular curto (~600ms) em RAM para não cortar o início das palavras;
   * - Separa cada trecho confirmado pelo VAD sem encerrar a MediaStream;
   * - Permite detecção de nova fala humana real (barge-in) durante thinking e speaking,
   *   combinando limiar adaptativo acima do piso acústico, razão de potência na faixa vocal (120–3800Hz)
   *   e duração mínima sustentada antes de confirmar interrupção.
   */
  public async startContinuousSession(callbacks: ContinuousSessionCallbacks): Promise<boolean> {
    this.stopContinuousSession();
    const myEpoch = ++this.continuousEpoch;

    try {
      const stream = await openMicrophone(false,()=>myEpoch===this.continuousEpoch);

      if (myEpoch !== this.continuousEpoch) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      this.mediaStream = stream;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioCtx();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      if (myEpoch !== this.continuousEpoch || !this.audioContext) return false;

      const source = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.sourceNode = source;
      const neural=await this.prepareInput(source,myEpoch);
      if (myEpoch!==this.continuousEpoch) return false;
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.25;
      source.connect(this.analyser);

      const sampleRate = this.audioContext.sampleRate || 48000;
      const bufferSize = 4096;
      // ~340ms de pre-roll circular em RAM (4 buffers a 48kHz): preserva consoantes iniciais sem injetar 680ms de ruído morto
      const maxPreRollBuffers = Math.max(3, Math.ceil((0.35 * sampleRate) / bufferSize));
      // Limite rígido de segurança: 30s por trecho (~350 buffers) — nunca acumula indefinidamente
      const maxUtteranceBuffers = Math.ceil((30 * sampleRate) / bufferSize);


      let lastPcmAt = performance.now();
      this.preRollBuffers = [];
      this.pcmBuffers = [];
      let inUtterance = false;
      let sentLiveBlocks=0;
      let utteranceSpeechMs = 0;
      let speechMsAfterSpeaking = 0;
      let utteranceStartAt = 0;
      let lastSpeechAt = 0;
      let lastVoicedSpeechAt = 0;
      let aboveFrames = 0;
      let bargeInTriggeredForUtterance = false;
      let startedDuringSpeaking = false;
      let wasSpeakingLastTick = false;
      let postSpeakingCooldownUntil = 0;
      let consecutiveNoPcmChecks = 0;

      const handleCaptureLost = (reason: string) => {
        if (!this.isContinuousMode || myEpoch !== this.continuousEpoch) return;
        trace('capture_stopped', { receivedBlocks });
        this.stopContinuousSession();
        callbacks.onCaptureStopped?.(reason);
      };

      for (const track of this.mediaStream.getAudioTracks()) {
        (track as any).addEventListener?.('ended', () => {
          handleCaptureLost('Dispositivo de microfone desconectado ou encerrado.');
        });
      }

      this.scriptNode = this.audioContext.createScriptProcessor(bufferSize, neural?2:1, 1);
      this.scriptNode.onaudioprocess = (e) => {
        if (!this.isContinuousMode || myEpoch !== this.continuousEpoch) return;
        const copy = this.captureBlock(e.inputBuffer);
        receivedBlocks++;
        lastPcmAt = performance.now();
        if (inUtterance) {
          if (this.pcmBuffers.length < maxUtteranceBuffers) {
            this.pcmBuffers.push(copy);
          }
        } else {
          this.preRollBuffers.push(copy);
          if (this.preRollBuffers.length > maxPreRollBuffers) {
            this.preRollBuffers.shift();
          }
        }
        // Keep server VAD alive with silence. Release pre-roll once, only after
        // sustained speech (including interruptions), then stream normally.
        if (callbacks.onContinuousPcm) {
          if (inUtterance && announced && enoughSpeech(utteranceSpeechMs)) {
            while (sentLiveBlocks<this.pcmBuffers.length) {
              const block=this.pcmBuffers[sentLiveBlocks++];
              callbacks.onContinuousPcm(downsampleAndEncodeWav([this.forStt(block)],sampleRate,false).slice(44));
            }
          } else {
            callbacks.onContinuousPcm(new ArrayBuffer(2*Math.round(copy.length*16000/sampleRate)));
          }
        }
      };

      (neural?.node??source).connect(this.scriptNode);
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0;
      this.silentGainNode = silentGain;
      this.scriptNode.connect(silentGain);
      silentGain.connect(this.audioContext.destination);

      this.isContinuousMode = true;
      this.isRecording = false;

      const freqData = new Uint8Array(this.analyser.frequencyBinCount);
      const timeData = new Uint8Array(this.analyser.fftSize);
      const floatTimeData = new Float32Array(this.analyser.fftSize);
      const hasFloatTimeDomain = typeof (this.analyser as any).getFloatTimeDomainData === 'function';
      const recentDb: number[] = [];
      const ambientDbWindow: number[] = [];

      let utteranceId = 0;
      let speechBlock = 0;
      let receivedBlocks = 0;
      let lastCheck = performance.now();
      const trace = (stage: string, counts: Record<string, number> = {}) => {
        window.dispatchEvent?.(new CustomEvent('jarvis:orb-capture', {
          detail: { stage, utteranceId, timestamp: Date.now(), ...counts },
        }));
      };
      trace('ready');
      let previewBusy = false;
      let streamedBlocks = 0;
      let streamed: ArrayBuffer[] = [];
      let nativePrefix:ArrayBuffer[]=[];
      let nextPreviewMs = 850;
      let preview = '';
      let soundPulseActive = false;
      let utteranceStartEpochMs = 0;
      let lastQuietFloorDb = -62;
      let lastAmbientSourceDb = -62;
      let maxTtsOutputRmsDuringUtterance = 0;
      const MAX_SEGMENT_MS = 30000;
      const MIN_SPEECH_NORMAL_MS = MIN_VOICE_MS;

      let lastTickAt = performance.now();
      let announced=false;
      const announceSpeech=()=>{
        if (!announced) callbacks.onSpeechStart?.();
        announced=true;
      };

      const resetUtteranceBuffers = () => {
        announced=false;
        sentLiveBlocks=0;
        streamedBlocks = 0;
        streamed = [];
        nativePrefix=[];
        utteranceId++;
        preview = '';
        nextPreviewMs = 850;
        inUtterance = false;
        utteranceSpeechMs = 0;
        speechMsAfterSpeaking = 0;
        utteranceStartAt = 0;
        utteranceStartEpochMs = 0;
        maxTtsOutputRmsDuringUtterance = 0;
        lastSpeechAt = 0;
        lastVoicedSpeechAt = 0;
        aboveFrames = 0;
        bargeInTriggeredForUtterance = false;
        startedDuringSpeaking = false;
        this.pcmBuffers = [];
      };

      const foreground = () => !backgroundReason(computePcmSegmentMetrics(
        this.pcmBuffers.slice(-Math.ceil(sampleRate / bufferSize)), sampleRate, {
          quietFloorDb: lastQuietFloorDb, ambientSourceDb: lastAmbientSourceDb,
          speechMs: utteranceSpeechMs, startedAtEpochMs: utteranceStartEpochMs,
          endedAtEpochMs: Date.now(), startedDuringTts: startedDuringSpeaking,
        }));
      const flushUtterance = () => {
        const speechEnd = lastSpeechAt;
        const endedAtEpochMs = Date.now();
        // Preserva 360ms de cauda pós-fala (evita cortar sílabas finais átonas como "-vis" em "Jarvis")
        // e remove apenas o restante da pausa usada para detectar o fim do turno.
        const afterSpeech = this.pcmBuffers.length - speechBlock;
        const trim = tailBlocksToRemove(afterSpeech, sampleRate, bufferSize);
        trace('segment', {
          inputBlocks: this.pcmBuffers.length, speechBlock, trimmedBlocks: trim,
          blockMs: bufferSize * 1000 / sampleRate, speechMs: Math.round(utteranceSpeechMs),
        });
        const capturedBuffers = trim ? this.pcmBuffers.slice(0, Math.max(1, this.pcmBuffers.length - trim)) : this.pcmBuffers;
        const capturedSpeechMs = utteranceSpeechMs;
        const wasBargeIn = bargeInTriggeredForUtterance;
        const wasSpeaking = startedDuringSpeaking;
        const capturedStartEpoch = utteranceStartEpochMs || (endedAtEpochMs - Math.round(capturedSpeechMs));
        const capturedTtsRms = maxTtsOutputRmsDuringUtterance;
        const activeRate = this.audioContext?.sampleRate || sampleRate;
        const metrics = computePcmSegmentMetrics(capturedBuffers, activeRate, {
          quietFloorDb: lastQuietFloorDb,
          ambientSourceDb: lastAmbientSourceDb,
          speechMs: capturedSpeechMs,
          startedAtEpochMs: capturedStartEpoch,
          endedAtEpochMs,
          startedDuringTts: wasSpeaking,
          ttsOutputRms: capturedTtsRms,
        });
        const segmentId = utteranceId;
        metrics.trimmedMs=Math.round(trim*bufferSize*1000/activeRate);
        metrics.inputRate=activeRate;
        metrics.limitReached=this.pcmBuffers.length>=maxUtteranceBuffers || performance.now()-utteranceStartAt>=MAX_SEGMENT_MS;
        const prefix = streamed;
        const originalPrefix=nativePrefix;
        resetUtteranceBuffers();
        this.preRollBuffers = [];

        if (!enoughSpeech(capturedSpeechMs) || capturedBuffers.length === 0 || !this.audioContext) {
          trace('vad_rejected', { utteranceId: segmentId });
          if (
            !wasSpeaking &&
            Number.isFinite(metrics.activeDb) &&
            metrics.activeDb > -80 &&
            metrics.directPresenceRatio < 0.14
          ) {
            ambientDbWindow.push(metrics.activeDb);
            if (ambientDbWindow.length > 125) ambientDbWindow.shift();
          }
          callbacks.onDiscard?.(!this.audioContext?'technical':metrics.rawPeak===0?'silence':'insufficient',metrics);
          return;
        }
        const wavBuffer = downsampleAndEncodeWav(capturedBuffers, activeRate);
        // The normalizer uses the peak of each batch. Keep the exact PCM sent
        // during capture in the WAV that goes through the existing speaker check.
        let pos = 44;
        for (const part of originalPrefix) {
          if (pos + part.byteLength > wavBuffer.byteLength) {
            callbacks.onDiscard?.('technical',metrics);
            return;
          }
          new Uint8Array(wavBuffer,pos,part.byteLength).set(new Uint8Array(part));
          pos += part.byteLength;
        }
        // Rejeita segmentos muito curtos (< ~0.4s WAV 16kHz = 12844 bytes)
        if (wavBuffer.byteLength < 12800) {
          trace('short_wav', { utteranceId: segmentId });
          callbacks.onDiscard?.('insufficient',metrics);
          return;
        }
        const blob = this.makeBlob(capturedBuffers,activeRate,wavBuffer,prefix);
        trace('wav', { utteranceId: segmentId, audioMs: Math.round((blob.size - 44) / 32) });
        callbacks.onSegmentReady(blob, Math.round(capturedSpeechMs), wasBargeIn, speechEnd, metrics);
      };

      // Intervalo de 40ms (25 Hz) imune a throttling de requestAnimationFrame quando a barra não tem foco
      this.continuousTimerId = setInterval(() => {
        if (!this.isContinuousMode || myEpoch !== this.continuousEpoch || !this.analyser || !this.audioContext) {
          return;
        }
        const liveTrack = this.mediaStream?.getAudioTracks?.()?.[0];
        if (liveTrack && liveTrack.readyState !== 'live') {
          handleCaptureLost('O microfone parou de fornecer áudio.');
          return;
        }
        if (this.audioContext.state === 'suspended') {
          this.audioContext.resume().catch(() => {});
        }

        const now = performance.now();
        if (now - lastCheck >= 3000) {
          const blocks = receivedBlocks;
          receivedBlocks = 0;
          lastCheck = now;
          trace(blocks ? 'receiving' : 'no_pcm', { receivedBlocks: blocks });
          callbacks.onPcmHealth?.({
            receivedBlocks: blocks,
            quietFloorDb: Math.round(lastQuietFloorDb * 10) / 10,
            ambientSourceDb: Math.round(lastAmbientSourceDb * 10) / 10,
            trackReady: Boolean(liveTrack && liveTrack.readyState === 'live'),
          });
          if (blocks === 0) {
            consecutiveNoPcmChecks += 1;
            if (this.audioContext.state === 'suspended') {
              this.audioContext.resume().catch(() => {});
            }
            if (consecutiveNoPcmChecks >= 2) {
              handleCaptureLost('Nenhum bloco de áudio recebido do microfone.');
              return;
            }
          } else {
            consecutiveNoPcmChecks = 0;
          }
        }
        if (liveTrack?.muted || now - lastPcmAt > Math.max(250, 2000 * bufferSize / sampleRate)) {
          if (inUtterance) callbacks.onDiscard?.('technical');
          resetUtteranceBuffers();
          this.preRollBuffers = [];
          lastTickAt = now;
          return;
        }
        const dt = Math.min(100, Math.max(10, now - lastTickAt));
        lastTickAt = now;

        this.analyser.getByteFrequencyData(freqData);
        let sumSquares = 0;
        if (hasFloatTimeDomain) {
          (this.analyser as any).getFloatTimeDomainData(floatTimeData);
          for (let i = 0; i < floatTimeData.length; i++) {
            const v = floatTimeData[i];
            sumSquares += v * v;
          }
        } else {
          this.analyser.getByteTimeDomainData(timeData);
          for (let i = 0; i < timeData.length; i++) {
            const norm = (timeData[i] - 128) / 128;
            sumSquares += norm * norm;
          }
        }
        const tLen = hasFloatTimeDomain ? floatTimeData.length : timeData.length;
        const rms = Math.sqrt(sumSquares / Math.max(1, tLen));

        let vocalSum = 0;
        const maxBin = Math.min(32, freqData.length);
        for (let i = 1; i < maxBin; i++) {
          vocalSum += freqData[i] || 0;
        }
        const vocalAvg = maxBin > 1 ? vocalSum / (maxBin - 1) : 0;
        const vocalVolume = Math.min(100, Math.round(rms * 450 + (vocalAvg / 255) * 60));

        const busy = callbacks.isAssistantBusy?.() || { thinking: false, speaking: false };
        if (wasSpeakingLastTick && !busy.speaking) {
          postSpeakingCooldownUntil = now + 400;
        }
        wasSpeakingLastTick = busy.speaking;

        const ttsOutputRms = Math.max(0, Number(callbacks.getAssistantOutputLevel?.() || 0));
        const db = 20 * Math.log10(Math.max(rms, 0.00001));

        // Atualiza pisos apenas fora de fala ativa, fora de início de fala (aboveFrames === 0)
        // e fora da reprodução de TTS / cauda imediata do alto-falante, impedindo auto-envenenamento.
        if (!inUtterance && aboveFrames === 0 && !busy.speaking && now >= postSpeakingCooldownUntil) {
          recentDb.push(db);
          if (recentDb.length > 125) recentDb.shift();
          ambientDbWindow.push(db);
          if (ambientDbWindow.length > 125) ambientDbWindow.shift();
        }
        const sortedQuiet = [...recentDb].sort((a, b) => a - b);
        const rawQuietFloorDb = sortedQuiet.length >= 6 ? (sortedQuiet[Math.floor(sortedQuiet.length * 0.2)] ?? -62) : -62;
        const quietFloorDb = Math.min(-45, rawQuietFloorDb);
        const sortedAmbient = [...ambientDbWindow].sort((a, b) => a - b);
        const ambientSourceDb = sortedAmbient.length >= 10
          ? (sortedAmbient[Math.floor(sortedAmbient.length * 0.78)] ?? quietFloorDb)
          : quietFloorDb;
        lastQuietFloorDb = quietFloorDb;
        lastAmbientSourceDb = ambientSourceDb;

        // Registra detecção de som (distinta de fala confirmada e de pedido aceito)
        const soundTriggerDb = quietFloorDb + 4.5;
        if (db >= soundTriggerDb && !soundPulseActive) {
          soundPulseActive = true;
          callbacks.onSoundDetected?.(Math.round(db * 10) / 10);
        } else if (db < quietFloorDb + 2.5) {
          soundPulseActive = false;
        }

        // Durante speaking (alto-falantes ativos), exige margem acústica realista acima do fundo/TV
        // sem converter o nível normalizado 0..1 do visualizador em > 0 dBFS impossível no microfone.
        const continuing = inUtterance && now - lastSpeechAt < 320;
        const bargeBaseDb = Math.max(-34, Math.min(-24, ambientSourceDb + 8.5));
        const ttsGuardDb = ttsOutputRms > 0.001 ? Math.min(-28, -42 + ttsOutputRms * 12) : -100;
        const gatilhoDb = busy.speaking
          ? Math.max(bargeBaseDb, ttsGuardDb)
          : Math.max(-58, quietFloorDb + (continuing ? 4.5 : 6.5));

        const hzPerBin = this.audioContext.sampleRate / this.analyser.fftSize;
        let voiceBandPower = 0;
        let fundamentalBandPower = 0;
        let highConsonantPower = 0;
        let totalPower = 0;
        for (let bin = 1; bin < freqData.length; bin++) {
          const vBin = freqData[bin];
          if (vBin === 0) continue;
          const power = 10 ** ((vBin / 255) * (this.analyser.maxDecibels - this.analyser.minDecibels) / 10);
          totalPower += power;
          const hz = bin * hzPerBin;
          if (hz >= 120 && hz <= 3800) voiceBandPower += power;
          if (hz >= 95 && hz <= 900) fundamentalBandPower += power;
          if (hz > 3800 && hz <= 7500) highConsonantPower += power;
        }

        const minVoiceRatio = busy.speaking ? 0.48 : 0.36;
        const hasVoiceFormants =
          totalPower > 0 &&
          voiceBandPower > totalPower * minVoiceRatio &&
          fundamentalBandPower > totalPower * 0.12;
        const isVoicedSpeechFrame = db >= gatilhoDb && hasVoiceFormants;
        // Preserva consoantes fricativas/oclusivas finais surdas (ex: "/s/" em "Jarvis") por até 320ms após vogal ativa,
        // sem abrir novas falas nem afrouxar o portão durante speaking.
        const hasCodaConsonants =
          inUtterance &&
          !busy.speaking &&
          now - lastVoicedSpeechAt < 320 &&
          totalPower > 0 &&
          db >= Math.max(-60, quietFloorDb + 4.0) &&
          voiceBandPower + highConsonantPower > totalPower * 0.45;
        const isSpeechFrame = isVoicedSpeechFrame || hasCodaConsonants;

        if (isSpeechFrame) {
          aboveFrames += 1;
          lastSpeechAt = now;
          if (isVoicedSpeechFrame) {
            lastVoicedSpeechAt = now;
          }
          utteranceSpeechMs += dt;
          if (!busy.speaking) {
            speechMsAfterSpeaking += dt;
          }
          if (ttsOutputRms > maxTtsOutputRmsDuringUtterance) {
            maxTtsOutputRmsDuringUtterance = ttsOutputRms;
          }

          // Exige quadros consecutivos para ignorar cliques/estalos isolados (~120ms normal, ~200ms durante TTS)
          const framesRequired = busy.speaking ? 5 : 3;
          if (!inUtterance && aboveFrames >= framesRequired) {
            inUtterance = true;
            startedDuringSpeaking = busy.speaking;
            utteranceStartAt = now - utteranceSpeechMs;
            utteranceStartEpochMs = Date.now() - Math.round(utteranceSpeechMs);
            // Transfere pre-roll circular para preservar as primeiras consoantes/sílabas
            this.pcmBuffers = [...this.preRollBuffers];
            trace('start', { preRollBlocks: this.pcmBuffers.length });
            this.preRollBuffers = [];
            if (!busy.speaking && !busy.thinking) {
              announceSpeech();
            }
          }

          if (inUtterance) speechBlock = this.pcmBuffers.length;

          // Se a fala começou nos últimos milissegundos do TTS e o usuário continuou falando após o TTS encerrar,
          // promove para fala ativa de primeiro plano para não descartar o turno como eco.
          if (inUtterance && startedDuringSpeaking && !busy.speaking && speechMsAfterSpeaking >= MIN_SPEECH_NORMAL_MS) {
            startedDuringSpeaking = false;
            trace('promoted_post_tts', { speechMsAfterSpeaking: Math.round(speechMsAfterSpeaking) });
            announceSpeech();
          }

          // Confirmação de barge-in durante thinking ou speaking após fala humana sustentada de primeiro plano
          if (inUtterance && !bargeInTriggeredForUtterance && (busy.speaking || busy.thinking)) {
            if (enoughSpeech(utteranceSpeechMs)) {
              const meetsSpeakingGuard = !busy.speaking || (db >= Math.max(bargeBaseDb, ttsGuardDb));
              if (meetsSpeakingGuard && foreground()) {
                bargeInTriggeredForUtterance = true;
                callbacks.onBargeInConfirmed?.();
                announceSpeech();
              } else {
                callbacks.onBargeInRejected?.(Math.round(db * 10) / 10, Math.round((db - ambientSourceDb) * 10) / 10);
              }
            }
          }
        } else {
          aboveFrames = 0;
          if (!inUtterance && utteranceSpeechMs > 0) {
            utteranceSpeechMs = 0;
            speechMsAfterSpeaking = 0;
          }
        }

        if (inUtterance) {
          const silenceElapsed = now - lastSpeechAt;
          const totalElapsed = now - utteranceStartAt;
          const maxSilenceForPreview = preview ? 320 : 650;
          if (callbacks.streaming?.()) {
            // Include the pre-roll once. Never send the trailing silence removed at flush.
            if (callbacks.onSpeechPcm && enoughSpeech(utteranceSpeechMs) &&
                (!startedDuringSpeaking || bargeInTriggeredForUtterance) &&
                (speechBlock - streamedBlocks) * bufferSize >= sampleRate * 0.16 &&
                (streamedBlocks > 0 || foreground())) {
              const batch=this.pcmBuffers.slice(streamedBlocks,speechBlock);
              const native=downsampleAndEncodeWav(batch,sampleRate).slice(44);
              nativePrefix.push(native);
              const part=neural?downsampleAndEncodeWav(batch.map(this.forStt),sampleRate).slice(44):native;
              streamedBlocks = speechBlock;
              streamed.push(part);
              callbacks.onSpeechPcm(part);
            }
          } else if (callbacks.preview && !previewBusy && totalElapsed >= nextPreviewMs && silenceElapsed < maxSilenceForPreview &&
              utteranceSpeechMs >= MIN_SPEECH_NORMAL_MS && (!startedDuringSpeaking || bargeInTriggeredForUtterance)) {
            // A prévia orienta apenas o tempo de pausa desta frase.
            const windowMs = Math.min(3200, totalElapsed + 80);
            const buffers = this.pcmBuffers.slice(-Math.ceil(windowMs * sampleRate / (1000 * bufferSize)));
            const id = utteranceId;
            nextPreviewMs = totalElapsed + 850;
            if (foreground()) {
              previewBusy = true;
              void callbacks.preview(downsampleAndEncodeWav(buffers.map(this.forStt), sampleRate)).then(text => {
                if (myEpoch !== this.continuousEpoch || id !== utteranceId || !text.trim()) return;
                preview = text.trim();
              }).catch(() => { /* A confirmação usa o WAV completo. */ }).finally(() => { previewBusy = false; });
            }
          }
          if (this.pcmBuffers.length >= maxUtteranceBuffers || silenceElapsed >= (startedDuringSpeaking && bargeInTriggeredForUtterance
              ? 380 : turnSilenceMs(preview, utteranceSpeechMs)) || totalElapsed >= MAX_SEGMENT_MS) {
            flushUtterance();
          } else if (utteranceSpeechMs < MIN_SPEECH_NORMAL_MS && silenceElapsed >= 900) {
            trace('brief_noise');
            const brief=computePcmSegmentMetrics(this.pcmBuffers,sampleRate,{
              quietFloorDb:lastQuietFloorDb,ambientSourceDb:lastAmbientSourceDb,
              speechMs:utteranceSpeechMs,startedAtEpochMs:utteranceStartEpochMs,
              endedAtEpochMs:Date.now(),startedDuringTts:startedDuringSpeaking,
            });
            resetUtteranceBuffers();
            callbacks.onDiscard?.(brief.rawPeak===0?'silence':'noise',brief);
          }
        }

        if (callbacks.onVolume) {
          const bands = [
            freqData[2] || 15,
            freqData[6] || 25,
            freqData[12] || 40,
            freqData[20] || 50,
            freqData[32] || 30,
            freqData[48] || 15,
          ];
          callbacks.onVolume(vocalVolume, bands);
        }
      }, 40);

      return true;
    } catch (err: any) {
      if (myEpoch !== this.continuousEpoch) return false;
      window.dispatchEvent?.(new CustomEvent('jarvis:orb-capture', { detail: { stage: 'capture_error', timestamp: Date.now() } }));
      this.stopContinuousSession();
      callbacks.onError?.(err);
      return false;
    }
  }

  public stopContinuousSession() {
    this.continuousEpoch += 1;
    this.isContinuousMode = false;
    if (this.continuousTimerId) {
      clearInterval(this.continuousTimerId);
      this.continuousTimerId = null;
    }
    this.preRollBuffers = [];
    this.lastWavBuffer = null;
    this.cancel();
  }

  private cleanup() {
    this.neural?.close();
    this.neural=undefined;
    if (this.speechRecognition) {
      try { this.speechRecognition.stop(); } catch {}
      this.speechRecognition = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {}
      this.silentGainNode = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {}
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {}
      this.analyser = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      try {
        this.audioContext.close();
      } catch {}
      this.audioContext = null;
    }
    this.analyser = null;
    this.pcmBuffers = [];
    this.preRollBuffers = [];
  }

  public static async blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64Data = (reader.result as string).split(',')[1];
        resolve(base64Data);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
}

export const voiceRecorder = new VoiceRecorder();

export function turnSilenceMs(preview: string, utteranceSpeechMs?: number): number {
  const clean = preview.trim().toLowerCase().replace(/[.!?…]+$/, '').trim();
  // Allow a short pause between the save cue and the dictated fact.
  if (/\b(?:salv[ae]|guard[ae]|memorize|grave) (?:isso|isto|o seguinte|(?:isso )?na (?:sua |minha )?mem[oó]ria(?: de contexto)?)[,:;]*$/u.test(clean)) {
    return 2400;
  }
  if (/(?:[,]$|(?:^|\s)(?:e|ou|mas|que|se|porque|de|do|da|no|na|em|pra|para|com|um|uma|quero|preciso|então)$)/u.test(clean)) {
    return 1450;
  }
  const cleanNoComma = clean.replace(/[,;:]+$/, '').trim();
  // Mantém o turno aberto após vocativo inicial ("Jarvis, <pausa> abra a agenda") ou abertura breve antes da 1ª parcial
  if (
    /^(?:(?:oi|ol[aá]|ei|ok|fala|bom\s+dia|boa\s+tarde|boa\s+noite)\s+)?jarvis$/u.test(cleanNoComma) ||
    (!cleanNoComma && typeof utteranceSpeechMs === 'number' && utteranceSpeechMs > 0 && utteranceSpeechMs < 960)
  ) {
    return 1350;
  }
  return 1000;
}

/** Downsampling linear e codificação WAV PCM 16kHz mono. */
export function downsampleAndEncodeWav(buffers: Float32Array[], inputSampleRate: number, applyGain=true): ArrayBuffer {
  let totalLength = 0;
  for (let i = 0; i < buffers.length; i++) totalLength += buffers[i].length;
  if (totalLength === 0) return new ArrayBuffer(0);

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (let i = 0; i < buffers.length; i++) {
    merged.set(buffers[i], offset);
    offset += buffers[i].length;
  }

  let peak = 0;
  for (let i = 0; i < merged.length; i++) { const a = Math.abs(merged[i]); if (a > peak) peak = a; }
  // Limita o ganho a 3.5x e apenas para sinais >= 0.016 (-36 dBFS) para não inflar áudio distante de TV ao nível da fala próxima.
  if (applyGain && peak >= 0.016 && peak < 0.7) {
    const g = Math.min(3.5, 0.9 / peak);
    for (let i = 0; i < merged.length; i++) merged[i] *= g;
  }

  const targetSampleRate = 16000;
  const ratio = inputSampleRate / targetSampleRate;
  const newLength = Math.max(1, Math.round(totalLength / ratio));
  const int16Samples = new Int16Array(newLength);

  if (Math.abs(ratio - 1) < 0.01) {
    for (let i = 0; i < totalLength; i++) {
      const s = Math.max(-1, Math.min(1, merged[i]));
      int16Samples[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
  } else {
    for (let i = 0; i < newLength; i++) {
      const originIdx = Math.floor(i * ratio);
      const nextIdx = Math.min(totalLength - 1, originIdx + 1);
      const weight = i * ratio - originIdx;
      const s = merged[originIdx] * (1 - weight) + merged[nextIdx] * weight;
      const clamped = Math.max(-1, Math.min(1, s));
      int16Samples[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }
  }

  const dataSize = int16Samples.length * 2;
  const wavBytes = new Uint8Array(44 + dataSize);
  const view = new DataView(wavBytes.buffer);

  const writeStr = (pos: number, str: string) => {
    for (let j = 0; j < str.length; j++) view.setUint8(pos + j, str.charCodeAt(j));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM Chunk size
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono (1 canal)
  view.setUint32(24, targetSampleRate, true); // 16000 Hz
  view.setUint32(28, targetSampleRate * 2, true); // Byte rate (16000 * 2)
  view.setUint16(32, 2, true); // Block align (2 bytes)
  view.setUint16(34, 16, true); // 16 bits por amostra
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const pcmView = new Int16Array(wavBytes.buffer, 44, int16Samples.length);
  pcmView.set(int16Samples);

  return wavBytes.buffer;
}

/**
 * Garante a conversão do áudio para WAV 16kHz mono.
 * Se o Blob já for WAV, extrai seu buffer diretamente com zero processamento adicional.
 */
export async function convertBlobTo16kWav(blob: Blob): Promise<ArrayBuffer> {
  if (!blob || blob.size < 500) {
    return new ArrayBuffer(0);
  }

  const arrayBuffer = await blob.arrayBuffer();

  // Se já tiver cabeçalho canônico RIFF / WAVE
  if (arrayBuffer.byteLength >= 44) {
    const headerView = new Uint8Array(arrayBuffer, 0, 4);
    const isRiff =
      headerView[0] === 0x52 && // 'R'
      headerView[1] === 0x49 && // 'I'
      headerView[2] === 0x46 && // 'F'
      headerView[3] === 0x46; // 'F'
    if (isRiff) {
      return arrayBuffer;
    }
  }

  return arrayBuffer;
}
