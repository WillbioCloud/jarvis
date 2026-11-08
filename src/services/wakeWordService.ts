/**
 * Serviço de detecção de palavra de ativação contínua em segundo plano ('Jarvis')
 * Suporta Web Speech API com fallback resiliente para Sentinela de Áudio Nativo (Web Audio + Whisper)
 * quando executado dentro do Electron nativo.
 */
import { downsampleAndEncodeWav } from './voiceRecorder';
import { memoryCompressor } from './memoryCompressor';
import { systemOneClient } from './systemOneClient';

export interface WakeWordCallbacks {
  onWakeDetected: (commandRemainder?: string) => void;
  onError?: (err: any) => void;
  onAmbientDoubtDetected?: (doubtTranscript: string) => void;   // ETAPA 5
}

export interface VADEventHandlers {
  onSpeechValid: (durationMs: number) => void;
  onDiscard: (durationMs: number, reason: 'curto' | 'longo') => void;
}

export class SentinelVADStateMachine {
  private hasSpoken = false;
  private speechStartTimestamp = 0;
  private lastAboveThresholdTime = 0;
  private silenceTimer: any = null;
  public isAssistantSpeaking = false;

  constructor(
    private handlers: VADEventHandlers,
    private options: {
      threshold?: number;
      assistantThreshold?: number;
      hysteresisMs?: number;
      minSpeechMs?: number;
      maxSpeechMs?: number;
      debounceMs?: number;
    } = {}
  ) {}

  public processFrame(volume: number, now: number = Date.now()) {
    const threshold = this.isAssistantSpeaking
      ? (this.options.assistantThreshold ?? 38)
      : (this.options.threshold ?? 18);
    const hysteresisMs = this.options.hysteresisMs ?? 300;
    const minSpeechMs = this.options.minSpeechMs ?? 250;
    const maxSpeechMs = this.options.maxSpeechMs ?? 5500;
    const debounceMs = this.options.debounceMs ?? 150;

    if (volume >= threshold) {
      this.lastAboveThresholdTime = now;
      if (!this.hasSpoken) {
        this.hasSpoken = true;
        this.speechStartTimestamp = now;
      }
      if (this.silenceTimer) {
        clearTimeout(this.silenceTimer);
        this.silenceTimer = null;
      }
    } else if (this.hasSpoken) {
      // Histerese de queda: só desce após ~300ms continuamente abaixo do limiar
      // NUNCA zera hasSpoken no primeiro tick baixo!
      if (now - this.lastAboveThresholdTime >= hysteresisMs) {
        const speechDuration = Math.max(0, this.lastAboveThresholdTime - this.speechStartTimestamp);
        if (speechDuration < minSpeechMs) {
          this.handlers.onDiscard(speechDuration, 'curto');
          this.hasSpoken = false;
        } else if (speechDuration > maxSpeechMs) {
          this.handlers.onDiscard(speechDuration, 'longo');
          this.hasSpoken = false;
        } else {
          if (!this.silenceTimer) {
            this.silenceTimer = setTimeout(() => {
              this.handlers.onSpeechValid(speechDuration);
              this.hasSpoken = false;
              this.silenceTimer = null;
            }, debounceMs);
          }
        }
      }
    }
  }

  public get hasSpokenInSentinel(): boolean {
    return this.hasSpoken;
  }

  public reset() {
    this.hasSpoken = false;
    this.speechStartTimestamp = 0;
    this.lastAboveThresholdTime = 0;
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }
}

/**
 * Avalia uma transcrição contra o gatilho "Jarvis" e suas variações fonéticas válidas.
 * Aceita o nome só no início do enunciado (até 2 palavras antes), remove "jarbas" e "o"/"ou",
 * e exige comando/resto curto (<= 12 palavras, <= 100 caracteres).
 */
