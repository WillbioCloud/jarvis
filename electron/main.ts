import { app, BrowserWindow, globalShortcut, Tray, Menu, nativeImage, ipcMain, session, screen, Notification, powerSaveBlocker, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import http from 'http';
import dotenv from 'dotenv';
import { registerToolsIPC } from './tools';
import { registerSpotifyIPC } from './spotify';
import { registerRemindersIPC, startReminderLoop } from './reminders';
import { registerNotesIPC } from './notes';
import { loadMemoryFromDisk, saveMemoryToDisk } from './memory';
import { speakerAuth } from './speakerAuth';
import { systemOne } from './systemOne';
import { projectAuditor } from './projectAuditor';
import { checkDestructiveToolPermission } from './toolPolicy';
import { logger } from './log';
import {
  createInitialAmbientSttState,
  updateAmbientSttStatus,
  AmbientSttState,
  dispatchAmbientStt,
  SttReason,
  SttResult,
} from './ambientSttTracker';

// Re-exporta tipos para manter compatibilidade
export type { SttReason, SttResult };

// Suprime oclusão nativa de janela no Windows
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// Permite reprodução imediata de áudio sem restrição de gesto de clique
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Carrega variáveis do .env na raiz do projeto
dotenv.config({ path: path.join(__dirname, '../.env') });
dotenv.config(); // fallback para o cwd atual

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
const ORB_WINDOW = 440;
const ORB_HIT_RADIUS = 170;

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
          resolve(Boolean(res.statusCode && res.statusCode < 500));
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
      if (!win.isDestroyed()) {
        applyWindowMode('hud');
      }
      return;
    }
    console.log('[JARVIS] Servidor Vite dev não disponível. Carregando interface pré-compilada...');
  }

  if (fs.existsSync(distIndex) && !win.isDestroyed()) {
    await win.loadFile(distIndex);
    if (!win.isDestroyed()) {
      applyWindowMode('hud');
    }
  } else if (!win.isDestroyed()) {
    console.error('[JARVIS] Arquivo de produção não encontrado:', distIndex);
  }
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, 'preload.js');

  const win = new BrowserWindow({
    width: 780,
    height: 530,
    center: true,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false, // Visível na barra de tarefas no modo HUD
    resizable: false,
    show: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: false, // Desabilita restrições CORS para requisições do assistente
    },
  });

  mainWindow = win;

  // Encaminha logs e erros do renderer para o subsistema unificado de observabilidade
  win.webContents.on('console-message', (event: any, ...args: any[]) => {
    logger.handleConsoleMessage(event, ...args);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[CRASH] Renderer process gone (reason: ${details.reason}, exitCode: ${details.exitCode})`);
  });

  win.once('ready-to-show', () => {
    applyWindowMode('hud');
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
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
      win.webContents.send('window:visibility-change', false);
      return false;
    }
  });

  win.on('show', () => {
    win.webContents.send('window:visibility-change', true);
  });

  win.on('hide', () => {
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

let currentMode: 'hud' | 'orb' = 'hud';
let orbHitTestInterval: NodeJS.Timeout | null = null;
let savedBoundsBeforePanel: Electron.Rectangle | null = null;
let isDraggingOrb = false;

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

  const bounds = mainWindow.getBounds();
  savedBoundsBeforePanel = { ...bounds };
  const display = screen.getDisplayMatching(bounds);
  const PANEL_W = 260;

  let newX = bounds.x - PANEL_W;
  if (newX < display.workArea.x) newX = display.workArea.x;

  mainWindow.setBounds({
    x: newX,
    y: bounds.y,
    width: bounds.width + PANEL_W,
    height: bounds.height,
  });
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('reminders:panel-open', true);
}

function closeRemindersPanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setIgnoreMouseEvents(false);
  if (savedBoundsBeforePanel) {
    mainWindow.setBounds(savedBoundsBeforePanel);
    savedBoundsBeforePanel = null;
  } else {
    const b = mainWindow.getBounds();
    if (b.width > ORB_WINDOW) {
      mainWindow.setSize(ORB_WINDOW, ORB_WINDOW);
    }
  }
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('reminders:panel-open', false);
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

  const bounds = mainWindow.getBounds();
  savedBoundsBeforePanel = { ...bounds };
  const display = screen.getDisplayMatching(bounds);
  const PANEL_W = 380; // maior que reminders (260)

  let newX = bounds.x - PANEL_W;
  if (newX < display.workArea.x) newX = display.workArea.x;

  mainWindow.setBounds({
    x: newX,
    y: bounds.y,
    width: bounds.width + PANEL_W,
    height: bounds.height,
  });
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('notes:panel-open', true);
}

function closeNotesPanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setIgnoreMouseEvents(false);
  if (savedBoundsBeforePanel) {
    mainWindow.setBounds(savedBoundsBeforePanel);
    savedBoundsBeforePanel = null;
  } else {
    const b = mainWindow.getBounds();
    if (b.width > ORB_WINDOW) {
      mainWindow.setSize(ORB_WINDOW, ORB_WINDOW);
    }
  }
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('notes:panel-open', false);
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

  const bounds = mainWindow.getBounds();
  savedBoundsBeforePanel = { ...bounds };
  const display = screen.getDisplayMatching(bounds);
  const PANEL_W = 520;

  let newX = bounds.x - PANEL_W;
  if (newX < display.workArea.x) newX = display.workArea.x;

  mainWindow.setBounds({
    x: newX,
    y: bounds.y,
    width: bounds.width + PANEL_W,
    height: bounds.height,
  });
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('images:panel-open', true);
}

function closeImagePanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setIgnoreMouseEvents(false);
  if (savedBoundsBeforePanel) {
    mainWindow.setBounds(savedBoundsBeforePanel);
    savedBoundsBeforePanel = null;
  } else {
    const b = mainWindow.getBounds();
    if (b.width > ORB_WINDOW) {
      mainWindow.setSize(ORB_WINDOW, ORB_WINDOW);
    }
  }
  mainWindow.setIgnoreMouseEvents(false);
  mainWindow.webContents.send('images:panel-open', false);
}

function applyWindowMode(mode: 'hud' | 'orb') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeRemindersPanel();
  closeNotesPanel();
  closeImagePanel();
  const isChangingMode = currentMode !== mode;
  currentMode = mode;

  if (orbHitTestInterval) {
    clearInterval(orbHitTestInterval);
    orbHitTestInterval = null;
  }

  if (mode === 'orb') {
    mainWindow.setSkipTaskbar(true);
    mainWindow.setSize(ORB_WINDOW, ORB_WINDOW);
    if (isChangingMode) {
      mainWindow.center();
    }
    // Conforme AGENTS.md Regra 4: manter setIgnoreMouseEvents(false) ativo
    mainWindow.setIgnoreMouseEvents(false);
  } else {
    mainWindow.setSkipTaskbar(false);
    mainWindow.setSize(780, 530);
    if (isChangingMode) {
      mainWindow.center();
    }
    mainWindow.setIgnoreMouseEvents(false);
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.show();
  mainWindow.focus();
  try {
    mainWindow.webContents.send('set-mode', mode);
  } catch {}
}

function registerShortcuts() {
  // 1. Modo Texto / HUD Completo: Ctrl+Shift+Espaço
  const textShortcut = 'CommandOrControl+Shift+Space';
  globalShortcut.register(textShortcut, () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && currentMode === 'hud') {
      mainWindow.hide();
    } else {
      applyWindowMode('hud');
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('set-mode', 'hud');
    }
  });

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

  console.log('[JARVIS] Atalhos globais registrados:');
  console.log(' - Ctrl+Shift+Espaço: Abrir Modo Texto (HUD Completo)');
  console.log(' - Ctrl+Shift+V ou Alt+Espaço: Abrir Orbe de Partículas (Modo Voz)');
}

let cloudflareSttCooldownUntil = 0;
let lastAmbientSttResult: AmbientSttState = createInitialAmbientSttState();

function setupIPC() {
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
      gemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
      apinex: Boolean(process.env.APINEX_API_KEY?.trim()),
      cloudflare: Boolean(process.env.CLOUDFLARE_API_TOKEN?.trim() && process.env.CLOUDFLARE_ACCOUNT_ID?.trim()),
      openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
    };
    const activeLlm = Object.entries(llmProviders).filter(([_, v]) => v).map(([k]) => k);

    const groqStt = Boolean(process.env.GROQ_API_KEY?.trim());
    const cfStt = Boolean(process.env.CLOUDFLARE_API_TOKEN?.trim() && process.env.CLOUDFLARE_ACCOUNT_ID?.trim());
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
          provider: 'elevenlabs',
          configured: Boolean(process.env.ELEVENLABS_API_KEY?.trim()),
        },
        stt: {
          groq: groqStt,
          cloudflare: cfStt,
          configured: groqStt || cfStt,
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
        biometrics: speakerAuth.getVoiceStatus(),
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

  ipcMain.handle('window:set-mode', (_event, mode: 'hud' | 'orb') => {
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
    // Auditoria Etapa 4.4 - D9 e Etapa 8: Cloudflare e Apinex rodam 100% no Main Process
    // via streaming IPC (cloudflare:stream-start e apinex:stream-start). Não expõe tokens crus em produção.
    const isTest = process.env.NODE_ENV === 'test';
    return {
      geminiApiKey: process.env.GEMINI_API_KEY || '',
      elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || '',
      elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID || '',
      fishAudioApiKey: process.env.FISH_AUDIO_API_KEY || '',
      fishAudioVoiceId: process.env.FISH_AUDIO_VOICE_ID || '',
      huggingFaceApiKey: process.env.HUGGINGFACE_API_KEY || '',
      huggingFaceModel: process.env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct',
      openaiApiKey: process.env.OPENAI_API_KEY || '',
      openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      cloudflareApiToken: isTest ? (process.env.CLOUDFLARE_API_TOKEN || '') : '',
      cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
      cloudflareModel: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct',
      hasCloudflare: !!(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID),
      apinexApiKey: isTest ? (process.env.APINEX_API_KEY || '') : '',
      apinexBaseUrl: process.env.APINEX_BASE_URL || 'https://api.apinex.ai/v1',
      apinexCodeModel: process.env.APINEX_CODE_MODEL || 'free/qwen-3.8-max',
      apinexClaimUrl: process.env.APINEX_CLAIM_URL?.trim() || '',
      hasApinex: !!process.env.APINEX_API_KEY,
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
    'free/qwen-3.8-max',
    'free/gemini-3.8-flash',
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
                  const text = parsed.choices?.[0]?.delta?.content || '';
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
        method: 'POST',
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
        method: 'POST',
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

  ipcMain.handle('cloudflare:transcribe', async (_event, arrayBuffer: ArrayBuffer, mode: 'active' | 'ambient' = 'active') => {
    const tTotalStart = Date.now();
    try {
      if (!arrayBuffer || arrayBuffer.byteLength < 500) {
        return { success: true, text: '' };
      }

      // Armazena o último buffer de áudio capturado e executa verificação biométrica vocal (Etapa 5.5 - Sub-tarefa 5.5.4)
      speakerAuth.setLastAudioBuffer(arrayBuffer);
      let speakerVerification: any = null;
      try {
        speakerVerification = await speakerAuth.verifySpeaker(arrayBuffer);
      } catch (authErr) {
        console.warn('[SpeakerAuth] Exceção na verificação biométrica vocal:', authErr);
      }

      let sttRes: SttResult = { ok: false, text: '', reason: 'sem_chave' };
      let respondingProvider: 'cloudflare' | 'groq' | 'none' = 'none';

      if (mode === 'ambient') {
        // MODO SENTINELA 2º PLANO: 1º Cloudflare -> 2º Groq (fallback automático com nova chance se CF vazio)
        const ambientRes = await dispatchAmbientStt(arrayBuffer, tryCloudflareStt, tryGroqStt);
        sttRes = ambientRes.sttRes;
        respondingProvider = ambientRes.respondingProvider;
      } else {
        // MODO ESCUTA ATIVA (ORBE / HUD): 1º Groq -> 2º Cloudflare (fallback)
        const groqRes = await tryGroqStt(arrayBuffer);
        if (groqRes.ok) {
          sttRes = groqRes;
          respondingProvider = 'groq';
          console.log('[STT Active] Provedor Groq respondeu com sucesso.');
        } else {
          console.warn(`[STT Active] Provedor Groq falhou (${groqRes.reason}).`);
          const cfRes = await tryCloudflareStt(arrayBuffer);
          if (cfRes.ok) {
            sttRes = cfRes;
            respondingProvider = 'cloudflare';
            console.log('[STT Active] Provedor Cloudflare respondeu com sucesso.');
          } else {
            console.warn(`[STT Active] Provedor Cloudflare falhou (${cfRes.reason}).`);
            sttRes = cfRes.reason !== 'sem_chave' ? cfRes : groqRes;
          }
        }
      }

      // Se qualquer provedor respondeu com sucesso (mesmo com texto vazio / silêncio)
      if (sttRes.ok) {
        if (mode === 'ambient') {
          lastAmbientSttResult = updateAmbientSttStatus(lastAmbientSttResult, sttRes, respondingProvider);
          logger.setAmbientSttStatus(lastAmbientSttResult);
        }

        let cleanText = (sttRes.text || '').trim();
        // Filtros anti-alucinação de silêncio e ruído do Whisper
        // 1. Rejeita textos contendo scripts não-latinos
        if (/[\uac00-\ud7a3\u4e00-\u9fff\u3040-\u30ff\u0400-\u04ff\u0600-\u06ff]/.test(cleanText)) {
          cleanText = '';
        }
        // 2. Rejeita repetições patológicas em loop
        const repetitionRegex = /(.{2,30}?)(?:,\s*|\s+)\1(?:(?:,\s*|\s+)\1)+/i;
        if (cleanText && repetitionRegex.test(cleanText)) {
          cleanText = '';
        }
        // 3. Rejeita strings formadas apenas por números ou pontuação sem letras
        if (cleanText && !/[a-zA-ZÀ-ÿ]/.test(cleanText)) {
          cleanText = '';
        }
        // 4. Rejeita alucinações clássicas de ruído/silêncio em inglês do Whisper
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
        // 5. Normalização fonética comum (ex: 'Jervis' -> 'Jarvis')
        if (cleanText) {
          cleanText = cleanText.replace(/\b(?:jervis|jarve|jarviz|iarvis|yarvis)\b/gi, 'Jarvis');
        }

        const totalElapsed = Date.now() - tTotalStart;
        if (cleanText) {
          console.log(`[Whisper STT | ${mode}] Transcrição final: ${cleanText.length} chars em ${totalElapsed}ms`);
        } else {
          console.log(`[Whisper STT | ${mode}] Transcrição final: 0 chars (silêncio/vazio) em ${totalElapsed}ms`);
        }

        // Auto-calibração vocal direta do Senhor na primeira fala ativa válida (Hotfix 5.6.1)
        if (mode === 'active' && cleanText.length >= 3 && arrayBuffer.byteLength >= 4000 && !speakerVerification?.ownerEnrolled) {
          try {
            const enrollRes = await speakerAuth.enrollVoiceSample(arrayBuffer, 'Senhor', 'owner');
            if (enrollRes.success) {
              console.log('[SpeakerAuth] Auto-calibração vocal do proprietário concluída com sucesso via fala ativa.');
              speakerVerification = {
                verified: true,
                speaker: 'Senhor',
                score: 1.0,
                ownerEnrolled: true,
              };
            }
          } catch (enrollErr) {
            console.warn('[SpeakerAuth] Falha na auto-calibração vocal:', enrollErr);
          }
        }

        return {
          success: true,
          text: cleanText,
          speakerVerification: speakerVerification
            ? {
                verified: speakerVerification.verified,
                speaker: speakerVerification.speaker,
                score: speakerVerification.score,
                ownerEnrolled: speakerVerification.ownerEnrolled,
              }
            : undefined,
        };
      }

      // Ambos os provedores falharam
      console.warn(`[Whisper STT | ${mode}] ambos os provedores falharam: reason=${sttRes.reason}`);
      if (mode === 'ambient') {
        lastAmbientSttResult = updateAmbientSttStatus(lastAmbientSttResult, sttRes);
        logger.setAmbientSttStatus(lastAmbientSttResult);
      }
      return {
        success: false,
        error: sttRes.reason,
        text: '',
        speakerVerification: speakerVerification
          ? {
              verified: speakerVerification.verified,
              speaker: speakerVerification.speaker,
              score: speakerVerification.score,
              ownerEnrolled: speakerVerification.ownerEnrolled,
            }
          : undefined,
      };
    } catch (err: any) {
      console.error('[Whisper STT] Exceção na transcrição:', err);
      return { success: false, error: err?.message || String(err) };
    }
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

  ipcMain.handle('memory:save', (_e, data: any) => {
    return saveMemoryToDisk(data, app.getPath('userData'));
  });

  // Biometria Vocal (Etapa 5.5 - Sub-tarefa 5.5.1)
  ipcMain.handle('voice:enroll', async (_e, wavBuffer: ArrayBuffer, profileName?: string, role?: 'owner' | 'guest') => {
    return speakerAuth.enrollVoiceSample(wavBuffer, profileName, role);
  });

  ipcMain.handle('voice:verify', async (_e, wavBuffer: ArrayBuffer) => {
    return speakerAuth.verifySpeaker(wavBuffer);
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
  setupIPC();

  // Wake word 24/7: evita que o sistema suspenda o renderer em background
  powerSaveBlocker.start('prevent-app-suspension');

  mainWindow = createMainWindow();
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

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin' || !isQuitting) {
    // Mantém o app ativo em 2º plano na bandeja do sistema
  } else {
    app.quit();
  }
});
