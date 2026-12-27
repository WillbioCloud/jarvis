import { vaults } from './vaults';
import { enoughSpeech,openMicrophone } from './captureInput';
/**
 * Serviço de detecção de palavra de ativação contínua em segundo plano ('Jarvis')
 * Suporta Web Speech API com fallback resiliente para Sentinela de Áudio Nativo (Web Audio + Whisper)
 * quando executado dentro do Electron nativo.
 */
import { downsampleAndEncodeWav } from './voiceRecorder';
import { systemOneClient } from './systemOneClient';
import { isAnyTtsSpeaking, getLastTtsEndedAt } from './ttsSink';

export interface WakeWordCallbacks {
  onWakeDetected: (commandRemainder?: string, speakerVerification?: any, sample?:ArrayBuffer) => void;
  registeringVoice?: () => boolean;
  cancelRegistration?: () => void;
  onError?: (err: any) => void;
  interruptionTurn?: () => number | undefined;
  onCorrection?: (text:string,auth:any,turn:number) => void;
  onAmbientDoubtDetected?: (doubtTranscript: string) => void;   // ETAPA 5
  onAmbientSpeechObserved?: (transcript: string, speakerVerification?: any) => void; // ETAPA 14
}

export interface VADEventHandlers {
  onSpeechValid: (durationMs: number, effectiveMs:number) => void;
  onDiscard: (durationMs: number, reason: 'curto' | 'longo') => void;
}

/**
 * Configuração exclusiva da escuta ambiente. Os padrões da máquina de VAD permanecem
 * inalterados para não afetar outros fluxos.
 *
 * O callback ocorre ~900ms após a última fala (histerese + debounce). A margem de
 * 1600ms, portanto, preserva aproximadamente 700ms de áudio anterior ao início
 * detectado, evitando cortar a primeira sílaba.
 */
export const AMBIENT_LISTENING_CONFIG = {
  ringBufferSeconds: 33,
  maxSpeechMs: 30000,
  hysteresisMs: 700,
  debounceMs: 200,
  transcriptionPaddingMs: 1600,
} as const;

export function getAmbientTranscriptionWindowMs(speechDurationMs: number): number {
  const safeDuration = Number.isFinite(speechDurationMs) ? Math.max(0, speechDurationMs) : 0;
  return Math.min(
    AMBIENT_LISTENING_CONFIG.ringBufferSeconds * 1000,
    Math.max(1200, safeDuration + AMBIENT_LISTENING_CONFIG.transcriptionPaddingMs)
  );
}

export class SentinelVADStateMachine {
  private hasSpoken = false;
  private speechStartTimestamp = 0;
  private effectiveMs=0;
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

