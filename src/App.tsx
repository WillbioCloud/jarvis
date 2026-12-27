import { createPortal } from 'react-dom';
import { useHudHost } from './components/useHudHost';
import { useHudDictation } from './components/useHudDictation';
import { readAttachment, type ChatAttachment } from './services/chatAttachment';
import { memoryCompressor as startupMemory } from './services/memoryCompressor';
import { vaults } from './services/vaults';
import { decision, routes, startupGreeting } from './services/memoryFirst';
import React, { useState, useEffect, useRef, useCallback, useSyncExternalStore } from 'react';
import {
  Terminal, X, Cpu, Square, CheckCircle2,
  Database, RefreshCw, Trash2, ChevronDown, ChevronUp, AlertCircle,
} from 'lucide-react';
import { jarvisStreamService, AgentStep } from './services/geminiStream';
import type { PendingReminderDraft } from './services/reminderParser';
import { voiceRecorder } from './services/voiceRecorder';
import { wakeWordService } from './services/wakeWordService';
import { chatHistoryService } from './services/chatHistoryService';
import { JarvisOrb } from './components/JarvisOrb';
import { Agenda } from './components/HudTools';
import { OrbBar } from './components/OrbBar';
import { orbSessionController } from './services/orbSessionController';
import { hudResult } from './services/hudResult';
import { VaultPanel } from './components/VaultPanel';
import { Hud, Reactor, SymbolIcon, type HudPanel } from './components/Hud';
import { safeImage, type HudMedia } from './components/HudStage';
import { cleanTranscript, useHudTranscript } from './components/useHudTranscript';
import { KnowledgeGraphView } from './components/KnowledgeGraphView';
import { NotesEditor } from './components/NotesEditor';
import { ImagePanel } from './components/ImagePanel';
import { backgroundTaskRunner } from './services/backgroundTaskRunner';

type AssistantState = 'idle' | 'listening' | 'thinking' | 'speaking';
type AppMode = 'hud' | 'orb' | 'stage';

interface Message {
  id: string;
  source?: 'voice' | 'text';
  sender: 'user' | 'jarvis' | 'system';
  text: string;
  toolUsed?: string;
  images?: string[];
  steps?: AgentStep[];
  timestamp: string;
  createdAt?: number;
}

