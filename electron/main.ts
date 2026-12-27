import {recoverCursor} from './nativeCursor';
import { registerWindowGuide, openWindowTitles, executable as guideExecutable } from './windowGuide';
import {registerAgent} from './agentRuntime';
import { registerUiTasks, automaticCapture } from './uiTask';
import { catalog as installedApps } from './windowsApps';
import { vocabularySource } from './engines/vocabulary';
import { SUPER_VL } from './guideCore';
import { registerLocalDesktop } from './localDesktop';
import { uiTools } from './uiTools';
import { attachHudWindow, portalPreferences, registerHudShortcut } from './hudWindow';
import { complete as engineComplete, previousChat } from './engines/completion';
import { traceVoiceProfile } from './engines/log';
import { registerEngines } from './engines/runtime';
import { isInworldStt } from './engines/schema';
import { errorText as engineError } from './engines/catalog';
import { isInworldTts } from './engines/schema';
import { voicePreferences, speakerChecks, sttLabels } from './voicePreferences';
import { app, dialog, BrowserWindow, globalShortcut, Tray, Menu, nativeImage, ipcMain, session, screen, Notification, powerSaveBlocker, shell, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import http from 'http';
import dotenv from 'dotenv';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { registerToolsIPC, readSelectedText } from './tools';
import { registerSpotifyIPC } from './spotify';
import { registerRemindersIPC, startReminderLoop } from './reminders';
import { registerNotesIPC } from './notes';
import { loadMemoryFromDisk, saveMemoryToDisk } from './memory';
import { speakerAuth } from './speakerAuth';
import { bindLiveSpeaker } from './engines/liveIdentity';
import { systemOne } from './systemOne';
import { projectAuditor } from './projectAuditor';
import { checkDestructiveToolPermission } from './toolPolicy';
import { logger, TurnTelemetry, normalizeSttTelemetryLabel } from './log';
import {
  getHardwareStatus,
  checkConnectivityAndNotify,
  shouldPausePassiveListening,
  getPassiveListeningGuardStatus,
} from './hardwareMonitor';
import { cancelPocketTts, stopPocketTts, speakLocalTts, speakPocketTts, isPocketTtsServerActive } from './localTts';
import { openRouterTts } from './openRouterTts';
import { jarvisTts } from './jarvisTts';
import { localStt } from './localStt';
import {
  createInitialAmbientSttState,
  updateAmbientSttStatus,
  AmbientSttState,
  dispatchAmbientStt,
  executeModeAwareStt,
  SttReason,
  SttResult,
} from './ambientSttTracker';

// Re-exporta tipos para manter compatibilidade
export type { SttReason, SttResult };

// Suprime oclusão nativa de janela no Windows
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// Permite reprodução imediata de áudio sem restrição de gesto de clique
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Carrega exclusivamente o .env da raiz do projeto (sem fallback para cwd ou outros arquivos .env.*)
const ROOT_ENV_PATH = path.resolve(__dirname, '../.env');
dotenv.config({ path: ROOT_ENV_PATH });
const ENABLE_LOCAL_LLM = false;

// Inicializa observabilidade e redação de segredos
logger.refreshSecretPatterns();
logger.init();

console.log('[ENV] TAVILY_API_KEY:', process.env.TAVILY_API_KEY ? `OK (${process.env.TAVILY_API_KEY.length} chars)` : 'AUSENTE');
console.log('[ENV] SERPER_API_KEY:', process.env.SERPER_API_KEY ? `OK (${process.env.SERPER_API_KEY.length} chars)` : 'AUSENTE');
console.log('[ENV] GROQ_API_KEY:', process.env.GROQ_API_KEY ? `OK (${process.env.GROQ_API_KEY.length} chars)` : 'AUSENTE');
console.log('[ENV] SPOTIFY_CLIENT_ID:', process.env.SPOTIFY_CLIENT_ID ? `OK (${process.env.SPOTIFY_CLIENT_ID.length} chars)` : 'AUSENTE');

// Captura de falhas não tratadas no processo principal
process.on('uncaughtException', (err: any) => {
  console.error('[FATAL] uncaughtException no processo principal:', err?.stack || err);
});

process.on('unhandledRejection', (reason: any) => {
  console.error('[FATAL] unhandledRejection no processo principal:', reason?.stack || reason);
});

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
const ORB_BAR_WIDTH = 332;
const ORB_BAR_HEIGHT = 56;
const ORB_TOP_OFFSET = 14;
const ORB_PANEL_HEIGHT = 420;
const ORB_WINDOW = ORB_BAR_WIDTH;
const ORB_HIT_RADIUS = 170;

function getDefaultOrbBounds(refBounds?: Electron.Rectangle): Electron.Rectangle {
  const display = refBounds
    ? screen.getDisplayMatching(refBounds)
    : screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const x = Math.round(workArea.x + (workArea.width - ORB_BAR_WIDTH) / 2);
  const y = Math.round(workArea.y + ORB_TOP_OFFSET);
  return {
    x,
    y,
    width: ORB_BAR_WIDTH,
    height: ORB_BAR_HEIGHT,
  };
}

// Garante instância única do Jarvis
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      applyWindowMode(currentMode);
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function resolveAssetPath(relativePath: string): string {
  const inDist = path.join(__dirname, relativePath);
  const inSource = path.join(__dirname, '../electron', relativePath);
  const inRoot = path.join(__dirname, '..', relativePath);
  
  if (fs.existsSync(inDist)) return inDist;
  if (fs.existsSync(inSource)) return inSource;
  return inRoot;
}

function getTrayIcon(): Electron.NativeImage {
  const iconPath = resolveAssetPath('assets/icon.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }
  return nativeImage.createEmpty();
}

/**
 * Verifica se um endpoint HTTP está ativo antes de tentar carregar
 */
function isServerReachable(urlStr: string, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlStr);
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: parsed.pathname || '/',
          method: 'GET',
          timeout: timeoutMs,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode === 200 && res.headers['x-jarvis-instance'] === (process.env.JARVIS_DEV_INSTANCE || 'standalone'));
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => {
        resolve(false);
      });
      req.end();
    } catch {
      resolve(false);
    }
  });
}

/**
 * Carrega a UI com suporte a espera do Vite dev server e fallback limpo para o build local
 */
