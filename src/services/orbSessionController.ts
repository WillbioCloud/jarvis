import type { ChatAttachment } from './chatAttachment';
import { voiceRecorder, type ContinuousSessionCallbacks } from './voiceRecorder';
import { wakeWordService } from './wakeWordService';
import { jarvisStreamService, type StreamCallbacks, type AgentStep } from './geminiStream';
import {
  orbAudioGate,
  type OrbDiagnosticSessionSummary,
  type OrbGateEvent,
  type OrbGateStats,
  type VoiceSegmentMetrics,
} from './orbAudioGate';

export type OrbSessionPhase =
  | 'off'
  | 'opening'
  | 'awaiting_speech'
  | 'capturing_speech'
  | 'transcribing'
  | 'thinking'
  | 'speaking';

export interface OrbSessionSnapshot {
  sessionActive: boolean;
  phase: OrbSessionPhase;
  currentTurnId: number;
  sessionGeneration: number;
  micVolume: number;
  transcript: string;
  statusHint: string | null;
  interruptionStopLatencyMs: number | null;
}

export interface OrbSessionControllerDeps {
  recorder?: {
    startContinuousSession: (callbacks: ContinuousSessionCallbacks) => Promise<boolean>;
    stopContinuousSession: () => void;
    cancel: () => void;
    hasLiveMicrophoneTrack?: boolean;
  };
  wakeWord?: {
    setManualSessionActive: (active: boolean) => void;
    setOrbModeSuspended: (suspended: boolean) => void;
    isCapturingMicrophone?: boolean;
  };
  streamService?: {
    readonly turnNumber: number;
    readonly isTurnInFlight?: boolean;
    getCurrentQuery: () => string;
    getOutputLevel?: () => number;
    registerInterruption: () => void;
    stopCurrent: () => void;
    resetSessionConversationBoundary?: () => void;
    streamQuery: (prompt: string, callbacks: StreamCallbacks, attachment?: ChatAttachment, channel?: 'orb' | 'hud') => Promise<void>;
    streamAudioQuery: (
      audioBlob: Blob | null,
      callbacks: StreamCallbacks,
      wake?: {
        text: string;
        manualSession?: boolean;
        localOnly?: boolean;
        wasBargeIn?: boolean;
        speechEnd?: number;
        metrics?: VoiceSegmentMetrics;
      }
    ) => Promise<void>;
  };
  audioGate?: typeof orbAudioGate;
}

export interface OrbSessionEventCallbacks {
  onToken?: (token: string, fullText: string) => void;
  onStep?: (steps: AgentStep[]) => void;
  onToolCall?: (toolName: string, args: Record<string, any>) => void;
  onTurnComplete?: (finalText: string, userQuery: string, source: 'voice' | 'text', toolUsed?: string) => void;
  onTurnError?: (message: string, isLocalWhisperWarning?: boolean) => void;
  onGateEvent?: (event: OrbGateEvent) => void;
}

/**
 * Controlador desacoplado de sessão contínua do Orb (pronto para futura Dynamic Island).
 *
 * Responsabilidades:
 * - Diferencia explicitamente `sessionActive` de `phase` ('off', 'awaiting_speech', 'capturing_speech', 'transcribing', 'thinking', 'speaking');
 * - Garante 1 único proprietário físico do microfone (suspende o `wakeWordService` antes de adquirir `getUserMedia`);
 * - Aplica política estrita de Whisper local (`localOnly: true`) nos trechos captados em sessão;
 * - Suporta barge-in natural durante `thinking` e `speaking` preservando o contexto anterior;
 * - Ao desligar, invalida callbacks tardios por `sessionGeneration` + `turnId`, para o TTS e libera as tracks físicas.
 */
export class OrbSessionController {
  private snapshot: OrbSessionSnapshot = {
    sessionActive: false,
    phase: 'off',
    currentTurnId: 0,
    sessionGeneration: 0,
    micVolume: 0,
    transcript: '',
    statusHint: null,
    interruptionStopLatencyMs: null,
  };

  private listeners = new Set<() => void>();
  private eventCallbacks: OrbSessionEventCallbacks = {};
  private startInFlightPromise: Promise<boolean> | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private isOrbModeActive = true;
  private previewConfirmedInUtterance = false;