function StepsTracker({ steps, isLive }: { steps: AgentStep[]; isLive?: boolean }) {
  const [expanded, setExpanded] = useState(isLive ?? false);
  if (!steps || steps.length === 0) return null;

  const isAnyRunning = steps.some(s => s.status === 'running');
  const hasError = steps.some(s => s.status === 'error');
  const activeStep = steps.find(s => s.status === 'running') || steps[steps.length - 1];

  return (
    <div className="hud-steps mt-2 rounded-md border overflow-hidden text-xs">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-2 py-1 select-none"
      >
        <div className="flex items-center gap-2">
          {isAnyRunning ? (
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-400" />
            </span>
          ) : hasError ? (
            <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          )}
          <span className="text-[11px] font-semibold text-cyan-200">
            {isAnyRunning ? (activeStep?.label || 'Processando raciocínio...') : `${steps.length} etapa${steps.length > 1 ? 's' : ''} executada${steps.length > 1 ? 's' : ''}`}
          </span>
        </div>
        <div className="flex items-center gap-1 text-[10px] text-slate-400">
          <span>{expanded ? 'Ocultar' : 'Detalhes'}</span>
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </div>
      </button>

      {expanded && (
        <div className="px-3 py-2 space-y-1.5 border-t border-cyan-500/15 bg-slate-950/80">
          {steps.map((st, idx) => (
            <div key={st.id || idx} className="flex items-start gap-2 text-[11px] font-mono leading-tight">
              <div className="mt-0.5 shrink-0">
                {st.status === 'running' ? (
                  <span className="inline-block w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                ) : st.status === 'error' ? (
                  <AlertCircle className="w-3 h-3 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                )}
              </div>
              <div className="flex-1">
                <span className={st.status === 'running' ? 'text-amber-200 font-semibold' : st.status === 'error' ? 'text-rose-300' : 'text-slate-300'}>
                  {st.label}
                </span>
                {st.detail && (
                  <p className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                    {st.detail}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [mode, setMode] = useState<AppMode>('orb');
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState<Message[]>(() => {
    const saved = chatHistoryService.loadMessages();
    if (saved && saved.length > 0) {
      return saved;
    }
    return [
      {
        id: 'init-1',
        sender: 'jarvis',
        text: 'Olá! Sou o JARVIS. Pressione Ctrl+Shift+V para falar comigo ou Ctrl+Shift+Espaço para o HUD. Agora posso abrir aplicativos (Chrome, etc.), gerenciar pastas e arquivos, consultar o relógio exato e pesquisar na internet em tempo real.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        createdAt: Date.now(),
      },
    ];
  });
  const [daysRemaining, setDaysRemaining] = useState<number>(() => chatHistoryService.getDaysRemaining());
  const [isNearExpiration, setIsNearExpiration] = useState<boolean>(() => chatHistoryService.isNearExpiration());
  const [assistantState, setAssistantState] = useState<AssistantState>('idle');
  const [isVoiceRecording, setIsVoiceRecording] = useState(false);
  const [isTestingVoice, setIsTestingVoice] = useState(false);
  const [micVolume, setMicVolume] = useState(0);
  const [orbIntensity, setOrbIntensity] = useState(10);
  const [liveStreamText, setLiveStreamText] = useState('');
  const [activeTab, setActiveTab] = useState<HudPanel>('chat');
  const [settingsInitialTab, setSettingsInitialTab] = useState<'Voz' | undefined>(undefined);
  const [media, setMedia] = useState<HudMedia | null>(null);
  const selectPanel = useCallback((next: HudPanel) => {
    if (next !== 'memory') setSettingsInitialTab(undefined);
    setMedia(null);
    setActiveTab(next);
  }, []);
  const hud = useHudHost(activeTab, selectPanel);
  const hudVisible = Boolean(hud.container) || mode === 'hud';
  const hudOpenRef = useRef(hudVisible);
  hudOpenRef.current = hudVisible;
  const { caption, reset: clearTranscript } = useHudTranscript();
  const [reminders, setReminders] = useState<any[]>([]);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [isNotesPanelOpen, setIsNotesPanelOpen] = useState(false);
  const [foundImages, setFoundImages] = useState<{ url: string }[]>([]);
  const [lastImageQuery, setLastImageQuery] = useState('');
  const [isImagePanelOpen, setIsImagePanelOpen] = useState(false);
  const [isApinexQuotaExhausted, setIsApinexQuotaExhausted] = useState(false);
  const [apinexClaimUrl, setApinexClaimUrl] = useState<string>('');
  const [ownerVoiceConfirmPending, setOwnerVoiceConfirmPending] = useState(false);
  const [capturedSelection, setCapturedSelection] = useState<{ text: string; windowTitle: string; charCount: number } | null>(null);
  const [pendingReminderDraft, setPendingReminderDraft] = useState<PendingReminderDraft | null>(() =>
    jarvisStreamService.getPendingReminderDraft()
  );
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const liveStepsRef = useRef<AgentStep[]>([]);
  const pendingImagesRef = useRef<string[]>([]);
  useSyncExternalStore(vaults.subscribe,()=>vaults.revision);
  const requestInFlight=useSyncExternalStore(jarvisStreamService.subscribeActivity,()=>jarvisStreamService.isTurnInFlight);
  const hasRunningTasks = useSyncExternalStore(
    backgroundTaskRunner.subscribe,
    backgroundTaskRunner.getHasRunningTasks,
    backgroundTaskRunner.getHasRunningTasks
  );
  const orbSession = useSyncExternalStore(
    orbSessionController.subscribe,
    orbSessionController.getSnapshot,
    orbSessionController.getSnapshot
  );

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const orbInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [notice, setNotice] = useState('');
  const reading = useRef(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const draftVersion = useRef(0);
  const dictation = useHudDictation(text => {
    setPrompt(previous => previous ? previous.trimEnd() + ' ' + text : text);
    inputRef.current?.focus();
  }, setNotice);
  const dictating = dictation.phase !== 'idle';

  // Refs de sincronização imediata para evitar staleness em callbacks assíncronos
  const modeRef = useRef<AppMode>(mode);
  modeRef.current = mode;
  const assistantStateRef = useRef<AssistantState>(assistantState);
  assistantStateRef.current = assistantState;
  const startVoiceListeningRef = useRef<(isInterruption?: boolean) => Promise<void>>(() => Promise.resolve());
  const handleSubmitRef = useRef<(customQuery?: string) => Promise<void>>(() => Promise.resolve());
  const lastJarvisAnswerRef = useRef<string>('');
  const turnActiveRef = useRef(false);
  const skipNextHistoryPersistRef = useRef(false);

  // Auto-scroll exclusivamente interno ao contêiner de mensagens (evita empurrar ou levantar o header do HUD!)
  useEffect(() => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTo({
        top: messagesContainerRef.current.scrollHeight,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
  }, [messages, liveStreamText, hud.container, activeTab]);

  // Ao redimensionar, acompanhe a última mensagem sem tirar o leitor do histórico.
  useEffect(() => {
    const list = messagesContainerRef.current;
    if (!list) return;
    let follow = true;
    const remember = () => { follow = list.scrollHeight - list.scrollTop - list.clientHeight < 8; };
    const view = list.ownerDocument.defaultView;
    if (view === null) return;
    const observer = new view.ResizeObserver(() => {
      if (follow) list.scrollTo({ top: list.scrollHeight, behavior: 'instant' });
    });
    list.addEventListener('scrollend', remember);
    observer.observe(list);
    return () => {
      list.removeEventListener('scrollend', remember);
      observer.disconnect();
    };
  }, [hud.container, activeTab]);

  useEffect(() => {
    const reset = () => {
      draftVersion.current++;
      setActiveTab('chat');
      setIsNotesPanelOpen(false);
      setIsNotesOpen(false);
      dictation.cancel();
      setFile(undefined);
      setNotice('');
      if (orbSessionController.sessionActive && vaults.source!=='Voz') orbSessionController.stopSession();
      liveStepsRef.current = [];
      setLiveSteps([]);
      pendingImagesRef.current = [];
      turnActiveRef.current = false;
      setAssistantState('idle');
      skipNextHistoryPersistRef.current = true;
      setMessages(chatHistoryService.loadMessages());
      setLiveStreamText('');
      setPrompt('');
      setMedia(null);
      clearTranscript();
    };
    window.addEventListener('jarvis:vault',reset);
    return () => window.removeEventListener('jarvis:vault',reset);
  }, []);

  // Persistência contínua do histórico de mensagens no armazenamento local
  useEffect(() => {
    if (skipNextHistoryPersistRef.current) {
      skipNextHistoryPersistRef.current = false;
      return;
    }
    chatHistoryService.saveMessages(messages as any);
  }, [messages]);

  // Sincronização reativa quando o Orb grava explicitamente no chat ativo do HUD
  useEffect(() => {
    const syncFromExternalWrite = () => {
      const fresh = chatHistoryService.loadMessages();
      skipNextHistoryPersistRef.current = true;
      setMessages(fresh as any);
    };
    window.addEventListener('jarvis:chat-history-updated', syncFromExternalWrite);
    return () => window.removeEventListener('jarvis:chat-history-updated', syncFromExternalWrite);
  }, []);

  // Monitoramento e sincronização em tempo real do ciclo de vida de memória (30 dias)
  useEffect(() => {
    const refreshMemoryState = () => {
      setDaysRemaining(chatHistoryService.getDaysRemaining());
      setIsNearExpiration(chatHistoryService.isNearExpiration());
      const fresh = chatHistoryService.loadMessages();
      if (fresh && fresh.length > 0) {
        setMessages(fresh);
      }
    };

    const unsubscribe = chatHistoryService.subscribe(() => {
      setDaysRemaining(chatHistoryService.getDaysRemaining());
      setIsNearExpiration(chatHistoryService.isNearExpiration());
    });

    window.addEventListener('jarvis:memory-updated', refreshMemoryState);

    let cleanupIpc: (() => void) | undefined;
    if (window.electronAPI?.onMemoryExpirationWarning) {
      cleanupIpc = window.electronAPI.onMemoryExpirationWarning(() => {
        refreshMemoryState();
      });
    }

    return () => {
      unsubscribe();
      window.removeEventListener('jarvis:memory-updated', refreshMemoryState);
      if (cleanupIpc) cleanupIpc();
    };
  }, []);

  // Monitoramento de esgotamento de cota da Apinex (Etapa 4.3.B1 / 4.4.D4)
  useEffect(() => {
    window.electronAPI?.getConfig?.().then((cfg) => {
      if (cfg?.apinexClaimUrl) setApinexClaimUrl(cfg.apinexClaimUrl);
    });

    const handleApinexQuota = () => {
      console.log('[UI] Apinex sem cota hoje: exibindo aviso para resgate no site.');
      setIsApinexQuotaExhausted(true);
    };

    window.addEventListener('jarvis:apinex-quota-exhausted', handleApinexQuota);
    const handleTtsCriticalError = (e: any) => {
      const errMsg = e?.detail?.message;
      if (!errMsg || !isTestingVoice || orbSessionController.sessionActive || !hudOpenRef.current) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `tts-err-${Date.now()}`,
          sender: 'system',
          text: errMsg,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          createdAt: Date.now(),
        },
      ]);
    };
    window.addEventListener('jarvis:tts-critical-error', handleTtsCriticalError);
    const handleOwnerVoiceConfirmReq = () => setOwnerVoiceConfirmPending(true);
    const handleOwnerVoiceConfirmed = () => setOwnerVoiceConfirmPending(false);
    window.addEventListener('jarvis:owner-voice-confirm-request', handleOwnerVoiceConfirmReq);
    window.addEventListener('jarvis:owner-voice-confirmed', handleOwnerVoiceConfirmed);
    let cleanupIpc: (() => void) | undefined;
    if (window.electronAPI?.onApinexQuotaExhausted) {
      cleanupIpc = window.electronAPI.onApinexQuotaExhausted(handleApinexQuota);
    }
    return () => {
      window.removeEventListener('jarvis:apinex-quota-exhausted', handleApinexQuota);
      window.removeEventListener('jarvis:tts-critical-error', handleTtsCriticalError);
      window.removeEventListener('jarvis:owner-voice-confirm-request', handleOwnerVoiceConfirmReq);
      window.removeEventListener('jarvis:owner-voice-confirmed', handleOwnerVoiceConfirmed);
      cleanupIpc?.();
    };
  }, [isTestingVoice]);

  // Monitoramento e Alerta Proativo de Queda de Internet / Modo Sobrevivência (Etapa 10)
  useEffect(() => {
    if (!window.electronAPI?.onOfflineSurvivalMode) return;
    const cleanup = window.electronAPI.onOfflineSurvivalMode((data: any) => {
      const rec = data?.recommendation || 'Senhor, perdemos a conexão com a internet e ativei meus motores locais de contingência.';
      setMessages((prev) => [
        ...prev,
        {
          id: `sys-offline-${Date.now()}`,
          sender: 'jarvis',
          text: `⚠️ [MODO DE CONTINGÊNCIA OFFLINE ATIVADO]\n\n${rec}`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          createdAt: Date.now(),
        },
      ]);
      // Dispara fala vocal local de contingência
      jarvisStreamService.speakTextFallback(rec).catch(() => {});
    });
    return () => cleanup?.();
  }, []);

  // Assinatura de conclusão de tarefas em 2º plano (Etapa 11 — exibe entrega no chat/HUD mesmo após fim do modo pensando)
  useEffect(() => {
    const unsubscribeCompleted = backgroundTaskRunner.onTaskCompleted((completedTask) => {
      const deliveryText =
        completedTask.finalSummary?.trim() ||
        `Concluí a tarefa em segundo plano "${completedTask.goal}", senhor.`;
      setMessages((prev) => [
        ...prev,
        {
          id: `bg-complete-${completedTask.id}-${Date.now()}`,
          sender: 'jarvis',
          text: deliveryText,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          createdAt: Date.now(),
        },
      ]);
    });
    return () => unsubscribeCompleted();
  }, []);

  const handleExtendMemory = useCallback(() => {
    chatHistoryService.extend30Days();
    setDaysRemaining(30);
    setIsNearExpiration(false);
    setMessages((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}`,
        sender: 'jarvis',
        text: 'Ciclo de memória de conversas renovado por mais 30 dias com sucesso, senhor. Todo o histórico e átomos neurais continuam preservados.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        createdAt: Date.now(),
      },
    ]);
  }, []);

  const handlePurgeMemory = useCallback(() => {
    chatHistoryService.purgeOldHistory();
    setDaysRemaining(30);
    setIsNearExpiration(false);
    setMessages([
      {
        id: `init-${Date.now()}`,
        sender: 'jarvis',
        text: 'Histórico de mensagens de conversa limpo conforme solicitado. Seus conhecimentos essenciais, preferências e regras continuam preservados no grafo neural permanente.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        createdAt: Date.now(),
      },
    ]);
  }, []);

  // Sincroniza modo da aplicação com o controlador de sessão do Orb (garante microfone desligado quando Orb desligado)
  useEffect(() => {
    orbSessionController.syncAppMode(mode);
  }, [mode]);

  // Os eventos de voz ficam no snapshot do Orb, inclusive enquanto o HUD está aberto.
  // Sincroniza assistantState visual com a fase da sessão do Orb quando no modo Orb
  const orbWasActive = useRef(false);
  useEffect(() => {
    const ended=orbWasActive.current && !orbSession.sessionActive;
    orbWasActive.current=orbSession.sessionActive;
    if (ended && !jarvisStreamService.isTurnInFlight) turnActiveRef.current=false;
    if (mode !== 'orb' && !orbSession.sessionActive) {
      if ((ended || assistantStateRef.current === 'listening') && !isRecordingOrStartingRef.current &&
          !jarvisStreamService.isTurnInFlight) setAssistantState('idle');
      return;
    }
    if (orbSession.phase === 'speaking') {
      setAssistantState('speaking');
    } else if (orbSession.phase === 'thinking' || orbSession.phase === 'transcribing') {
      setAssistantState('thinking');
    } else if (orbSession.sessionActive && orbSession.phase !== 'opening') {
      setAssistantState('listening');
    } else {
      setAssistantState('idle');
    }
  }, [mode, orbSession.phase, orbSession.sessionActive]);

  // Listener para teclas globais na janela (Esc fecha janela ou encerra sessão/gravação ativa)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (dictation.isActive()) {
          dictation.cancel();
        } else if (modeRef.current === 'orb' && orbSessionController.sessionActive) {
          orbSessionController.stopSession();
        } else if (isVoiceRecording) {
          cancelVoiceListening(true);
        } else if (window.electronAPI) {
          window.electronAPI.hideWindow();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isVoiceRecording]);

  // Sincronização de modo com o Electron (HUD vs Orb)
  useEffect(() => {
    if (window.electronAPI) {
      const cleanupMode = window.electronAPI.onSetMode((newMode) => {
        if (newMode === 'hud') {
          hud.show();
          return;
        }
        setMode(newMode);
        modeRef.current = newMode;
      });
      return cleanupMode;
    }
  }, [hud.show]);

  // Foco automático no input e gerenciamento de segundo plano (preventScroll evita qualquer deslocamento)
  useEffect(() => {
    if (window.electronAPI) {
      const cleanup = window.electronAPI.onWindowStateChange((visible) => {
        if (visible) {
          if (modeRef.current === 'hud' && !isVoiceRecording) {
            setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 100);
          } else if (modeRef.current === 'orb') {
            setTimeout(() => orbInputRef.current?.focus({ preventScroll: true }), 80);
          }
        } else {
          clearTranscript();
          dictation.cancel();
          if (orbSessionController.sessionActive) return;
          if (assistantStateRef.current !== 'speaking' && assistantStateRef.current !== 'thinking') {
            jarvisStreamService.stopCurrent();
            voiceRecorder.cancel();
            isRecordingOrStartingRef.current = false;
            setIsVoiceRecording(false);
            setAssistantState('idle');
            if (modeRef.current !== 'orb') {
              wakeWordService.resume();
            }
          }
        }
      });
      return cleanup;
    }
  }, [isVoiceRecording]);


  // Loop de animação do Orbe 3D exclusivamente no modo 'stage' (suspenso no 'orb' barra e no 'hud')
  useEffect(() => {
    if (mode !== 'stage') return;
    let animId: number;
    const updateVisualizer = () => {
      if (assistantState === 'speaking') {
        const data = jarvisStreamService.getAudioPlayer().getVisualizerData();
        if (data.length > 0) {
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = sum / data.length;
          setOrbIntensity(Math.min(100, Math.round((avg / 255) * 100 * 2.5)));
        } else {
          const fake = Math.sin(Date.now() / 120) * 30 + 40;
          setOrbIntensity(fake);
        }
      } else if (assistantState === 'listening') {
        setOrbIntensity(micVolume > 4 ? Math.min(100, Math.round(micVolume * 1.3)) : Math.sin(Date.now() / 400) * 4 + 10);
      } else if (assistantState === 'thinking') {
        setOrbIntensity(Math.sin(Date.now() / 150) * 20 + 35);
      } else {
        setOrbIntensity(Math.sin(Date.now() / 500) * 6 + 10);
      }
      animId = requestAnimationFrame(updateVisualizer);
    };

    animId = requestAnimationFrame(updateVisualizer);
    return () => cancelAnimationFrame(animId);
  }, [assistantState, micVolume, mode]);

  const isProcessingVoiceRef = useRef(false);
  const isRecordingOrStartingRef = useRef(false);
  const approvalRecordingRef = useRef(0);

  // Pipeline de voz desacoplado do ciclo de gravação
  const runVoicePipeline = useCallback(async (
    blob: Blob | null,
    wake?: Parameters<typeof jarvisStreamService.streamAudioQuery>[2],
  ) => {
    turnActiveRef.current = true;
    try {
      await jarvisStreamService.streamAudioQuery(blob, {
      onAudioStart: () => {
        setAssistantState('speaking');
      },
      onAudioEnd: () => {
        // Se o turno ainda está em execução (ex: intro terminou, mas a resposta real
        // ainda vem via WebSocket ou ReAct Step 2), retorna o Orbe para amarelo ('thinking')
        if (turnActiveRef.current) {
          console.log('[Turn] Intro terminou, aguardando resposta real...');
          setAssistantState('thinking');
          return;
        }

        setAssistantState('idle');
        if (modeRef.current !== 'orb') {
          wakeWordService.openActiveConversationWindow(18000);
        }
      },
      onComplete: () => { turnActiveRef.current = false; },
      onError: () => {
        turnActiveRef.current = false;
        setAssistantState('idle');
      },
    }, wake);
    } finally {
      turnActiveRef.current = false;
      if (!orbSessionController.sessionActive && !jarvisStreamService.isTurnInFlight &&
          !jarvisStreamService.approvalPlaybackActive && !isRecordingOrStartingRef.current) setAssistantState('idle');
    }
  }, []);

  // Cancela a escuta de voz
  const cancelVoiceListening = useCallback(
    (resumePending = false) => {
      approvalRecordingRef.current = 0;
      clearTranscript();
      isRecordingOrStartingRef.current = false;
      isProcessingVoiceRef.current = false;
      if (!orbSessionController.sessionActive) {
        voiceRecorder.cancel();
      }
      setIsVoiceRecording(false);
      setMicVolume(0);
      if (!orbSessionController.sessionActive) {
        wakeWordService.resume();
      }

      if (resumePending && jarvisStreamService.hasPending()) {
        setAssistantState('thinking');
        runVoicePipeline(null);
        return;
      }

      liveStepsRef.current = [];
      setLiveSteps([]);
      setAssistantState('idle');
    },
    [runVoicePipeline]
  );

  // Para a gravação e envia o áudio para o Jarvis
  const stopAndSendVoice = useCallback(async (manual = true) => {
    isRecordingOrStartingRef.current = false;
    if (isProcessingVoiceRef.current) return;
    const approvalId = approvalRecordingRef.current;
    approvalRecordingRef.current = 0;
    isProcessingVoiceRef.current = true;
    let blob: Blob | null = null;
    try {
      setIsVoiceRecording(false);
      setAssistantState('thinking');
      setLiveStreamText('');
      blob = await voiceRecorder.stop(manual);
      setMicVolume(0);
    } catch {
      voiceRecorder.cancel();
      setAssistantState('idle');
      return;
    } finally {
      isProcessingVoiceRef.current = false;
    }
    const hasBlob = !!blob && blob.size >= 500;
    if (approvalId) {
      // Never turn a late answer to a dismissed card into a new user request.
      try {
        if (jarvisStreamService.readyApprovalId === approvalId)
          await jarvisStreamService.streamAudioQuery(hasBlob ? blob : null, {});
      } finally {
        if (!orbSessionController.sessionActive && !isRecordingOrStartingRef.current) setAssistantState('idle');
      }
      return;
    }
    if (!hasBlob && !jarvisStreamService.hasPending()) {
      setAssistantState('idle');
      return;
    }
    await runVoicePipeline(hasBlob ? blob : null);
  }, [runVoicePipeline]);

  // A typed request and a spoken request use the same approval card in HUD and orb.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = jarvisStreamService.onApprovalListening(id => {
      clearTimeout(timer);
      if (!id) {
        if (approvalRecordingRef.current) cancelVoiceListening();
        return;
      }
      // The continuous orb session already captures its own voice segments.
      const listen = () => {
        if (jarvisStreamService.readyApprovalId !== id || orbSessionController.sessionActive) return;
        if (jarvisStreamService.approvalPlaybackActive || isProcessingVoiceRef.current) {
          timer = setTimeout(listen, 250);
          return;
        }
        void startVoiceListeningRef.current(false);
      };
      timer = setTimeout(listen, 250);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [cancelVoiceListening]);

  const startVoiceListening = useCallback(async (isInterruption = false) => {
    if (wakeWordService.enrollingVoice || orbSessionController.sessionActive || dictation.isActive()) return;
    // Checagem síncrona rigorosa para impedir múltiplos disparos concorrentes
    if (isRecordingOrStartingRef.current || isProcessingVoiceRef.current) return;
    if (jarvisStreamService.awaitingDesktopApproval &&
        (!jarvisStreamService.readyApprovalId || jarvisStreamService.approvalPlaybackActive)) return;
    approvalRecordingRef.current = jarvisStreamService.readyApprovalId;
    isRecordingOrStartingRef.current = true;
    if (!approvalRecordingRef.current && !await jarvisStreamService.traditionalVoiceAllowed()) {
      if (!isRecordingOrStartingRef.current) return;
      isRecordingOrStartingRef.current=false;
      if (!dictation.isActive() && !orbSessionController.sessionActive) await orbSessionController.startSession(true);
      return;
    }
    if (!isRecordingOrStartingRef.current || orbSessionController.sessionActive || dictation.isActive()) {
      isRecordingOrStartingRef.current=false;
      return;
    }

    if (assistantStateRef.current === 'speaking' || isInterruption) {
      jarvisStreamService.registerInterruption();
    } else if (assistantStateRef.current === 'thinking') {
      if (!jarvisStreamService.awaitingDesktopApproval && !jarvisStreamService.canAccumulate()) {
        isRecordingOrStartingRef.current = false;
        return;
      }
      // acumulando: NÃO registrar interrupção
    }
    if(!jarvisStreamService.awaitingDesktopApproval)jarvisStreamService.stopCurrent(); // mantém como está; aborta o turno em voo sem apagar segments
    wakeWordService.pause();

    clearTranscript();
    setAssistantState('listening');
    setIsVoiceRecording(true);
    setMicVolume(0);

    const started = await voiceRecorder.start({
      onVolume: (vol) => {
        setMicVolume(vol);
        setOrbIntensity(Math.min(100, Math.max(16, vol * 1.8)));
      },
      onSilenceDetected: () => {
        stopAndSendVoice(false);
      },
      onNoSpeech: () => {
        stopAndSendVoice(false);
      },
      onError: (err) => {
        console.warn('Erro ao acessar microfone:', err);
        approvalRecordingRef.current = 0;
        isRecordingOrStartingRef.current = false;
        setIsVoiceRecording(false);
        setAssistantState('idle');
        wakeWordService.resume();
      },
    });

    if (!started) {
      approvalRecordingRef.current = 0;
      isRecordingOrStartingRef.current = false;
      setIsVoiceRecording(false);
      setAssistantState('idle');
      wakeWordService.resume();
    }
  }, [stopAndSendVoice]);

  // Sincroniza ref para chamadas circulares seguras
  useEffect(() => {
    startVoiceListeningRef.current = startVoiceListening;
  }, [startVoiceListening]);

  // Listener para o comando de atalho de voz (Ctrl+Shift+V ou Alt+Espaço)
  useEffect(() => {
    if (window.electronAPI) {
      const cleanup = window.electronAPI.onStartListening(() => {
        if (wakeWordService.enrollingVoice) return;
        const wasInOtherMode = modeRef.current !== 'orb';
        wakeWordService.setOrbModeSuspended(true);
        dictation.cancel();
        setMode('orb');
        modeRef.current = 'orb';
        if (isRecordingOrStartingRef.current) cancelVoiceListening();
        if (wasInOtherMode && orbSessionController.sessionActive) {
          return;
        }
        void orbSessionController.toggleSession();
      });
      return cleanup;
    }
  }, []);

  // Sincronização automática do Sentinela de Voz ("Jarvis") com o ciclo de vida do assistente (apenas fora do modo Orb)
  useEffect(() => {
    wakeWordService.isAssistantSpeaking = assistantState === 'speaking';

    if (mode === 'orb' || orbSession.sessionActive) {
      wakeWordService.pause();
      return;
    }

    if (isVoiceRecording || assistantState === 'listening') {
      wakeWordService.pause();
    } else if (assistantState === 'idle' || assistantState === 'speaking') {
      wakeWordService.resume();
    }
  }, [assistantState, isVoiceRecording, mode, orbSession.sessionActive]);

  // Watchdog do sentinela de wake word (nunca reativa microfone no modo Orb ou durante sessão manual)
  useEffect(() => {
    const interval = setInterval(() => {
      if (
        modeRef.current !== 'orb' &&
        !orbSessionController.sessionActive &&
        assistantStateRef.current === 'idle' &&
        !isVoiceRecording
      ) {
        wakeWordService.healthCheck();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [isVoiceRecording]);

  // Sentinela de Palavra de Ativação 'Jarvis' em Segundo Plano (fora do modo Orb desligado)
  useEffect(() => {
    wakeWordService.init({
      interruptionTurn: () =>
        !wakeWordService.greetingProtected &&
        (assistantStateRef.current === 'speaking' || assistantStateRef.current === 'thinking')
          ? jarvisStreamService.turnNumber
          : undefined,
      onCorrection: (text,auth,turn) => {
        if (orbSessionController.sessionActive || dictation.isActive() || wakeWordService.greetingProtected || turn !== jarvisStreamService.turnNumber || isRecordingOrStartingRef.current) return;
        const normalize = (s:string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
        if (normalize(jarvisStreamService.audibleText).includes(normalize(text))) return;
        jarvisStreamService.registerInterruption();
        wakeWordService.pause();
        setAssistantState('thinking');
        void runVoicePipeline(null,{text,auth});
      },
      registeringVoice: () => !!jarvisStreamService.getPendingSpeakerOnboarding(),
      cancelRegistration: () => jarvisStreamService.clearPendingSpeakerOnboarding(),
      onWakeDetected: async (commandRemainder, auth, sample) => {
        if (wakeWordService.greetingProtected || orbSessionController.sessionActive || dictation.isActive()) return;
        console.log(`[Jarvis Wake] Palavra-chave detectada! Ordem: ${commandRemainder ? `${commandRemainder.length} chars` : '0 chars'}`);
        const wasSpeaking = assistantStateRef.current === 'speaking';
        if (wasSpeaking) {
          jarvisStreamService.registerInterruption();
        }

        // 1. Trazer janela ao foco + modo Orb
        const bringToFront = async () => {
          if (window.electronAPI) {
            window.electronAPI.showWindow();
            window.electronAPI.setWindowMode('orb');
          }
          setMode('orb');
          modeRef.current = 'orb';
        };
        bringToFront();

        // 2. Pausar o sentinela (estamos ativando a escuta)
        setAssistantState('listening');
        wakeWordService.pause();

        const generation=orbSessionController.getSnapshot().sessionGeneration;
        const traditional=await jarvisStreamService.traditionalVoiceAllowed();
        if (generation!==orbSessionController.getSnapshot().sessionGeneration ||
            modeRef.current!=='orb' || dictation.isActive() || isRecordingOrStartingRef.current) return;
        if (!traditional) {
          // A wake transcript is never a verified turn in the new session.
          await orbSessionController.startSession(true);
          return;
        }
        // 4. Se o usuário falou uma ordem completa junto ("Jarvis, que horas são"), processa direto
        if (commandRemainder && commandRemainder.trim().length >= 2) {
          const session=startupMemory.inventory().version.session;
          setTimeout(() => {
            if (startupMemory.inventory().version.session!==session ||
                generation!==orbSessionController.getSnapshot().sessionGeneration || dictation.isActive()) return;
            setAssistantState('thinking');
            void runVoicePipeline(null, {text:commandRemainder.trim(), auth, sample});
          }, 400);
          return;
        }

        // Se só falou o nome, aguarda a continuação.
        setTimeout(() => {
          if (generation===orbSessionController.getSnapshot().sessionGeneration) startVoiceListeningRef.current(wasSpeaking);
        }, 900);
      },
      onAmbientDoubtDetected: async (doubtText) => {
        if (!await jarvisStreamService.traditionalVoiceAllowed()) return;
        if (wakeWordService.greetingProtected || orbSessionController.sessionActive || dictation.isActive()) return;
        console.log(`[Ambiente] Dúvida detectada (${doubtText ? doubtText.length : 0} chars)`);
        // Só oferece se não estiver em escuta ativa nem falando
        if (isVoiceRecording || assistantStateRef.current === 'speaking' || assistantStateRef.current === 'listening') return;

        jarvisStreamService.setPendingDoubt(doubtText);

        (async () => {
          if (window.electronAPI) {
            window.electronAPI.showWindow();
            window.electronAPI.setWindowMode('orb');
          }
          setMode('orb');
          modeRef.current = 'orb';
          setAssistantState('speaking');

          // Fala proativa curta (não usa o pipeline principal — apenas TTS)
          const offerMsg = `Perdão pela intromissão, senhor, mas ouvi sua dúvida. Se quiser, posso responder isso para o senhor.`;
          try {
            await jarvisStreamService.speakTextFallback(offerMsg);
          } catch {}
          setAssistantState('idle');
          // Abre o mic automaticamente para o usuário confirmar
          setTimeout(() => {
            if (modeRef.current === 'orb' && !isRecordingOrStartingRef.current) {
              startVoiceListeningRef.current(false);
            }
          }, 600);
        })();
      },
    });

    return () => {
      wakeWordService.stop();
    };
  }, []);

  // Envio de mensagem de texto tradicional
  const handleSubmit = useCallback(async (customQuery?: string) => {
    const system = customQuery?.startsWith('[SISTEMA:');
    const orb = orbSessionController.getSnapshot();
    if (dictation.isActive() || (system && (orb.sessionActive || turnActiveRef.current))) return;
    const attachment = customQuery ? undefined : file;
    const text = (customQuery ?? prompt).trim();
    if ((!text && !attachment) || reading.current) return;
    const query = text || (orb.sessionActive
      ? 'Aqui está o anexo solicitado. Retome o pedido anterior e responda com base no conteúdo.'
      : 'Analise o conteúdo do anexo.');
    const version = draftVersion.current;
    let content: ChatAttachment | undefined;
    setNotice('');
    if (attachment) {
      reading.current = true;
      setLoadingFile(true);
      try {
        content = await readAttachment(attachment);
      } catch (err) {
        if (version === draftVersion.current) setNotice('Não foi possível ler o arquivo. ' +
          (err instanceof Error && err.constructor === Error ? err.message : 'Confira o formato e a codificação UTF-8.'));
        return;
      } finally {
        reading.current = false;
        setLoadingFile(false);
      }
      if (version !== draftVersion.current) return;
      if (orb.sessionGeneration !== orbSessionController.getSnapshot().sessionGeneration || !hudOpenRef.current) {
        setNotice('A sessão mudou. Revise o anexo e envie novamente.');
        return;
      }
      setFile(undefined);
    }
    if (!customQuery) setPrompt('');
    if (!system) {
      const now = Date.now();
      const userMessage: Message = {
        id: 'usr-' + now, createdAt: now, sender: 'user',
        text: [text, attachment?.name].filter(Boolean).join('\n'),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages(prev => [...prev, userMessage]);
    }
    clearTranscript();
    if (orb.sessionActive && (content || !jarvisStreamService.isHudRequest(query))) {
      await orbSessionController.submitText(query, content);
      return;
    }
    turnActiveRef.current = true;

    if (!orb.sessionActive && assistantStateRef.current === 'speaking') {
      jarvisStreamService.registerInterruption();
    }

    if (isVoiceRecording) {
      cancelVoiceListening();
    }

    setAssistantState('thinking');
    setLiveStreamText('');
    let capturedTool = '';
    try {
      const callbacks: Parameters<typeof jarvisStreamService.streamQuery>[1] = {
      onStep: (steps) => {
        if (system) return;
        liveStepsRef.current = steps;
        setLiveSteps(steps);
      },
      onAudioStart: () => {
        setAssistantState('speaking');
      },
      onAudioEnd: () => {
        // Se o turno ainda está em execução (ex: intro terminou, mas a resposta real
        // ainda vem via WebSocket ou ReAct Step 2), retorna o Orbe para amarelo ('thinking')
        if (turnActiveRef.current) {
          console.log('[Turn] Intro terminou, aguardando resposta real...');
          setAssistantState('thinking');
          return;
        }

        setAssistantState('idle');
        if (modeRef.current !== 'orb') {
          wakeWordService.openActiveConversationWindow(18000);
        }
      },
      onToolCall: (toolName) => {
        capturedTool = toolName;
      },
      onToken: (_token, fullText) => {
        if (!system) setLiveStreamText(fullText);
      },
      onComplete: (finalText) => {
        turnActiveRef.current = false;
        setLiveStreamText('');
        const capturedImages = pendingImagesRef.current.slice();
        pendingImagesRef.current = [];
        const capturedSteps = liveStepsRef.current.slice();
        liveStepsRef.current = [];
        setLiveSteps([]);
        if (system) return;
        if (finalText) {
          lastJarvisAnswerRef.current = finalText.trim();
        }
        setMessages((prev) => [
          ...prev,
          {
            id: `jarvis-${Date.now()}`,
            sender: 'jarvis',
            text: finalText || 'Senhor, a resposta do assistente não retornou conteúdo.',
            toolUsed: capturedTool || undefined,
            images: capturedImages.length > 0 ? capturedImages : undefined,
            steps: capturedSteps.length > 0 ? capturedSteps : undefined,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            createdAt: Date.now(),
          },
        ]);
      },
      onError: (err) => {
        if (system) { setAssistantState('idle'); return; }
        turnActiveRef.current = false;
        setLiveStreamText('');
        liveStepsRef.current = [];
        setLiveSteps([]);
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            sender: 'system',
            text: `Erro: ${typeof err === 'string' ? err : err.message}`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            createdAt: Date.now(),
          },
        ]);
        setAssistantState('idle');
      },
    };
      if (orb.sessionActive) await orbSessionController.submitText(query, content, callbacks);
      else await jarvisStreamService.streamQuery(query, callbacks, content, system ? 'system' : 'hud');
    } finally {
      if (orbSessionController.sessionActive || jarvisStreamService.isTurnInFlight ||
          isProcessingVoiceRef.current || isRecordingOrStartingRef.current) return;
      turnActiveRef.current = false;
      if (version===draftVersion.current) setCapturedSelection(null);
      if (!jarvisStreamService.approvalPlaybackActive) setAssistantState('idle');
    }
  }, [prompt, file, isVoiceRecording, cancelVoiceListening]);

  // Listener de captura de texto selecionado via Ctrl+Shift+L (Etapa 14.8)
  useEffect(() => {
    const unsub = window.electronAPI?.onSelectionCaptured?.((data) => {
      if (data?.text && data.text.trim()) {
        const payload = {
          text: data.text,
          windowTitle: data.windowTitle || 'Janela desconhecida',
          charCount: data.charCount || data.text.length,
        };
        setCapturedSelection(payload);
        jarvisStreamService.setCapturedSelection(payload);
        setTimeout(() => inputRef.current?.focus(), 60);
      } else {
        setCapturedSelection(null);
      }
    });
    return () => {
      unsub?.();
    };
  }, []);

  useEffect(() => {
    const onPendingReminder = (e: Event) => {
      const detail = (e as CustomEvent<PendingReminderDraft | null>).detail ?? null;
      setPendingReminderDraft(detail);
    };
    window.addEventListener('jarvis:pending-reminder', onPendingReminder);
    return () => window.removeEventListener('jarvis:pending-reminder', onPendingReminder);
  }, []);

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  // Carregamento inicial e sincronização contínua de lembretes
  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.listReminders?.().then((res: any) => {
        if (Array.isArray(res)) setReminders(res);
      });
      const cleanup = window.electronAPI.onRemindersUpdated?.((res: any[]) => {
        setReminders(res);
      });
      return cleanup;
    }
  }, []);

  useEffect(() => {
    if (window.electronAPI?.onNotesPanelOpen) {
      return window.electronAPI.onNotesPanelOpen((open) => setIsNotesPanelOpen(open && vaults.active.vault_id === 'owner'));
    }
  }, []);

  useEffect(() => {
    if (window.electronAPI?.onRemindersPanelOpen) {
      return window.electronAPI.onRemindersPanelOpen((open) => setIsNotesOpen(open));
    }
  }, []);

  useEffect(() => {
    if (window.electronAPI?.onImagePanelOpen) {
      return window.electronAPI.onImagePanelOpen((open) => setIsImagePanelOpen(open));
    }
  }, []);

  useEffect(() => {
    const handleCloseImage = () => {
      setIsImagePanelOpen(false);
      window.electronAPI?.closeImagePanel?.();
    };
    window.addEventListener('jarvis:close-image-panel', handleCloseImage);
    return () => window.removeEventListener('jarvis:close-image-panel', handleCloseImage);
  }, []);

  useEffect(() => {
    const onImagesFound = (e: any) => {
      const detail = e.detail;
      if (Array.isArray(detail?.images)) {
        const images = detail.images.filter(safeImage);
        setFoundImages(images.map((url: string) => ({ url })));
        setLastImageQuery(typeof detail.query === 'string' ? detail.query : '');
        if (orbSessionController.sessionActive || !hudOpenRef.current) return;
        pendingImagesRef.current = images;
        if (images.length) setMedia({ image: images[0] });
      }
    };
    window.addEventListener('jarvis:images-found', onImagesFound);
    return () => window.removeEventListener('jarvis:images-found', onImagesFound);
  }, []);

  // Listener de Lembrete Autônomo Proativo
  useEffect(() => {
    if (window.electronAPI?.onProactiveReminder) {
      const cleanup = window.electronAPI.onProactiveReminder((data) => {
        console.log('[Proativo] Lembrete recebido:', data.message);
        setMode('orb');
        window.electronAPI?.openRemindersPanel?.();
        setIsNotesOpen(true);
        // Injeta o lembrete como se fosse uma instrução do sistema e manda o Jarvis falar
        handleSubmit(`[SISTEMA: LEMBRETE] Diga ao usuário: "${data.message}"`);
      });
      return cleanup;
    }
  }, [handleSubmit]);

  // Listener do Painel de Lembretes do Orbe (abre/fecha via Electron)
  useEffect(() => {
    if (window.electronAPI?.onRemindersPanelOpen) {
      const cleanup = window.electronAPI.onRemindersPanelOpen((open) => {
        setIsNotesOpen(open);
        if (open && window.electronAPI?.listReminders) {
          window.electronAPI.listReminders().then((list) => {
            if (Array.isArray(list)) setReminders(list);
          });
        }
      });
      return cleanup;
    }
  }, []);

  // Carrega e sincroniza lembretes persistentes em tempo real
  useEffect(() => {
    if (window.electronAPI?.listReminders) {
      window.electronAPI.listReminders().then((list) => {
        if (Array.isArray(list)) setReminders(list);
      });
    }

    if (window.electronAPI?.onRemindersUpdated) {
      const cleanup = window.electronAPI.onRemindersUpdated((list) => {
        if (Array.isArray(list)) setReminders(list);
      });
      return cleanup;
    }
  }, []);

  // Saudação Inicial Proativa (quando o app monta)
  const [needsOwner,setNeedsOwner] = useState(false);
  const [ownerSetup,setOwnerSetup] = useState(0);
  const hasGreetedRef = useRef(false);
  useEffect(() => {
    if (!hasGreetedRef.current && window.electronAPI) {
      hasGreetedRef.current = true;
      wakeWordService.greetingProtected = true;
      setTimeout(async () => {
        try {
        await startupMemory.ready;
        if (!vaults.items[0].name && vaults.active===vaults.items[0]) {
          window.dispatchEvent(new Event('jarvis:setup-owner'));
          return;
        }
        const settings=await window.electronAPI?.voicePreferences?.();
        if (settings?.requireBiometrics === false) return;
        const status = await window.electronAPI?.voiceStatus?.();
        if (!status || !startupMemory.isLoaded) return;
        if (!status.ownerEnrolled) {
          window.dispatchEvent(new Event('jarvis:setup-owner'));
          return;
        }
        if (vaults.active.vault_id !== 'owner') return;
        const profile = vaults.active;
        const rule = startupGreeting();
        if (!rule) return;
        if (settings?.geminiLive) {
          if (!orbSessionController.sessionActive && !turnActiveRef.current) hudResult('À disposição, senhor.');
          return;
        }
        let greetingExtra = '';
        try {
          const agenda = /agenda|compromisso/i.test(rule), reminders = /lembrete/i.test(rule);
          const list = agenda || reminders ? await window.electronAPI?.listReminders?.() : [];
          const pending = Array.isArray(list) ? list.filter((r: any) => r.status === 'pending' && (r.type==='appointment' ? agenda : reminders)) : [];
          const now = Date.now();
          const appts = pending.filter((r: any) => r.type === 'appointment');
          const rems = pending.filter((r: any) => r.type !== 'appointment');
          const upcomingAppts = appts.filter((r: any) => r.dueAt >= now);
          const overdueAppts = appts.filter((r: any) => r.dueAt < now);
          const upcomingRems = rems.filter((r: any) => r.dueAt >= now);
          const overdueRems = rems.filter((r: any) => r.dueAt < now);

          const parts: string[] = [];
          if (upcomingAppts.length > 0) parts.push(`${upcomingAppts.length} compromisso(s) agendado(s)`);
          if (upcomingRems.length > 0) parts.push(`${upcomingRems.length} lembrete(s) para vir`);
          if (overdueAppts.length > 0) parts.push(`${overdueAppts.length} compromisso(s) pendente(s) atrasado(s)`);
          if (overdueRems.length > 0) parts.push(`${overdueRems.length} lembrete(s) pendente(s) atrasado(s)`);

          if (parts.length > 0) {
            const firstItem = upcomingAppts[0] || upcomingRems[0] || overdueAppts[0] || overdueRems[0];
            greetingExtra = `DADOS REAIS (não invente): o senhor tem ${parts.join(' e ')}. Próximo item: "${firstItem?.title || ''}" (${new Date(firstItem?.dueAt || 0).toLocaleString('pt-BR')}).`;
          } else {
            greetingExtra = 'DADOS REAIS: o senhor não tem compromissos nem lembretes pendentes agora.';
          }
        } catch {}

        if (vaults.active !== profile || startupGreeting() !== rule) return;
        await handleSubmit(
          `[SISTEMA: INÍCIO DE SESSÃO] ` +
          'Aplique a preferência de saudação do perfil apenas nesta abertura. '+
          (/agenda|compromisso|lembrete/i.test(rule) ? greetingExtra : '') +
          ' Use somente dados já fornecidos. Não execute ferramentas nem consulte serviços externos. Não invente mensagens. Seja breve.'
        );
        } catch (err) {console.warn('[Início]', err);} finally {wakeWordService.greetingProtected=false;}
      }, 1500);
    }
  }, [handleSubmit]);

  const handleTestVoice = async () => {
    if (isTestingVoice) return;
    setIsTestingVoice(true);
    setAssistantState('speaking');
    try {
      await jarvisStreamService.testVoiceAudio();
    } finally {
      setIsTestingVoice(false);
      setAssistantState('idle');
    }
  };

  const handleClose = () => {
    dictation.cancel();
    if (hud.container) hud.close();
    else switchToMode('orb');
  };

  const switchToMode = useCallback((targetMode: AppMode) => {
    if (targetMode === 'hud' && window.electronAPI) {
      window.electronAPI.setWindowMode('hud');
      return;
    }
    setMode(targetMode);
    modeRef.current = targetMode;
    if (window.electronAPI) {
      window.electronAPI.setWindowMode(targetMode);
    }
  }, []);

  const openKnowledgeGraph = useCallback(() => {
    switchToMode('hud');
    setActiveTab('graph');
  }, [switchToMode]);

  useEffect(() => {
    const setup = () => {
      if (vaults.active !== vaults.items[0]) return;
      setNeedsOwner(true);
      setOwnerSetup(n=>n+1);
      switchToMode('hud');
      setActiveTab('memory');
    };
    window.addEventListener('jarvis:setup-owner',setup);
    const handleOpenGraphEvent = () => {
      openKnowledgeGraph();
    };
    window.addEventListener('jarvis:open-memory-graph', handleOpenGraphEvent);
    return () => {window.removeEventListener('jarvis:setup-owner',setup);window.removeEventListener('jarvis:open-memory-graph', handleOpenGraphEvent);};
  }, [openKnowledgeGraph, switchToMode]);

  // Listener para alternância de modo disparada por comando de voz/ferramenta (set_mode)
  useEffect(() => {
    const handleSetModeEvent = (e: any) => {
      const raw = e.detail?.mode;
      const targetMode: AppMode = raw === 'stage' ? 'stage' : raw === 'orb' ? 'orb' : 'hud';
      switchToMode(targetMode);
    };
    window.addEventListener('jarvis:set-mode', handleSetModeEvent);
    return () => window.removeEventListener('jarvis:set-mode', handleSetModeEvent);
  }, [switchToMode]);

  useEffect(() => {
    if (!hudVisible) {
      dictation.cancel();
      setMedia(null);
      clearTranscript();
    }
  }, [hudVisible, clearTranscript]);

  /* =========================================================================
     MODO 1: ORBE FLUTUANTE PURO / PALCO HOLOGRÁFICO FULLSCREEN (Etapa 15)
     ========================================================================= */
  let orbView: React.ReactNode = null;
  if (mode === 'orb' || mode === 'stage') {
    const now = Date.now();
    const pendingReminders = reminders.filter((r: any) => r.status === 'pending' && r.type !== 'appointment');
    const pendingAppointments = reminders.filter((r: any) => r.status === 'pending' && r.type === 'appointment');
    const overdueItems = [...pendingAppointments, ...pendingReminders].filter((r: any) => r.dueAt < now);
    const upcomingAppointments = pendingAppointments.filter((r: any) => r.dueAt >= now);
    const upcomingReminders = pendingReminders.filter((r: any) => r.dueAt >= now);

    orbView = (
      <div
        className={`w-full h-full flex ${
          mode === 'stage'
            ? 'items-center justify-center pointer-events-none'
            : 'items-stretch justify-end pointer-events-auto'
        } relative`}
      >
        {/* Painel lateral do orb — só ocupa espaço e é renderizado quando isNotesOpen for true */}
        {isNotesOpen && (
          <div className="w-[360px] flex flex-col pointer-events-auto bg-slate-950/95 backdrop-blur-xl border-r border-cyan-500/30 animate-in fade-in slide-in-from-left-4 duration-300 shrink-0">
            <div className="p-3 border-b border-cyan-500/20 flex justify-between items-center">
              <span className="text-[10px] font-mono font-bold text-cyan-300 uppercase tracking-widest">
                AGENDA
              </span>
              <button
                onClick={() => window.electronAPI?.closeRemindersPanel?.()}
                className="text-slate-400 hover:text-white p-1 cursor-pointer"
                title="Fechar Agenda"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {overdueItems.length > 0 && (
                <div>
                  <div className="text-[9px] font-mono text-rose-400 uppercase tracking-widest mb-1">
                    PENDENTES ATRASADOS ({overdueItems.length})
                  </div>
                  {overdueItems.map((r: any) => (
                    <div key={r.id} className="p-2 rounded bg-rose-950/40 border border-rose-500/40 mb-1 group relative">
                      <div className="text-[11px] font-bold text-rose-200">{r.title}</div>
                      <div className="text-[9px] text-rose-300/80 font-mono">Era para {new Date(r.dueAt).toLocaleString('pt-BR')}</div>
                      <button
                        onClick={() => window.electronAPI?.dismissReminder?.(r.id)}
                        className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-emerald-400 cursor-pointer"
                        title="Marcar como feito"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {upcomingAppointments.length > 0 && (
                <div>
                  <div className="text-[9px] font-mono text-amber-400 uppercase tracking-widest mb-1">
                    COMPROMISSOS ({upcomingAppointments.length})
                  </div>
                  {upcomingAppointments.map((r: any) => (
                    <div key={r.id} className="p-2 rounded bg-amber-950/30 border border-amber-500/30 mb-1 group relative">
                      <div className="text-[11px] font-bold text-amber-200">{r.title}</div>
                      <div className="text-[9px] text-amber-400/80 font-mono">{new Date(r.dueAt).toLocaleString('pt-BR')}</div>
                      <button
                        onClick={() => window.electronAPI?.dismissReminder?.(r.id)}
                        className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-emerald-400 cursor-pointer"
                        title="Marcar como feito"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {upcomingReminders.length > 0 && (
                <div>
                  <div className="text-[9px] font-mono text-cyan-400 uppercase tracking-widest mb-1">
                    LEMBRETES ({upcomingReminders.length})
                  </div>
                  {upcomingReminders.map((r: any) => (
                    <div key={r.id} className="p-2 rounded bg-slate-900/60 border border-slate-700/50 mb-1 group relative">
                      <div className="text-[11px] font-bold text-cyan-200">{r.title}</div>
                      <div className="text-[9px] text-slate-400 font-mono">{new Date(r.dueAt).toLocaleString('pt-BR')}</div>
                      <button
                        onClick={() => window.electronAPI?.dismissReminder?.(r.id)}
                        className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-emerald-400 cursor-pointer"
                        title="Marcar como feito"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {overdueItems.length === 0 && upcomingAppointments.length === 0 && upcomingReminders.length === 0 && (
                <p className="text-[10px] text-slate-500 font-mono text-center py-8">Agenda vazia.</p>
              )}
            </div>
          </div>
        )}

        {isNotesPanelOpen && (
          <div className="flex-1 flex flex-col pointer-events-auto bg-slate-950/95 backdrop-blur-xl border-r border-emerald-500/30 animate-in fade-in slide-in-from-left-4 duration-300 min-w-0">
            <NotesEditor mode="panel" />
          </div>
        )}

        {isImagePanelOpen && (
          <div className="w-[520px] flex flex-col pointer-events-auto bg-slate-950/95 backdrop-blur-xl border-r border-violet-500/30 animate-in fade-in slide-in-from-left-4 duration-300 shrink-0">
            <ImagePanel
              mode="panel"
              initialImages={foundImages}
              query={lastImageQuery}
              onClose={() => {
                setIsImagePanelOpen(false);
                window.electronAPI?.closeImagePanel?.();
              }}
            />
          </div>
        )}

        {mode === 'stage' ? (
          <div className="relative w-[400px] h-[400px] pointer-events-auto flex items-center justify-center shrink-0">
            <JarvisOrb
              intensity={orbIntensity}
              state={isVoiceRecording ? 'listening' : assistantState}
              onClick={() => {
                if (isVoiceRecording) {
                  stopAndSendVoice();
                } else if (assistantState === 'speaking' || assistantState === 'thinking') {
                  jarvisStreamService.registerInterruption();
                  setAssistantState('listening');
                  setTimeout(() => {
                    if (!isProcessingVoiceRef.current && !isVoiceRecording) {
                      startVoiceListeningRef.current(true);
                    }
                  }, 80);
                } else {
                  startVoiceListeningRef.current();
                }
              }}
            />
          </div>
        ) : (
          <div className="w-[332px] flex flex-col justify-start shrink-0 pointer-events-auto">
            <OrbBar
              inputRef={orbInputRef}
              sessionActive={orbSession.sessionActive}
              transcript={orbSession.transcript}
              partialId={orbSession.partialId}
              opening={orbSession.phase === 'opening'}
              capturingSpeech={orbSession.phase === 'capturing_speech'}
              operationalState={assistantState}
              statusHint={orbSession.statusHint}
              onToggleSession={() => {
                if (isRecordingOrStartingRef.current) cancelVoiceListening();
                void orbSessionController.toggleSession();
              }}
              onSubmitText={(txt) => orbSessionController.submitText(txt)}
            />
          </div>
        )}
      </div>
    );
  }

  if (!hudVisible) return <>{orbView}</>;
  const dismiss = () => {
    setSettingsInitialTab(undefined);
    setActiveTab('chat');
  };
  const openVoiceSettings = () => {
    setSettingsInitialTab('Voz');
    setActiveTab('memory');
  };
  const busyReason = orbSession.sessionActive ? 'Sessão do Orb ativa. Pare o microfone do Orb para alterar voz ou perfil.'
    : dictating ? 'Encerre o ditado para alterar voz ou perfil.'
    : isVoiceRecording || isRecordingOrStartingRef.current ? 'Gravação em andamento.'
    : isTestingVoice || jarvisStreamService.approvalPlaybackActive ? 'Reprodução de voz em andamento.'
    : isProcessingVoiceRef.current || requestInFlight ? 'Aguarde o fim do pedido atual.'
    : undefined;
  const toolView = activeTab === 'memory' ? (
    <VaultPanel key={`${ownerSetup}-${settingsInitialTab || 'default'}`} setup={needsOwner} initialTab={settingsInitialTab} onSaved={() => setNeedsOwner(false)}
      busy={!!busyReason} busyReason={busyReason} onClose={dismiss} />
  ) : activeTab === 'graph' ? (
    <KnowledgeGraphView key={vaults.active.vault_id} onClose={dismiss} />
  ) : activeTab === 'notes' ? (
    vaults.active.vault_id === 'owner' ? <NotesEditor mode="fullscreen" onClose={dismiss} />
      : <p>As notas estão disponíveis apenas no perfil do proprietário.</p>
  ) : activeTab === 'agenda' ? (
    <Agenda items={reminders} close={dismiss}/>
  ) : null;

  const hudView = (
    <Hud state={assistantState} recording={dictation.phase === 'recording'} caption={caption}
      transcribing={dictation.phase === 'transcribing'} orbActive={orbSession.sessionActive}
      background={hasRunningTasks} testing={isTestingVoice || dictating || orbSession.sessionActive} testVoice={handleTestVoice}
      showOrb={handleClose} close={handleClose}
      panel={activeTab} open={selectPanel} openVoiceSettings={openVoiceSettings} toolView={toolView}
      media={media} setMedia={setMedia} pending={reminders.filter(r => r.status === 'pending').length}
      submit={query => { setPrompt(query); inputRef.current?.focus(); }} generate={() => {
        setPrompt(text => text.startsWith('Crie um texto sobre ') ? text : 'Crie um texto sobre ' + text);
        inputRef.current?.focus();
      }}>
      <div className="hud-alerts">
        {/* Banner compacto de texto selecionado capturado via Ctrl+Shift+L (Etapa 14.8) */}
        {capturedSelection && (
          <div className="no-drag mx-4 mt-2 px-3 py-2 rounded-xl bg-emerald-950/75 border border-emerald-400/45 flex items-center justify-between gap-2 shrink-0 z-10">
            <span className="text-[11px] text-emerald-100 truncate">
              Trecho selecionado capturado ({capturedSelection.charCount} chars — {capturedSelection.windowTitle})
            </span>
            <button
              onClick={() => {
                setCapturedSelection(null);
                jarvisStreamService.setCapturedSelection(null);
              }}
              className="text-emerald-300/80 hover:text-white p-0.5 cursor-pointer shrink-0"
              title="Descartar seleção capturada"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {/* Confirmação rápida de recalibração vocal do Dono (Etapa 14.6) */}
        {ownerVoiceConfirmPending && (
          <div className="no-drag mx-4 mt-2 p-2.5 rounded-xl bg-cyan-950/80 border border-cyan-400/50 flex items-center justify-between gap-3 shrink-0 z-10">
            <span className="text-[11px] text-cyan-100">
              Atualize o reconhecimento do proprietário na aba Voz da Memória.
            </span>
            <button
              onClick={async () => {
                const res = await jarvisStreamService.confirmOwnerVoiceRecalibration();
                setOwnerVoiceConfirmPending(false);
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `owner-recal-${Date.now()}`,
                    sender: 'system',
                    text: res.message,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                    createdAt: Date.now(),
                  },
                ]);
              }}
              className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[11px] font-bold transition-colors shrink-0 cursor-pointer"
            >
              Confirmar atualização
            </button>
          </div>
        )}
        {/* Alerta de Expiração de Memória de 30 Dias */}
        {isNearExpiration && (
          <div className="no-drag mx-4 mt-2 p-3 rounded-xl bg-gradient-to-r from-amber-950/90 via-slate-900 to-amber-950/90 border border-amber-500/50 shadow-lg shadow-amber-950/60 flex flex-col sm:flex-row items-center justify-between gap-3 animate-in fade-in duration-300 shrink-0 z-10">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-amber-500/20 text-amber-400 border border-amber-500/30">
                <Database className="w-4 h-4 animate-pulse" />
              </div>
              <div>
                <div className="text-xs font-bold text-amber-300 flex items-center gap-2">
                  <span>AVISO DE CICLO DE MEMÓRIA (30 DIAS)</span>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-500/20 text-amber-200 border border-amber-500/30">
                    {daysRemaining} {daysRemaining === 1 ? 'dia restante' : 'dias restantes'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-tight mt-0.5">
                  Senhor, hoje é o dia programado para a exclusão do nosso histórico de conversas. Deseja estender por mais 30 dias ou confirmar a limpeza?
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={handleExtendMemory}
                className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white text-xs font-bold transition-all shadow-md shadow-cyan-950/50 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Preservar +30 Dias</span>
              </button>
              <button
                onClick={handlePurgeMemory}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 hover:text-rose-300 hover:border-rose-500/50 border border-slate-700 text-slate-300 text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Confirmar Exclusão</span>
              </button>
            </div>
          </div>
        )}
         {/* Aviso de Esgotamento de Cota Apinex (Etapa 4.3.B1) */}
        {isApinexQuotaExhausted && (
          <div className="no-drag mx-4 mt-2 p-2.5 rounded-xl bg-amber-950/80 border border-amber-500/50 shadow-lg flex items-center justify-between gap-3 animate-in fade-in shrink-0 z-10">
            <div className="flex items-center gap-2.5">
              <div className="p-1.5 rounded-lg bg-amber-500/20 text-amber-400 border border-amber-500/30">
                <Cpu className="w-3.5 h-3.5" />
              </div>
              <span className="text-xs font-medium text-amber-200">
                Apinex sem cota hoje: resgate no site
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {apinexClaimUrl && (
                <button
                  onClick={() => {
                    window.electronAPI?.openBrowser?.(apinexClaimUrl);
                  }}
                  className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[11px] font-semibold transition cursor-pointer"
                >
                  Resgatar
                </button>
              )}
              <button
                onClick={() => setIsApinexQuotaExhausted(false)}
                className="text-slate-400 hover:text-white text-xs px-1 cursor-pointer"
                title="Fechar aviso"
              >
                ✕
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="hud-messages" ref={messagesContainerRef} role="log" aria-label="Histórico de mensagens">
        {messages.map(msg => (
          <article className={'hud-message ' + msg.sender} key={msg.id}>
            <div className="hud-message-content">
              {msg.sender !== 'user' && <header>
                {msg.sender === 'jarvis' ? <><Reactor/>Assistente</> : /whisper/i.test(msg.text) ? 'Registro anterior · ' + (msg.createdAt ? new Date(msg.createdAt).toLocaleDateString() : msg.timestamp) : 'Sistema'} <time>{msg.timestamp}</time>
              </header>}
              <div className="hud-bubble">
                <div className="whitespace-pre-wrap">{msg.source === 'voice' ? cleanTranscript(msg.text) : msg.text}</div>
                {!!msg.images?.length && <div className="hud-thumbnails">
                  {msg.images.filter(safeImage).slice(0, 6).map((url, idx) =>
                    <button key={idx} title="Exibir no palco" onClick={() => { setMedia({ image: url }); dismiss(); }}>
                      <img src={url} alt={'Imagem ' + (idx + 1)} loading="lazy" referrerPolicy="no-referrer"
                        onError={e => { e.currentTarget.parentElement!.hidden = true; }} />
                    </button>)}
                </div>}
                {msg.steps && msg.steps.length > 0 && (
                  <StepsTracker steps={msg.steps} isLive={false} />
                )}

                {msg.toolUsed && (
                  <div className="mt-2 pt-2 border-t border-cyan-500/20 flex items-center gap-1.5 text-xs text-cyan-400 font-mono">
                    <Terminal className="w-3.5 h-3.5" />
                    <span>{msg.toolUsed}</span>
                  </div>
                )}
              </div>
              {msg.sender === 'user' && <time>{msg.timestamp}</time>}
            </div>
          </article>
        ))}
        {(liveStreamText || (liveSteps.length > 0 && turnActiveRef.current)) && (
          <article className="hud-message jarvis">
            <div className="hud-message-content">
              <header><Reactor/>Assistente</header>
              <div className="hud-bubble">
                {liveSteps.length > 0 && <StepsTracker steps={liveSteps} isLive />}
                <div className="whitespace-pre-wrap">{liveStreamText || 'Processando…'}</div>
              </div>
            </div>
          </article>
        )}
      </div>
      {dictating && <div className="hud-record">
        <button onClick={dictation.cancel}>Cancelar ditado</button>
      </div>}
      {notice && <div role="alert" className="hud-notice">{notice}</div>}
      {file && <div className="hud-notice">
        <strong>{file.name}</strong> · Ao enviar, o modelo remoto receberá a imagem ou o texto do arquivo.
      </div>}
      {pendingReminderDraft && (
        <div
          className="no-drag mx-3 mb-1.5 px-3 py-2 rounded-xl bg-cyan-950/65 border border-cyan-400/35 flex flex-wrap items-center gap-2 text-xs text-cyan-100"
          role="group"
          aria-label="Escolher horário do lembrete pendente"
        >
          <span className="font-medium mr-1 truncate max-w-full">
            {pendingReminderDraft.lastError
              ? `Não salvo (${pendingReminderDraft.message} · ${pendingReminderDraft.dateLabel}):`
              : `Horário para "${pendingReminderDraft.message}" (${pendingReminderDraft.dateLabel}):`}
          </span>
          {['8h', '12h', '14h'].map((slot) => (
            <button
              key={slot}
              type="button"
              onClick={() => void handleSubmit(`às ${slot}`)}
              className="px-2.5 py-1 rounded-lg bg-cyan-900/70 hover:bg-cyan-700/80 border border-cyan-400/45 text-cyan-100 font-semibold cursor-pointer transition-colors"
            >
              {slot}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setPrompt('às ');
              inputRef.current?.focus();
            }}
            className="px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-cyan-500/35 text-slate-100 cursor-pointer transition-colors"
          >
            Outro horário
          </button>
          {pendingReminderDraft.lastError && pendingReminderDraft.targetTime && (
            <button
              type="button"
              onClick={() => void handleSubmit('tentar de novo')}
              className="px-2.5 py-1 rounded-lg bg-amber-900/70 hover:bg-amber-800/80 border border-amber-400/50 text-amber-100 font-semibold cursor-pointer transition-colors"
            >
              Tentar salvar novamente
            </button>
          )}
        </div>
      )}
      <form className="hud-compose" onSubmit={e => { e.preventDefault(); handleSubmit(); }}>
        <input ref={imageInputRef} type="file" accept="image/jpeg,image/png,image/webp,.txt,.md,.csv,.json,.log" hidden aria-label="Anexar arquivo"
          onChange={e => { setFile(e.currentTarget.files?.[0]); setNotice(''); e.currentTarget.value = ''; }} />
        <button type="button" aria-pressed={!!file} disabled={loadingFile}
          title={file ? 'Remover anexo' : 'Anexar imagem ou arquivo de texto'}
          onClick={() => {
            if (!file) imageInputRef.current?.click();
            else { setFile(undefined); setNotice(''); }
          }}>
          {file ? <X /> : <SymbolIcon name="attach_file" size={18}/>}
        </button>
        <input ref={inputRef} type="text" value={prompt} disabled={loadingFile} onChange={e => setPrompt(e.target.value)}
          aria-label="Mensagem" placeholder="Digite sua mensagem…" />
        <button type="button" className="hud-mic" aria-pressed={dictating}
          title={dictating ? 'Parar ditado' : 'Ditar no HUD'}
          disabled={dictation.phase === 'transcribing' || loadingFile || isVoiceRecording}
          onClick={dictation.toggle}>
          {dictating ? <Square fill="currentColor" /> : <SymbolIcon name="mic" size={18}/>}
        </button>
        <button type="submit" title="Enviar texto (Enter)"
          disabled={dictating || loadingFile || (!orbSession.sessionActive && assistantState === 'thinking') || (!prompt.trim() && !file)}><SymbolIcon name="arrow_upward" /></button>
      </form>
    </Hud>
  );
  return <>{orbView}{hud.container ? createPortal(hudView, hud.container) : hudView}</>;
}