async function loadWindowContent(win: BrowserWindow) {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  const distIndex = path.join(__dirname, '../dist/index.html');
  const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;

  if (isDev) {
    // Tenta conectar ao Vite dev server com retry inteligente
    let serverAvailable = false;
    for (let i = 0; i < 15; i++) {
      serverAvailable = await isServerReachable(devServerUrl, 400);
      if (serverAvailable) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    if (serverAvailable && !win.isDestroyed()) {
      console.log(`[JARVIS] Conectado ao servidor Vite em ${devServerUrl}`);
      await win.loadURL(devServerUrl);
      return;
    }
    console.error('[JARVIS] Vite ausente ou de outra instancia. Verifique a porta 5173.');
    app.quit();
    return;
  }

  if (fs.existsSync(distIndex) && !win.isDestroyed()) {
    await win.loadFile(distIndex);
  } else if (!win.isDestroyed()) {
    console.error('[JARVIS] Arquivo de produção não encontrado:', distIndex);
  }
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, 'preload.js');

  const initialOrbBounds = getDefaultOrbBounds();
  const win = new BrowserWindow({
    x: initialOrbBounds.x,
    y: initialOrbBounds.y,
    width: initialOrbBounds.width,
    height: initialOrbBounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false, // Visível na barra de tarefas no modo HUD
    resizable: false,
    show: false,
    backgroundColor: '#00000000',
    hasShadow: false,
    webPreferences: {
      preload: preloadPath,
      ...portalPreferences,
      webSecurity: false, // Desabilita restrições CORS para requisições do assistente
    },
  });

  win.setContentProtection(true);
  mainWindow = win;
  getHudWindow = attachHudWindow(win);

  // Encaminha logs e erros do renderer para o subsistema unificado de observabilidade
  win.webContents.on('console-message', (event: any, ...args: any[]) => {
    logger.handleConsoleMessage(event, ...args);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[CRASH] Renderer process gone (reason: ${details.reason}, exitCode: ${details.exitCode})`);
  });

  win.once('ready-to-show', () => {
    applyWindowMode('orb');
  });

  // Concede acesso ao microfone sem popup de permissão
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media') {
      callback(true);
      return;
    }
    callback(true);
  });

  // Intercepta fechamento para apenas ocultar a janela em 2º plano
  win.on('close', (event) => {
    console.info('[Window] close', { isQuitting, mode: currentMode });
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
      win.webContents.send('window:visibility-change', false);
      return false;
    }
  });

  win.on('closed', () => console.info('[Window] closed'));
  win.on('show', () => {
    console.info('[Window] show', currentMode);
    win.webContents.send('window:visibility-change', true);
  });

  win.on('hide', () => {
    console.info('[Window] hide', currentMode);
    win.webContents.send('window:visibility-change', false);
  });

  // Carrega conteúdo de forma assíncrona e resiliente
  loadWindowContent(win);

  return win;
}

function createTray() {
  const icon = getTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('JARVIS - Assistente Inteligente (Ctrl+Shift+Espaço)');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Abrir Jarvis',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Ocultar Jarvis',
      click: () => {
        if (mainWindow) {
          mainWindow.hide();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Sair',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      applyWindowMode(currentMode);
      mainWindow.show();
      mainWindow.focus();
    }
  });

  tray.on('double-click', () => {
    if (mainWindow) {
      applyWindowMode(currentMode);
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

let getHudWindow: () => BrowserWindow | null = () => null;
let currentMode: 'orb' | 'stage' = 'orb';
let orbHitTestInterval: NodeJS.Timeout | null = null;
let savedBoundsBeforePanel: Electron.Rectangle | null = null;
let savedOrbBoundsBeforeStage: Electron.Rectangle | null = null;
let hasInitializedOrbPosition = false;
let isDraggingOrb = false;

function openOrbSidePanel(panelWidth: number, ipcChannel: string) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  savedBoundsBeforePanel = { ...bounds };
  const display = screen.getDisplayMatching(bounds);
  const workArea = display.workArea;

  const totalWidth = ORB_BAR_WIDTH + panelWidth;
  let newX = bounds.x - panelWidth;
  if (newX < workArea.x) newX = workArea.x;
  if (newX + totalWidth > workArea.x + workArea.width) {
    newX = Math.max(workArea.x, workArea.x + workArea.width - totalWidth);
  }
  const targetHeight = Math.max(bounds.height, ORB_PANEL_HEIGHT);
  let newY = bounds.y;
  if (newY + targetHeight > workArea.y + workArea.height) {
    newY = Math.max(workArea.y, workArea.y + workArea.height - targetHeight);
  }

  mainWindow.setBounds({
    x: newX,
    y: newY,
    width: totalWidth,
    height: targetHeight,
  });
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send(ipcChannel, true);
}

function restoreOrbBoundsAfterPanel(ipcChannel: string) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setIgnoreMouseEvents(false);
  if (savedBoundsBeforePanel) {
    mainWindow.setBounds(savedBoundsBeforePanel);
    savedBoundsBeforePanel = null;
  } else {
    const b = mainWindow.getBounds();
    if (currentMode === 'orb' && (b.width !== ORB_BAR_WIDTH || b.height !== ORB_BAR_HEIGHT)) {
      mainWindow.setBounds(getDefaultOrbBounds(b));
    }
  }
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send(ipcChannel, false);
}

function openRemindersPanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeNotesPanel();
  closeImagePanel();
  mainWindow.setIgnoreMouseEvents(false);
  if (currentMode !== 'orb') {
    applyWindowMode('orb');
    setTimeout(() => openRemindersPanel(), 200);
    return;
  }
  if (savedBoundsBeforePanel) {
    mainWindow.webContents.send('reminders:panel-open', true);
    return;
  }
  openOrbSidePanel(360, 'reminders:panel-open');
}

function closeRemindersPanel() {
  restoreOrbBoundsAfterPanel('reminders:panel-open');
}

function openNotesPanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeRemindersPanel();
  closeImagePanel();
  mainWindow.setIgnoreMouseEvents(false);
  if (currentMode !== 'orb') {
    applyWindowMode('orb');
    setTimeout(() => openNotesPanel(), 200);
    return;
  }
  if (savedBoundsBeforePanel) {
    mainWindow.webContents.send('notes:panel-open', true);
    return;
  }
  openOrbSidePanel(380, 'notes:panel-open');
}

function closeNotesPanel() {
  restoreOrbBoundsAfterPanel('notes:panel-open');
}

function openImagePanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeRemindersPanel();
  closeNotesPanel();
  mainWindow.setIgnoreMouseEvents(false);
  if (currentMode !== 'orb') {
    applyWindowMode('orb');
    setTimeout(() => openImagePanel(), 200);
    return;
  }
  if (savedBoundsBeforePanel) {
    mainWindow.webContents.send('images:panel-open', true);
    return;
  }
  openOrbSidePanel(520, 'images:panel-open');
}

function closeImagePanel() {
  restoreOrbBoundsAfterPanel('images:panel-open');
}

function applyWindowMode(mode: 'hud' | 'orb' | 'stage') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (mode === 'hud') {
    if (currentMode === 'stage') applyWindowMode('orb');
    if (!mainWindow.isVisible()) mainWindow.showInactive();
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    mainWindow.webContents.send('set-mode', 'hud');
    return;
  }
  closeRemindersPanel();
  closeNotesPanel();
  closeImagePanel();
  const prevMode = currentMode;
  const isChangingMode = prevMode !== mode;
  currentMode = mode;

  if (orbHitTestInterval) {
    clearInterval(orbHitTestInterval);
    orbHitTestInterval = null;
  }

  if (mode === 'stage') {
    if (prevMode !== 'stage') {
      savedOrbBoundsBeforeStage = { ...mainWindow.getBounds() };
    }
    const refBounds = savedOrbBoundsBeforeStage || mainWindow.getBounds();
    const display = screen.getDisplayMatching(refBounds);
    mainWindow.setSkipTaskbar(true);
    mainWindow.setBounds({
      x: display.workArea.x,
      y: display.workArea.y,
      width: display.workArea.width,
      height: display.workArea.height,
    });
    // Etapa 15 (Parte A): Click-through total no modo Palco Fullscreen para o Senhor usar janelas por baixo
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  } else if (mode === 'orb') {
    mainWindow.setSkipTaskbar(true);
    if (prevMode === 'stage' && savedOrbBoundsBeforeStage) {
      mainWindow.setBounds({
        x: savedOrbBoundsBeforeStage.x,
        y: savedOrbBoundsBeforeStage.y,
        width: ORB_BAR_WIDTH,
        height: ORB_BAR_HEIGHT,
      });
      savedOrbBoundsBeforeStage = null;
      hasInitializedOrbPosition = true;
    } else if (!hasInitializedOrbPosition || isChangingMode) {
      mainWindow.setBounds(getDefaultOrbBounds(mainWindow.getBounds()));
      hasInitializedOrbPosition = true;
    } else {
      mainWindow.setSize(ORB_BAR_WIDTH, ORB_BAR_HEIGHT);
    }
    // Conforme AGENTS.md Regra 4: manter setIgnoreMouseEvents(false) ativo no modo Orbe (sem polling)
    mainWindow.setIgnoreMouseEvents(false);
  }
  mainWindow.setAlwaysOnTop(true, mode === 'orb' ? 'screen-saver' : 'floating');
  mainWindow.show();
  if (mode !== 'stage') {
    mainWindow.focus();
  }
  try {
    mainWindow.webContents.send('set-mode', mode);
  } catch {}
}

function registerShortcuts() {
  // 1. Modo Texto / HUD Completo: Ctrl+Shift+Espaço
  registerHudShortcut(() => getHudWindow(), () => applyWindowMode('hud'));

  // 2. Modo Voz / Orbe Flutuante de Partículas: Ctrl+Shift+V
  const voiceShortcut = 'CommandOrControl+Shift+V';
  globalShortcut.register(voiceShortcut, () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && currentMode === 'orb') {
      mainWindow.hide();
    } else {
      applyWindowMode('orb');
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('set-mode', 'orb');
      mainWindow.webContents.send('start-listening');
    }
  });

  // Atalho alternativo para Orbe de Voz: Alt+Space
  try {
    globalShortcut.register('Alt+Space', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible() && currentMode === 'orb') {
        mainWindow.hide();
      } else {
        applyWindowMode('orb');
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('set-mode', 'orb');
        mainWindow.webContents.send('start-listening');
      }
    });
  } catch {}

  // 3. Visão de Texto Selecionado ("Marca-Texto" — Etapa 14.8): Ctrl+Shift+L
  try {
    globalShortcut.register('CommandOrControl+Shift+L', async () => {
      if (!mainWindow) return;
      // Captura ANTES de focar o HUD para que Ctrl+C seja enviado à janela ativa do usuário
      const captured = await readSelectedText();
      applyWindowMode('hud');
      if (captured?.data) {
        mainWindow.webContents.send('selection:captured', captured.data);
      }
    });
  } catch {}

  console.log('[JARVIS] Atalhos globais registrados:');
  console.log(' - Ctrl+Shift+Espaço: Abrir Modo Texto (HUD Completo)');
  console.log(' - Ctrl+Shift+V ou Alt+Espaço: Abrir Orbe de Partículas (Modo Voz)');
  console.log(' - Ctrl+Shift+L: Capturar Texto Selecionado com o Mouse ("Marca-Texto")');
}

let cloudflareSttCooldownUntil = 0;
let lastAmbientSttResult: AmbientSttState = createInitialAmbientSttState();

function setupIPC() {
  const vocabulary = vocabularySource(automaticCapture, installedApps, openWindowTitles);
  const engines = registerEngines(() => mainWindow,()=>voice.read(),vocabulary);

  const voiceSettings = () => {
    const choices = engines.store.view().choices;
    const base = voice.read();
    return {...base, stt: choices.stt==='builtin' ? 'local' as const : choices.stt==='groq'||choices.stt==='cloudflare'?choices.stt as 'groq'|'cloudflare':base.stt,
      tts: choices.tts==='builtin' ? 'pocket' as const : choices.tts==='profiles'?'profiles' as const:base.tts,
      streamingTts: isInworldTts(engines.store.selected('tts')),
      streamingStt: isInworldStt(engines.store.selected('stt')),
      geminiLive: engines.store.selected('realtime')?.provider==='gemini',
      engineStt: !!engines.store.selected('stt'), live: !!engines.store.selected('realtime')};
  };
  const voice = voicePreferences(app.getPath('userData'));
  ipcMain.handle('voice:approve-local', async (event, request: string) => {
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame ||
        voice.read().requireBiometrics || typeof request !== 'string' || !request || request.length > 400 ||
        /[\r\n\u202a-\u202e\u2066-\u2069]/.test(request)) return false;
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'question', buttons: ['Cancelar', 'Permitir uma vez'], defaultId: 0, cancelId: 0,
      message: 'Pedido da escuta ambiente ou palavra de ativação sem biometria. Permitir somente esta ação local?', detail: request,
    });
    return choice.response === 1 && !voice.read().requireBiometrics;
  });
  ipcMain.handle('voice:preferences', voiceSettings);
  ipcMain.handle('voice:save-preferences', (event, patch) => {
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) throw Error('Janela inválida.');
    return voice.save(patch);
  });
  registerLocalDesktop(() => mainWindow);
  registerToolsIPC(ipcMain);
  registerSpotifyIPC(ipcMain);
  registerRemindersIPC(ipcMain, () => mainWindow);
  registerNotesIPC(ipcMain, () => mainWindow);

  // Observabilidade e Diagnóstico (Etapa 4 - T7)
  ipcMain.handle('logs:tail', (_event, filter) => {
    return logger.getTail(filter);
  });

  ipcMain.handle('logs:summary', () => {
    return logger.getSummary();
  });

  let lastWhisperResult = 'Sem transcrição local nesta sessão.';
  ipcMain.handle('logs:diagnose', () => {
    return logger.diagnoseLastFailure();
  });

  ipcMain.handle('runtime:status', async () => {
    const searxUrl = process.env.SEARXNG_URL || 'http://localhost:8080';
    let searxngAvailable = false;
    let searxngLatencyMs: number | null = null;
    try {
      const t0 = performance.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 400);
      const res = await fetch(`${searxUrl.replace(/\/+$/, '')}/healthz`, { signal: ctrl.signal }).catch(() => null);
      clearTimeout(timer);
      if (res && res.status < 400) {
        searxngAvailable = true;
        searxngLatencyMs = Math.round(performance.now() - t0);
      }
    } catch {}

    const llmProviders = {
      nvidia: Boolean(process.env.NVIDIA_API_KEY?.trim()),
      gemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
      apinex: Boolean(process.env.APINEX_API_KEY?.trim()),
      cloudflare: Boolean(process.env.CLOUDFLARE_API_TOKEN?.trim() && process.env.CLOUDFLARE_ACCOUNT_ID?.trim()),
      openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
    };
    const activeLlm = Object.entries(llmProviders).filter(([_, v]) => v).map(([k]) => k);

    const groqStt = Boolean(process.env.GROQ_API_KEY?.trim());
    const cfStt = Boolean(process.env.CLOUDFLARE_API_TOKEN?.trim() && process.env.CLOUDFLARE_ACCOUNT_ID?.trim());
    const whisperLocalStatus = localStt.getStatus();
    const openRouterTtsStatus = openRouterTts.getStatus();
    const pocketTtsActive = false;
    const ramGuardStatus = getPassiveListeningGuardStatus();
    const cooldownRemainingMs = Math.max(0, cloudflareSttCooldownUntil - Date.now());

    const summary = logger.getSummary();

    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: process.uptime(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      electronVersion: process.versions.electron,
      memoryUsage: process.memoryUsage(),
      subsystems: {
        llm: {
          providers: llmProviders,
          activeProviders: activeLlm,
          configured: activeLlm.length > 0,
        },
        tts: {
          provider:
            process.env.PREFER_LOCAL_POCKET_TTS === 'true'
              ? (pocketTtsActive ? 'pocket_tts' : openRouterTtsStatus.configured ? 'openrouter_s2_pro' : 'none')
              : (openRouterTtsStatus.configured ? 'openrouter_s2_pro' : pocketTtsActive ? 'pocket_tts' : 'none'),
          configured: pocketTtsActive || openRouterTtsStatus.configured,
          pocketTtsActive,
          openRouter: openRouterTtsStatus,
        },
        stt: {
          groq: groqStt,
          cloudflare: cfStt,
          whisperLocal: {...whisperLocalStatus,enabled:process.env.LOCAL_STT_PRIORITY !== 'false'},
          ramGuard: ramGuardStatus,
          configured: whisperLocalStatus.modelReady || groqStt || cfStt,
          inCooldown: cooldownRemainingMs > 0,
          cooldownRemainingMs,
          ambientLastResult: lastAmbientSttResult,
        },
        search: {
          searxng: {
            url: searxUrl,
            available: searxngAvailable,
            latencyMs: searxngLatencyMs,
          },
          tavily: Boolean(process.env.TAVILY_API_KEY?.trim()),
          serper: Boolean(process.env.SERPER_API_KEY?.trim()),
        },
        spotify: {
          configured: Boolean(process.env.SPOTIFY_CLIENT_ID?.trim()),
        },
        reminders: {
          active: true,
        },
        biometrics: voice.read().requireBiometrics ? speakerAuth.getVoiceStatus() : undefined,
        systemOne: systemOne.getStatus(),
        logging: {
          bufferEntries: logger.getTail().length,
          file: summary.logFilePath,
          recentErrors15Min: summary.errorCount,
          recentWarnings15Min: summary.warningCount,
        },
      },
      recentIssues: {
        errorCount: summary.errorCount,
        warningCount: summary.warningCount,
        latestFailure: summary.latestFailure,
      },
    };
  });

  ipcMain.on('window:move-by', (_event, { dx, dy }: { dx: number; dy: number }) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const [x, y] = mainWindow.getPosition();
      mainWindow.setPosition(Math.round(x + dx), Math.round(y + dy));
    }
  });

  ipcMain.on('window:set-dragging', (_event, dragging: boolean) => {
    isDraggingOrb = !!dragging;
    if (isDraggingOrb && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setIgnoreMouseEvents(false);
    }
  });

  ipcMain.handle('window:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
  });

  ipcMain.handle('window:show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  ipcMain.handle('window:set-mode', (_event, mode: 'hud' | 'orb' | 'stage') => {
    applyWindowMode(mode);
  });

  ipcMain.handle('window:open-reminders-panel', () => {
    openRemindersPanel();
    return { success: true };
  });

  ipcMain.handle('window:close-reminders-panel', () => {
    closeRemindersPanel();
    return { success: true };
  });

  ipcMain.handle('window:open-notes-panel', () => {
    openNotesPanel();
    return { success: true };
  });

  ipcMain.handle('window:close-notes-panel', () => {
    closeNotesPanel();
    return { success: true };
  });

  ipcMain.handle('window:open-image-panel', () => {
    openImagePanel();
    return { success: true };
  });

  ipcMain.handle('window:close-image-panel', () => {
    closeImagePanel();
    return { success: true };
  });

  ipcMain.handle('window:set-ignore-mouse-events', (_event, ignore: boolean, forward?: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setIgnoreMouseEvents(ignore, { forward: forward ?? true });
    }
  });

  ipcMain.handle('window:get-config', () => {
    // Auditoria Etapa 4.4 - D9, Etapa 8 e Etapa 14.5:
    // LLM e TTS (OpenRouter + Kyutai Pocket TTS) rodam 100% no Main Process sem expor tokens crus ao renderer.
    return {
      geminiApiKey: '',
      elevenLabsApiKey: '',
      elevenLabsVoiceId: '',
      fishAudioApiKey: '',
      fishAudioVoiceId: '',
      forceLocalTts: false,
      huggingFaceApiKey: '',
      huggingFaceModel: process.env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct',
      openaiApiKey: '',
      openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      cloudflareApiToken: '',
      cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
      cloudflareModel: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct',
      hasCloudflare: !!(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID),
      apinexApiKey: '',
      apinexBaseUrl: process.env.APINEX_BASE_URL || 'https://api.apinex.ai/v1',
      apinexCodeModel: process.env.APINEX_CODE_MODEL || 'free/qwen-3.8-max',
      apinexClaimUrl: process.env.APINEX_CLAIM_URL?.trim() || '',
      hasApinex: !!process.env.APINEX_API_KEY,
      hasNvidia: Boolean(process.env.NVIDIA_API_KEY?.trim()),
      nvidiaDefaultModel: process.env.NVIDIA_DEFAULT_MODEL?.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      nvidiaFastModel: process.env.NVIDIA_FAST_MODEL?.trim() || 'nvidia/nemotron-3.5-lightning-30b-a3b',
      nvidiaHeavyModel: process.env.NVIDIA_HEAVY_MODEL?.trim() || 'moonshotai/kimi-k3.1-pro',
      nvidiaStructuredModel: process.env.NVIDIA_STRUCTURED_MODEL?.trim() || 'mistralai/mistral-large-4',
      localLlmEnabled: ENABLE_LOCAL_LLM,
      hasOpenRouterChat: engines.store.route().managed || !!engines.store.selected('vision') || !!previousChat(process.env) || Boolean(process.env.OPENROUTER_API_KEY?.trim()),
      hasOpenRouterTts: !!engines.store.view().choices.tts || openRouterTts.getStatus().configured || jarvisTts.hasActiveConfiguredVoice(),
      preferLocalPocketTts: false,
    };
  });

  const activeCfControllers = new Map<string, AbortController>();

  ipcMain.on('cloudflare:stream-start', async (event, { streamId, messages, model, maxTokens }: { streamId: string; messages: any[]; model?: string; maxTokens?: number }) => {
    const controller = new AbortController();
    activeCfControllers.set(streamId, controller);
    const channel = `cloudflare:stream-chunk:${streamId}`;

    try {
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '';
      const token = process.env.CLOUDFLARE_API_TOKEN || '';
      if (!token || !accountId) {
        console.warn('[Cloudflare Stream] Credenciais ausentes no .env (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN).');
        event.reply(channel, { error: 'Credenciais da Cloudflare não configuradas no .env (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN).' });
        return;
      }
      const targetModel = model || process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct';

      engines.usage.use('Cloudflare');
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${targetModel}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messages,
            stream: true,
            max_tokens: typeof maxTokens === 'number' ? maxTokens : 600,
            temperature: 0.6,
          }),
        }
      );

      if (!res.ok) {
        const errText = await res.text();
        event.sender.send(channel, { error: `Cloudflare HTTP ${res.status}: ${errText}` });
        return;
      }

      if (!res.body) {
        event.sender.send(channel, { error: 'Corpo vazio retornado pela Cloudflare.' });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === '[DONE]') {
            event.sender.send(channel, { done: true });
            return;
          }
          try {
            const parsed = JSON.parse(dataStr);
            const text = parsed.response || parsed.choices?.[0]?.delta?.content || '';
            if (text) {
              event.sender.send(channel, { text });
            }
          } catch {}
        }
      }
      event.sender.send(channel, { done: true });
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        event.sender.send(channel, { error: err?.message || String(err) });
      }
    } finally {
      activeCfControllers.delete(streamId);
    }
  });

  ipcMain.on('cloudflare:stream-abort', (_event, { streamId }) => {
    const controller = activeCfControllers.get(streamId);
    if (controller) {
      controller.abort();
      activeCfControllers.delete(streamId);
    }
  });

  const activeApxControllers = new Map<string, AbortController>();
  const apinexModelQuarantine = new Map<string, number>();

  const APINEX_FREE_MODELS = [
    'free/gemini-4-hydrogen',
    'free/gemini-3.8-flash',
    'free/qwen-3.8-max',
    'free/deepseek-v4.1-flash',
    'free/glm-5.3-flash',
    'free/gpt-6-luna',
    'free/minimax-m3.1-flash',
    'free/muse-spark-1.3',
    'free/glm-5.3',
    'free/deepseek-v4-pro-0813',
    'free/glm-5.3-flashx',
    'free/mimo-v2.6-pro',
    'free/jev-1.13',
  ];

  ipcMain.on('apinex:stream-start', async (event, { streamId, messages, model, maxTokens }: { streamId: string; messages: any[]; model?: string; maxTokens?: number }) => {
    const controller = new AbortController();
    activeApxControllers.set(streamId, controller);
    const channel = `apinex:stream-chunk:${streamId}`;

    const apiKey = process.env.APINEX_API_KEY || '';
    if (!apiKey) {
      console.warn('[Apinex Stream] Chave ausente no .env (APINEX_API_KEY).');
      event.reply(channel, { error: 'Chave da Apinex não configurada no .env (APINEX_API_KEY).' });
      return;
    }
    const rawBaseUrl = (process.env.APINEX_BASE_URL || 'https://api.apinex.bond/v1').replace(/\/+$/, '');

    // Prioriza api.apinex.bond (certificado TLS válido) para latência mínima (<500ms) sem erros de TLS
    const baseUrls: string[] = [];
    if (rawBaseUrl.includes('apinex.ai')) {
      baseUrls.push(rawBaseUrl.replace('apinex.ai', 'apinex.bond'));
      baseUrls.push(rawBaseUrl);
    } else {
      baseUrls.push(rawBaseUrl);
      if (rawBaseUrl.includes('apinex.bond')) {
        baseUrls.push(rawBaseUrl.replace('apinex.bond', 'apinex.ai'));
      }
    }

    // Roteador Dinâmico Sistema 1 (Etapa 5.6 - Pilar 1)
    const lastUserMsg = Array.isArray(messages)
      ? [...messages].reverse().find((m) => m?.role === 'user')?.content || ''
      : '';
    let optimalDecision: any = null;
    try {
      optimalDecision = await systemOne.selectOptimalModel(
        typeof lastUserMsg === 'string' ? lastUserMsg : JSON.stringify(lastUserMsg)
      );
    } catch {}

    let initialCandidates: string[] = [];
    if (model) {
      initialCandidates = [model, ...APINEX_FREE_MODELS.filter((m) => m !== model)];
    } else if (optimalDecision) {
      initialCandidates = [
        optimalDecision.primaryModel,
        ...optimalDecision.fallbackModels,
        ...APINEX_FREE_MODELS.filter((m) => m !== optimalDecision.primaryModel && !optimalDecision.fallbackModels.includes(m)),
      ];
    } else {
      initialCandidates = APINEX_FREE_MODELS;
    }

    // Filtra modelos em quarentena de 10 min (a menos que todos estejam em quarentena)
    const now = Date.now();
    const notQuarantined = initialCandidates.filter((m) => {
      const qUntil = apinexModelQuarantine.get(m);
      return !qUntil || now > qUntil;
    });
    const modelCandidates = notQuarantined.length > 0 ? notQuarantined : initialCandidates;

    let success = false;
    let lastError = 'Nenhum modelo Apinex respondeu.';

    for (const baseUrl of baseUrls) {
      if (success || controller.signal.aborted) break;

      for (const targetModel of modelCandidates) {
        if (controller.signal.aborted) break;

        try {
          console.log(`[Apinex] Tentando modelo: ${targetModel} (${baseUrl})...`);

          // Etapa 4.3.B2: Limite de 8s para o primeiro byte por modelo no main.ts
          const modelController = new AbortController();
          const onParentAbort = () => modelController.abort();
          controller.signal.addEventListener('abort', onParentAbort);

          let firstByteReceived = false;
          const firstByteTimer = setTimeout(() => {
            if (!firstByteReceived) {
              console.warn(`[Apinex] Timeout de 8s para o primeiro byte no modelo ${targetModel}. Avançando para fallback.`);
              modelController.abort();
            }
          }, 8000);

          let res: Response;
          try {
            engines.usage.use('APINex');
            res = await fetch(`${baseUrl}/chat/completions`, {
              method: 'POST',
              signal: modelController.signal,
              headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                model: targetModel,
                messages,
                stream: true,
                max_tokens: typeof maxTokens === 'number' ? maxTokens : 600,
                temperature: 0.5,
              }),
            });
          } catch (fetchErr: any) {
            clearTimeout(firstByteTimer);
            controller.signal.removeEventListener('abort', onParentAbort);
            if (modelController.signal.aborted && !controller.signal.aborted) {
              lastError = `Apinex ${targetModel} atingiu timeout de 8s para o primeiro byte.`;
              apinexModelQuarantine.set(targetModel, Date.now() + 10 * 60 * 1000);
              continue; // fallback para próximo modelo
            }
            throw fetchErr;
          }

          if (!res.ok) {
            clearTimeout(firstByteTimer);
            controller.signal.removeEventListener('abort', onParentAbort);
            const errText = await res.text();
            if (res.status === 404 || res.status >= 500) {
              apinexModelQuarantine.set(targetModel, Date.now() + 10 * 60 * 1000);
            }
            // Etapa 4.3.B2: se retornar 404 / não existir, logar e fallback
            if (res.status === 404 || /model.*(?:not found|inexist|invalid)|not_found/i.test(errText)) {
              console.warn(`[Apinex] Modelo ${targetModel} não existe ou retornou 404: ${errText.slice(0, 100)}. Avançando para fallback.`);
              lastError = `Apinex ${targetModel} HTTP 404 (modelo inexistente)`;
              continue;
            }
            console.warn(`[Apinex] Modelo ${targetModel} retornou status ${res.status}: ${errText.slice(0, 100)}`);
            lastError = `Apinex ${targetModel} HTTP ${res.status}: ${errText.slice(0, 100)}`;
            const isQuotaExhausted = res.status === 402 || res.status === 429 || /quota|cota|balance|insufficient|esgotad/i.test(errText);
            if (isQuotaExhausted) {
              console.warn('[Apinex Quota] Cota diária da Apinex esgotada. Notificando UI.');
              event.sender.send('apinex:quota-exhausted', { status: res.status, error: errText.slice(0, 150) });
            }
            continue; // Rotação automática para o próximo modelo gratuito
          }

          if (!res.body) {
            clearTimeout(firstByteTimer);
            controller.signal.removeEventListener('abort', onParentAbort);
            console.warn(`[Apinex] Modelo ${targetModel} retornou corpo nulo.`);
            continue;
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let receivedAnyText = false;

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (!firstByteReceived) {
                firstByteReceived = true;
                clearTimeout(firstByteTimer);
              }
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data:')) continue;
                const dataStr = trimmed.slice(5).trim();
                if (dataStr === '[DONE]') {
                  event.sender.send(channel, { done: true });
                  success = true;
                  return;
                }
                try {
                  const parsed = JSON.parse(dataStr);
                  const deltaObj = parsed.choices?.[0]?.delta;
                  const reasoning = deltaObj?.reasoning_content || deltaObj?.reasoning || '';
                  if (reasoning) {
                    event.sender.send(channel, { reasoning });
                  }
                  const text = deltaObj?.content || '';
                  if (text) {
                    receivedAnyText = true;
                    event.sender.send(channel, { text });
                  }
                } catch {}
              }
            }
          } catch (streamErr: any) {
            if (modelController.signal.aborted && !controller.signal.aborted) {
              console.warn(`[Apinex] Leitura do modelo ${targetModel} abortada por timeout de 8s.`);
              lastError = `Apinex ${targetModel} timeout de 8s.`;
              continue;
            }
            throw streamErr;
          } finally {
            clearTimeout(firstByteTimer);
            controller.signal.removeEventListener('abort', onParentAbort);
          }

          if (receivedAnyText) {
            event.sender.send(channel, { done: true });
            success = true;
            return;
          }
        } catch (err: any) {
          if (err.name === 'AbortError') return;
          console.warn(`[Apinex] Exceção com modelo ${targetModel}:`, err?.message || err);
          lastError = err?.message || String(err);
        }
      }
    }

    if (!success && !controller.signal.aborted) {
      if (/402|429|quota|cota|balance|insufficient/i.test(lastError)) {
        console.warn('[Apinex Quota] Falha final por esgotamento de cota da Apinex. Notificando UI.');
        event.sender.send('apinex:quota-exhausted', { error: lastError });
      }
      event.sender.send(channel, { error: lastError });
    }
  });

  ipcMain.on('apinex:stream-abort', (_event, { streamId }) => {
    const controller = activeApxControllers.get(streamId);
    if (controller) {
      controller.abort();
      activeApxControllers.delete(streamId);
    }
  });

  // =========================================================================
  // MOTOR PRINCIPAL NVIDIA NIM FREE ENDPOINTS MoE (Etapa 12)
  // Chave mantida estritamente no Main Process (nunca enviada ao renderer)
  // =========================================================================
  const activeNvidiaControllers = new Map<string, AbortController>();
  const nvidiaModelQuarantine = new Map<string, number>();

  const NVIDIA_NIM_MODELS = [
    SUPER_VL,
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'moonshotai/kimi-k3.1-pro',
    'mistralai/mistral-large-4',
  ];

  ipcMain.on(
    'nvidia:stream-start',
    async (
      event,
      {
        streamId,
        messages,
        model,
        maxTokens,
        temperature,
      }: { streamId: string; messages: any[]; model?: string; maxTokens?: number; temperature?: number }
    ) => {
      const controller = new AbortController();
      activeNvidiaControllers.set(streamId, controller);
      const channel = `nvidia:stream-chunk:${streamId}`;

      const nvidiaApiKey = process.env.NVIDIA_API_KEY?.trim() || '';
      if (!nvidiaApiKey) {
        console.warn('[NVIDIA NIM] Chave NVIDIA_API_KEY ausente no .env.');
        event.reply(channel, { error: 'Chave da NVIDIA NIM não configurada no .env (NVIDIA_API_KEY).' });
        activeNvidiaControllers.delete(streamId);
        return;
      }

      const baseUrl = (process.env.NVIDIA_BASE_URL?.trim() || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '');

      const hasVisionContent = Array.isArray(messages) && messages.some(
        (m) => Array.isArray(m?.content) && m.content.some((p: any) => p?.type === 'image_url')
      );

      let initialCandidates: string[] = [];
      if (hasVisionContent) {
        const visionDecision = systemOne.selectVisionModel();
        initialCandidates = Array.from(
          new Set([
            ...(model ? [model] : []),
            visionDecision.primaryModel,
            ...visionDecision.fallbackModels,
            ...NVIDIA_NIM_MODELS,
          ])
        );
      } else if (model) {
        initialCandidates = Array.from(new Set([model, ...NVIDIA_NIM_MODELS]));
      } else {
        const lastUserMsg = Array.isArray(messages)
          ? [...messages].reverse().find((m) => m?.role === 'user')?.content || ''
          : '';
        let optimalDecision: any = null;
        try {
          optimalDecision = await systemOne.selectOptimalModel(
            typeof lastUserMsg === 'string' ? lastUserMsg : JSON.stringify(lastUserMsg)
          );
        } catch {}
        initialCandidates = optimalDecision
          ? Array.from(new Set([optimalDecision.primaryModel, ...optimalDecision.fallbackModels, ...NVIDIA_NIM_MODELS]))
          : [...NVIDIA_NIM_MODELS];
      }

      const now = Date.now();
      const notQuarantined = initialCandidates.filter((m) => {
        const qUntil = nvidiaModelQuarantine.get(m);
        return !qUntil || now > qUntil;
      });
      const modelCandidates = notQuarantined.length > 0 ? notQuarantined : initialCandidates;

      let success = false;
      let lastError = 'Nenhum modelo NVIDIA NIM respondeu.';

      for (const targetModel of modelCandidates) {
        if (success || controller.signal.aborted) break;

        // Se retornar HTTP 404 para um slug com prefixo (nvidia/, moonshotai/, mistralai/), tenta automaticamente sem prefixo
        const unprefixed = targetModel.replace(/^(?:nvidia|moonshotai|mistralai)\//i, '');
        const slugVariants = unprefixed !== targetModel ? [targetModel, unprefixed] : [targetModel];

        for (let vIdx = 0; vIdx < slugVariants.length; vIdx++) {
          const attemptModel = slugVariants[vIdx];
          if (controller.signal.aborted) break;

          const modelController = new AbortController();
          const onParentAbort = () => modelController.abort();
          controller.signal.addEventListener('abort', onParentAbort);

          let inactivityTimer: NodeJS.Timeout | null = null;
          let timedOut = false;
          const resetInactivityTimer = (ms = 15000) => {
            if (inactivityTimer) clearTimeout(inactivityTimer);
            inactivityTimer = setTimeout(() => {
              timedOut = true;
              console.warn(`[NVIDIA NIM] Timeout de inatividade (${ms}ms) no modelo ${attemptModel}.`);
              modelController.abort();
            }, ms);
          };

          try {
            console.log(`[NVIDIA NIM] Tentando modelo: ${attemptModel} (vision=${hasVisionContent})...`);
            resetInactivityTimer(15000);

            let res: Response;
            try {
              engines.usage.use('NVIDIA');
              res = await fetch(`${baseUrl}/chat/completions`, {
                method: 'POST',
                signal: modelController.signal,
                headers: {
                  'Authorization': `Bearer ${nvidiaApiKey}`,
                  'Content-Type': 'application/json',
                  'Accept': 'text/event-stream',
                },
                body: JSON.stringify({
                  model: attemptModel,
                  messages,
                  stream: true,
                  max_tokens: typeof maxTokens === 'number' ? maxTokens : 1024,
                  temperature: typeof temperature === 'number' ? temperature : 0.5,
                }),
              });
            } catch (fetchErr: any) {
              if (timedOut && !controller.signal.aborted) {
                lastError = `NVIDIA NIM ${attemptModel} atingiu timeout de 15s.`;
                nvidiaModelQuarantine.set(targetModel, Date.now() + 10 * 60 * 1000);
                break;
              }
              throw fetchErr;
            }

            if (!res.ok) {
              const errText = await res.text().catch(() => '');
              console.warn(`[NVIDIA NIM] Modelo ${attemptModel} retornou status ${res.status}: ${errText.slice(0, 120)}`);
              lastError = `NVIDIA NIM ${attemptModel} HTTP ${res.status}: ${errText.slice(0, 120)}`;

              if (res.status === 404 && vIdx === 0 && slugVariants.length > 1) {
                console.warn(`[NVIDIA NIM] HTTP 404 em ${attemptModel}. Tentando fallback automático sem prefixo (${slugVariants[1]})...`);
                continue;
              }

              if (res.status === 404 || res.status >= 500 || res.status === 429) {
                nvidiaModelQuarantine.set(targetModel, Date.now() + 10 * 60 * 1000);
              }
              break;
            }

            if (!res.body) {
              lastError = `NVIDIA NIM ${attemptModel} retornou corpo nulo.`;
              break;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let receivedAnyText = false;

            while (true) {
              const { done, value } = await reader.read();
              resetInactivityTimer(15000);
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data:')) continue;
                const dataStr = trimmed.slice(5).trim();
                if (dataStr === '[DONE]') {
                  event.sender.send(channel, { done: true });
                  success = true;
                  return;
                }
                try {
                  const parsed = JSON.parse(dataStr);
                  const deltaObj = parsed.choices?.[0]?.delta;
                  const reasoning = deltaObj?.reasoning_content || deltaObj?.reasoning || '';
                  if (reasoning) {
                    // Renova timer para raciocínios longos (Kimi/Nemotron) sem jamais vazar como texto falado
                    resetInactivityTimer(15000);
                    event.sender.send(channel, { reasoning });
                  }
                  const text = deltaObj?.content || '';
                  if (text) {
                    receivedAnyText = true;
                    resetInactivityTimer(15000);
                    event.sender.send(channel, { text });
                  }
                } catch {}
              }
            }

            if (receivedAnyText) {
              event.sender.send(channel, { done: true });
              success = true;
              return;
            }
            break;
          } catch (err: any) {
            if (err?.name === 'AbortError') {
              if (timedOut && !controller.signal.aborted) {
                lastError = `NVIDIA NIM ${attemptModel} timeout de leitura SSE.`;
                nvidiaModelQuarantine.set(targetModel, Date.now() + 10 * 60 * 1000);
                break;
              }
              return;
            }
            console.warn(`[NVIDIA NIM] Exceção com modelo ${attemptModel}:`, err?.message || err);
            lastError = err?.message || String(err);
            break;
          } finally {
            if (inactivityTimer) clearTimeout(inactivityTimer);
            controller.signal.removeEventListener('abort', onParentAbort);
          }
        }
      }

      if (!success && !controller.signal.aborted) {
        event.sender.send(channel, { error: lastError });
      }
      activeNvidiaControllers.delete(streamId);
    }
  );

  ipcMain.on('nvidia:stream-abort', (_event, { streamId }) => {
    const controller = activeNvidiaControllers.get(streamId);
    if (controller) {
      controller.abort();
      activeNvidiaControllers.delete(streamId);
    }
  });

  async function tryGroqStt(arrayBuffer: ArrayBuffer): Promise<SttResult> {
    const tStart = Date.now();
    const groqKey = process.env.GROQ_API_KEY?.trim();
    if (!groqKey) {
      console.warn('[STT Groq] Chave GROQ_API_KEY não configurada no .env.');
      return { ok: false, text: '', reason: 'sem_chave' };
    }
    try {
      const groqModel = process.env.GROQ_WHISPER_MODEL?.trim() || 'whisper-large-v3-turbo';
      const formData = new FormData();
      const audioBlob = new Blob([Buffer.from(arrayBuffer)], { type: 'audio/wav' });
      formData.append('file', audioBlob, 'audio.wav');
      formData.append('model', groqModel);
      formData.append('language', 'pt');
      formData.append('temperature', '0');
      // Etapa 4.3.A6: Vocabulário contextual para maior precisão fonética (sem "Jarvis")
      const promptContext = 'Google Chrome, Microsoft Edge, Calculadora, Bloco de Notas, Visual Studio Code, Explorador de arquivos, Gerenciador de tarefas, Spotify, lembrete, compromisso, agenda, notas rápidas, anotação, salvar, pesquisar.';
      formData.append('prompt', promptContext);

      const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST', signal: AbortSignal.timeout(6000),
        headers: {
          'Authorization': `Bearer ${groqKey}`,
        },
        body: formData,
      });

      if (groqRes.ok) {
        const groqData: any = await groqRes.json();
        const t = groqData?.text?.trim() || '';
        const durMs = Date.now() - tStart;
        console.log(`[Groq STT] Transcrição concluída (modelo: ${groqModel}): ${t.length} chars (${durMs}ms)`);
        return { ok: true, text: t, reason: 'vazio' };
      } else if (groqRes.status === 429) {
        const errText = await groqRes.text().catch(() => '');
        console.warn(`[Groq STT] HTTP 429 (Rate Limit, modelo: ${groqModel}): ${errText.slice(0, 120)}`);
        return { ok: false, text: '', reason: 'http_429', httpStatus: 429 };
      } else {
        const errText = await groqRes.text().catch(() => '');
        console.warn(`[Groq STT] Falhou (HTTP ${groqRes.status}, modelo: ${groqModel}): ${errText.slice(0, 120)}`);
        return { ok: false, text: '', reason: 'http_xxx', httpStatus: groqRes.status };
      }
    } catch (groqErr: any) {
      console.warn('[Groq STT] Exceção de rede:', groqErr?.message || groqErr);
      return { ok: false, text: '', reason: 'rede' };
    }
  }

  async function tryCloudflareStt(arrayBuffer: ArrayBuffer): Promise<SttResult> {
    const tStart = Date.now();
    if (Date.now() < cloudflareSttCooldownUntil) {
      return { ok: false, text: '', reason: 'cooldown' }; // Cota diária da Cloudflare em cooldown (429)
    }
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '';
    const token = process.env.CLOUDFLARE_API_TOKEN || '';
    if (!token || !accountId) {
      console.warn('[STT Cloudflare] Credenciais ausentes no .env (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN).');
      return { ok: false, text: '', reason: 'sem_chave' };
    }

    try {
      const base64Audio = Buffer.from(arrayBuffer).toString('base64');
      const cfUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/openai/whisper-large-v3-turbo`;
      const cfRes = await fetch(cfUrl, {
        method: 'POST', signal: AbortSignal.timeout(6000),
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          audio: base64Audio,
          task: 'transcribe',
          language: 'pt',
          vad_filter: true,
          initial_prompt: 'Conversa em português brasileiro.',
        }),
      });

      if (cfRes.ok) {
        const data: any = await cfRes.json();
        let t = data?.result?.text?.trim() || '';
        // Rejeita saída que contenha o initial_prompt ou alucinações derivadas dele
        if (
          t &&
          (t.toLowerCase().includes('conversa em portugues brasileiro') ||
            t.toLowerCase().includes('conversa em português brasileiro') ||
            t.toLowerCase().includes('assistente jarvis'))
        ) {
          console.warn('[Cloudflare STT] Transcrição continha alucinação do initial_prompt. Descartada.');
          t = '';
        }
        const durMs = Date.now() - tStart;
        if (t) {
          console.log(`[Cloudflare STT] Transcrição concluída: ${t.length} chars (${durMs}ms)`);
        }
        return { ok: true, text: t, reason: 'vazio' };
      } else if (cfRes.status === 429) {
        cloudflareSttCooldownUntil = Date.now() + 3600000; // 60 minutos de cooldown
        console.warn('[Cloudflare STT] Limite diário de 10k neurônios atingido (HTTP 429). Em cooldown por 60min -> Redirecionando para Groq.');
        return { ok: false, text: '', reason: 'http_429', httpStatus: 429 };
      } else {
        const errText = await cfRes.text().catch(() => '');
        console.warn(`[Cloudflare STT] HTTP ${cfRes.status}: ${errText.slice(0, 120)}`);
        return { ok: false, text: '', reason: 'http_xxx', httpStatus: cfRes.status };
      }
    } catch (cfErr: any) {
      console.warn('[Cloudflare STT] Exceção de rede:', cfErr?.message || cfErr);
      return { ok: false, text: '', reason: 'rede' };
    }
  }


  ipcMain.on('orb:cancel-stt', () => localStt.cancelOrb());
  ipcMain.handle('orb:preview', async (_event, buffer: ArrayBuffer) => {
    const settings = voiceSettings();
    if (settings.live || settings.engineStt || settings.stt !== 'local') return '';
    if (process.env.LOCAL_STT_PRIORITY === 'false' || !(buffer instanceof ArrayBuffer) || buffer.byteLength > 32_000 * 5) return '';
    const result = await localStt.transcribeBuffer(buffer, { orb: true, partial: true });
    return result.success ? result.text || '' : '';
  });
  const transcribeTurn = async (arrayBuffer: ArrayBuffer, mode: 'active' | 'ambient' = 'active', hints?: { id: string; words: string[]; localOnly?: boolean; skipSpeakerAuth?: boolean; passiveSpeakerCheck?: boolean; streamId?: string; filteredStt?:ArrayBuffer }) => {
    const tTotalStart = Date.now();
    try {
      if (!arrayBuffer || arrayBuffer.byteLength < 500) {
        return { success: true, text: '', provider: 'none', latencyMs: 0 };
      }

      // Guarda Automático de RAM (Etapa 14 — Parte B.2): pausa transcrição passiva se RAM >= 88%
      if (mode === 'ambient' && shouldPausePassiveListening()) {
        return {
          success: true,
          text: '',
          provider: 'ram-guard-paused',
          pausedByRam: true,
          latencyMs: Date.now() - tTotalStart,
        };
      }

      const preferences = voiceSettings();
      const customStt = mode==='active' && !hints?.localOnly && engines.store.selected('stt');
      if (hints?.streamId && (!customStt || !isInworldStt(customStt)))
        return {success:false,error:'A seleção de transcrição mudou durante a fala.'};
      const selected = mode === 'active' ? (hints?.localOnly ? 'local' : preferences.stt) : undefined;
      const isLocalOnlySession = selected === 'local' || Boolean(hints?.localOnly);
      const { skipSpeakerAuth, passiveSpeakerCheck } = speakerChecks(preferences.requireBiometrics, hints);

      let speakerVerification: any = null;
      if (!skipSpeakerAuth) {
        try {
          speakerVerification = await speakerAuth.verifySpeaker(arrayBuffer);
        } catch (authErr) {
          speakerVerification={verified:false,role:'unknown',speaker:'Inconclusivo',issue:'technical'};
          console.warn('[SpeakerAuth] Falha na verificação vocal.');
        }
      } else if (passiveSpeakerCheck) {
        try {
          const authStatus = speakerAuth.getVoiceStatus();
          if (authStatus.ownerEnrolled) {
            speakerVerification = await speakerAuth.verifySpeaker(arrayBuffer, {
              skipClusterRegistration: true,
            });
          } else {
            speakerVerification = {
              verified: false,
              speaker: 'Não cadastrado',
              role: 'unknown',
              score: 0,
              ownerEnrolled: false,
            };
          }
        } catch (authErr) {
          speakerVerification={verified:false,role:'unknown',speaker:'Inconclusivo',issue:'technical'};
          console.warn('[SpeakerAuth] Falha na verificação passiva.');
        }
      }

      // Verification, consent and enrollment always use the original capture.
      // The optional mono channel only replaces the STT input of this frame.
      const paired=hints?.filteredStt;
      const sttAudio=mode==='active' && preferences.rnnoise && paired instanceof ArrayBuffer &&
        paired.byteLength===arrayBuffer.byteLength && paired.byteLength<=1100000 &&
        Buffer.from(paired,0,44).equals(Buffer.from(arrayBuffer,0,44)) ? paired : arrayBuffer;
      const formatSpeakerPayload = (sv: any) =>
        sv
          ? {
              verified: sv.verified,
              issue: sv.issue,
              vault_id: sv.vault_id,
              speaker: sv.speaker,
              role: sv.role,
              score: sv.score,
              threshold: speakerAuth.getVoiceStatus().verifyThreshold,
              ownerEnrolled: sv.ownerEnrolled,
            }
          : undefined;

      if (customStt) {
        try {
          const text = await engines.stt(sttAudio, hints?.id, hints?.streamId);
          return {success:true,text,provider:customStt.name,latencyMs:Date.now()-tTotalStart,
            speakerVerification:formatSpeakerPayload(speakerVerification)};
        } catch (err) {return {success:false,error:engineError(err)};}
      }
      const routingOutcome = await executeModeAwareStt(sttAudio, {
        mode,
        localOnly: isLocalOnlySession,
        selected,
        whisperLocalReady: process.env.LOCAL_STT_PRIORITY !== 'false' && localStt.isWhisperLocalReady(isLocalOnlySession && skipSpeakerAuth),
        // Sem fallback automático para Groq: exige opt-in explícito === 'true'
        allowCloudSttFallback: !isLocalOnlySession && process.env.ALLOW_CLOUD_STT_FALLBACK === 'true',
        allowAmbientCloudFallback: process.env.AMBIENT_ALLOW_CLOUD_FALLBACK === 'true',
        hasGroqKey: Boolean(process.env.GROQ_API_KEY?.trim()),
        tryWhisperLocal: async buffer => {
          const vocabAllowed =
            mode === 'active' &&
            preferences.requireBiometrics && Array.isArray(hints?.words) &&
            (skipSpeakerAuth
              ? hints?.id === 'owner' || Boolean(hints?.id)
              : Boolean(hints?.id && hints.id === speakerVerification?.vault_id));
          const result = await localStt.transcribeBuffer(buffer, {
            orb: isLocalOnlySession && skipSpeakerAuth,
            vocabulary: vocabAllowed
              ? hints!.words.filter(w => typeof w === 'string' && /^[\p{L}-]{3,24}$/u.test(w)).slice(0, 16).join(', ')
              : undefined,
          });
          lastWhisperResult = 'Última transcrição local: ' + (result.success ? (result.text?.trim() ? 'sucesso' : 'sem texto') : result.reason) + ' (' + (result.durationMs ?? 0) + ' ms).';
          if (!result.success) console.warn('[STT] Whisper:', result.reason, result.error);
          return result;
        },
        tryGroq: tryGroqStt,
        tryCloudflare: !isLocalOnlySession && process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID ? tryCloudflareStt : undefined,
      });
      const { sttRes, respondingProvider } = routingOutcome;
      if (mode==='active' && respondingProvider!=='none')
        engines.usage.use({'whisper-local':'Whisper local',groq:'Groq',cloudflare:'Cloudflare'}[respondingProvider]);
      console.info('[STT]', mode, respondingProvider, sttRes.ok ? 'ok' : sttRes.reason);
      if (!sttRes.ok) {
        if (isLocalOnlySession || routingOutcome.skippedCloudByPolicy) {
          const detail = routingOutcome.localFailureDetail || 'Whisper local indisponível.';
          return {
            success: false,
            error: `Whisper local indisponível (${detail}). Nenhum áudio foi enviado à nuvem; continue usando o campo de texto.`,
            provider: 'none',
            skippedCloudByPolicy: true,
            localWhisperUnavailable: true,
            latencyMs: Date.now() - tTotalStart,
          };
        }
        throw new Error('Falha na transcrição: ' + sttRes.reason + (sttRes.httpStatus ? ' HTTP ' + sttRes.httpStatus : ''));
      }
      let cleanText = sttRes.text.trim();
        // Filtros anti-alucinação de silêncio e ruído do Whisper
        if (/[\uac00-\ud7a3\u4e00-\u9fff\u3040-\u30ff\u0400-\u04ff\u0600-\u06ff]/.test(cleanText)) {
          cleanText = '';
        }
        const repetitionRegex = /(.{2,30}?)(?:,\s*|\s+)\1(?:(?:,\s*|\s+)\1)+/i;
        if (cleanText && repetitionRegex.test(cleanText)) {
          cleanText = '';
        }
        if (cleanText && !/[a-zA-ZÀ-ÿ]/.test(cleanText)) {
          cleanText = '';
        }
        const noiseHallucinations = [
          /^(?:i don't|i'm sure|it's kind of sad|thank you for watching|thanks for watching|subtitles by|legendas por|transcrito por|amara\.org|mbc|you|bye|silence|watching|here is|characters)/i,
          /^(?:i'm sorry|thank you|thanks|goodbye|see you|please subscribe|welcome back)/i,
        ];
        for (const nh of noiseHallucinations) {
          if (cleanText && nh.test(cleanText)) {
            cleanText = '';
            break;
          }
        }

        if (mode === 'ambient') {
          lastAmbientSttResult = updateAmbientSttStatus(lastAmbientSttResult,{ok:true},respondingProvider);
          logger.setAmbientSttStatus(lastAmbientSttResult);
        }
        if (isLocalOnlySession && skipSpeakerAuth && sttRes.text && !cleanText) {
          console.info('[Orb][STT] ipc_filtered');
        }
        const totalElapsed = Date.now() - tTotalStart;

        return {
          success: true,
          text: cleanText,
          provider: normalizeSttTelemetryLabel(respondingProvider),
          latencyMs: totalElapsed,
          speakerVerification: formatSpeakerPayload(speakerVerification),
        };
    } catch (err: any) {
      if (mode === 'ambient') {
        lastAmbientSttResult = updateAmbientSttStatus(lastAmbientSttResult,{ok:false,reason:err?.message});
        logger.setAmbientSttStatus(lastAmbientSttResult);
      }
      console.error('[STT] Exceção na transcrição:', err);
      return { success: false, error: err?.message || String(err), provider: 'none' };
    }
  };
  ipcMain.handle('cloudflare:transcribe', (_event,...args:Parameters<typeof transcribeTurn>)=>transcribeTurn(...args));
  const delegate = registerAgent(()=>mainWindow,engines.store,async (wav,localOnly)=>{
    const auth=await speakerAuth.verifySpeaker(wav,{skipClusterRegistration:true});
    if(!auth.ownerEnrolled || !auth.verified || auth.role!=='owner')return {owner:false,text:''};
    const result=await transcribeTurn(wav,'active',{id:'owner',words:[],localOnly,skipSpeakerAuth:true});
    return {owner:true,text:result.success && 'text' in result ? result.text || '' : ''};
  },engines.diagnostics);
  registerUiTasks(() => mainWindow,engines.closeConversation);
  engines.enableConversation(delegate,async (wav,profile,activeName)=>{
    // No enrollment can prove a private Live session, even with a manually selected HUD.
    if (!speakerAuth.getVoiceStatus().ownerEnrolled) return false;
    const who=await speakerAuth.verifySpeaker(wav,{skipClusterRegistration:true});
    if (who.issue) return {issue:who.issue};
    return bindLiveSpeaker(who,profile,activeName);
  },()=>{
    const vision=engines.store.selected('vision');
    const model=[vision,engines.store.selected('planner')].find(m=>
      m?.caps.includes('tools') && m.caps.includes('vision') && m.caps.includes('text'));
    const desktop=process.platform==='win32' && !!model && fs.existsSync(guideExecutable()) &&
      !!(vision || engines.store.selected('fast'));
    return {desktop,screen:desktop && automaticCapture()};
  });

  // Gestão Autônoma do Ciclo de Memória de 30 Dias
  ipcMain.handle('memory:get-status', () => {
    const memoryEpochPath = path.join(app.getPath('userData'), 'jarvis_memory_epoch.json');
    let epoch = Date.now();
    try {
      if (fs.existsSync(memoryEpochPath)) {
        const data = JSON.parse(fs.readFileSync(memoryEpochPath, 'utf-8'));
        if (data && data.epoch) epoch = data.epoch;
      } else {
        fs.writeFileSync(memoryEpochPath, JSON.stringify({ epoch }), 'utf-8');
      }
    } catch {}
    const daysElapsed = Math.floor(Math.max(0, Date.now() - epoch) / (1000 * 60 * 60 * 24));
    return { epoch, daysElapsed, daysRemaining: Math.max(0, 30 - daysElapsed), isNearExpiration: daysElapsed >= 29 };
  });

  ipcMain.handle('memory:extend-30-days', () => {
    const memoryEpochPath = path.join(app.getPath('userData'), 'jarvis_memory_epoch.json');
    const epoch = Date.now();
    try {
      fs.writeFileSync(memoryEpochPath, JSON.stringify({ epoch }), 'utf-8');
    } catch {}
    console.log('[Jarvis Memória] Ciclo de 30 dias renovado via IPC.');
    return { success: true, epoch, daysRemaining: 30 };
  });

  ipcMain.handle('memory:purge-history', async () => {
    const perm = await checkDestructiveToolPermission('purge_memory', { target: 'histórico de memória' }, () => mainWindow);
    if (!perm.allowed) {
      return { success: false, error: perm.reason || 'Exclusão de memória bloqueada.' };
    }
    const memoryEpochPath = path.join(app.getPath('userData'), 'jarvis_memory_epoch.json');
    const epoch = Date.now();
    try {
      fs.writeFileSync(memoryEpochPath, JSON.stringify({ epoch }), 'utf-8');
    } catch {}
    console.log('[Jarvis Memória] Histórico antigo purgado via IPC.');
    return { success: true, epoch, daysRemaining: 30 };
  });

  // Persistência Centralizada da Memória Semântica e Grafo Neural (Etapa 4.4 - D6 / Etapa 4.6 - G1)
  ipcMain.handle('memory:load', () => {
    return loadMemoryFromDisk(app.getPath('userData'));
  });

  ipcMain.handle('memory:save', (_e, data: any, expectedRevision?: string) => {
    return saveMemoryToDisk(data, app.getPath('userData'), false, expectedRevision);
  });
  ipcMain.on('memory:receipt', (event, status: unknown) => {
    if (event.senderFrame !== mainWindow?.webContents.mainFrame) return;
    switch (status) {
      case 'verified': console.info('[Memória] ✅ Gravação confirmada por releitura de jarvis_memory.json'); break;
      case 'failed': console.warn('[Memória] ❌ Gravação não confirmada em jarvis_memory.json'); break;
      case 'missing': console.warn('[Memória] ⚠️ Registro não confirmado na consulta em disco'); break;
      case 'found': console.info('[Memória] ✅ Registro conferido em jarvis_memory.json'); break;
      case 'clarify': console.info('[Memória] ⚠️ Gravação não iniciada. Conteúdo não identificado'); break;
      case 'too-long': console.info('[Memória] ⚠️ Gravação não iniciada. Limite de 400 caracteres excedido'); break;
      case 'restricted': console.info('[Memória] ⚠️ Gravação não iniciada. Dados restritos ou marca de ferramenta'); break;
      case 'denied': console.warn('[Memória] ⚠️ Gravação não autorizada neste perfil'); break;
    }
  });

  // Biometria Vocal (Etapa 5.5 / Etapa 14)
  // Nenhuma ferramenta do modelo cadastra ou substitui uma voz por nome.
  const requireProfile = () => ({success:false,error:'Use o cadastro do perfil em Memória > Voz.'});
  ipcMain.handle('voice:enroll',requireProfile);
  ipcMain.handle('voice:enroll-multiple',requireProfile);

  ipcMain.handle('voice:household-summary', () => {
    return speakerAuth.getRecurringHouseholdSummary();
  });

  ipcMain.handle('voice:verify', async (_e, wavBuffer: ArrayBuffer) => {
    if (!voice.read().requireBiometrics) return {verified:false, role:'unknown', reason:'disabled'};
    return speakerAuth.verifySpeaker(wavBuffer);
  });

  const pendingVoice=new Map<string,{cancelled:boolean; committed:boolean}>();
  ipcMain.handle('voice:cancel-registration',async(event,id:string)=>{
    if (event.senderFrame!==mainWindow?.webContents.mainFrame) return false;
    const op=pendingVoice.get(id);
    if (!op) return false;
    op.cancelled=true;
    if (op.committed && !(await speakerAuth.resetVoiceprints(id)).success) return false;
    pendingVoice.delete(id);
    return true;
  });
  ipcMain.handle('voice:vault',async(event,id:string,name:string,buffers:ArrayBuffer[],approval?:ArrayBuffer)=>{
    const denied={success:false,error:'Não foi possível autorizar ou confirmar o cadastro vocal.'};
    if (!mainWindow || event.senderFrame!==mainWindow.webContents.mainFrame ||
        !/^(owner|[0-9a-f-]{36}|(?:guest|family)_\w+)$/.test(id) || typeof name!=='string' || !name.trim() ||
        !Array.isArray(buffers) || buffers.length!==3 || pendingVoice.has(id) ||
        buffers.some(b=>!(b instanceof ArrayBuffer) || b.byteLength<32044 || b.byteLength>960044)) return denied;
    const op={cancelled:false,committed:false};
    pendingVoice.set(id,op);
    const deadline=Date.now()+25000;
    const current=()=>!op.cancelled && Date.now()<deadline && !event.sender.isDestroyed() &&
      event.senderFrame===mainWindow?.webContents.mainFrame;
    try {
      if (approval!==undefined) {
        if (id==='owner' || !(approval instanceof ArrayBuffer) || !voice.read().requireBiometrics) return denied;
        const auth=await speakerAuth.verifySpeaker(approval,{skipClusterRegistration:true});
        if (!auth.verified || auth.role!=='owner' || auth.vault_id!=='owner') return denied;
      } else {
        const choice=await dialog.showMessageBox(mainWindow,{type:'question',buttons:['Cancelar','Autorizar cadastro'],
          defaultId:0,cancelId:0,message:'Autorizar a assinatura vocal local de '+name+'?',detail:'Confirme somente com consentimento da pessoa e autorização do proprietário.'});
        if (choice.response!==1) return denied;
      }
      if (!current() || speakerAuth.getVoiceStatus().profiles.some(p=>p.id===id || p.vault_id===id)) return denied;
      const result=await speakerAuth.enrollMultipleSamples(buffers,name,id==='owner'?'owner':'guest',undefined,id,current);
      if (!result.success) return {success:false,error:result.error};
      op.committed=true;
      const status=speakerAuth.getVoiceStatus();
      const profile=status.profiles.find(p=>p.id===id && p.vault_id===id);
      if (!current() || profile?.samplesCount!==3) {
        await speakerAuth.resetVoiceprints(id);
        return denied;
      }
      return {success:true,vault_id:id,samplesCount:3,engine:status.engine};
    } finally {
      for (const wav of buffers) new Uint8Array(wav).fill(0);
      if (approval instanceof ArrayBuffer) new Uint8Array(approval).fill(0);
      if (approval && op.committed) setTimeout(()=>{ if (pendingVoice.get(id)===op) pendingVoice.delete(id); },5000);
      else pendingVoice.delete(id);
    }
  });

  ipcMain.handle('voice:check-whisper', async () => {
    const primary = sttLabels[voice.read().stt];
    if (process.env.LOCAL_STT_PRIORITY === 'false') return 'Whisper desativado. Preferência: '+primary;
    const check = await localStt.ensureServerRunning(true);
    const d = localStt.getDiagnostics();
    const diagStr =
      ` [Orb STT: parciais=${d.partialsDelivered}/${d.partialsEntered}` +
      ` (puladas=${d.partialsBusySkipped}, >2.5s=${d.partialsSoftTimedOut}),` +
      ` finais=${d.finalsDelivered}/${d.finalsEntered},` +
      ` reinícios=${Math.max(0, d.serverStarts - 1)}, RAM=${d.freeRamMb}MB]`;
    return 'Preferência: '+primary+' · Whisper local: '+(check.ok ? 'pronto' : check.error || check.reason)+'. '+lastWhisperResult + diagStr;
  });

  ipcMain.handle('voice:status', () => {
    return speakerAuth.getVoiceStatus();
  });

  ipcMain.handle('voice:reset', async (_e, profileId?: string) => {
    const perm = await checkDestructiveToolPermission('reset_voiceprint', { target: profileId || 'todos os perfis' }, () => mainWindow);
    if (!perm.allowed) {
      return { success: false, error: perm.reason || 'Redefinição de biometria vocal bloqueada.' };
    }
    return speakerAuth.resetVoiceprints(profileId);
  });

  ipcMain.handle('voice:remove-profile',requireProfile);

  // Motor Sistema 1 (Etapa 5.5 - Sub-tarefa 5.5.2)
  ipcMain.handle('systemone:decide', async (_e, query: string, context?: any) => {
    return systemOne.decideToolRoute(query, context);
  });

  ipcMain.handle('systemone:noul', async (_e, state: string, question: string, threshold?: number) => {
    return systemOne.noul(state, question, threshold);
  });

  ipcMain.handle('systemone:choice', async (_e, state: string, choices: string[]) => {
    return systemOne.choice(state, choices);
  });

  ipcMain.handle('systemone:score', async (_e, state: string, rubric: string) => {
    return systemOne.score(state, rubric);
  });

  ipcMain.handle('systemone:status', () => {
    return systemOne.getStatus();
  });

  ipcMain.handle('systemone:select-model', async (_e, query: string, contextHint?: string) => {
    return systemOne.selectOptimalModel(query, contextHint);
  });

  ipcMain.handle('systemone:select-vision-model', () => {
    return systemOne.selectVisionModel();
  });

  ipcMain.handle('systemone:evaluate-ambient-intervention', (_e, transcript: string) => {
    return systemOne.evaluateAmbientIntervention(transcript);
  });

  // Auditor Autônomo de Projetos (Etapa 5.6 - Sub-tarefa 5.6.4)
  ipcMain.handle('projects:scan', async (_e, overridePaths?: string[]) => {
    return projectAuditor.scanWorkspace(overridePaths);
  });

  ipcMain.handle('projects:list', async () => {
    let projs = projectAuditor.getProjects();
    if (projs.length === 0) {
      await projectAuditor.scanWorkspace();
      projs = projectAuditor.getProjects();
    }
    return projs;
  });

  ipcMain.handle('projects:update-status', async (_e, idOrName: string, status: any, details?: any) => {
    let updated = projectAuditor.updateProjectStatus(idOrName, status, details);
    if (!updated) {
      await projectAuditor.scanWorkspace();
      updated = projectAuditor.updateProjectStatus(idOrName, status, details);
    }
    return updated;
  });

  ipcMain.handle('projects:next-intervention', () => {
    return projectAuditor.getNextIntervention();
  });

  // Monitor de Hardware & Sobrevivência Offline (Etapa 10 / Etapa 14)
  ipcMain.handle('hardware:get-status', async () => {
    return getHardwareStatus();
  });

  ipcMain.handle('hardware:should-pause-passive', () => {
    return getPassiveListeningGuardStatus();
  });

  ipcMain.handle('hardware:notify-offline', async () => {
    return checkConnectivityAndNotify(mainWindow);
  });

  // Telemetria Unificada de Turno (Etapa 14 — Parte A.2)
  ipcMain.handle('logs:turn-telemetry', (_e, telemetry: TurnTelemetry) => {
    const line = logger.recordTurnTelemetry(telemetry);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('jarvis:turn-telemetry', telemetry);
    }
    return { success: true, line };
  });

  // Síntese de Voz Primária Local: Kyutai Pocket TTS v2.0 C++/ONNX (Etapa 14 — Parte A.1)
  ipcMain.on('tts:cancel-local', () => cancelPocketTts());
  ipcMain.handle('tts:speak-pocket', async (_e, text: string, options?: any) => {
    return {success:false,error:'Síntese local desativada.'};
  });

  // Síntese de Voz Local em Cascata (Pocket TTS -> Piper ONNX -> Windows SAPI) (Etapa 10 / Etapa 14)
  ipcMain.handle('tts:speak-local', async (_e, text: string, options?: any) => {
    return {success:false,error:'Síntese local desativada.'};
  });

  // Síntese de Voz Primária OpenRouter Fish Audio S2.1 Pro Free (Etapa 13)
  ipcMain.handle('tts:speak-openrouter', async (_e, text: string, options?: any) => {
    if (voiceSettings().geminiLive) return {success:false,error:'Gemini Live selecionado.'};
    const result = await openRouterTts.speak(text, options);
    if (result.provider==='cheaper_s3_pro') engines.usage.use('CheaperInference');
    else {
      const endpoint=options?.endpoint || openRouterTts.getStatus().endpoint;
      engines.usage.use('OpenRouter',result.model || openRouterTts.getStatus().model,
        endpoint==='https://openrouter.ai/api/v1/audio/speech' ? options?.apiKey || process.env.OPENROUTER_API_KEY : undefined);
    }
    return result;
  });

  // Gerenciamento de Perfis e Síntese Unificada da Voz do Jarvis (Cofre DPAPI no Main Process)
  ipcMain.handle('tts:get-state', () => {
    return jarvisTts.getPublicState();
  });

  ipcMain.handle('tts:save-profile', (_e, payload: any) => {
    return traceVoiceProfile('Salvar perfil',payload?.profile?.model,()=>jarvisTts.saveProfile(payload));
  });

  ipcMain.handle('tts:delete-profile', (_e, profileId: string) => {
    return traceVoiceProfile('Excluir perfil',undefined,()=>jarvisTts.deleteProfile(profileId));
  });

  ipcMain.handle('tts:clear-profile-key', (_e, profileId: string) => {
    return traceVoiceProfile('Limpar chave do perfil',undefined,()=>jarvisTts.clearSavedKey(profileId));
  });

  ipcMain.handle('tts:save-routing', (_e, payload: any) => {
    return traceVoiceProfile('Salvar roteamento',undefined,()=>jarvisTts.saveRouting(payload));
  });

  ipcMain.handle('tts:speak', async (_e, text: string, options?: any) => {
    if (voiceSettings().geminiLive) return {success:false,error:'Gemini Live selecionado.'};
    if (engines.store.selected('tts')) return engines.tts(text);
    if (voiceSettings().tts === 'pocket') {
      engines.usage.use('Pocket TTS');
      const result = await speakPocketTts(text);
      return { ...result, providerLabel:'Pocket TTS', model:result.voiceModelUsed,
        profileId:'pocket-local', profileName:'Pocket TTS local', fallbackUsed:false };
    }
    return jarvisTts.speak(text, options, engines.usage.use);
  });

  ipcMain.handle('tts:test-profile', async (_e, payload: any) => {
    if (voiceSettings().geminiLive) return {success:false,error:'Gemini Live selecionado.'};
    return traceVoiceProfile('Testar perfil',payload?.profile?.model,()=>jarvisTts.testProfile(payload));
  });

  const attachmentModel = 'muse-ember-1.1';
  ipcMain.handle('engines:defaults', () => {
    const env=process.env;
    const legacy=previousChat(env)?.model;
    const nim=!!env.NVIDIA_API_KEY?.trim();
    const state=jarvisTts.getPublicState();
    const profile=state.profiles.find(p=>p.id===state.primaryProfileId);
    const chat=(light:boolean)=>{
      const id=light?env.OPENROUTER_FAST_MODEL||NVIDIA_NIM_MODELS[1]:env.OPENROUTER_CHAT_MODEL;
      if(nim)return 'NVIDIA · '+NVIDIA_NIM_MODELS[light?1:0];
      if(env.OPENROUTER_API_KEY && id)return 'OpenRouter · '+id;
      if(legacy)return legacy.name+' · '+legacy.model;
      if(env.CLOUDFLARE_API_TOKEN)return 'Cloudflare · '+(env.CLOUDFLARE_MODEL||'@cf/meta/llama-3.1-8b-instruct');
      if(env.APINEX_API_KEY)return 'Apinex · '+(env.APINEX_MODEL||'free/gemini-4-hydrogen');
      return 'Sem modelo';
    };
    return {planner:chat(true),fast:chat(true),heavy:chat(false),consolidator:chat(true),
      vision:env.CHEAPER_INFERENCE_API_KEY?'CheaperInference · '+attachmentModel:env.OPENROUTER_VISION_MODEL?'OpenRouter · '+env.OPENROUTER_VISION_MODEL:'Sem modelo',
      groq:'Groq · '+(env.GROQ_WHISPER_MODEL||'whisper-large-v3-turbo'),
      profiles:profile?profile.provider+' · '+profile.model+' · '+profile.name:'Perfil de voz indisponível',
      available:voice.read().available};
  });
  ipcMain.handle('hud:runtime', () => ({
    stt: engines.store.selected('realtime')?.name || engines.store.selected('stt')?.name || sttLabels[voiceSettings().stt],
    tts: engines.store.selected('realtime')?.name || engines.store.selected('tts')?.name || (voiceSettings().tts === 'pocket' ? 'Pocket TTS local' : undefined),
    vision: engines.store.selected('vision')?.name || attachmentModel, fallback: process.env.OPENROUTER_VISION_MODEL,
  }));
  const voiceStreams = new Map<string, AbortController>();
  ipcMain.on('orb:cancel-llm', (event, id: string) => voiceStreams.get(event.sender.id + ':' + id)?.abort());
  ipcMain.handle('llm:complete', async (_event, request: {
    verify?: boolean;
    desktopTools?: boolean;
    voiceId?: string;
    route: 'vision' | 'chat' | 'vision-fallback';
    model?: string; role?: 'router' | 'planner' | 'fast' | 'heavy' | 'consolidator';
    messages: ChatCompletionMessageParam[];
    maxTokens: number;
  }) => {
    if (_event.senderFrame !== mainWindow?.webContents.mainFrame) return {managed:true,error:'Janela inválida.'};
    const engineKey = request.voiceId && _event.sender.id + ':' + request.voiceId;
    const engineController = new AbortController();
    if (engineKey) voiceStreams.set(engineKey,engineController);
    try {
      const managed = await engineComplete(engines.store, request as Parameters<typeof engineComplete>[1],
        AbortSignal.any([engineController.signal,AbortSignal.timeout(60000)]),process.env,
        request.voiceId ? engines.usage.engine : undefined);
      if (managed) return managed;
    } finally {
      if (engineKey) voiceStreams.delete(engineKey);
    }
    const vision = request.route === 'vision';
    const chat = request.route === 'chat';
    const role = chat ? request.role : undefined;
    const selected = chat ? engines.store.route(role).previous || request.model?.trim() : '';
    const nim = chat && (selected?.startsWith('nim:') || (!selected && Boolean(process.env.NVIDIA_API_KEY?.trim())));
    const apiKey = (vision ? process.env.CHEAPER_INFERENCE_API_KEY : nim ? process.env.NVIDIA_API_KEY : process.env.OPENROUTER_API_KEY)?.trim();
    const light = role && role !== 'heavy';
    const model = vision ? attachmentModel : request.route === 'vision-fallback' ? process.env.OPENROUTER_VISION_MODEL
      : selected?.replace(/^(nim|openrouter):/, '') || (nim ? NVIDIA_NIM_MODELS[light ? 1 : 0]
        : light ? process.env.OPENROUTER_FAST_MODEL || NVIDIA_NIM_MODELS[1] : process.env.OPENROUTER_CHAT_MODEL);
    if (!apiKey || !model) return { fallback: true, error: 'Provedor sem configuração.' };

    if (request.voiceId)
      engines.usage.use(vision?'CheaperInference':nim?'NVIDIA':'OpenRouter',model,vision||nim?undefined:apiKey);
    const timeoutMs = role === 'router' ? 2500 : 15000;
    const client = new OpenAI({
      apiKey,
      baseURL: vision ? 'https://api.cheaperinference.com/v1' : nim ? process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1' : 'https://openrouter.ai/api/v1',
      maxRetries: 0, timeout: timeoutMs,
    });
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const visionKey = request.voiceId && !chat ? _event.sender.id + ':' + request.voiceId : undefined;
    const visionController = new AbortController();
    if (visionKey) voiceStreams.set(visionKey, visionController);
    const signal = visionKey ? AbortSignal.any([timeoutSignal, visionController.signal]) : timeoutSignal;
    try {
      if (request.voiceId && chat && (role === 'fast' || role === 'heavy')) {
        const key = _event.sender.id + ':' + request.voiceId;
        const controller = new AbortController();
        voiceStreams.set(key, controller);
        let text = '';
        try {
          const stream = await client.chat.completions.create({
            model, messages: request.messages, max_tokens: request.maxTokens, stream: true,
            // Só o perfil de conversa rápida medido. Roteador e raciocínio pesado permanecem intactos.
            ...(nim && role === 'fast' && model === 'nvidia/nemotron-3.5-lightning-30b-a3b'
              ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          }, { signal: AbortSignal.any([signal, controller.signal]) });
          let truncated = true;
          for await (const chunk of stream) {
            if (chunk.choices[0]?.finish_reason) truncated = chunk.choices[0].finish_reason !== 'stop';
            const delta = chunk.choices[0]?.delta.content;
            if (!delta) continue;
            text += delta;
            _event.sender.send('orb:token:' + request.voiceId, delta);
          }
          if (text.trim()) return { text: text.trim(), truncated, model, provider: nim ? 'nvidia' : 'openrouter' };
        } catch (error) {
          if (controller.signal.aborted || text) return { interrupted: true };
          throw error;
        } finally {
          voiceStreams.delete(key);
        }
        return { fallback: true, error: 'Resposta vazia do provedor.' };
      }
      if (role==='router' && request.desktopTools) {
        try {
          const response=await client.chat.completions.create({
            model, messages:request.messages, max_tokens:request.maxTokens, temperature:0,
            tools:uiTools.map(({name,description,argsSchema})=>({
              type:'function' as const, function:{name,description,parameters:argsSchema}
            })),
          },{signal});
          const choice=response.choices[0], calls=choice?.message.tool_calls;
          if (calls?.length) {
            if (calls.length!==1 || calls[0].type!=='function' || choice.finish_reason==='length')
              return {error:'Proposta inválida.'};
            const fn=calls[0].function;
            return {toolCall:{name:fn.name,args:JSON.parse(fn.arguments)}};
          }
          if (choice?.message.content) return {text:choice.message.content,truncated:choice.finish_reason!=='stop'};
        } catch (err) {
          // Retry only a rejected tool schema, never an ambiguous dispatch.
          if (!(err instanceof OpenAI.APIError) || ![400,404,422].includes(err.status??0)) throw err;
        }
      }
      const result = await client.chat.completions.create({
        model, messages: request.messages, max_tokens: request.maxTokens,
        ...(role === 'router' || role === 'consolidator' ? { temperature: 0, response_format: { type: 'json_object' as const } } : {}),
      }, { signal });
      const text = result.choices[0]?.message.content?.trim();
      return text ? { text, truncated: result.choices[0]?.finish_reason !== 'stop', model,
        provider: nim ? 'nvidia' : vision ? 'cheaper-inference' : 'openrouter' } : { fallback: !vision, error: 'Resposta vazia do provedor.' };
    } catch (error: unknown) {
      if (visionController.signal.aborted) return { interrupted: true };
      const status = error instanceof OpenAI.APIError ? error.status : undefined;
      const timeout = signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError;
      return {
        fallback: !vision || status === 429 || status === 503 || timeout,
        error: timeout ? 'Tempo limite de 15 segundos excedido.' : 'Falha no provedor (HTTP ' + (status ?? 'indisponível') + ').',
      };
    } finally {
      if (visionKey) voiceStreams.delete(visionKey);
    }
  });

  // Cérebro Local Offline: Ollama gemma4:e2b (Etapa 10)
  ipcMain.handle('ollama:generate', async (_e, prompt: string, options?: { model?: string; system?: string; maxTokens?: number }) => {
    if (!ENABLE_LOCAL_LLM) return { success: false, error: 'LLM local desativado.' };
    engines.usage.use('Ollama local');
    const model = options?.model || process.env.OLLAMA_MODEL || 'gemma4:e2b';
    const baseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
    try {
      const res = await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt,
          system: options?.system,
          stream: false,
          options: {
            num_predict: options?.maxTokens || 1024,
          },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return { success: false, error: `Ollama HTTP ${res.status}: ${errText}` };
      }
      const data: any = await res.json();
      return { success: true, text: data?.response || '', model: data?.model };
    } catch (err: any) {
      return { success: false, error: `Falha ao conectar no Ollama (${baseUrl}): ${err?.message || err}` };
    }
  });

  ipcMain.handle('ollama:stream-start', async (event, streamId: string, prompt: string, options?: { model?: string; system?: string; maxTokens?: number }) => {
    if (!ENABLE_LOCAL_LLM) return { success: false, error: 'LLM local desativado.' };
    engines.usage.use('Ollama local');
    const model = options?.model || process.env.OLLAMA_MODEL || 'gemma4:e2b';
    const baseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
    try {
      const res = await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt,
          system: options?.system,
          stream: true,
          options: {
            num_predict: options?.maxTokens || 1024,
          },
        }),
      });

      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => '');
        event.sender.send(`ollama:stream-error:${streamId}`, `Ollama HTTP ${res.status}: ${errText}`);
        return { success: false, error: `Ollama HTTP ${res.status}: ${errText}` };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.response) {
              event.sender.send(`ollama:stream-chunk:${streamId}`, parsed.response);
            }
            if (parsed.done) {
              event.sender.send(`ollama:stream-done:${streamId}`, parsed.response || '');
            }
          } catch {}
        }
      }
      event.sender.send(`ollama:stream-done:${streamId}`, '');
      return { success: true };
    } catch (err: any) {
      event.sender.send(`ollama:stream-error:${streamId}`, err?.message || String(err));
      return { success: false, error: err?.message };
    }
  });
}