  private readonly recorder: NonNullable<OrbSessionControllerDeps['recorder']>;
  private readonly wakeWord: NonNullable<OrbSessionControllerDeps['wakeWord']>;
  private readonly streamService: NonNullable<OrbSessionControllerDeps['streamService']>;
  private readonly audioGate: typeof orbAudioGate;
  private gateUnsubscribe?: () => void;

  constructor(deps: OrbSessionControllerDeps = {}) {
    this.recorder = deps.recorder || voiceRecorder;
    this.wakeWord = deps.wakeWord || wakeWordService;
    this.streamService = deps.streamService || jarvisStreamService;
    this.audioGate = deps.audioGate || orbAudioGate;
    this.gateUnsubscribe = this.audioGate.subscribe((evt) => {
      this.eventCallbacks.onGateEvent?.(evt);
    });
    if (typeof window !== 'undefined') {
      (window as any).__jarvisOrbDiag = () => this.getDiagnosticSummary();
    }
  }

  public getDiagnosticSummary(): OrbDiagnosticSessionSummary {
    return this.audioGate.getDiagnosticSummary();
  }

  public getGateStats(): OrbGateStats {
    return this.audioGate.getStats();
  }

  public resetGateStats(): void {
    this.audioGate.resetStats();
  }

  public dispose(): void {
    this.gateUnsubscribe?.();
    this.gateUnsubscribe = undefined;
  }

  public setEventCallbacks(callbacks: OrbSessionEventCallbacks) {
    this.eventCallbacks = callbacks;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): OrbSessionSnapshot => {
    return this.snapshot;
  };

