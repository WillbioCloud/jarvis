import type { ChatAttachment } from './chatAttachment';
import { liveMemory } from './memoryFirst';
import { memoryCompressor } from './memoryCompressor';
import { vaults } from './vaults';
import { identityAnswer, queryIdentity, signalReasons } from '../../electron/engines/liveIdentity';
import { voiceRecorder, type ContinuousSessionCallbacks } from './voiceRecorder';
import { enoughSpeech } from './captureInput';
import { wakeWordService } from './wakeWordService';
import { AudioStreamPlayer, jarvisStreamService, type StreamCallbacks, type AgentStep } from './geminiStream';
import {
  orbAudioGate,
  backgroundReason,
  type OrbDiagnosticSessionSummary,
  type OrbGateEvent,
  type OrbGateStats,
  type VoiceSegmentMetrics,
} from './orbAudioGate';

function traceCapture(id:string|undefined,metrics?:VoiceSegmentMetrics,blob?:Blob,reason?:string) {
  if (!id || (!metrics && !reason) || typeof window==='undefined') return;
  const {speechMs,activeMs,trimmedMs,activeDb,snrOverAmbientDb,inputRate,limitReached}=metrics??{};
  window.electronAPI?.orbTrace?.(id,'captura.qualidade',JSON.stringify({
    reason:reason??(metrics && backgroundReason(metrics) || 'accepted'),
    audioMs:blob && (blob.size-44)/32,speechMs,activeMs,trimmedMs,activeDb,snrOverAmbientDb,inputRate,limitReached,
  }));
}