/**
 * Sentinela Autônomo em Segundo Plano: verifica periodicamente se o ciclo de 30 dias está prestes a expirar
 * e emite notificação nativa do Windows no dia 29/30
 */
function check30DayMemoryLifecycle() {
  try {
    const memoryEpochPath = path.join(app.getPath('userData'), 'jarvis_memory_epoch.json');
    let epoch = Date.now();
    if (fs.existsSync(memoryEpochPath)) {
      const data = JSON.parse(fs.readFileSync(memoryEpochPath, 'utf-8'));
      if (data && data.epoch) epoch = data.epoch;
    } else {
      fs.writeFileSync(memoryEpochPath, JSON.stringify({ epoch }), 'utf-8');
    }

    const daysElapsed = Math.floor(Math.max(0, Date.now() - epoch) / (1000 * 60 * 60 * 24));
    const daysRemaining = Math.max(0, 30 - daysElapsed);

    if (daysElapsed >= 29) {
      if (Notification.isSupported()) {
        const notif = new Notification({
          title: 'J.A.R.V.I.S. — Ciclo de Memória (30 Dias)',
          body: `Senhor, hoje é o dia programado para a exclusão do nosso histórico de conversas (${daysRemaining === 0 ? 'Expira hoje' : 'Resta 1 dia'}). Abra o painel para decidir.`,
          icon: getTrayIcon(),
        });
        notif.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            applyWindowMode('hud');
            mainWindow.show();
            mainWindow.focus();
          }
        });
        notif.show();
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('memory:expiration-warning', { daysElapsed, daysRemaining });
      }
    }
  } catch (e) {
    console.warn('[Jarvis Memória] Erro ao verificar ciclo de 30 dias:', e);
  }
}