  private updateSnapshot(patch: Partial<OrbSessionSnapshot>) {
    let changed = false;
    const next: OrbSessionSnapshot = { ...this.snapshot, ...patch };
    for (const k of Object.keys(next) as Array<keyof OrbSessionSnapshot>) {
      if (next[k] !== this.snapshot[k]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.snapshot = next;
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }

  private setTemporaryHint(hint: string | null, durationMs = 6000) {
    if (this.hintTimer) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    this.updateSnapshot({ statusHint: hint });
    if (hint && durationMs > 0) {
      const gen = this.snapshot.sessionGeneration;
      this.hintTimer = setTimeout(() => {
        if (this.snapshot.sessionGeneration === gen) {
          this.updateSnapshot({ statusHint: null });
        }
      }, durationMs);
    }
  }

  /**
   * Sincroniza o modo da janela (orb vs hud/stage):
   * Quando estamos no modo Orb e a sessão está desligada, mantém o microfone físico 100% liberado.
   * Fora do modo Orb (ex: HUD), restaura o comportamento normal do HUD caso a sessão do Orb esteja desligada.
   */
  public syncAppMode(mode: 'orb' | 'hud' | 'stage') {
    const inOrb = mode === 'orb';
    this.isOrbModeActive = inOrb;
    if (inOrb) {
      this.wakeWord.setOrbModeSuspended(true);
    } else {
      if (!this.snapshot.sessionActive) {
        this.wakeWord.setOrbModeSuspended(false);
      }
    }
  }

  public get sessionActive(): boolean {
    return this.snapshot.sessionActive;
  }

  public get phase(): OrbSessionPhase {
    return this.snapshot.phase;
  }

  public get currentTurnId(): number {
    return this.snapshot.currentTurnId;
  }

  public getActivePhysicalCaptureCount(): number {
    let count = 0;
    if (this.recorder.hasLiveMicrophoneTrack) count += 1;
    if (this.wakeWord.isCapturingMicrophone) count += 1;
    return count;
  }

  public async startSession(): Promise<boolean> {
    if (this.snapshot.sessionActive) return true;
    if (this.startInFlightPromise) return this.startInFlightPromise;

    const myGen = this.snapshot.sessionGeneration + 1;
    this.previewConfirmedInUtterance = false;
    this.audioGate.startDiagnosticSession(myGen);
    this.updateSnapshot({
      sessionGeneration: myGen,
      sessionActive: true,
      phase: 'opening',
      transcript: '',
      micVolume: 0,
      statusHint: null,
    });

    // Garante único dono físico do microfone antes de pedir getUserMedia
    this.wakeWord.setManualSessionActive(true);
    if (this.isOrbModeActive) {
      this.wakeWord.setOrbModeSuspended(true);
    }

    const p = (async () => {
      const started = await this.recorder.startContinuousSession({
        onVolume: (vol) => {
          if (!this.isGenValid(myGen)) return;
          this.updateSnapshot({ micVolume: vol });
        },
        onPcmHealth: (info) => {
          if (!this.isGenValid(myGen)) return;
          if (info.receivedBlocks > 0) {
            this.audioGate.recordDiagnostic('pcm_blocks', {
              receivedBlocks: info.receivedBlocks,
              quietFloorDb: info.quietFloorDb,
              ambientSourceDb: info.ambientSourceDb,
            });
          } else {
            this.audioGate.recordDiagnostic('no_pcm', {
              receivedBlocks: 0,
              quietFloorDb: info.quietFloorDb,
              ambientSourceDb: info.ambientSourceDb,
            });
          }
        },
        onCaptureStopped: (reason) => {
          if (this.snapshot.sessionGeneration !== myGen) return;
          this.audioGate.recordDiagnostic('mic_stalled', { outcome: 'stopped', reason });
          this.stopSession();
          // Estado honesto: sai de "Escutando" (ciano) para repouso com dica persistente até o usuário clicar para retomar
          this.setTemporaryHint('Captura pausada — clique no microfone para retomar.', 0);
        },
        onSoundDetected: (activeDb) => {
          if (!this.isGenValid(myGen)) return;
          this.audioGate.recordSoundDetected(activeDb);
        },
        onSpeechStart: () => {
          if (!this.isGenValid(myGen)) return;
          this.previewConfirmedInUtterance = false;
          this.audioGate.recordDiagnostic('speech_start', { outcome: 'capturing' });
          if (
            this.snapshot.phase === 'awaiting_speech' ||
            this.snapshot.phase === 'thinking' ||
            this.snapshot.phase === 'speaking'
          ) {
            this.updateSnapshot({ phase: 'capturing_speech', statusHint: null, transcript: '' });
          }
        },
        onBargeInConfirmed: () => {
          if (!this.isGenValid(myGen)) return;
          this.audioGate.recordDiagnostic('barge_in_confirmed', { outcome: 'accepted' });
          this.audioGate.recordBargeIn(true);
          this.interruptCurrentTurn();
        },
        onBargeInRejected: (activeDb, snrOverAmbientDb) => {
          if (!this.isGenValid(myGen)) return;
          this.audioGate.recordDiagnostic('barge_in_rejected', {
            outcome: 'rejected',
            activeDb,
            snrOverAmbientDb,
          });
          this.audioGate.recordBargeIn(false, activeDb, snrOverAmbientDb);
        },
        preview: async buffer => {
          if (!this.isGenValid(myGen) || typeof window === 'undefined') return '';
          const audioMs = Math.max(0, Math.round((buffer.byteLength - 44) / 32));
          this.audioGate.recordDiagnostic('whisper_enter', { kind: 'partial', audioMs });
          const t0 = performance.now();
          const txt = (await window.electronAPI?.previewOrbSpeech?.(buffer)) ?? '';
          const durationMs = Math.round(performance.now() - t0);
          const cleanLen = txt.trim().length;
          if (cleanLen > 0) {
            this.audioGate.recordDiagnostic('whisper_deliver', {
              kind: 'partial',
              outcome: 'decoded',
              charCount: cleanLen,
              audioMs,
              durationMs,
            });
          } else if (durationMs >= 2400) {
            this.audioGate.recordDiagnostic('whisper_timeout', {
              kind: 'partial',
              reason: 'preview_timeout_or_empty',
              audioMs,
              durationMs,
            });
          }
          return txt;
        },
        onPreview: transcript => {
          if (this.isGenValid(myGen)) {
            if (transcript.trim()) this.previewConfirmedInUtterance = true;
            if (this.phase === 'capturing_speech') this.updateSnapshot({ transcript });
          }
        },
        onDiscard: () => {
          if (this.isGenValid(myGen)) {
            this.previewConfirmedInUtterance = false;
            this.audioGate.recordDiagnostic('vad_discard', { outcome: 'discarded' });
            if (this.phase === 'capturing_speech') {
              this.updateSnapshot({ phase: 'awaiting_speech', transcript: '' });
            }
          }
        },
        onSegmentReady: (wavBlob, durationMs, isBargeIn, speechEnd, metrics) => {
          if (!this.isGenValid(myGen)) return;
          const hadPreview = this.previewConfirmedInUtterance;
          this.previewConfirmedInUtterance = false;
          this.audioGate.recordDiagnostic('segment_ready', {
            speechMs: durationMs,
            audioMs: Math.max(0, Math.round((wavBlob.size - 44) / 32)),
            activeDb: metrics?.activeDb,
            snrOverAmbientDb: metrics?.snrOverAmbientDb,
          });
          void this.handleCapturedVoiceSegment(wavBlob, isBargeIn, myGen, speechEnd, metrics, hadPreview);
        },
        onError: (err) => {
          if (this.snapshot.sessionGeneration !== myGen) return;
          this.stopSession();
          this.setTemporaryHint('Microfone indisponível. Use texto.', 5000);
          this.eventCallbacks.onTurnError?.(err?.message || 'Erro ao acessar microfone.');
        },
        isAssistantBusy: () => ({
          thinking:
            this.snapshot.phase === 'thinking' ||
            this.snapshot.phase === 'transcribing' ||
            Boolean(this.streamService.isTurnInFlight),
          speaking: this.snapshot.phase === 'speaking',
        }),
        getAssistantOutputLevel: () => this.streamService.getOutputLevel?.() ?? 0,
      });

      if (this.snapshot.sessionGeneration !== myGen || !this.snapshot.sessionActive) {
        // O gravador descarta apenas a track da chamada obsoleta. Não desligue uma sessão nova.
        if (!this.snapshot.sessionActive) this.recorder.stopContinuousSession();
        return false;
      }

      if (!started) {
        this.stopSession();
        this.setTemporaryHint('Não foi possível abrir o microfone.', 5000);
        return false;
      }

      this.audioGate.recordDiagnostic('mic_open', {
        outcome: 'live',
        receivedBlocks: this.getActivePhysicalCaptureCount(),
      });
      if (this.phase === 'opening') this.updateSnapshot({ phase: 'awaiting_speech' });
      return true;
    })();

    this.startInFlightPromise = p;
    try {
      return await p;
    } catch {
      if (this.isGenValid(myGen)) {
        this.stopSession();
        this.setTemporaryHint('Microfone indisponível. Use texto.');
      }
      return false;
    } finally {
      if (this.startInFlightPromise === p) {
        this.startInFlightPromise = null;
      }
    }
  }

  public stopSession(): void {
    const nextGen = this.snapshot.sessionGeneration + 1;
    if (this.hintTimer) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    this.startInFlightPromise = null;
    this.previewConfirmedInUtterance = false;
    if (this.snapshot.sessionActive) {
      this.audioGate.recordDiagnostic('session_stop', { outcome: 'stopped' });
    }

    // 1. Para captura contínua e libera tracks físicas imediatamente
    this.recorder.stopContinuousSession();
    if (typeof window !== 'undefined') window.electronAPI?.cancelOrbStt?.();

    // 2. Interrompe processamento pendente e para qualquer áudio em reprodução
    this.streamService.stopCurrent();
    this.streamService.resetSessionConversationBoundary?.();

    // 3. No modo Orb desligado, o microfone permanece 100% desligado (não reativa wakeWord)
    this.wakeWord.setManualSessionActive(false);
    if (this.isOrbModeActive) {
      this.wakeWord.setOrbModeSuspended(true);
    } else {
      this.wakeWord.setOrbModeSuspended(false);
    }

    this.updateSnapshot({
      sessionGeneration: nextGen,
      sessionActive: false,
      phase: 'off',
      transcript: '',
      currentTurnId: this.streamService.turnNumber,
      micVolume: 0,
      statusHint: null,
    });
  }

  public async toggleSession(): Promise<boolean> {
    if (this.snapshot.sessionActive) {
      this.stopSession();
      return false;
    }
    return this.startSession();
  }

  public interruptCurrentTurn(): number {
    const t0 = performance.now();
    if (typeof window !== 'undefined') window.electronAPI?.cancelOrbStt?.();
    const busy =
      this.snapshot.phase === 'thinking' ||
      this.snapshot.phase === 'speaking' ||
      this.snapshot.phase === 'transcribing' ||
      Boolean(this.streamService.isTurnInFlight);

    if (busy) {
      this.streamService.registerInterruption();
    } else {
      this.streamService.stopCurrent();
    }
    const stopLatency = Math.max(0, Math.round((performance.now() - t0) * 10) / 10);
    const nextPhase: OrbSessionPhase = this.snapshot.sessionActive ? 'capturing_speech' : 'off';
    this.updateSnapshot({
      currentTurnId: this.streamService.turnNumber,
      phase: nextPhase,
      transcript: '',
      interruptionStopLatencyMs: stopLatency,
    });
    return stopLatency;
  }

  /**
   * Envia texto pela barra do Orb sem ativar automaticamente o microfone se a sessão estiver desligada.
   */
  public async submitText(rawText: string, attachment?: ChatAttachment, hud?: StreamCallbacks): Promise<void> {
    const query = (rawText || '').trim();
    if (!query) return;

    const myGen = this.snapshot.sessionGeneration;
    if (typeof window !== 'undefined') window.electronAPI?.cancelOrbStt?.();
    if (
      this.snapshot.phase === 'thinking' ||
      this.snapshot.phase === 'speaking' ||
      this.snapshot.phase === 'transcribing' ||
      Boolean(this.streamService.isTurnInFlight)
    ) {
      this.streamService.registerInterruption();
    }

    const expectedTurnAfterStart = this.streamService.turnNumber + 1;
    this.updateSnapshot({
      phase: 'thinking',
      transcript: '',
      currentTurnId: expectedTurnAfterStart,
      statusHint: null,
    });

    let activeTurnId = expectedTurnAfterStart;
    let capturedTool = '';
    let turnCompleted = false;
    let audioStarted = false;

    const isTurnValid = () =>
      this.snapshot.sessionGeneration === myGen &&
      this.streamService.turnNumber === activeTurnId;

    try {
      const streamPromise = this.streamService.streamQuery(query, {
        onStep: (steps) => {
          if (!isTurnValid()) return;
          const runningSearch = steps.some((s) => s.status === 'running' && /^verificando/i.test(s.label || ''));
          if (runningSearch && this.snapshot.phase === 'thinking') {
            this.updateSnapshot({ statusHint: 'Verificando…' });
          }
          this.eventCallbacks.onStep?.(steps);
        },
        onToken: (token, fullText) => {
          if (!isTurnValid()) return;
          if (this.snapshot.phase !== 'speaking') {
            this.updateSnapshot({
              phase: 'thinking',
              ...(this.snapshot.statusHint === 'Verificando…' && token?.trim() ? { statusHint: null } : {}),
            });
          }
          this.eventCallbacks.onToken?.(token, fullText);
        },
        onToolCall: (toolName, args) => {
          if (!isTurnValid()) return;
          capturedTool = toolName;
          if (toolName === 'search_web' && (this.snapshot.phase === 'thinking' || this.snapshot.phase === 'transcribing')) {
            this.updateSnapshot({ statusHint: 'Verificando…' });
          }
          this.eventCallbacks.onToolCall?.(toolName, args);
        },
        onAudioStart: () => {
          if (!isTurnValid()) return;
          audioStarted = true;
          this.updateSnapshot({ phase: 'speaking', statusHint: null });
        },
        onAudioEnd: () => {
          if (!isTurnValid()) return;
          if (!turnCompleted) {
            this.updateSnapshot({ phase: 'thinking' });
            return;
          }
          this.returnToIdleOrAwaiting(myGen, activeTurnId);
        },
        onComplete: (finalText) => {
          if (!isTurnValid()) return;
          turnCompleted = true;
          const trimmed = (finalText || '').trim();
          if (this.snapshot.statusHint === 'Verificando…') {
            this.updateSnapshot({ statusHint: null });
          }
          if (trimmed && !audioStarted) {
            this.setTemporaryHint(trimmed.slice(0, 96), 5000);
          }
          hud?.onComplete?.(finalText, query);
          this.eventCallbacks.onTurnComplete?.(
            trimmed,
            query,
            'text',
            capturedTool || undefined
          );
        },
        onError: (err) => {
          if (!isTurnValid()) return;
          turnCompleted = true;
          const msg = typeof err === 'string' ? err : err?.message || 'Falha no processamento.';
          this.setTemporaryHint('Não foi possível responder. Tente novamente.');
          hud?.onError?.(err);
          this.eventCallbacks.onTurnError?.(msg, false);
          this.returnToIdleOrAwaiting(myGen, activeTurnId);
        },
      }, attachment, hud ? 'hud' : 'orb');
      activeTurnId = this.streamService.turnNumber;
      this.updateSnapshot({ currentTurnId: activeTurnId });
      await streamPromise;
    } catch {
      if (isTurnValid()) {
        this.eventCallbacks.onTurnError?.('Não foi possível responder por texto.');
        this.returnToIdleOrAwaiting(myGen, activeTurnId);
      }
    } finally {
      if (isTurnValid() && this.snapshot.phase === 'thinking') {
        this.returnToIdleOrAwaiting(myGen, activeTurnId);
      }
    }
  }

  private async handleCapturedVoiceSegment(
    wavBlob: Blob,
    wasBargeIn: boolean,
    myGen: number,
    speechEnd?: number,
    metrics?: VoiceSegmentMetrics,
    previewConfirmed = false
  ): Promise<void> {
    if (!this.isGenValid(myGen)) return;

    // Separa detecção de som/fala de aceitação como pedido: descarta fundo/TV e eco antes de iniciar turno ou STT
    const preGate = this.audioGate.evaluatePreStt(metrics, wasBargeIn, { previewConfirmed });
    if (!preGate.acceptForStt) {
      if (this.snapshot.phase === 'capturing_speech') {
        this.updateSnapshot({ phase: 'awaiting_speech', transcript: '' });
      }
      return;
    }

    // Caso um turno anterior ainda não tenha sido interrompido pelo pré-gatilho de barge-in, registra agora
    if (
      !wasBargeIn &&
      (this.snapshot.phase === 'thinking' ||
        this.snapshot.phase === 'speaking' ||
        Boolean(this.streamService.isTurnInFlight))
    ) {
      this.streamService.registerInterruption();
    }

    const expectedTurnAfterStart = this.streamService.turnNumber + 1;
    this.updateSnapshot({
      phase: 'transcribing',
      currentTurnId: expectedTurnAfterStart,
      statusHint: null,
    });

    let activeTurnId = expectedTurnAfterStart;
    let capturedTool = '';
    let turnCompleted = false;
    let audioStarted = false;

    const isTurnValid = () =>
      this.isGenValid(myGen) &&
      this.streamService.turnNumber === activeTurnId;

    const finalAudioMs = Math.max(0, Math.round((wavBlob.size - 44) / 32));
    const finalEnteredAt = performance.now();
    this.audioGate.recordDiagnostic('whisper_enter', { kind: 'final', audioMs: finalAudioMs });

    try {
      const streamPromise = this.streamService.streamAudioQuery(
        wavBlob,
        {
          onTranscriptDetected: transcript => {
            if (!isTurnValid()) return;
            this.audioGate.recordDiagnostic('whisper_deliver', {
              kind: 'final',
              outcome: 'decoded',
              charCount: (transcript || '').trim().length,
              audioMs: finalAudioMs,
              durationMs: Math.round(performance.now() - finalEnteredAt),
            });
            this.updateSnapshot({ phase: 'thinking', transcript });
          },
          onStep: (steps) => {
            if (!isTurnValid()) return;
            const runningSearch = steps.some((s) => s.status === 'running' && /^verificando/i.test(s.label || ''));
            if (this.snapshot.phase === 'transcribing') {
              this.updateSnapshot({ phase: 'thinking', ...(runningSearch ? { statusHint: 'Verificando…' } : {}) });
            } else if (runningSearch && this.snapshot.phase === 'thinking') {
              this.updateSnapshot({ statusHint: 'Verificando…' });
            }
            this.eventCallbacks.onStep?.(steps);
          },
          onToken: (token, fullText) => {
            if (!isTurnValid()) return;
            if (this.snapshot.phase === 'transcribing') {
              this.updateSnapshot({ phase: 'thinking', ...(this.snapshot.statusHint === 'Verificando…' && token?.trim() ? { statusHint: null } : {}) });
            } else if (this.snapshot.statusHint === 'Verificando…' && token?.trim()) {
              this.updateSnapshot({ statusHint: null });
            }
            this.eventCallbacks.onToken?.(token, fullText);
          },
          onToolCall: (toolName, args) => {
            if (!isTurnValid()) return;
            capturedTool = toolName;
            if (toolName === 'search_web' && (this.snapshot.phase === 'thinking' || this.snapshot.phase === 'transcribing')) {
              this.updateSnapshot({ statusHint: 'Verificando…' });
            }
            this.eventCallbacks.onToolCall?.(toolName, args);
          },
          onAudioStart: () => {
            if (!isTurnValid()) return;
            audioStarted = true;
            this.updateSnapshot({ phase: 'speaking', statusHint: null });
          },
          onAudioEnd: () => {
            if (!isTurnValid()) return;
            if (!turnCompleted && Boolean(this.streamService.isTurnInFlight)) {
              this.updateSnapshot({ phase: 'thinking' });
              return;
            }
            this.returnToIdleOrAwaiting(myGen, activeTurnId);
          },
          onComplete: (finalText, userQuery) => {
            if (!isTurnValid()) return;
            turnCompleted = true;
            const resolvedQuery = (userQuery || this.streamService.getCurrentQuery() || '').trim();
            const trimmed = (finalText || '').trim();
            if (this.snapshot.statusHint === 'Verificando…') {
              this.updateSnapshot({ statusHint: null });
            }
            if (trimmed) {
              if (!audioStarted) {
                this.setTemporaryHint(trimmed.slice(0, 96), 5000);
              }
              this.eventCallbacks.onTurnComplete?.(
                trimmed,
                resolvedQuery,
                'voice',
                capturedTool || undefined
              );
            }
          },
          onError: (err) => {
            if (!isTurnValid()) return;
            turnCompleted = true;
            const msg = typeof err === 'string' ? err : err?.message || 'Transcrição indisponível.';
            const isLocalWhisperErr = /whisper local indispon[ií]vel|nenhum [aá]udio foi enviado|timeout/i.test(msg);
            this.audioGate.recordDiagnostic('whisper_timeout', {
              kind: 'final',
              reason: isLocalWhisperErr ? 'whisper_unavailable_or_timeout' : 'turn_error',
              audioMs: finalAudioMs,
              durationMs: Math.round(performance.now() - finalEnteredAt),
            });
            if (isLocalWhisperErr) {
              this.setTemporaryHint('Whisper local indisponível — digite aqui.', 8000);
            } else if (this.snapshot.statusHint === 'Verificando…') {
              this.updateSnapshot({ statusHint: null });
            }
            this.eventCallbacks.onTurnError?.(msg, isLocalWhisperErr);
            this.returnToIdleOrAwaiting(myGen, activeTurnId);
          },
        },
        {
          text: '',
          manualSession: true,
          localOnly: true,
          wasBargeIn,
          speechEnd,
          metrics,
        }
      );

      activeTurnId = this.streamService.turnNumber;
      this.updateSnapshot({ currentTurnId: activeTurnId });
      await streamPromise;
    } catch {
      if (isTurnValid()) {
        this.setTemporaryHint('Voz indisponível. Use texto.');
        this.returnToIdleOrAwaiting(myGen, activeTurnId);
      }
    } finally {
      if (
        isTurnValid() &&
        (this.snapshot.phase === 'transcribing' || this.snapshot.phase === 'thinking')
      ) {
        this.returnToIdleOrAwaiting(myGen, activeTurnId);
      }
    }
  }

  private returnToIdleOrAwaiting(gen: number, turnId: number) {
    if (this.snapshot.sessionGeneration !== gen) return;
    if (this.streamService.turnNumber !== turnId) return;
    if (this.snapshot.phase === 'capturing_speech') return;
    this.updateSnapshot({
      phase: this.snapshot.sessionActive ? 'awaiting_speech' : 'off',
      transcript: '',
    });
  }

  private isGenValid(gen: number): boolean {
    return this.snapshot.sessionActive && this.snapshot.sessionGeneration === gen;
  }
}

export const orbSessionController = new OrbSessionController();