export function evaluateWakeWordMatch(transcript: string): { match: boolean; remainder: string } {
  const punctuationStripped = (transcript || '')
    .replace(/[.,!?;:¿¡"'`´~^()\[\]{}<>—–\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!punctuationStripped) return { match: false, remainder: '' };

  const normalized = punctuationStripped
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0) return { match: false, remainder: '' };

  // Palavras-chave aceitas (sem "jarbas")
  const wakeNames = new Set(['jarvis', 'jarves', 'jarve', 'jarviz', 'jervis', 'iarvis', 'yarvis']);
  const wakeIdx = words.findIndex((w) => wakeNames.has(w));

  // 1. O nome deve estar no início (no máximo 2 palavras antes)
  if (wakeIdx === -1 || wakeIdx > 2) {
    return { match: false, remainder: '' };
  }

  // 2. Se houver palavras antes do nome, devem ser saudações válidas (sem "o" nem "ou")
  if (wakeIdx > 0) {
    const prefix = words.slice(0, wakeIdx).join(' ');
    const allowedPrefixes = ['e ai', 'ei', 'ok', 'ola', 'fala', 'opa', 'bom dia', 'boa tarde', 'boa noite'];
    if (!allowedPrefixes.includes(prefix)) {
      return { match: false, remainder: '' };
    }
  }

  // 3. Resto da ordem deve ser curto (<= 12 palavras e <= 100 caracteres)
  const remainderWords = words.slice(wakeIdx + 1);
  if (remainderWords.length > 12) {
    return { match: false, remainder: '' };
  }

  const origTokens = punctuationStripped.split(/\s+/).filter(Boolean);
  const remainder = origTokens.slice(wakeIdx + 1).join(' ').trim();
  if (remainder.length > 100) {
    return { match: false, remainder: '' };
  }

  return { match: true, remainder };
}

export class WakeWordService {
  public isAssistantSpeaking = false;
  private recognition: any = null;
  private isRunning = false;
  private isPaused = false;
  private restartTimeout: any = null;
  private callbacks: WakeWordCallbacks | null = null;
  private lastProactiveOfferAt = 0;

  // Sentinela de Áudio Nativo para Electron
  private useNativeSentinel = false;
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private pcmRingBuffers: Float32Array[] = [];
  private sentinelAnimId: number | null = null;
  private _sentinelTick = 0;
  private _silentFrames = 0;
  private _lastVolume = 0;
  private isCheckingWakeWord = false;
  private lastVerifyTimestamp = 0;
  private vad: SentinelVADStateMachine | null = null;

  public init(callbacks: WakeWordCallbacks) {
    this.callbacks = callbacks;
    this.isPaused = false;
    this.startListening();
  }

  private cleanupRecognition() {
    if (this.recognition) {
      try {
        this.recognition.onstart = null;
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.abort();
      } catch {}
      this.recognition = null;
    }
    this.isRunning = false;
  }

  public startListening() {
    if (this.isPaused) return;

    // Se já estiver usando o Sentinela Nativo de áudio (Electron)
    if (this.useNativeSentinel) {
      this.startNativeSentinel();
      return;
    }

    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      console.log('[WakeWord] Web Speech API indisponível, ativando Sentinela Nativo de microfone.');
      this.useNativeSentinel = true;
      this.startNativeSentinel();
      return;
    }

    this.cleanupRecognition();

    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'pt-BR';
      rec.maxAlternatives = 2;

      rec.onstart = () => {
        this.isRunning = true;
        console.log('[WakeWord] Sentinela ativa em 2º plano aguardando: "Jarvis"...');
      };

      rec.onresult = (event: any) => {
        if (this.isPaused) return;

        let fullTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i] && event.results[i][0]) {
            fullTranscript += event.results[i][0].transcript + ' ';
          }
        }
        fullTranscript = fullTranscript.trim();
        if (!fullTranscript) return;

        this.evaluateWakeWord(fullTranscript);
      };

      rec.onerror = (event: any) => {
        // No Electron sem chaves Google Speech, o Chromium retorna erro de rede imediato
        if (event.error === 'network' || event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          console.log('[WakeWord] Web Speech API indisponível no Electron nativo (network). Ativando Sentinela Nativo de Áudio.');
          this.useNativeSentinel = true;
          this.cleanupRecognition();
          this.startNativeSentinel();
          return;
        }

        if (event.error !== 'no-speech' && event.error !== 'aborted') {
          console.warn('[WakeWord] Status do reconhecimento:', event.error);
        }
      };

      rec.onend = () => {
        this.isRunning = false;
        this.recognition = null;

        if (!this.isPaused && !this.useNativeSentinel) {
          if (this.restartTimeout) clearTimeout(this.restartTimeout);
          this.restartTimeout = setTimeout(() => {
            if (!this.isRunning && !this.isPaused && !this.useNativeSentinel) {
              this.startListening();
            }
          }, 500);
        }
      };

      this.recognition = rec;
      rec.start();
    } catch {
      this.useNativeSentinel = true;
      this.cleanupRecognition();
      this.startNativeSentinel();
    }
  }

  /**
   * Avalia uma transcrição contra o gatilho "Jarvis" e suas variações fonéticas
   */
  public evaluateWakeWord(transcript: string): boolean {
    const { match, remainder } = evaluateWakeWordMatch(transcript);
    if (match) {
      console.log(`[WakeWord] Palavra-chave detectada (${transcript.length} chars)`);
      this.playWakeChime();

      if (this.callbacks?.onWakeDetected) {
        this.callbacks.onWakeDetected(remainder);
      }
      return true;
    }
    return false;
  }

  private evaluateAmbientDoubt(transcript: string): boolean {
    const text = (transcript || '').trim();
    if (text.length < 12) return false;
    if (this.isAssistantSpeaking) return false;
    // Cooldown reduzido de 90s para 35s (Etapa 5.6 - Sub-tarefa 5.6.5)
    if (Date.now() - this.lastProactiveOfferAt < 35000) return false;

    const doubtPattern = /(?:como\s+ser[aá]\s+que|por\s+que\s+ser[aá]\s+que|qual\s+ser[aá]|ser[aá]\s+que\s+d[aá]\s+para|como\s+funciona\s+o|como\s+faz\s+para|quanto\s+custa\s+ser[aá]|n[aã]o\s+sei\s+como\s+fazer\s+para|queria\s+saber\s+como|me\s+pergunto\s+se|fico\s+pensando\s+como|n[aã]o\s+sei\s+se|ser[aá]\s+que|como\s+[eé]\s+que|d[uú]vida\s+se|tenho\s+que\s+ver\s+se|onde\s+foi\s+que|preciso\s+decidir\s+se|qual\s+[eé]\s+melhor|ser[aá]\s+que\s+vale\s+a\s+pena)/i;
    if (!doubtPattern.test(text)) return false;

    this.lastProactiveOfferAt = Date.now();
    console.log(`[WakeWord] Dúvida ou dilema ambiente detectado (${text.length} chars)`);
    this.callbacks?.onAmbientDoubtDetected?.(text);
    return true;
  }

  /**
   * Sentinela de Áudio Nativo via microfone e Web Audio API.
   * Funciona 100% offline/local sem dependência dos servidores de reconhecimento do Google.
   */
  private async startNativeSentinel() {
    if (this.isPaused || this.isRunning) return;

    try {
      if (!this.mediaStream) {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new AudioCtx();
      }
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      // Verifica se o stream do microfone continua vivo após suspensão do sistema
      if (this.mediaStream) {
        const tracks = this.mediaStream.getTracks();
        const allLive = tracks.length > 0 && tracks.every(t => t.readyState === 'live');
        if (!allLive) {
          tracks.forEach(t => t.stop());
          this.mediaStream = null;
        }
      }

      if (!this.mediaStream) {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      }

      // Desconecta nós de áudio anteriores para prevenir vazamento de memória Web Audio (D8)
      if (this.sourceNode) {
        try { this.sourceNode.disconnect(); } catch {}
        this.sourceNode = null;
      }
      if (this.analyser) {
        try { this.analyser.disconnect(); } catch {}
        this.analyser = null;
      }

      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.2;
      this.sourceNode.connect(this.analyser);

      this.vad = new SentinelVADStateMachine({
        onSpeechValid: async (speechDurationMs) => {
          if (this.isRunning && !this.isPaused && !this.isCheckingWakeWord) {
            await this.verifySentinelWakeWord(speechDurationMs);
          }
        },
        onDiscard: (durMs, motivo) => {
          console.log(`[WakeWord] descartado: dur=${durMs}ms motivo=${motivo}`);
        },
      });

      this.pcmRingBuffers = [];
      const bufferSize = 4096;
      this.scriptNode = this.audioContext.createScriptProcessor(bufferSize, 1, 1);
      this.scriptNode.onaudioprocess = (e) => {
        if (this.isPaused) return;
        const input = e.inputBuffer.getChannelData(0);
        this.pcmRingBuffers.push(new Float32Array(input));
        // Mantém os últimos ~4.5 segundos de áudio na memória rotativa (continua gravando durante verificação)
        const maxBuffers = Math.ceil((4.5 * (this.audioContext?.sampleRate || 44100)) / bufferSize);
        if (this.pcmRingBuffers.length > maxBuffers) {
          this.pcmRingBuffers.shift();
        }

        // Cálculo de RMS no buffer de 4096 amostras
        let sumSquares = 0;
        for (let i = 0; i < input.length; i++) {
          sumSquares += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSquares / input.length);
        const volume = Math.min(100, Math.round(rms * 450));
        this._lastVolume = volume;

        if (this.vad) {
          this.vad.isAssistantSpeaking = this.isAssistantSpeaking;
          this.vad.processFrame(volume, Date.now());
        }
      };

      this.sourceNode.connect(this.scriptNode);
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0;
      this.scriptNode.connect(silentGain);
      silentGain.connect(this.audioContext.destination);

      console.log('[WakeWord] Microfone reconectado, iniciando loop de análise...');
      this.isRunning = true;
      console.log('[WakeWord] Sentinela ativo (tick loop iniciado).');

      const monitorSentinel = () => {
        if (!this.isRunning || this.isPaused) return;

        const volume = this._lastVolume;

        // A cada ~5s, tenta retomar o AudioContext (resistente ao throttling do Chromium)
        if (++this._sentinelTick % 50 === 0) {
          if (this.audioContext?.state === 'suspended') {
            this.audioContext.resume().catch(() => {});
          }
        }

        // Log de vida a cada ~30s (300 ticks × 100ms)
        if (this._sentinelTick % 300 === 0) {
          console.log(`[WakeWord Alive] tick=${this._sentinelTick} state=${this.audioContext?.state} vol=${volume} spoken=${this.vad?.hasSpokenInSentinel ?? false} checking=${this.isCheckingWakeWord} buffers=${this.pcmRingBuffers.length}`);
        }

        // Watchdog de silêncio: 25s sem nível > 3 → recriar do zero
        if (volume > 3) this._silentFrames = 0;
        else this._silentFrames++;
        if (this._silentFrames > 250) {
          console.warn('[WakeWord] 25s sem áudio captado — recriando stream/AudioContext.');
          this._silentFrames = 0;
          try {
            this.mediaStream?.getTracks().forEach(t => t.stop());
          } catch {}
          this.mediaStream = null;
          if (this.scriptNode) { try { this.scriptNode.disconnect(); } catch {}; this.scriptNode = null; }
          if (this.audioContext && this.audioContext.state !== 'closed') {
            try { this.audioContext.close(); } catch {}
          }
          this.audioContext = null;
          this.isRunning = false;
          this.startNativeSentinel();
          return;
        }

        this.sentinelAnimId = window.setTimeout(monitorSentinel, 100) as any;
      };

      this.sentinelAnimId = window.setTimeout(monitorSentinel, 100) as any;
    } catch (err) {
      console.warn('[WakeWord] Falha ao iniciar Sentinela Nativo de microfone:', err);
    }
  }

  /**
   * Fatie apenas o trecho falado (+600ms de margem) e verifica via Cloudflare ('ambient') -> Groq fallback
   */
  private async verifySentinelWakeWord(speechDurationMs = 1500) {
    if (this.pcmRingBuffers.length === 0 || !this.audioContext || this.isCheckingWakeWord) return;
    if (Date.now() - this.lastVerifyTimestamp < 800) return; // Intervalo mínimo reduzido para ~800ms

    this.isCheckingWakeWord = true;
    this.lastVerifyTimestamp = Date.now();

    const safety = setTimeout(() => {
      if (this.isCheckingWakeWord) {
        console.warn('[WakeWord] Verificação travada >8s, liberando flag.');
        this.isCheckingWakeWord = false;
      }
    }, 8000);

    try {
      const inputRate = this.audioContext.sampleRate || 44100;
      const neededWindowSec = Math.min(4.5, Math.max(1.2, (speechDurationMs + 600) / 1000));
      const neededBuffers = Math.min(
        this.pcmRingBuffers.length,
        Math.ceil((neededWindowSec * inputRate) / 4096)
      );
      const sliceToTranscribe = this.pcmRingBuffers.slice(-neededBuffers);

      const wavBuffer = downsampleAndEncodeWav(sliceToTranscribe, inputRate);
      if (wavBuffer && wavBuffer.byteLength > 10000) {
        if (window.electronAPI?.transcribeAudio) {
          const tStart = performance.now();
          const res = await window.electronAPI.transcribeAudio(wavBuffer, 'ambient');
          const elapsedMs = Math.round(performance.now() - tStart);
          const chars = res?.text ? res.text.length : 0;
          console.log(`[WakeWord] verificação ambient: success=${res?.success ?? false} chars=${chars} ms=${elapsedMs}`);
          if (!res?.success) {
            console.warn(`[WakeWord] Falha na verificação ambient: ${res?.error || 'Erro desconhecido'}`);
          }
          if (res?.success && res.text) {
            const isWake = this.evaluateWakeWord(res.text);
            if (isWake) {
              this.pcmRingBuffers = [];
            } else {
              // Modo Silencioso (Aprendizado Passivo no Grafo Cognitivo sem interromper o usuário)
              try {
                memoryCompressor.ingestInteraction(res.text, '');
              } catch {}

              const isDoubt = this.evaluateAmbientDoubt(res.text);
              if (isDoubt) this.pcmRingBuffers = [];
            }
          }
        }
      }
    } catch (e) {
      console.warn('[WakeWord] Erro na verificação do Sentinela:', e);
    } finally {
      clearTimeout(safety);
      this.isCheckingWakeWord = false;
    }
  }

  private stopNativeSentinel() {
    if (this.sentinelAnimId) {
      clearTimeout(this.sentinelAnimId);
      this.sentinelAnimId = null;
    }
    this.vad?.reset();
    if (this.scriptNode) {
      try { this.scriptNode.disconnect(); } catch {}
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      try { this.sourceNode.disconnect(); } catch {}
      this.sourceNode = null;
    }
    if (this.analyser) {
      try { this.analyser.disconnect(); } catch {}
      this.analyser = null;
    }
    this.pcmRingBuffers = [];
    this.isRunning = false;
  }

  public pause() {
    this.isPaused = true;
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.cleanupRecognition();
    this.stopNativeSentinel();
  }

  public resume() {
    this.isPaused = false;
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    if (this.audioContext?.state === 'suspended') {
      this.audioContext.resume().catch(() => {});
    }
    if (!this.isRunning) {
      this.startListening();
    } else if (this.useNativeSentinel && !this.sentinelAnimId) {
      // Loop morreu mas isRunning ficou true → forçar restart
      console.log('[WakeWord] resume(): loop morreu, forçando restart.');
      this.isRunning = false;
      this.startNativeSentinel();
    }
  }

  public stop() {
    this.isPaused = true;
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.cleanupRecognition();
    this.stopNativeSentinel();
    if (this.mediaStream) {
      try {
        this.mediaStream.getTracks().forEach((t) => t.stop());
      } catch {}
      this.mediaStream = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      try { this.audioContext.close(); } catch {}
      this.audioContext = null;
    }
  }

  public healthCheck(): boolean {
    const trackLive = this.mediaStream?.getTracks().some(t => t.readyState === 'live') ?? false;
    const ctxState = this.audioContext?.state ?? 'closed';
    const ok =
      this.useNativeSentinel &&
      this.isRunning &&
      !this.isPaused &&
      this.sentinelAnimId !== null &&
      !!this.audioContext &&
      ctxState !== 'closed' &&
      trackLive;

    if (!ok) {
      console.warn('[WakeWord Health] Sentinela morto → reiniciando.', {
        useNativeSentinel: this.useNativeSentinel,
        isRunning: this.isRunning,
        isPaused: this.isPaused,
        hasAnimId: !!this.sentinelAnimId,
        ctxState,
        trackLive,
      });
      // Fecha tudo e recria
      try { this.mediaStream?.getTracks().forEach(t => t.stop()); } catch {}
      this.mediaStream = null;
      if (this.scriptNode) { try { this.scriptNode.disconnect(); } catch {}; this.scriptNode = null; }
      if (this.sourceNode) { try { this.sourceNode.disconnect(); } catch {}; this.sourceNode = null; }
      if (this.analyser) { try { this.analyser.disconnect(); } catch {}; this.analyser = null; }
      if (this.audioContext && this.audioContext.state !== 'closed') {
        try { this.audioContext.close(); } catch {}
      }
      this.audioContext = null;
      this.isRunning = false;
      this.isPaused = false;
      this.sentinelAnimId = null;
      this.startListening();
      return false;
    }
    return true;
  }

  private playWakeChime() {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.12); // A5

      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.3);
      setTimeout(() => ctx.close().catch(() => {}), 400);
    } catch {}
  }

  public getSourceNode(): MediaStreamAudioSourceNode | null {
    return this.sourceNode;
  }

  public getAnalyserNode(): AnalyserNode | null {
    return this.analyser;
  }
}

export const wakeWordService = new WakeWordService();
