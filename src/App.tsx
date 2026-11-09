import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  Mic, 
  Send, 
  Terminal, 
  Globe, 
  FileText, 
  X, 
  Cpu, 
  Square,
  CheckCircle2,
  Volume2,
  CircleDot,
  Folder,
  Clock,
  Search,
  Share2,
  Maximize2,
  MessageSquare,
  Database,
  RefreshCw,
  Trash2,
  ChevronDown,
  ChevronUp,
  AlertCircle
} from 'lucide-react';
import { jarvisStreamService, AgentStep } from './services/geminiStream';
import { voiceRecorder } from './services/voiceRecorder';
import { wakeWordService } from './services/wakeWordService';
import { chatHistoryService } from './services/chatHistoryService';
import { JarvisOrb } from './components/JarvisOrb';
import { KnowledgeGraphView } from './components/KnowledgeGraphView';
import { AppsView } from './components/AppsView';
import { NotesEditor } from './components/NotesEditor';
import { ImagePanel } from './components/ImagePanel';

type AssistantState = 'idle' | 'listening' | 'thinking' | 'speaking';
type AppMode = 'hud' | 'orb';

interface Message {
  id: string;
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
    <div className="mt-2 mb-1 rounded-lg border border-cyan-500/25 bg-slate-950/60 backdrop-blur-md overflow-hidden text-xs">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-3 py-1.5 bg-slate-900/50 hover:bg-slate-900/80 transition-colors text-slate-300 font-mono select-none"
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
  const [mode, setMode] = useState<AppMode>('hud');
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
  const [visualizerValues, setVisualizerValues] = useState<number[]>([15, 25, 40, 60, 45, 20]);
  const [activeTab, setActiveTab] = useState<'chat' | 'memory' | 'apps'>('chat');
  const [reminders, setReminders] = useState<any[]>([]);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [notes, setNotes] = useState<any[]>([]);
  const [isNotesPanelOpen, setIsNotesPanelOpen] = useState(false);
  const [foundImages, setFoundImages] = useState<{ url: string }[]>([]);
  const [lastImageQuery, setLastImageQuery] = useState('');
  const [isImagePanelOpen, setIsImagePanelOpen] = useState(false);
  const [isApinexQuotaExhausted, setIsApinexQuotaExhausted] = useState(false);
  const [apinexClaimUrl, setApinexClaimUrl] = useState<string>('');
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const liveStepsRef = useRef<AgentStep[]>([]);
  const pendingImagesRef = useRef<string[]>([]);

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Refs de sincronização imediata para evitar staleness em callbacks assíncronos
  const modeRef = useRef<AppMode>(mode);
  modeRef.current = mode;
  const assistantStateRef = useRef<AssistantState>(assistantState);
  assistantStateRef.current = assistantState;
  const startVoiceListeningRef = useRef<(isInterruption?: boolean) => Promise<void>>(() => Promise.resolve());
  const handleSubmitRef = useRef<(customQuery?: string) => Promise<void>>(() => Promise.resolve());
  const lastJarvisAnswerRef = useRef<string>('');
  const turnActiveRef = useRef(false);