// Never display the raw network error, request body or provider credentials.
function transcriptionHint(message:string) {
  const code=message.match(/HTTP (\d{3})/)?.[1];
  if (/repita/i.test(message)) return 'STT · transcrição incompleta. Repita, senhor.';
  if (code==='429') return 'STT · limite atingido (429). Tente mais tarde.';
  if (code==='402') return 'STT · cota indisponível (402). Confira o plano.';
  if (code==='401' || code==='403' || /chave/i.test(message))
    return 'STT · confira a chave e o acesso no OpenRouter.';
  if (code) return 'STT indisponível · HTTP '+code+'. Tente outro STT.';
  if (/conexão|prazo|esgotado/i.test(message)) return 'STT sem conexão. Confira a rede.';
  if (/perfil ou áudio/i.test(message)) return 'STT · perfil ou áudio mudou. Repita o pedido.';
  if (/recusou/i.test(message)) return 'STT recusado. Confira o modelo e a cota.';
  return 'Falha na transcrição. Tente outro STT em Modelos.';
}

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
  partialId?: string;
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
    checkOverlap?: (blob:Blob,metrics:VoiceSegmentMetrics,streamId?:string)=>Promise<string>;
    suspendVoiceVerification?:()=>void;
    activateVault?:typeof jarvisStreamService.activateVault;
    registerInterruption: () => void;
    readonly awaitingDesktopApproval?:boolean;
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
        streamId?: string;
        diagnosticId?: string;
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
  private cancelOpening?:()=>void;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private isOrbModeActive = true;

  private readonly recorder: NonNullable<OrbSessionControllerDeps['recorder']>;
  private releasePreview?: () => void;
  private streamId?: string;
  private previewId?: string;
  private diagnosticId?: string;
  private speechEpoch = 0;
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
    if (this.snapshot.sessionActive) this.stopSession();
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
    if (patch.transcript !== undefined && !patch.partialId) next.partialId = undefined;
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

  private liveStop?:()=>void;

  private async startGemini(gen:number, profile:string) {
    const api=window.electronAPI!;
    const id=crypto.randomUUID();
    const player=new AudioStreamPlayer();
    const active=vaults.active;
    const activeName=active.name;
    const current=()=>this.isGenValid(gen) && profile===vaults.active.vault_id &&
      vaults.active===active && active.name===activeName;
    let connected=false, playing=false, segment=0, opening=true, closedWhileOpening=false;
    let deadline:ReturnType<typeof setTimeout>|undefined;
    const stopAudio=()=>{
      playing=false;
      player.stopAll();
    };
    const finish=(hint:string)=>{
      if(!this.isGenValid(gen)) return;
      this.stopSession();
      this.setTemporaryHint(hint,5000);
    };
    const trace=(stage:string)=>api.orbTrace?.(id,stage);
    const profileOff=vaults.subscribe(()=>{
      if(!current()) {
        trace('perfil.alterado');
        finish('Perfil alterado. Gemini Live encerrado.');
      }
    });
    const listen=()=>this.updateSnapshot({phase:'awaiting_speech',statusHint:profile==='guest'?
      'Gemini Live · Visitante · sem acesso privado':'Gemini Live · ouvindo'});
    const unavailable=()=>finish('Gemini Live indisponível. Confira a conexão e tente novamente.');
    player.setOnEnd(()=>{
      if(playing && current()) trace('áudio.fim');
      playing=false;
      if(current() && connected && this.phase==='speaking') listen();
    });
    const off=api.onGeminiEvent!((session,event)=>{
      if(session!==id || !current()) return;
      switch(event.type) {
        case 'identity': {
          const next=event.data==='guest'?vaults.guest:vaults.items.find(v=>v.vault_id===event.data);
          if (!connected || !next || next===active || !this.streamService.activateVault)
            return finish('Não foi possível confirmar a troca de perfil. Tente novamente.');
          // Invalidate old audio, listeners, approvals and generation before switching.
          this.stopSession();
          try {
            this.streamService.activateVault(next,'Voz');
            if (vaults.active!==next) throw Error();
            void this.startSession(true);
          } catch {
            this.setTemporaryHint('Não foi possível abrir o perfil. Tente novamente.',6000);
          }
          break;
        }
        case 'voiceUnconfirmed':
          stopAudio();
          this.streamService.suspendVoiceVerification?.();
          this.updateSnapshot({transcript:''});
          listen();
          this.setTemporaryHint('Voz não confirmada · '+signalReasons[event.issue]+'. Repita a fala.',6000);
          break;
        case 'countHint':
        case 'identityHint': {
          if (!connected || this.streamService.awaitingDesktopApproval) return;
          // The Orb displays the caption ahead of a local hint.
          this.updateSnapshot({phase:'awaiting_speech',transcript:'',partialId:undefined});
          this.setTemporaryHint(event.type==='countHint'?event.data:identityAnswer(event.identity,true),8000);
          break;
        }
        case 'ready': clearTimeout(deadline); connected=true; listen(); break;
        case 'reconnecting':
          connected=false; stopAudio(); segment++;
          this.updateSnapshot({phase:'opening',transcript:'',statusHint:'Reconectando ao Gemini Live…'});
          break;
        case 'closed':
          // Main can send closed before the open IPC resolves false.
          if (opening) closedWhileOpening=true;
          else finish('Gemini Live encerrado.');
          break;
        case 'toolDenied':
          stopAudio();
          listen();
          this.setTemporaryHint('Pedido não autorizado. Diga um novo pedido.',6000);
          break;
        case 'toolLoop':
          finish('Gemini Live interrompido por chamadas repetidas. Ative o microfone para continuar.');
          break;
        case 'error': unavailable(); break;
        case 'limit': this.updateSnapshot({transcript:'',statusHint:'Agente aguardando limite da API…'}); break;
        case 'caption':
          this.updateSnapshot({transcript:(this.snapshot.transcript+event.data).slice(-300)});
          trace('legenda.atualizada');
          break;
        case 'interrupted':
          stopAudio();
          this.updateSnapshot({phase:'capturing_speech',statusHint:'Ouvindo…'});
          break;
        case 'finished':
          player.markStreamFinished();
          if (!playing && this.phase!=='awaiting_speech') listen();
          break;
        case 'audio':
          if(!connected || this.streamService.awaitingDesktopApproval) return;
          const firstAudio=!playing;
          if(firstAudio) {
            playing=true;
            try { player.beginStream(); } catch { trace('áudio.falha'); finish('Saída de áudio indisponível.'); return; }
            this.updateSnapshot({phase:'speaking',statusHint:null});
          }
          const failed=()=>{
            if (!current()) return;
            trace('áudio.falha');
            finish('Falha ao reproduzir áudio do Gemini.');
          };
          void player.playPcmChunk(event.data).then(ok=>{
            if(!current()) return;
            if(!ok) failed();
            else if(firstAudio) trace('áudio.agendado');
          },failed);
          break;
      }
    });
    const memoryOff=profile==='guest'?undefined:api.onLiveMemory?.(async(session,goal)=>{
      if(session!==id || !current() || !connected) return;
      const result=await liveMemory(profile,goal,true);
      return current() && connected ? result : undefined;
    });
    const approvalOff=profile!=='owner'?undefined:api.onDesktopApproval?.(card=>{
      if(!current() || !card) return;
      stopAudio();
      this.updateSnapshot({phase:'awaiting_speech',transcript:'',statusHint:'Aguardando sua confirmação…'});
    });
    this.liveStop=()=>{
      clearTimeout(deadline);
      connected=false;
      off(); profileOff(); approvalOff?.(); memoryOff?.();
      player.dispose();
      api.geminiInput?.(id,'stop');
    };
    this.updateSnapshot({statusHint:'Conectando ao Gemini Live…'});
    const started=await this.recorder.startContinuousSession({
      getAssistantOutputLevel:()=>{
        const levels=player.getVisualizerData();
        return levels.length ? Math.sqrt(levels.reduce((s,n)=>s+(n/255)**2,0)/levels.length) : 0;
      },
      onContinuousPcm:pcm=>{
        if(current() && connected && !this.streamService.awaitingDesktopApproval)
          api.geminiInput!(id,'pcm',pcm);
      },
      onVolume:micVolume=>{if(current()) this.updateSnapshot({micVolume});},
      onSpeechStart:()=>{
        if(!current() || !connected) return;
        segment++;
        this.streamService.suspendVoiceVerification?.();
        this.updateSnapshot({phase:'capturing_speech',transcript:'',statusHint:null});
        if(connected && !this.streamService.awaitingDesktopApproval) api.geminiInput!(id,'begin');
      },
      onDiscard:(issue='discarded',metrics)=>{
        if(!current() || !connected) return;
        traceCapture(id,metrics,undefined,issue);
        trace('fala.descartada');
        if(connected) api.geminiInput!(id,'end');
        if(!playing) listen();
      },
      onSegmentReady:async(blob,duration,barge,_end,metrics)=>{
        if(!current() || !connected) return;
        if(!playing) listen();
        if (!enoughSpeech(metrics?.speechMs??duration)) {
          traceCapture(id,metrics,blob,'insufficient');
          if (connected) api.geminiInput!(id,'end');
          return;
        }
        const gate=this.audioGate.evaluatePreStt(metrics,barge);
        traceCapture(id,metrics,blob,gate.reason==='rejected_tts_echo'?'echo':undefined);
        if (!gate.acceptForStt) {
          if (connected) api.geminiInput!(id,'end');
          return;
        }
        if(this.streamService.awaitingDesktopApproval) {
          if (profile!=='owner') return;
          await this.streamService.streamAudioQuery(blob,{}, {text:'',manualSession:true,localOnly:true,metrics});
          return;
        }
        const turn=segment;
        const wav=await blob.arrayBuffer();
        if(!current() || turn!==segment) return;
        if(connected) api.geminiInput!(id,'end',wav);
      },
      onCaptureStopped:()=>{trace('microfone.falha');finish('Microfone desconectado.')},
      onError:()=>{trace('microfone.falha');finish('Microfone indisponível.')},
      isAssistantBusy:()=>({thinking:false,speaking:playing}),
    });
    if(!current()) return false;
    if(!started) {
      finish('Não foi possível iniciar o Gemini Live.');
      return false;
    }
    const opened=await api.openGeminiConversation!(id,profile,!!memoryOff && memoryCompressor.isLoaded,activeName).catch(()=>false);
    opening=false;
    if(!current()) return false;
    if(!opened || closedWhileOpening) unavailable();
    else if (!connected) deadline=setTimeout(unavailable,20000);
    return current();
  }

  public async startSession(resumeLive=false): Promise<boolean> {
    if (this.startInFlightPromise) return this.startInFlightPromise;
    if (this.snapshot.sessionActive) return true;

    const myGen = this.snapshot.sessionGeneration + 1;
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

    // Bound preference lookup, permission, microphone and open IPC. Cancellation
    // settles callers even when the underlying OS promise never resolves.
    const cancelled=new Promise<false>(resolve=>{this.cancelOpening=()=>resolve(false)});
    const timeout=setTimeout(()=>{
      if(!this.isGenValid(myGen)) return;
      const live=!!this.liveStop || resumeLive;
      this.stopSession();
      this.setTemporaryHint((live?'Gemini Live':'Microfone')+' indisponível. Tempo esgotado. Tente novamente.');
    },20000);
    const opening = (async () => {
      const api = typeof window === 'undefined' ? undefined : window.electronAPI;
      let profile = vaults.active.vault_id;
      if(api?.voicePreferences || resumeLive) {
        const settings=await api?.voicePreferences?.().catch(()=>undefined);
        if(!this.isGenValid(myGen) || profile!==vaults.active.vault_id) {
          if(this.isGenValid(myGen)) this.stopSession();
          return false;
        }
        if (!settings || settings.geminiLive || resumeLive) {
          if (!settings?.geminiLive || !api?.openGeminiConversation || !api.onGeminiEvent || !api.geminiInput) {
            this.stopSession();
            this.setTemporaryHint('Gemini Live indisponível. Confira a seleção e tente novamente.',5000);
            return false;
          }
          this.streamService.stopCurrent();
          return this.startGemini(myGen,profile);
        }
      }
      let streamingStt = false;
      let previewTimer: ReturnType<typeof setTimeout> | undefined;
      const unsubscribe = vaults.subscribe(() => {
        if (!this.isGenValid(myGen) || profile === vaults.active.vault_id) return;
        this.speechEpoch++;
        this.previewId=undefined;
        if (streamingStt && (this.streamId || vaults.source!=='Voz')) this.stopSession();
        else profile = vaults.active.vault_id;
      });
      const unlisten = api?.onOrbSttPreview?.((id,text) => {
        if (this.isGenValid(myGen) && id === this.previewId && profile === vaults.active.vault_id &&
            (this.phase === 'capturing_speech' || this.phase === 'transcribing'))
          this.updateSnapshot({transcript:text,partialId:id});
      });
      this.releasePreview = () => { clearTimeout(previewTimer); unsubscribe(); unlisten?.(); };
      let first = true;
      let overlapping=false;
      const started = await this.recorder.startContinuousSession({
        streaming: () => !!this.streamId && this.isGenValid(myGen) && !this.streamService.awaitingDesktopApproval,
        onSpeechPcm: pcm => {
          if (!this.streamId || !this.isGenValid(myGen) || profile !== vaults.active.vault_id) return;
          api?.orbSttPcm?.(this.streamId,profile,pcm,first);
          first = false;
        },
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
          this.streamService.suspendVoiceVerification?.();
          const id = this.diagnosticId ??= crypto.randomUUID();
          api?.orbTrace?.(id,'fala.inicio');
          const epoch = ++this.speechEpoch;
          if (api?.orbSttPcm && !this.streamId && !this.streamService.awaitingDesktopApproval) {
            void api.voicePreferences?.().then(settings => {
              if (epoch !== this.speechEpoch || !this.isGenValid(myGen)) return;
              streamingStt = !!settings.streamingStt && !settings.live && !jarvisStreamService.getPendingSpeakerOnboarding();
              if (!streamingStt || this.streamService.awaitingDesktopApproval) return;
              this.previewId = this.streamId = id;
              first = true;
              clearTimeout(previewTimer);
              previewTimer = setTimeout(() => {
                if (this.isGenValid(myGen) && this.streamId === id && !this.snapshot.partialId &&
                    this.phase === 'capturing_speech') this.updateSnapshot({statusHint:'Sem prévia até agora'});
              }, 1500);
            }).catch(() => {});
          }
          this.audioGate.recordDiagnostic('speech_start', { outcome: 'capturing' });
          if (overlapping) return;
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
          // Acoustic evidence alone cannot cancel the playing answer.
          overlapping=true;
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
        // Local previews guide pause detection. Streaming captions are display-only.
        onDiscard: (issue='discarded',metrics) => {
          overlapping=false;
          if (this.isGenValid(myGen)) {
            traceCapture(this.diagnosticId,metrics,undefined,issue);
            this.streamService.suspendVoiceVerification?.();
            if (this.diagnosticId) api?.orbTrace?.(this.diagnosticId,'turno.cancelado');
            this.diagnosticId = this.previewId = undefined;
            this.speechEpoch++;
            if (this.streamId) api?.cancelOrbStt?.();
            this.streamId = undefined;
            this.audioGate.recordDiagnostic('vad_discard', { outcome: 'discarded' });
            if (this.phase === 'capturing_speech') {
              this.updateSnapshot({ phase: 'awaiting_speech', transcript: '' });
            }
          }
        },
        onSegmentReady: (wavBlob, durationMs, isBargeIn, speechEnd, metrics) => {
          if (!this.isGenValid(myGen)) return;
          overlapping=false;
          this.audioGate.recordDiagnostic('segment_ready', {
            speechMs: durationMs,
            audioMs: Math.max(0, Math.round((wavBlob.size - 44) / 32)),
            activeDb: metrics?.activeDb,
            snrOverAmbientDb: metrics?.snrOverAmbientDb,
          });
          this.speechEpoch++;
          const streamId = first ? undefined : this.streamId;
          const traceId = this.diagnosticId;
          if (traceId) {
            api?.orbTrace?.(traceId,'fala.fim',String(speechEnd ? Math.max(0,performance.now()-speechEnd) : 0));
            if (streamingStt && !streamId) api?.orbTrace?.(traceId,'stt.sem_stream');
          }
          this.diagnosticId = undefined;
          this.streamId = undefined;
          if (!enoughSpeech(metrics?.speechMs??durationMs)) {
            if (streamId) api?.cancelOrbStt?.();
            traceCapture(traceId,metrics,wavBlob,'insufficient');
            this.streamService.suspendVoiceVerification?.();
            if (this.phase==='capturing_speech') this.updateSnapshot({phase:'awaiting_speech',transcript:''});
            return;
          }
          void this.handleCapturedVoiceSegment(wavBlob, isBargeIn, myGen, speechEnd, metrics, streamId, traceId);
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

    const p=Promise.race([opening,cancelled]);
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
      clearTimeout(timeout);
      if (this.startInFlightPromise === p) {
        this.cancelOpening=undefined;
        this.startInFlightPromise = null;
      }
    }
  }

  public stopSession(): void {
    this.cancelOpening?.();
    this.cancelOpening=undefined;
    const stopLive=this.liveStop;
    this.liveStop=undefined;
    stopLive?.();
    if (this.diagnosticId && typeof window !== 'undefined') window.electronAPI?.orbTrace?.(this.diagnosticId,'turno.cancelado');
    this.diagnosticId = this.previewId = undefined;
    this.releasePreview?.();
    this.releasePreview = undefined;
    this.speechEpoch++;
    this.streamId = undefined;
    const nextGen = this.snapshot.sessionGeneration + 1;
    if (this.hintTimer) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    this.startInFlightPromise = null;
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
    if(this.streamService.awaitingDesktopApproval)return 0;
    this.speechEpoch++;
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
    this.speechEpoch++;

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
    streamId?: string,
    diagnosticId?: string,
  ): Promise<void> {
    if (!this.isGenValid(myGen)) return;
    const mark = (stage:string, value?:string) => {
      if (diagnosticId && typeof window !== 'undefined') window.electronAPI?.orbTrace?.(diagnosticId,stage,value);
    };

    // Separa detecção de som/fala de aceitação como pedido: descarta fundo/TV e eco antes de iniciar turno ou STT
    const preGate = this.audioGate.evaluatePreStt(metrics, wasBargeIn);
    traceCapture(diagnosticId,metrics,wavBlob,preGate.reason==='rejected_tts_echo'?'echo':undefined);
    if (streamId && (!preGate.acceptForStt || this.streamService.awaitingDesktopApproval))
      window.electronAPI?.cancelOrbStt?.();
    if (!preGate.acceptForStt) {
      this.streamService.suspendVoiceVerification?.();
      if (metrics?.startedDuringTts) mark('interrupcao.continuar','ruido');
      mark('turno.cancelado');
      if (this.snapshot.phase === 'capturing_speech') {
        this.updateSnapshot({ phase: 'awaiting_speech', transcript: '' });
      }
      return;
    }

    if(this.streamService.awaitingDesktopApproval){
      await this.streamService.streamAudioQuery(wavBlob,{}, {text:'',manualSession:true});
      return;
    }
    if (wasBargeIn && metrics) {
      const turn=this.streamService.turnNumber;
      const decision=await this.streamService.checkOverlap?.(wavBlob,metrics,streamId)
        .catch(()=>'sem_final') ?? 'incerta';
      if (!this.isGenValid(myGen) || turn!==this.streamService.turnNumber || this.streamService.awaitingDesktopApproval) return;
      const stop=['ordem','incisiva','repetida'].includes(decision);
      mark(stop?'interrupcao.parar':'interrupcao.continuar',decision);
      this.audioGate.recordBargeIn(stop);
      this.audioGate.recordDiagnostic(stop?'barge_in_confirmed':'barge_in_rejected',
        {outcome:stop?'accepted':'rejected',reason:decision});
      if (!stop) return;
      this.interruptCurrentTurn();
      if (decision==='ordem') {
        this.updateSnapshot({phase:'awaiting_speech',statusHint:null,transcript:''});
        return;
      }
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

    let hasTranscript=false;
    const finalAudioMs = Math.max(0, Math.round((wavBlob.size - 44) / 32));
    const finalEnteredAt = performance.now();
    this.audioGate.recordDiagnostic('whisper_enter', { kind: 'final', audioMs: finalAudioMs });

    try {
      const streamPromise = this.streamService.streamAudioQuery(
        wavBlob,
        {
          onTranscriptDetected: transcript => {
            if (!isTurnValid()) return;
            if (this.previewId === streamId) this.previewId = undefined;
            hasTranscript=true;
            mark('usuario.final',queryIdentity(transcript)?'[identidade local]':transcript);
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
            mark('audio.primeira_reproducao');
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
            if (trimmed) mark('jarvis.final',queryIdentity(resolvedQuery)?'[identidade local]':trimmed);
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
            mark('turno.erro');
            turnCompleted = true;
            const msg = typeof err === 'string' ? err : err?.message || 'Transcrição indisponível.';
            const isLocalWhisperErr = /whisper local indispon[ií]vel|nenhum [aá]udio foi enviado|timeout/i.test(msg);
            this.audioGate.recordDiagnostic('whisper_timeout', {
              kind: 'final',
              reason: isLocalWhisperErr ? 'whisper_unavailable_or_timeout' : 'turn_error',
              audioMs: finalAudioMs,
              durationMs: Math.round(performance.now() - finalEnteredAt),
            });
            if (streamId && !hasTranscript) {
              this.previewId=undefined;
              this.setTemporaryHint(transcriptionHint(msg),10000);
            } else if (isLocalWhisperErr) {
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
          streamId,
          diagnosticId,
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