app.whenReady().then(() => {
  speakerAuth.setUserDataDir(app.getPath('userData'));
  jarvisTts.configureRuntime({
    userDataDir: app.getPath('userData'),
    protector: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText: string) => safeStorage.encryptString(plainText),
      decrypt: (cipher: Buffer) => safeStorage.decryptString(cipher),
    },
    registerSecretForRedaction: (secret: string) => logger.registerSecret(secret),
  });
  try{recoverCursor(guideExecutable())}catch{console.error('[Desktop] Falha ao restaurar o cursor.');}
  setupIPC();
  registerWindowGuide(() => mainWindow);



  // Wake word 24/7: evita que o sistema suspenda o renderer em background
  powerSaveBlocker.start('prevent-app-suspension');

  mainWindow = createMainWindow();
  if (process.env.LOCAL_STT_PRIORITY !== 'false') {
    void localStt.warmup(true).then(ok => console.log('[STT] Whisper na inicialização:',ok ? 'pronto' : 'indisponível')).catch(console.warn);
  }
  startReminderLoop(() => mainWindow, () => applyWindowMode('orb')); // Inicia o loop autônomo com transição para modo Orbe
  createTray();
  registerShortcuts();



  // Executa checagem de 30 dias na inicialização e a cada 4 horas em segundo plano
  check30DayMemoryLifecycle();
  setInterval(check30DayMemoryLifecycle, 4 * 60 * 60 * 1000);

  // Etapa 4.3.B1 / 4.4.D4: Notificação diária às 08:00 para resgatar tokens Apinex (apenas se APINEX_CLAIM_URL configurada)
  const apinexClaimUrl = process.env.APINEX_CLAIM_URL?.trim();
  if (!apinexClaimUrl) {
    console.log('[Apinex Notification] APINEX_CLAIM_URL não configurada; notificação diária de resgate desativada.');
  } else {
    const validClaimUrl: string = apinexClaimUrl;
    let lastApinexClaimNotifDay = -1;
    function checkDailyApinexClaim() {
      const now = new Date();
      const currentDay = now.getDate();
      if (now.getHours() >= 8 && lastApinexClaimNotifDay !== currentDay) {
        lastApinexClaimNotifDay = currentDay;
        console.log(`[Apinex Notification] Disparando lembrete diário das 08:00 para resgate de tokens (${validClaimUrl}).`);
        if (Notification.isSupported()) {
          const notif = new Notification({
            title: 'J.A.R.V.I.S. — Resgatar Tokens Apinex',
            body: 'Senhor, lembrete diário para resgatar sua cota gratuita de tokens na plataforma Apinex.',
            icon: getTrayIcon(),
          });
          notif.on('click', () => {
            shell.openExternal(validClaimUrl);
          });
          notif.show();
        }
      }
    }

    checkDailyApinexClaim();
    setInterval(checkDailyApinexClaim, 15 * 60 * 1000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    } else if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

app.on('child-process-gone', (_event, details) => {
  console.warn(`[CRASH] Child process gone (type: ${details.type}, name: ${details.name || 'unnamed'}, reason: ${details.reason}, exitCode: ${details.exitCode})`);
});

app.on('before-quit', () => {
  console.info('[Process] before-quit');
  isQuitting = true;
  localStt.stopServer();
});

app.on('quit', (_event, code) => {
  console.info('[Process] quit', code);
  logger.flushSync();
});

app.on('will-quit', () => {
  stopPocketTts();
  localStt.stopServer();
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin' || !isQuitting) {
    // Mantém o app ativo em 2º plano na bandeja do sistema
  } else {
    app.quit();
  }
});