  // Auto-scroll exclusivamente interno ao contêiner de mensagens (evita empurrar ou levantar o header do HUD!)
  useEffect(() => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTo({
        top: messagesContainerRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [messages, liveStreamText]);

  // Persistência contínua do histórico de mensagens no armazenamento local
  useEffect(() => {
    chatHistoryService.saveMessages(messages as any);
  }, [messages]);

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
    let cleanupIpc: (() => void) | undefined;
    if (window.electronAPI?.onApinexQuotaExhausted) {
      cleanupIpc = window.electronAPI.onApinexQuotaExhausted(handleApinexQuota);
    }
    return () => {
      window.removeEventListener('jarvis:apinex-quota-exhausted', handleApinexQuota);
      cleanupIpc?.();
    };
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

  // Listener para teclas globais na janela (Esc fecha janela)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isVoiceRecording) {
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
        setMode(newMode);
        modeRef.current = newMode;
      });
      return cleanupMode;
    }
  }, []);

  // Foco automático no input e gerenciamento de segundo plano (preventScroll evita qualquer deslocamento)
  useEffect(() => {
    if (window.electronAPI) {
      const cleanup = window.electronAPI.onWindowStateChange((visible) => {
        if (visible) {
          if (modeRef.current === 'hud' && !isVoiceRecording) {
            setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 100);
          }
        } else {
          // Preserva fala ou pensamento caso a janela apenas mude de visibilidade durante transições
          if (assistantStateRef.current !== 'speaking' && assistantStateRef.current !== 'thinking') {
            jarvisStreamService.stopCurrent();
            voiceRecorder.cancel();
            isRecordingOrStartingRef.current = false;
            setIsVoiceRecording(false);
            setAssistantState('idle');
            wakeWordService.resume();
          }
        }
      });
      return cleanup;
    }
  }, [isVoiceRecording]);


  // Loop de animação do Orbe e visualizador de áudio
  useEffect(() => {
    let animId: number;
    const updateVisualizer = () => {
      if (assistantState === 'speaking') {
        const data = jarvisStreamService.getAudioPlayer().getVisualizerData();
        if (data.length > 0) {
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = sum / data.length;
          setOrbIntensity(Math.min(100, Math.round((avg / 255) * 100 * 2.5)));

          const bands = [
            data[2] || 20,
            data[6] || 40,
            data[12] || 60,
            data[18] || 75,
            data[24] || 50,
            data[30] || 25,
          ];
          setVisualizerValues(bands);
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
        setVisualizerValues([12, 16, 20, 18, 14, 10]);
      }
      animId = requestAnimationFrame(updateVisualizer);
    };

    animId = requestAnimationFrame(updateVisualizer);
    return () => cancelAnimationFrame(animId);
  }, [assistantState, micVolume]);

  const isProcessingVoiceRef = useRef(false);
  const isRecordingOrStartingRef = useRef(false);

  // Pipeline de voz desacoplado do ciclo de gravação
  const runVoicePipeline = useCallback(async (blob: Blob | null) => {
    turnActiveRef.current = true;
    let capturedTool = '';

    await jarvisStreamService.streamAudioQuery(blob, {
      onStep: (steps) => {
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
        const lastAnswer = lastJarvisAnswerRef.current.trim();
        if (
          modeRef.current === 'orb' &&
          lastAnswer.endsWith('?') &&
          !isRecordingOrStartingRef.current &&
          !isProcessingVoiceRef.current
        ) {
          setTimeout(() => {
            if (modeRef.current === 'orb' && !isRecordingOrStartingRef.current && !isProcessingVoiceRef.current) {
              startVoiceListeningRef.current(false);
            }
          }, 600);
        }
      },
      onToolCall: (toolName) => {
        capturedTool = toolName;
      },
      onToken: (_token, fullText) => {
        setLiveStreamText(fullText);
      },
      onComplete: (finalText, userQuery) => {
        turnActiveRef.current = false;
        setLiveStreamText('');
        const capturedImages = pendingImagesRef.current.slice();
        pendingImagesRef.current = [];
        const capturedSteps = liveStepsRef.current.slice();
        liveStepsRef.current = [];
        setLiveSteps([]);
        if (!finalText?.trim()) return;

        lastJarvisAnswerRef.current = finalText.trim();
        const userTranscript = userQuery ?? jarvisStreamService.getCurrentQuery();
        setMessages((prev) => [
          ...prev,
          ...(userTranscript && userTranscript !== 'Comando de voz'
            ? [
                {
                  id: `user-${Date.now()}`,
                  sender: 'user' as const,
                  text: userTranscript,
                  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  createdAt: Date.now(),
                },
              ]
            : []),
          {
            id: `jarvis-${Date.now()}`,
            sender: 'jarvis',
            text: finalText.trim(),
            toolUsed: capturedTool || undefined,
            images: capturedImages.length > 0 ? capturedImages : undefined,
            steps: capturedSteps.length > 0 ? capturedSteps : undefined,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            createdAt: Date.now(),
          },
        ]);
      },
      onError: (err) => {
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
    });
  }, []);

  // Cancela a escuta de voz
  const cancelVoiceListening = useCallback(
    (resumePending = false) => {
      isRecordingOrStartingRef.current = false;
      isProcessingVoiceRef.current = false;
      voiceRecorder.cancel();
      setIsVoiceRecording(false);
      setMicVolume(0);
      wakeWordService.resume();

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
  const stopAndSendVoice = useCallback(async () => {
    isRecordingOrStartingRef.current = false;
    if (isProcessingVoiceRef.current) return;
    isProcessingVoiceRef.current = true;
    let blob: Blob | null = null;
    try {
      setIsVoiceRecording(false);
      setAssistantState('thinking');
      setLiveStreamText('');
      blob = await voiceRecorder.stop();
      setMicVolume(0);
    } finally {
      isProcessingVoiceRef.current = false;
    }
    const hasBlob = !!blob && blob.size >= 500;
    if (!hasBlob && !jarvisStreamService.hasPending()) {
      setAssistantState('idle');
      return;
    }
    await runVoicePipeline(hasBlob ? blob : null);
  }, [runVoicePipeline]);

  // Inicia a escuta direta do microfone
  const startVoiceListening = useCallback(async (isInterruption = false) => {
    // Checagem síncrona rigorosa para impedir múltiplos disparos concorrentes
    if (isRecordingOrStartingRef.current || isProcessingVoiceRef.current) return;
    isRecordingOrStartingRef.current = true;

    if (assistantStateRef.current === 'speaking' || isInterruption) {
      jarvisStreamService.registerInterruption();
    } else if (assistantStateRef.current === 'thinking') {
      if (!jarvisStreamService.canAccumulate()) {
        isRecordingOrStartingRef.current = false;
        return;
      }
      // acumulando: NÃO registrar interrupção
    }
    jarvisStreamService.stopCurrent(); // mantém como está; aborta o turno em voo sem apagar segments
    wakeWordService.pause();

    setAssistantState('listening');
    setIsVoiceRecording(true);
    setMicVolume(0);

    const started = await voiceRecorder.start({
      onVolume: (vol, bands) => {
        setMicVolume(vol);
        setVisualizerValues(bands);
        setOrbIntensity(Math.min(100, Math.max(16, vol * 1.8)));
      },
      onSilenceDetected: () => {
        stopAndSendVoice();
      },
      onNoSpeech: () => {
        stopAndSendVoice();
      },
      onError: (err) => {
        console.warn('Erro ao acessar microfone:', err);
        isRecordingOrStartingRef.current = false;
        setIsVoiceRecording(false);
        setAssistantState('idle');
        wakeWordService.resume();
      },
    });

    if (!started) {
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
        setMode('orb');
        modeRef.current = 'orb';
        if (assistantStateRef.current === 'speaking') {
          jarvisStreamService.registerInterruption();
          setAssistantState('listening');
          setTimeout(() => {
            startVoiceListeningRef.current(true);
          }, 80);
          return;
        }
        if (
          (assistantStateRef.current === 'idle' ||
            (assistantStateRef.current === 'thinking' && jarvisStreamService.canAccumulate())) &&
          !isProcessingVoiceRef.current &&
          !isRecordingOrStartingRef.current
        ) {
          startVoiceListening();
        }
      });
      return cleanup;
    }
  }, [startVoiceListening]);

  // Sincronização automática do Sentinela de Voz ("Jarvis") com o ciclo de vida do assistente
  useEffect(() => {
    wakeWordService.isAssistantSpeaking = assistantState === 'speaking';

    if (isVoiceRecording || assistantState === 'listening') {
      wakeWordService.pause();
    } else if (assistantState === 'idle' || assistantState === 'speaking') {
      wakeWordService.resume();
    }
  }, [assistantState, isVoiceRecording]);

  // Watchdog do sentinela de wake word
  useEffect(() => {
    const interval = setInterval(() => {
      // Só verifica em idle (durante fala/escuta o sentinela é pausado propositalmente)
      if (assistantStateRef.current === 'idle' && !isVoiceRecording) {
        wakeWordService.healthCheck();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [isVoiceRecording]);

  // Sentinela de Palavra de Ativação 'Jarvis' em Segundo Plano (24/7)
  useEffect(() => {
    wakeWordService.init({
      onWakeDetected: (commandRemainder) => {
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

        // 3. Resposta vocal curta de confirmação
        setTimeout(() => {
          jarvisStreamService.speakTextFallback('Pois não, senhor.').catch(() => {});
        }, 200);

        // 4. Se o usuário falou uma ordem completa junto ("Jarvis, que horas são"), processa direto
        if (commandRemainder && commandRemainder.trim().length >= 4) {
          setTimeout(() => {
            handleSubmitRef.current(commandRemainder.trim());
          }, 400);
          return;
        }

        // 5. Se só falou "Jarvis", abre o microfone após o "Pois não, senhor"
        setTimeout(() => {
          startVoiceListeningRef.current(wasSpeaking);
        }, 900);
      },
      onAmbientDoubtDetected: (doubtText) => {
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
    const query = (customQuery || prompt).trim();
    if (!query) return;

    turnActiveRef.current = true;

    if (assistantStateRef.current === 'speaking') {
      jarvisStreamService.registerInterruption();
    }

    if (isVoiceRecording) {
      cancelVoiceListening();
    }

    setPrompt('');
    setAssistantState('thinking');
    setLiveStreamText('');

    if (!query.startsWith('[SISTEMA:')) {
      const userMessage: Message = {
        id: `usr-${Date.now()}`,
        sender: 'user',
        text: query,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, userMessage]);
    }

    let capturedTool = '';

    await jarvisStreamService.streamQuery(query, {
      onStep: (steps) => {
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
        const lastAnswer = lastJarvisAnswerRef.current.trim();
        if (
          modeRef.current === 'orb' &&
          lastAnswer.endsWith('?') &&
          !isRecordingOrStartingRef.current &&
          !isProcessingVoiceRef.current
        ) {
          setTimeout(() => {
            if (modeRef.current === 'orb' && !isRecordingOrStartingRef.current && !isProcessingVoiceRef.current) {
              startVoiceListeningRef.current(false);
            }
          }, 600);
        }
      },
      onToolCall: (toolName) => {
        capturedTool = toolName;
      },
      onToken: (_token, fullText) => {
        setLiveStreamText(fullText);
      },
      onComplete: (finalText) => {
        turnActiveRef.current = false;
        setLiveStreamText('');
        const capturedImages = pendingImagesRef.current.slice();
        pendingImagesRef.current = [];
        const capturedSteps = liveStepsRef.current.slice();
        liveStepsRef.current = [];
        setLiveSteps([]);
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
    });
  }, [prompt, isVoiceRecording, cancelVoiceListening]);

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
    if (window.electronAPI?.notesList) {
      window.electronAPI.notesList().then((list) => {
        if (Array.isArray(list)) setNotes(list);
      });
    }
    if (window.electronAPI?.onNotesUpdated) {
      return window.electronAPI.onNotesUpdated((list) => {
        if (Array.isArray(list)) setNotes(list);
      });
    }
  }, []);

  useEffect(() => {
    if (window.electronAPI?.onNotesPanelOpen) {
      return window.electronAPI.onNotesPanelOpen((open) => setIsNotesPanelOpen(open));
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
      if (detail?.images && Array.isArray(detail.images)) {
        setFoundImages(detail.images.map((url: string) => ({ url })));
        setLastImageQuery(detail.query || '');
        pendingImagesRef.current = detail.images;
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
  const hasGreetedRef = useRef(false);
  useEffect(() => {
    if (!hasGreetedRef.current && window.electronAPI) {
      hasGreetedRef.current = true;
      setTimeout(async () => {
        let greetingExtra = '';
        try {
          const list = await window.electronAPI?.listReminders?.();
          const pending = Array.isArray(list) ? list.filter((r: any) => r.status === 'pending') : [];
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

        const startupNow = new Date();
        const startupHour = startupNow.getHours();
        const startupGreeting = (startupHour >= 6 && startupHour < 12)
          ? 'Bom dia'
          : (startupHour >= 12 && startupHour < 18)
          ? 'Boa tarde'
          : 'Boa noite';

        handleSubmit(
          `[SISTEMA: INÍCIO DE SESSÃO] ` +
          `Abra com "${startupGreeting}, senhor." (agora são exatamente ${startupNow.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}). ` +
          `SEMPRE me chame de "Senhor". NUNCA use meu nome completo (nem user_nome do [MEM]). ` +
          `Em seguida, consulte e resuma minha agenda e compromissos com base nestes dados: ${greetingExtra} ` +
          `Não use [[ACTION:list_reminders]] nem [[ACTION:show_reminders]] — os dados já estão informados acima. ` +
          `Responda em 2 a 3 frases no estilo britânico formal, apresentando a agenda e se colocando à disposição.`
        );
      }, 1500);
    }
  }, [handleSubmit]);

  const handleTestVoice = async () => {
    if (isTestingVoice) return;
    setIsTestingVoice(true);
    setAssistantState('speaking');
    
    await jarvisStreamService.testVoiceAudio();

    setTimeout(() => {
      setIsTestingVoice(false);
      setAssistantState('idle');
    }, 4500);
  };

  const handleClose = () => {
    if (isVoiceRecording) {
      cancelVoiceListening();
    }
    if (window.electronAPI) {
      window.electronAPI.hideWindow();
    }
  };

  const switchToMode = useCallback((targetMode: AppMode) => {
    setMode(targetMode);
    modeRef.current = targetMode;
    if (window.electronAPI) {
      window.electronAPI.setWindowMode(targetMode);
    }
  }, []);

  const openKnowledgeGraph = useCallback(() => {
    switchToMode('hud');
    setActiveTab('memory');
  }, [switchToMode]);

  useEffect(() => {
    const handleOpenGraphEvent = () => {
      openKnowledgeGraph();
    };
    window.addEventListener('jarvis:open-memory-graph', handleOpenGraphEvent);
    return () => window.removeEventListener('jarvis:open-memory-graph', handleOpenGraphEvent);
  }, [openKnowledgeGraph]);

  // Listener para alternância de modo disparada por comando de voz/ferramenta (set_mode)
  useEffect(() => {
    const handleSetModeEvent = (e: any) => {
      const targetMode = e.detail?.mode === 'orb' ? 'orb' : 'hud';
      switchToMode(targetMode);
    };
    window.addEventListener('jarvis:set-mode', handleSetModeEvent);
    return () => window.removeEventListener('jarvis:set-mode', handleSetModeEvent);
  }, [switchToMode]);

  /* =========================================================================
     MODO 1: ORBE FLUTUANTE PURO (Arrastável no anel + Clique Tátil no Centro)
     ========================================================================= */
  if (mode === 'orb') {
    const now = Date.now();
    const pendingReminders = reminders.filter((r: any) => r.status === 'pending' && r.type !== 'appointment');
    const pendingAppointments = reminders.filter((r: any) => r.status === 'pending' && r.type === 'appointment');
    const overdueItems = [...pendingAppointments, ...pendingReminders].filter((r: any) => r.dueAt < now);
    const upcomingAppointments = pendingAppointments.filter((r: any) => r.dueAt >= now);
    const upcomingReminders = pendingReminders.filter((r: any) => r.dueAt >= now);

    return (
      <div className="w-full h-full flex items-stretch justify-end relative pointer-events-auto">
        {/* Painel lateral do orb — só ocupa espaço e é renderizado quando isNotesOpen for true */}
        {isNotesOpen && (
          <div className="w-[260px] flex flex-col pointer-events-auto bg-slate-950/95 backdrop-blur-xl border-r border-cyan-500/30 animate-in fade-in slide-in-from-left-4 duration-300 shrink-0">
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

        <div className="w-[440px] h-[440px] pointer-events-auto flex items-center justify-center shrink-0">
          <JarvisOrb 
            intensity={orbIntensity} 
            state={isVoiceRecording ? 'listening' : assistantState} 
            onClick={() => {
              if (isVoiceRecording) {
                stopAndSendVoice();
              } else if (assistantState === 'speaking') {
                jarvisStreamService.registerInterruption();
                setAssistantState('listening');
                setTimeout(() => {
                  if (modeRef.current === 'orb' && !isProcessingVoiceRef.current && !isVoiceRecording) {
                    startVoiceListeningRef.current(true);
                  }
                }, 80);
              } else {
                startVoiceListeningRef.current();
              }
            }}
          />
        </div>
      </div>
    );
  }

  /* =========================================================================
     MODO 2: HUD COMPLETO SPOTLIGHT/RAYCAST (Ctrl+Shift+Espaço / Modo Texto)
     ========================================================================= */
  return (
    <div className="flex flex-col h-screen w-screen max-h-screen max-w-screen p-3 select-none bg-transparent overflow-hidden">
      {/* Container Principal Spotlight HUD com Glassmorphism */}
      <div className="flex flex-col flex-1 min-h-0 bg-slate-950/85 backdrop-blur-2xl border border-cyan-500/25 rounded-2xl shadow-2xl shadow-cyan-950/70 overflow-hidden relative">
        
        {/* Glows de fundo */}
        <div className="absolute -top-24 -left-24 w-72 h-72 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 -right-24 w-72 h-72 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

        {/* Barra Superior Draggable do HUD */}
        <div className="drag-region shrink-0 flex items-center justify-between px-4 py-2.5 border-b border-cyan-500/20 bg-slate-900/60 z-20">
          <div className="flex items-center gap-3">
            {/* Indicador de Status com Arc Reactor */}
            <div className="relative flex items-center justify-center w-6 h-6">
              <div className={`absolute inset-0 rounded-full border border-cyan-400/60 ${assistantState !== 'idle' ? 'animate-arc-spin' : ''}`} />
              <div className={`w-2.5 h-2.5 rounded-full transition-colors duration-500 ${
                assistantState === 'speaking' ? 'bg-emerald-400 shadow-[0_0_12px_#34d399]' :
                assistantState === 'thinking' ? 'bg-amber-400 shadow-[0_0_12px_#fbbf24]' :
                assistantState === 'listening' || isVoiceRecording ? 'bg-cyan-400 shadow-[0_0_14px_#00f5ff] animate-pulse' :
                'bg-blue-600 shadow-[0_0_8px_#2563eb]'
              }`} />
            </div>

            <span className="font-black text-sm tracking-widest bg-gradient-to-r from-cyan-400 via-sky-300 to-blue-400 bg-clip-text text-transparent">
              JARVIS
            </span>

            {/* SELETOR DE ABAS PRINCIPAL (CONVERSA VS MEMÓRIA VS LEMBRETES) */}
            <div className="no-drag flex items-center p-0.5 rounded-lg bg-slate-950/80 border border-cyan-500/30 shadow-inner">
              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-mono font-bold transition-all cursor-pointer ${
                  activeTab === 'chat'
                    ? 'bg-cyan-500 text-slate-950 shadow-[0_0_12px_rgba(6,182,212,0.6)]'
                    : 'text-slate-400 hover:text-cyan-300 hover:bg-slate-900/60'
                }`}
                title="Visualizar tela de conversa e mensagens"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>CONVERSA</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('memory')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-mono font-bold transition-all cursor-pointer ${
                  activeTab === 'memory'
                    ? 'bg-cyan-500 text-slate-950 shadow-[0_0_12px_rgba(6,182,212,0.6)]'
                    : 'text-cyan-300/80 hover:text-cyan-200 hover:bg-slate-900/60'
                }`}
                title="Visualizar Grafo Sináptico de Memória"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>MEMÓRIA</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('apps')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-mono font-bold transition-all cursor-pointer relative ${
                  activeTab === 'apps'
                    ? 'bg-cyan-500 text-slate-950 shadow-[0_0_12px_rgba(6,182,212,0.6)]'
                    : 'text-cyan-300/80 hover:text-cyan-200 hover:bg-slate-900/60'
                }`}
                title="Visualizar Apps do Jarvis (Agenda e Bloco de Notas)"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>APPS</span>
                {reminders.filter(r => r.status === 'pending').length > 0 && (
                  <span className="w-4 h-4 bg-rose-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                    {reminders.filter(r => r.status === 'pending').length}
                  </span>
                )}
              </button>
            </div>

            {/* Indicador de Memória Autônoma de 30 Dias */}
            <div 
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/80 border border-cyan-500/20 text-[10px] font-mono text-cyan-300"
              title={`Ciclo de memória autônoma: ${daysRemaining} dias restantes.`}
            >
              <Database className="w-3.5 h-3.5 text-cyan-400" />
              <span>{daysRemaining}d ciclo</span>
            </div>
          </div>

          {/* Atalhos e Controles */}
          <div className="no-drag flex items-center gap-2">
            {/* Botão de Toggle de Voz no Header */}
            <button
              onClick={isVoiceRecording ? stopAndSendVoice : () => startVoiceListening(assistantState === 'speaking')}
              className={`p-1.5 px-2.5 rounded-lg border transition-all text-xs flex items-center gap-1.5 cursor-pointer ${
                isVoiceRecording 
                  ? 'bg-cyan-500 border-cyan-300 text-slate-950 font-bold shadow-[0_0_14px_rgba(0,245,255,0.6)] animate-pulse' 
                  : 'bg-cyan-950/60 border-cyan-500/40 text-cyan-300 hover:bg-cyan-900/60'
              }`}
              title="Ativar Microfone (Ctrl+Shift+V ou Alt+Espaço)"
            >
              {isVoiceRecording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-3.5 h-3.5 text-cyan-400" />}
              <span className="font-mono text-[10px]">{isVoiceRecording ? 'OUVINDO' : 'FALAR'}</span>
            </button>

            {/* Botão de Teste de Voz */}
            <button
              onClick={handleTestVoice}
              disabled={isTestingVoice}
              className={`p-1.5 px-2.5 rounded-lg border transition-all text-xs flex items-center gap-1.5 cursor-pointer ${
                isTestingVoice
                  ? 'bg-emerald-600 border-emerald-400 text-white animate-pulse shadow-[0_0_12px_rgba(16,185,129,0.4)]'
                  : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60 shadow-[0_0_8px_rgba(16,185,129,0.2)]'
              }`}
              title="Testar áudio de resposta com a voz da ElevenLabs agora"
            >
              <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
              <span className="font-mono text-[10px]">{isTestingVoice ? 'FALANDO...' : 'OUVIR VOZ'}</span>
            </button>

            {/* Botão para mudar para o Modo Orbe */}
            <button
              onClick={() => switchToMode('orb')}
              className="p-1.5 px-2.5 rounded-lg border border-cyan-500/30 bg-cyan-950/50 text-cyan-300 hover:bg-cyan-900/60 transition-all text-xs flex items-center gap-1 shadow-sm cursor-pointer"
              title="Ativar Orbe 3D Flutuante (Ctrl+Shift+V)"
            >
              <CircleDot className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
              <span className="font-mono text-[10px]">ORBE 3D</span>
            </button>

            {/* Botão Fechar/Ocultar */}
            <button
              onClick={handleClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-slate-800/60 transition-colors cursor-pointer"
              title="Ocultar (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* CORPO PRINCIPAL: ABA MEMÓRIA, ABA LEMBRETES OU ABA CONVERSA */}
        {activeTab === 'memory' ? (
          <div className="flex-1 min-h-0 flex flex-col relative w-full h-full overflow-hidden">
            <KnowledgeGraphView onClose={() => setActiveTab('chat')} />
          </div>
        ) : activeTab === 'apps' ? (
          <AppsView
            remindersView={
              <div className="flex-1 min-h-0 flex flex-col p-4 bg-slate-950/70 overflow-hidden font-mono text-xs">
                <div className="flex items-center justify-between pb-3 border-b border-cyan-500/20 mb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-cyan-400" />
                    <span className="font-bold text-cyan-300 text-sm">AGENDA — LEMBRETES E COMPROMISSOS</span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {reminders.filter(r => r.status === 'pending').length} pendente(s)
                  </span>
                </div>
                <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                  {reminders.length === 0 ? (
                    <div className="text-center py-12 text-slate-500">
                      <FileText className="w-10 h-10 mx-auto mb-2 opacity-40 text-cyan-400" />
                      <p>Nenhum lembrete registrado.</p>
                      <p className="text-[10px] text-slate-600 mt-1">Diga: "Jarvis, me lembre de beber água daqui a 1 minuto"</p>
                    </div>
                  ) : (
                    reminders.map((rem) => (
                      <div
                        key={rem.id}
                        className={`p-3 rounded-xl border transition-all flex items-start justify-between gap-3 ${
                          rem.status === 'pending'
                            ? 'bg-slate-900/90 border-cyan-500/40 shadow-sm'
                            : 'bg-slate-950/40 border-slate-800/60 opacity-60'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className={`font-bold text-sm ${rem.status === 'pending' ? 'text-cyan-200' : 'text-slate-400 line-through'}`}>
                              {rem.title}
                            </span>
                            <span
                              className={`text-[9px] px-1.5 py-0.5 rounded uppercase font-bold ${
                                rem.status === 'pending'
                                  ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/40'
                                  : rem.status === 'triggered'
                                  ? 'bg-amber-950 text-amber-300 border border-amber-500/40'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {rem.status === 'pending' ? 'Pendente' : rem.status === 'triggered' ? 'Disparado' : 'Concluído'}
                            </span>
                          </div>
                          <p className="text-slate-300 text-xs font-sans">{rem.content}</p>
                          <div className="text-[10px] text-amber-400/90 flex items-center gap-1.5 pt-1">
                            <span>⏰ Horário: {new Date(rem.dueAt).toLocaleString('pt-BR')}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 pt-1">
                          {rem.status === 'pending' && (
                            <button
                              onClick={() => window.electronAPI?.dismissReminder?.(rem.id)}
                              className="p-1.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-900 border border-emerald-500/40 text-emerald-300 transition-all cursor-pointer"
                              title="Marcar como feito"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            onClick={() => window.electronAPI?.deleteReminder?.(rem.id)}
                            className="p-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-900 border border-rose-500/30 text-rose-300 transition-all cursor-pointer"
                            title="Excluir lembrete"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            }
          />
        ) : (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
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

            {/* Histórico de Mensagens */}
            <div 
              ref={messagesContainerRef}
              className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 font-sans text-sm"
            >
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div className="flex items-center gap-1.5 mb-1 px-1">
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                  {msg.sender === 'user' ? 'Você' : 'JARVIS'}
                </span>
                <span className="text-[10px] font-mono text-slate-600">{msg.timestamp}</span>
              </div>

              <div
                className={`max-w-[85%] rounded-xl px-4 py-2.5 backdrop-blur-md leading-relaxed ${
                  msg.sender === 'user'
                    ? 'bg-gradient-to-r from-blue-600/80 to-cyan-600/80 text-white shadow-md shadow-cyan-950/40 border border-cyan-400/30'
                    : msg.sender === 'system'
                    ? 'bg-amber-950/40 text-amber-200 border border-amber-500/30 font-mono text-xs'
                    : 'bg-slate-900/80 text-slate-100 border border-cyan-500/20 shadow-inner'
                }`}
              >
                <div className="whitespace-pre-wrap">{msg.text}</div>

                {msg.images && msg.images.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-cyan-500/20">
                    <div className="grid grid-cols-3 gap-1.5 max-w-md">
                      {msg.images.slice(0, 6).map((url, idx) => (
                        <img
                          key={idx}
                          src={url}
                          alt=""
                          loading="lazy"
                          className="rounded border border-violet-500/30 hover:border-violet-400 transition-all cursor-pointer object-cover"
                          style={{ aspectRatio: '1' }}
                          onClick={() => {
                            window.dispatchEvent(new CustomEvent('jarvis:images-found', {
                              detail: { images: msg.images, query: '' },
                            }));
                            window.electronAPI?.openImagePanel?.();
                          }}
                          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {msg.steps && msg.steps.length > 0 && (
                  <StepsTracker steps={msg.steps} isLive={false} />
                )}

                {msg.toolUsed && (
                  <div className="mt-2 pt-2 border-t border-cyan-500/20 flex items-center gap-1.5 text-xs text-cyan-400 font-mono">
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Ferramenta executada: <strong>{msg.toolUsed}</strong></span>
                  </div>
                )}
              </div>
            </div>
          ))}

          {/* Visualizador de Streaming ao Vivo e Etapas do Raciocínio */}
          {(liveStreamText || (liveSteps.length > 0 && turnActiveRef.current)) && (
            <div className="flex flex-col items-start">
              <div className="flex items-center gap-1.5 mb-1 px-1">
                <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 animate-pulse">
                  JARVIS ({assistantState === 'thinking' ? 'Raciocinando' : 'Transmitindo'})
                </span>
              </div>
              <div className="max-w-[85%] rounded-xl px-4 py-2.5 bg-slate-900/90 text-slate-100 border border-cyan-400/40 shadow-lg shadow-cyan-950/50 leading-relaxed">
                {liveSteps.length > 0 && (
                  <StepsTracker steps={liveSteps} isLive={true} />
                )}
                {liveStreamText && <div className="whitespace-pre-wrap">{liveStreamText}</div>}
                <div className="mt-2 flex items-center gap-1 text-[11px] text-cyan-400 font-mono">
                  <span className="inline-block w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
                  {assistantState === 'thinking' ? 'Processando dados...' : 'Gerando em tempo real...'}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Banner Ativo Quando Microfone Está Gravando */}
        {isVoiceRecording && (
          <div className="no-drag shrink-0 mx-4 mb-2 p-3 rounded-xl bg-slate-900/90 border border-cyan-500/40 shadow-lg shadow-cyan-950/40 flex items-center justify-between animate-in fade-in duration-200">
            <div className="flex items-center gap-3">
              <div className="relative flex items-center justify-center w-4 h-4">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-3 w-3 bg-cyan-400" />
              </div>
              <div className="flex flex-col">
                <span className="text-xs font-semibold text-cyan-300">
                  Microfone ativo — Fale seu comando...
                </span>
                <span className="text-[10px] text-slate-400 font-mono">
                  Envio automático ao pausar a fala, ou clique em Enviar
                </span>
              </div>
            </div>

            {/* Medidor de VU em tempo real */}
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5 bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800">
                <span className="text-[10px] font-mono text-slate-400">VU:</span>
                <div className="w-20 h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div 
                    className="h-full bg-gradient-to-r from-blue-600 via-cyan-400 to-sky-300 transition-all duration-75"
                    style={{ width: `${Math.min(100, micVolume)}%` }}
                  />
                </div>
                <span className="text-[10px] font-mono text-cyan-300 w-7 text-right">{micVolume}%</span>
              </div>

              <button
                onClick={stopAndSendVoice}
                className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium flex items-center gap-1 shadow-md shadow-cyan-950"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Enviar</span>
              </button>

              <button
                onClick={() => cancelVoiceListening(true)}
                className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}

        {/* Visualizador de Equalizador / Status do Jarvis */}
        <div className="shrink-0 px-4 py-1.5 flex items-center justify-between border-t border-cyan-500/15 bg-slate-950/60">
          <div className="flex items-center gap-2">
            <div className="flex items-end gap-1 h-5 w-24">
              {visualizerValues.map((val, idx) => (
                <div
                  key={idx}
                  style={{ height: `${Math.min(100, Math.max(15, (val / 100) * 20))}px` }}
                  className={`w-1 rounded-full transition-all duration-75 ${
                    isVoiceRecording
                      ? 'bg-gradient-to-t from-blue-600 to-cyan-300'
                      : assistantState === 'speaking'
                      ? 'bg-gradient-to-t from-cyan-500 to-emerald-400'
                      : assistantState === 'thinking'
                      ? 'bg-gradient-to-t from-amber-500 to-cyan-400'
                      : 'bg-slate-700/60'
                  }`}
                />
              ))}
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              {isVoiceRecording ? `Captando voz (${micVolume}%)` :
               assistantState === 'speaking' ? 'ElevenLabs Audio Stream' :
               assistantState === 'thinking' ? 'Gemini Flash...' :
               'Aguardando instrução'}
            </span>
          </div>

          {/* Quick Tool Launch Pills */}
          <div className="hidden sm:flex items-center gap-1.5 flex-wrap">
            <button
              onClick={() => handleSubmit('que horas são?')}
              className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-900/90 border border-slate-700/50 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors flex items-center gap-1"
            >
              <Clock className="w-2.5 h-2.5 text-cyan-400" />
              <span>Horas</span>
            </button>
            <button
              onClick={() => handleSubmit('abra o google chrome')}
              className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-900/90 border border-slate-700/50 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors flex items-center gap-1"
            >
              <Globe className="w-2.5 h-2.5 text-cyan-400" />
              <span>Chrome</span>
            </button>
            <button
              onClick={() => handleSubmit('abra a pasta downloads')}
              className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-900/90 border border-slate-700/50 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors flex items-center gap-1"
            >
              <Folder className="w-2.5 h-2.5 text-cyan-400" />
              <span>Downloads</span>
            </button>
            <button
              onClick={() => handleSubmit('liste os arquivos da pasta downloads')}
              className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-900/90 border border-slate-700/50 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors flex items-center gap-1"
            >
              <FileText className="w-2.5 h-2.5 text-cyan-400" />
              <span>Arquivos</span>
            </button>
            <button
              onClick={() => handleSubmit('pesquise na internet as principais notícias de hoje')}
              className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-900/90 border border-slate-700/50 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-300 transition-colors flex items-center gap-1"
            >
              <Search className="w-2.5 h-2.5 text-cyan-400" />
              <span>Pesquisa Web</span>
            </button>
          </div>
        </div>

        {/* Barra de Entrada / Prompt com Botão de Microfone em Destaque */}
        <div className="no-drag shrink-0 p-3 border-t border-cyan-500/20 bg-slate-900/90">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
            className="flex items-center gap-2 relative"
          >
            {/* Botão de Microfone Principal */}
            <button
              type="button"
              onClick={isVoiceRecording ? stopAndSendVoice : () => startVoiceListening(assistantState === 'speaking')}
              className={`p-3 rounded-xl border flex items-center justify-center transition-all ${
                isVoiceRecording
                  ? 'bg-cyan-500 border-cyan-300 text-slate-950 shadow-lg shadow-cyan-950 animate-pulse'
                  : 'bg-cyan-950/70 border-cyan-500/40 text-cyan-300 hover:bg-cyan-900/60 hover:text-cyan-200 shadow-md shadow-cyan-950/40'
              }`}
              title="Gravar Voz (Ctrl+Shift+V ou Alt+Espaço)"
            >
              {isVoiceRecording ? <Square className="w-4 h-4 fill-current" /> : <Mic className="w-4 h-4" />}
            </button>

            {/* Input de Texto */}
            <div className="relative flex-1 flex items-center">
              <input
                ref={inputRef}
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={isVoiceRecording ? "Microfone ligado... Fale seu comando ou digite aqui..." : "Digite uma instrução ou clique no microfone ao lado..."}
                className="w-full bg-slate-950/80 border border-cyan-500/30 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/20 rounded-xl px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition-all shadow-inner font-sans"
              />
            </div>

            {/* Botão de Envio de Texto */}
            <button
              type="submit"
              disabled={assistantState === 'thinking' || !prompt.trim()}
              className="flex items-center justify-center p-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-medium shadow-lg shadow-cyan-950/50 disabled:opacity-40 disabled:cursor-not-allowed transition-all transform active:scale-95"
              title="Enviar texto (Enter)"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    )}

      </div>
    </div>
  );
}