  public processFrame(volume: number, now: number = Date.now(), blockMs?:number) {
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
        this.effectiveMs=0;
      }
      // Keep the full span for slicing the ring buffer, but never credit quiet
      // gaps or elapsed UI-thread time as above-threshold PCM.
      if (blockMs!==undefined) this.effectiveMs+=blockMs;
      if (this.silenceTimer) {
        clearTimeout(this.silenceTimer);
        this.silenceTimer = null;
      }
    } else if (this.hasSpoken) {
      // Histerese de queda: só desce após o período configurado abaixo do limiar.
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
              this.handlers.onSpeechValid(speechDuration,this.effectiveMs);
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
 * Avalia uma transcrição contra o gatilho "Jarvis" e suas variações fonéticas válidas
 * em QUALQUER posição da frase (início, meio ou fim), preservando 100% do texto completo
 * (predicado + sujeito) e rejeitando citações em 3ª pessoa ou "jarbas".
 */
export function evaluateWakeWordMatch(
  transcript: string
): { match: boolean; remainder: string; fullTranscript: string } {
  const rawTrimmed = (transcript || '').trim();
  const punctuationStripped = rawTrimmed
    .replace(/[.,!?;:¿¡"'`´~^()\[\]{}<>—–\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!punctuationStripped) return { match: false, remainder: '', fullTranscript: '' };

  const normalized = punctuationStripped
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0) return { match: false, remainder: '', fullTranscript: '' };

  // Limite de tamanho para evitar disparos em monólogos longos
  if ((words.length > 16 || punctuationStripped.length > 140) && words.at(-1) !== 'jarvis') {
    return { match: false, remainder: '', fullTranscript: '' };
  }

  // Palavras-chave aceitas (Etapa 14.8: variantes fonéticas em qualquer posição, sem "jarbas")
  const wakeNames = new Set([
    'jarvis',
    'javis',
    'jarves',
    'garvis',
    'jarviz',
    'diarvis',
    'jarve',
    'jervis',
    'iarvis',
    'yarvis',
  ]);
  // Whisper Small emitted "Djarvis" after a complete question. Only accept
  // this variant as a final vocative, retaining all third-person checks.
  const wakeIdx = words.findIndex((w, i) => wakeNames.has(w) ||
    (w === 'djarvis' && i > 0 && i === words.length - 1));
  if (wakeIdx === -1) {
    return { match: false, remainder: '', fullTranscript: '' };
  }

  // Bloqueia referências em 3ª pessoa ("sobre o Jarvis", "assistente Jarvis", "projeto chamado Jarvis")
  // e falsos disparos isolados com artigo/conjunção ("o jarvis", "ou jarvis")
  if (wakeIdx > 0) {
    const prevWord = words[wakeIdx - 1];
    const prevTwo = wakeIdx >= 2 ? `${words[wakeIdx - 2]} ${prevWord}` : '';
    const thirdPersonPrev = new Set([
      'assistente',
      'chamado',
      'projeto',
      'sistema',
      'aplicativo',
      'programa',
      'robo',
      'do',
      'no',
      'pelo',
    ]);
    if (thirdPersonPrev.has(prevWord)) {
      return { match: false, remainder: '', fullTranscript: '' };
    }
    if (
      prevTwo === 'sobre o' ||
      prevTwo === 'com o' ||
      prevTwo === 'para o' ||
      prevTwo === 'pro' ||
      prevTwo === 'de o'
    ) {
      return { match: false, remainder: '', fullTranscript: '' };
    }
    // "o jarvis" ou "ou jarvis" isolados
    if ((prevWord === 'o' || prevWord === 'ou') && wakeIdx === 1 && words.length === 2) {
      return { match: false, remainder: '', fullTranscript: '' };
    }
  }

  const origTokens = punctuationStripped.split(/\s+/).filter(Boolean);
  const beforeNorm = words.slice(0, wakeIdx).join(' ');
  const beforeOrig = origTokens.slice(0, wakeIdx).join(' ').trim();
  const afterOrig = origTokens.slice(wakeIdx + 1).join(' ').trim();

  // Prefixos puramente vocativos (não carregam predicado semântico)
  const pureVocativePrefixes = new Set(['e ai', 'ei', 'ok', 'ola', 'oi', 'fala', 'opa']);
  let remainder = '';
  if (wakeIdx === 0 || pureVocativePrefixes.has(beforeNorm)) {
    remainder = afterOrig;
  } else {
    // Preserva o predicado antes e depois do nome (ex.: "Bom dia, Jarvis", "Que horas são agora, Jarvis?")
    remainder = [beforeOrig, afterOrig].filter(Boolean).join(' ').trim();
  }

  return { match: true, remainder, fullTranscript: rawTrimmed };
}

export function isConversationClosingPhrase(transcript: string): boolean {
  const normalized = (transcript || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!normalized) return false;
  return /\b(?:encerrar(?:\s+conversa)?|obrigado[\s,]+pode\s+descansar|pode\s+descansar|ate\s+mais|por\s+hoje\s+e\s+so|tchau\s+jarvis)\b/i.test(
    normalized
  );
}

export function isValidFollowUpUtterance(transcript: string): boolean {
  const clean = (transcript || '')
    .replace(/[.,!?;:¿¡"'`´~^()\[\]{}<>—–\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return true;
  const single = words[0]
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const allowedSingles = new Set([
    'sim',
    'nao',
    'obrigado',
    'obrigada',
    'pode',
    'claro',
    'ok',
    'certo',
    'beleza',
    'valeu',
    'abre',
    'abra',
    'continua',
    'continue',
    'para',
    'pare',
    'explica',
    'explique',
    'resume',
    'resuma',
    'traduz',
    'traduza',
  ]);
  return allowedSingles.has(single);
}

export class WakeWordService {
  private _isAssistantSpeaking = false;
  private assistantStoppedSpeakingAt = 0;
  public readonly postSpeechCooldownMs = 600;
  public readonly activeConversationWindowMs = 18000;
  public activeConversationUntil = 0;
  public continuousAmbientLearning = true;
  private passivePausedByRam = false;
  private recognition: any = null;
  private isRunning = false;
  private isPaused = false;
  private captureEpoch = 0;
  private enrollment = false;
  private suspendedByOrbMode = false;
  private suspendedByManualSession = false;
  public get manualSessionActive() { return this.suspendedByManualSession; }
  public get enrollingVoice() { return this.enrollment; }
  public get isCapturingMicrophone(): boolean {
    if (!this.mediaStream) return false;
    return this.mediaStream.getTracks().some((t) => t.readyState === 'live');
  }

  /**
   * Bloqueia completamente o sentinela e libera as tracks físicas do microfone
   * quando o modo Orb está desligado ou sob posse do controlador de sessão manual.
   */
  public setOrbModeSuspended(suspended: boolean) {
    if (this.suspendedByOrbMode === suspended) return;
    this.suspendedByOrbMode = suspended;
    this.captureEpoch++;
    if (suspended) {
      this.stop();
    } else if (!this.suspendedByManualSession && !this.enrollment) {
      this.resume();
    }
  }

  public setManualSessionActive(active: boolean) {
    if (this.suspendedByManualSession === active) return;
    this.suspendedByManualSession = active;
    this.captureEpoch++;
    if (active) {
      this.stop();
    } else if (!this.suspendedByOrbMode && !this.enrollment) {
      this.resume();
    }
  }

  public isExternallySuspended(): boolean {
    return this.enrollment || this.suspendedByOrbMode || this.suspendedByManualSession;
  }

  public beginEnrollment() {
    if (this.enrollment) return;
    this.enrollment = true;
    this.captureEpoch++;
    this.stop(); // Release the device, including the native microphone tracks.
  }

  public endEnrollment() {
    if (!this.enrollment) return;
    this.enrollment = false;
    if (!this.isExternallySuspended()) {
      this.resume();
    }
  }
  private restartTimeout: any = null;
  private callbacks: WakeWordCallbacks | null = null;
  private lastProactiveOfferAt = 0;

  public get isAssistantSpeaking(): boolean {
    return this._isAssistantSpeaking;
  }

  public set isAssistantSpeaking(speaking: boolean) {
    const next = Boolean(speaking);
    if (this._isAssistantSpeaking && !next) {
      const now = Date.now();
      this.assistantStoppedSpeakingAt = now;
      // Etapa 14.8: Abre janela de conversa natural contínua (18s) após o término da fala do Jarvis
      this.openActiveConversationWindow(this.activeConversationWindowMs, now);
    }
    if (this._isAssistantSpeaking !== next) {
      this._isAssistantSpeaking = next;
      // Limpa buffers e VAD na transição de fala para impedir que o eco do alto-falante vire comando
      this.vad?.reset();
      this.pcmRingBuffers = [];
    }
    if (this.vad) {
      this.vad.isAssistantSpeaking = next;
    }
  }

  public openActiveConversationWindow(
    durationMs: number = this.activeConversationWindowMs,
    now: number = Date.now()
  ): void {
    this.activeConversationUntil = now + Math.max(0, durationMs);
  }

  public closeActiveConversationWindow(): void {
    this.activeConversationUntil = 0;
  }

  public isInActiveConversationWindow(now: number = Date.now()): boolean {
    return this.activeConversationUntil > now;
  }

  public isInAntiEchoWindow(now: number = Date.now()): boolean {
    if (this._isAssistantSpeaking || isAnyTtsSpeaking()) return true;
    const lastEnded = Math.max(this.assistantStoppedSpeakingAt, getLastTtsEndedAt());
    if (lastEnded > 0 && now - lastEnded < this.postSpeechCooldownMs) {
      return true;
    }
    return false;
  }

  public shouldAllowBargeIn(volume: number, transcript?: string, now: number = Date.now()): boolean {
    if (this.isInAntiEchoWindow(now)) {
      if (
        volume >= 80 &&
        transcript &&
        /\b(?:pare|parar|para|espera|espere|interrompa|sil[eê]ncio|cala|basta)\b/i.test(transcript)
      ) {
        return true;
      }
      return false;
    }
    return true;
  }

  // Sentinela de Áudio Nativo para Electron
  private conversationMuted = false;
  public greetingProtected = false;
  private useNativeSentinel = true;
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
    if (this.isExternallySuspended()) return;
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
    if (this.isPaused || this.isExternallySuspended()) return;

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

        if (this.isInAntiEchoWindow() && !this.shouldAllowBargeIn(this._lastVolume, fullTranscript)) {
          return;
        }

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
   * Avalia uma transcrição contra o gatilho "Jarvis" e suas variações fonéticas.
   * Etapa 14.8: Preserva 100% da frase completa (predicado + sujeito) ao enviar para o LLM.
   */
  public evaluateWakeWord(transcript: string, speakerVerification?: any, sample?:ArrayBuffer): boolean {
    const { match, remainder, fullTranscript } = evaluateWakeWordMatch(transcript);
    if (match) {
      console.log(`[WakeWord] Palavra-chave detectada (${transcript.length} chars)`);
      this.playWakeChime();

      if (this.callbacks?.onWakeDetected) {
        // Se há predicado além do vocativo, envia a frase completa (100% preservada); se foi só "Jarvis", envia ''
        const commandToDispatch = remainder ? fullTranscript : '';
        this.callbacks.onWakeDetected(commandToDispatch, speakerVerification,sample);
      }
      return true;
    }
    return false;
  }

  public isPassiveListeningPaused(): boolean {
    return this.passivePausedByRam;
  }

  /**
   * Atualiza o estado do Guarda Automático de RAM (Etapa 14.8):
   * Pausa transcrição passiva de ambiente em >= WAKEWORD_RAM_GUARD_PERCENT (padrão 94%).
   */
  public async refreshRamGuardState(): Promise<boolean> {
    try {
      const api = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
      if (typeof api?.shouldPausePassiveListening === 'function') {
        const res = await api.shouldPausePassiveListening();
        const nextPaused = typeof res === 'boolean' ? res : Boolean(res?.paused);
        const pauseTh = res?.pauseThreshold ?? 94;
        const resumeTh = res?.resumeThreshold ?? Math.max(40, pauseTh - 6);
        if (nextPaused && !this.passivePausedByRam) {
          this.passivePausedByRam = true;
          console.warn(
            `[WakeWord RAM Guard] RAM >= ${pauseTh}% (${res?.ramUsagePercent ?? `>=${pauseTh}`}%) — transcrição passiva pausada (mantendo apenas VAD leve / wake word).`
          );
        } else if (!nextPaused && this.passivePausedByRam) {
          this.passivePausedByRam = false;
          console.log(
            `[WakeWord RAM Guard] RAM < ${resumeTh}% (${res?.ramUsagePercent ?? `<${resumeTh}`}%) — transcrição passiva de ambiente retomada.`
          );
        }
      }
    } catch {}
    return this.passivePausedByRam;
  }

  /**
   * Processa uma transcrição ambiente:
   * 1. Verifica wake word "Jarvis" em qualquer posição da frase;
   * 2. Se dentro da janela de conversa contínua (18s pós-fala), envia follow-ups diretamente sem exigir "Jarvis";
   * 3. Avalia dúvidas sem persistir a transcrição.
   */
  public async handleAmbientTranscript(
    transcript: string,
    speakerVerification?: any,
    now: number = Date.now(),
    sample?:ArrayBuffer
  ): Promise<{ isWake: boolean; ingestedPassively: boolean; isFollowUp?: boolean; conversationClosed?: boolean }> {

    if (isConversationClosingPhrase(transcript)) {
      this.callbacks?.cancelRegistration?.();
      this.conversationMuted = true;
      this.closeActiveConversationWindow();
      return {isWake:false, ingestedPassively:false, conversationClosed:true};
    }
    const isWake = this.evaluateWakeWord(transcript, speakerVerification,sample);
    if (isWake) {
      this.conversationMuted = false;
      return { isWake: true, ingestedPassively: false, isFollowUp: false };
    }

    // Etapa 14.8: Janela de conversa natural contínua (18s após término da fala do Jarvis)
    if (!this.conversationMuted && this.isInActiveConversationWindow(now)) {
      if (isConversationClosingPhrase(transcript)) {
        this.closeActiveConversationWindow();
        console.log('[WakeWord] Janela de conversa contínua encerrada pelo usuário.');
        return { isWake: false, ingestedPassively: false, isFollowUp: false, conversationClosed: true };
      }

      const registering=this.callbacks?.registeringVoice?.();
      // A janela de outro locutor não torna uma fala ambiente um pedido de cadastro.
      if (!registering && speakerVerification?.ownerEnrolled && !speakerVerification.vault_id && !speakerVerification.verified)
        return {isWake:false,ingestedPassively:false};
      if (isValidFollowUpUtterance(transcript) || (registering && transcript.trim())) {
        const cleanFollowUp = (transcript || '').trim();
        console.log(`[WakeWord] Follow-up em conversa ativa (${cleanFollowUp.length} chars) — enviando sem exigir "Jarvis".`);
        this.openActiveConversationWindow(this.activeConversationWindowMs, now);
        if (this.callbacks?.onWakeDetected) {
          this.callbacks.onWakeDetected(cleanFollowUp, speakerVerification,sample);
        }
        return { isWake: true, ingestedPassively: false, isFollowUp: true };
      }
    }

    await this.refreshRamGuardState();
    if (speakerVerification?.vault_id !== vaults.active.vault_id || this.passivePausedByRam || !this.continuousAmbientLearning) {
      return { isWake: false, ingestedPassively: false };
    }

    this.evaluateAmbientDoubt(transcript);
    return { isWake: false, ingestedPassively: false };
  }

  private evaluateAmbientDoubt(transcript: string): boolean {
    const text = (transcript || '').trim();
    if (text.length < 12) return false;
    if (this.isInAntiEchoWindow()) return false;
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
    if (this.isPaused || this.isRunning || this.isExternallySuspended()) return;
    const epoch = this.captureEpoch;

    try {
      if (!this.mediaStream) {
        const stream = await openMicrophone(true);
        if (this.isPaused || epoch !== this.captureEpoch) {
          stream.getTracks().forEach(track=>track.stop());
          return;
        }
        this.mediaStream = stream;
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new AudioCtx();
      }
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
        if (this.isPaused || epoch !== this.captureEpoch) return;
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
        const stream = await openMicrophone(true);
        if (this.isPaused || epoch !== this.captureEpoch) {
          stream.getTracks().forEach(track=>track.stop());
          return;
        }
        this.mediaStream = stream;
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
        onSpeechValid: async (speechDurationMs,effectiveMs) => {
          if (!enoughSpeech(effectiveMs)) return;
          if (this.isRunning && !this.isPaused && !this.isCheckingWakeWord) {
            if (this.greetingProtected || (this.isInAntiEchoWindow() && this.callbacks?.interruptionTurn?.() === undefined)) {
              return;
            }
            await this.verifySentinelWakeWord(speechDurationMs);
          }
        },
        onDiscard: (durMs, motivo) => {
          console.log(`[WakeWord] descartado: dur=${durMs}ms motivo=${motivo}`);
        },
      }, {
        threshold: 6,
        maxSpeechMs: AMBIENT_LISTENING_CONFIG.maxSpeechMs,
        hysteresisMs: AMBIENT_LISTENING_CONFIG.hysteresisMs,
        debounceMs: AMBIENT_LISTENING_CONFIG.debounceMs,
      });

      this.pcmRingBuffers = [];
      const bufferSize = 4096;
      this.scriptNode = this.audioContext.createScriptProcessor(bufferSize, 1, 1);
      this.scriptNode.onaudioprocess = (e) => {
        if (this.isPaused) return;
        const now = Date.now();

        // Bloqueio 100% estrito enquanto ttsSink.isSpeaking() for true + 900ms de cooldown pós-ended
        if (this.greetingProtected || (this.isInAntiEchoWindow(now) && this.callbacks?.interruptionTurn?.() === undefined)) {
          this._lastVolume = 0;
          this._silentFrames = 0;
          this.vad?.reset();
          this.pcmRingBuffers = [];
          return;
        }

        const input = e.inputBuffer.getChannelData(0);

        // Cálculo de RMS no buffer de 4096 amostras
        let sumSquares = 0;
        for (let i = 0; i < input.length; i++) {
          sumSquares += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSquares / input.length);
        const volume = Math.min(100, Math.round(rms * 450));
        this._lastVolume = volume;

        this.pcmRingBuffers.push(new Float32Array(input));
        // Mantém 20s em RAM (~3,8MB a 48kHz Float32), suficiente para fala de 15s + margens.
        const maxBuffers = Math.ceil(
          (AMBIENT_LISTENING_CONFIG.ringBufferSeconds * (this.audioContext?.sampleRate || 44100)) / bufferSize
        );
        if (this.pcmRingBuffers.length > maxBuffers) {
          this.pcmRingBuffers.shift();
        }

        if (this.vad) {
          this.vad.isAssistantSpeaking = this._isAssistantSpeaking;
          this.vad.processFrame(volume, now,1000*input.length/(this.audioContext?.sampleRate || 44100));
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

        // A cada ~5s, tenta retomar o AudioContext e atualiza guarda de RAM (resistente ao throttling do Chromium)
        if (++this._sentinelTick % 50 === 0) {
          if (this.audioContext?.state === 'suspended') {
            this.audioContext.resume().catch(() => {});
          }
          this.refreshRamGuardState().catch(() => {});
        }

        // Log de vida a cada ~30s (300 ticks × 100ms)
        if (this._sentinelTick % 300 === 0) {
          console.log(`[WakeWord Alive] tick=${this._sentinelTick} state=${this.audioContext?.state} vol=${volume} spoken=${this.vad?.hasSpokenInSentinel ?? false} checking=${this.isCheckingWakeWord} buffers=${this.pcmRingBuffers.length}`);
        }

        // Watchdog de silêncio: pausa enquanto o Jarvis fala + 900ms de cooldown para nunca recriar o AudioContext no meio de uma fala
        if (this.isInAntiEchoWindow()) {
          this._silentFrames = 0;
        } else {
          const track = this.mediaStream?.getAudioTracks()[0];
          const captureHealthy = track?.readyState === 'live' && !track.muted && this.audioContext?.state === 'running';
          if (volume > 3 || captureHealthy) this._silentFrames = 0;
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
        }

        this.sentinelAnimId = window.setTimeout(monitorSentinel, 100) as any;
      };

      this.sentinelAnimId = window.setTimeout(monitorSentinel, 100) as any;
    } catch (err) {
      console.warn('[WakeWord] Falha ao iniciar Sentinela Nativo de microfone:', err);
    }
  }

  /**
   * Fatia o trecho falado preservando ~700ms de pre-roll e o silêncio final,
   * usando apenas o ring buffer em RAM (sem gravar áudio bruto no SSD).
   */
  private async verifySentinelWakeWord(speechDurationMs = 1500) {
    if (this.isPaused || this.enrollment) return;
    const epoch = this.captureEpoch;
    if (this.pcmRingBuffers.length === 0 || !this.audioContext || this.isCheckingWakeWord) return;
    if (Date.now() - this.lastVerifyTimestamp < 800) return; // Intervalo mínimo reduzido para ~800ms
    const correctionTurn = this.callbacks?.interruptionTurn?.();
    if (this.greetingProtected || (this.isInAntiEchoWindow() && correctionTurn === undefined)) return;

    this.isCheckingWakeWord = true;
    this.lastVerifyTimestamp = Date.now();



    try {
      await this.refreshRamGuardState();
      if (this.isPaused || epoch !== this.captureEpoch) return;
      // Sob pressão de RAM (>= 88%), mantém apenas verificação de wake words curtas (<= 2.2s) e pausa falas longas passivas
      if (this.conversationMuted && correctionTurn === undefined && this.passivePausedByRam && speechDurationMs > 2200) {
        return;
      }

      const inputRate = this.audioContext.sampleRate || 44100;
      const neededWindowSec = getAmbientTranscriptionWindowMs(speechDurationMs) / 1000;
      const neededBuffers = Math.min(
        this.pcmRingBuffers.length,
        Math.ceil((neededWindowSec * inputRate) / 4096)
      );
      const sliceToTranscribe = this.pcmRingBuffers.slice(-neededBuffers);

      const wavBuffer = downsampleAndEncodeWav(sliceToTranscribe, inputRate);
      if (wavBuffer && wavBuffer.byteLength > 10000) {
        if (window.electronAPI?.transcribeAudio) {
          const tStart = performance.now();
          const registration=this.callbacks?.registeringVoice?.();
          const res = await window.electronAPI.transcribeAudio(wavBuffer,
            !registration && this.conversationMuted && correctionTurn === undefined ? 'ambient' : 'active',
            registration ? {id:'guest',words:[],localOnly:true} : undefined);
          if (this.isPaused || epoch !== this.captureEpoch) return;
          const elapsedMs = Math.round(performance.now() - tStart);
          const chars = res?.text ? res.text.length : 0;
          if (res?.pausedByRam) {
            this.passivePausedByRam = true;
            return;
          }
          console.log(`[WakeWord] verificação ambient: success=${res?.success ?? false} chars=${chars} ms=${elapsedMs}`);
          if (!res?.success) {
            console.warn(`[WakeWord] Falha na verificação ambient: ${res?.error || 'Erro desconhecido'}`);
          }
          if (this.greetingProtected) return;
          if (res?.success && res.text) {
            if (correctionTurn !== undefined) {
              const recognized = Boolean(res.speakerVerification?.vault_id && res.speakerVerification.vault_id === vaults.active.vault_id);
              if ((recognized && res.text.trim().split(/\s+/).length >= 2) || /^(?:jarvis[,! ]+)?(?:n[aã]o(?:[, ]+)?(?:[eé] (?:isso|isto|bem isso)|foi isso|quis dizer|era isso)|pera(?:[ií]| a[ií])|espere|espera|me entendeu errado|deixa eu explicar|quero corrigir|pare de falar)\b/i.test(res.text.trim()))
                this.callbacks?.onCorrection?.(res.text.trim(),res.speakerVerification,correctionTurn);
              return;
            }
            if (this.isInAntiEchoWindow() && !this.shouldAllowBargeIn(this._lastVolume, res.text)) {
              return;
            }
            const outcome = await this.handleAmbientTranscript(res.text,res.speakerVerification,Date.now(),wavBuffer);
            if (outcome.isWake) {
              this.pcmRingBuffers = [];
            }
          }
        }
      }
    } catch (e) {
      console.warn('[WakeWord] Erro na verificação do Sentinela:', e);
    } finally {
      // The in-flight verification owns the flag until its promise settles.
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
    if (this.isExternallySuspended()) return;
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
    if (this.isPaused || this.isExternallySuspended()) return false;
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
