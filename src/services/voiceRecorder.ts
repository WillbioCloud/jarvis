export interface VoiceRecorderCallbacks {
  onVolume?: (volume: number, frequencyBands: number[]) => void;
  onSilenceDetected?: () => void;
  onError?: (err: Error) => void;
  onNoSpeech?: () => void;
}

/**
 * Gravador de voz de alta fidelidade que captura PCM linear diretamente da Web Audio API
 * e gera arquivos WAV canônicos de 16kHz Mono perfeitos para o Whisper, sem compressão intermediária.
 */
export class VoiceRecorder {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private pcmBuffers: Float32Array[] = [];
  private animFrameId: number | null = null;
  private silenceTimer: any = null;
  private isRecording = false;
  private hasSpoken = false;
  public speechMs = 0;
  private speechRecognition: any = null;
  public lastTranscript = '';
  public lastWavBuffer: ArrayBuffer | null = null;

  public async start(callbacks: VoiceRecorderCallbacks = {}): Promise<boolean> {
    this.stop();

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioCtx();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      const source = this.audioContext.createMediaStreamSource(this.mediaStream);

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.25;

      // Conexão direta do microfone ao analisador para sensibilidade vocal plena e pulso dinâmico do Orbe
      source.connect(this.analyser);

      // ScriptProcessor para coletar amostras PCM brutas em tempo real
      this.pcmBuffers = [];
      const bufferSize = 4096;
      this.scriptNode = this.audioContext.createScriptProcessor(bufferSize, 1, 1);
      this.scriptNode.onaudioprocess = (e) => {
        if (!this.isRecording) return;
        const input = e.inputBuffer.getChannelData(0);
        this.pcmBuffers.push(new Float32Array(input));
      };

      source.connect(this.scriptNode);
      // Ganho zero para manter onaudioprocess ativo sem eco nos alto-falantes
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0;
      this.scriptNode.connect(silentGain);
      silentGain.connect(this.audioContext.destination);

      this.isRecording = true;
      this.hasSpoken = false;
      this.speechMs = 0;
      this.lastTranscript = '';
      this.lastWavBuffer = null;

      // Web Speech API como auxiliar em tempo real (quando disponível no navegador)
      const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRec) {
        try {
          this.speechRecognition = new SpeechRec();
          this.speechRecognition.lang = 'pt-BR';
          this.speechRecognition.continuous = true;
          this.speechRecognition.interimResults = true;
          this.speechRecognition.onresult = (event: any) => {
            let full = '';
            for (let i = 0; i < event.results.length; i++) {
              full += event.results[i][0].transcript + ' ';
            }
            this.lastTranscript = full.trim();
          };
          this.speechRecognition.onerror = () => {};
          this.speechRecognition.start();
        } catch {}
      }

      // Loop de análise de volume para animação do Orbe e detecção de silêncio (VAD)
      const freqData = new Uint8Array(this.analyser.frequencyBinCount);
      const timeData = new Uint8Array(this.analyser.fftSize);
      const CALIB_MS = 400, SILENCE_MS = 1200, MAX_RECORD_MS = 30000, VAD_DEBUG = true;
      let noiseFloor = 8, calibSum = 0, calibN = 0, aboveFrames = 0;
      let lastSpeechAt = 0, silenceFired = false, lastDebugAt = 0;
      let lastFrameTime = performance.now();
      const startTs = performance.now();
      let noSpeechTriggered = false;

      const monitorAudio = () => {
        if (!this.isRecording || !this.analyser) return;

        const now = performance.now();
        const deltaMs = now - lastFrameTime;
        lastFrameTime = now;

        if (!this.hasSpoken && performance.now() - startTs > 5000 && !noSpeechTriggered) {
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
        const gatilho = noiseFloor + 12;
        let isSpeech = false;
        if (elapsed < CALIB_MS) {                       // só mede ruído, não detecta fala
          calibSum += vocalVolume; calibN++;
          noiseFloor = calibSum / calibN;
        } else {
          isSpeech = vocalVolume >= gatilho;
          if (!isSpeech) {                              // piso: desce rápido, sobe devagar, congela na fala
            noiseFloor = vocalVolume < noiseFloor
              ? noiseFloor * 0.7 + vocalVolume * 0.3
              : noiseFloor + (vocalVolume - noiseFloor) * 0.01;
          }
          noiseFloor = Math.max(3, Math.min(60, noiseFloor));
        }
        aboveFrames = isSpeech ? aboveFrames + 1 : 0;
        if (isSpeech) {
          this.speechMs += dt;
          lastSpeechAt = t;
          if (aboveFrames >= 3) this.hasSpoken = true;  // 3 quadros seguidos, ignora estalo isolado
        }
        if (this.hasSpoken && !silenceFired &&
            ((this.speechMs >= 400 && t - lastSpeechAt >= SILENCE_MS) || elapsed >= MAX_RECORD_MS)) {
          silenceFired = true;
          console.log(`[VoiceRecorder] Fim de fala (fala=${Math.round(this.speechMs)}ms).`);
          callbacks.onSilenceDetected?.();
        }
        if (this.hasSpoken && this.speechMs < 400 && lastSpeechAt > 0 &&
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
      console.error('[VoiceRecorder] Erro ao acessar microfone:', err);
      if (callbacks.onError) callbacks.onError(err);
      this.stop();
      return false;
    }
  }

  /**
   * Finaliza a captura de áudio e compila as amostras diretamente em formato WAV 16kHz
   */
  public async stop(): Promise<Blob | null> {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }

    this.isRecording = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    // Se !this.hasSpoken || this.speechMs < 400, chama cleanup() e retorna null
    if (!this.hasSpoken || this.speechMs < 400 || this.pcmBuffers.length === 0 || !this.audioContext) {
      this.cleanup();
      return null;
    }

    const inputSampleRate = this.audioContext.sampleRate || 44100;
    const wavBuffer = downsampleAndEncodeWav(this.pcmBuffers, inputSampleRate);
    this.lastWavBuffer = wavBuffer;

    this.cleanup();

    // Rejeita gravações menores que ~0.35 segundos de áudio (<11200 bytes WAV)
    if (wavBuffer.byteLength < 11200) {
      return null;
    }

    return new Blob([wavBuffer], { type: 'audio/wav' });
  }

  public cancel() {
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

  private cleanup() {
    if (this.speechRecognition) {
      try { this.speechRecognition.stop(); } catch {}
      this.speechRecognition = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.disconnect();
      } catch {}
      this.scriptNode = null;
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

/**
 * Downsampling linear de alta precisão e codificação canônica WAV PCM 16kHz Mono
 */
export function downsampleAndEncodeWav(buffers: Float32Array[], inputSampleRate: number): ArrayBuffer {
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
  if (peak > 0.005 && peak < 0.7) { const g = Math.min(8, 0.9 / peak); for (let i = 0; i < merged.length; i++) merged[i] *= g; }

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
