import { app, globalShortcut, screen, type BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const hudWindows = new Set<BrowserWindow>();
const printPreference = () => join(app.getPath('userData'), 'hud-prints.json');
let protectedTasks = 0;

function showHudInPrints(): boolean {
  try {
    return JSON.parse(readFileSync(printPreference(), 'utf8')).visible === true;
  } catch (error) {
    // Default on first use. If an existing preference cannot be read, keep the HUD private.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

function refreshProtection() {
  const protect = protectedTasks > 0 || !showHudInPrints();
  for (const hud of hudWindows) if (!hud.isDestroyed()) hud.setContentProtection(protect);
}

// A cancelled task may still be unwinding when its replacement starts.
export function protectHudForTask() {
  protectedTasks++;
  try {
    refreshProtection();
  } catch (error) {
    protectedTasks--;
    throw error;
  }
  return () => {
    protectedTasks--;
    refreshProtection();
  };
}

// about:blank precisa compartilhar o processo do Orb para receber o portal React.
export const portalPreferences = {
  sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
};

function onDisplay(win: BrowserWindow) {
  const b = win.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) >= 100 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) >= 80;
}

export function registerHudShortcut(getHud: () => BrowserWindow | null, open: () => void) {
  const registered = globalShortcut.register('CommandOrControl+Shift+Space', () => {
    const hud = getHud();
    if (hud?.isVisible() && !hud.isMinimized() && onDisplay(hud)) hud.hide();
    else open();
  });
  if (!registered) console.warn('[HUD] action=shortcut result=failed stage=register');
  return registered;
}

export function configureHudWindow(win: BrowserWindow, enabled: boolean) {
  if (!enabled && win.isMaximized()) win.unmaximize();
  win.setContentProtection(!enabled || protectedTasks > 0 || !showHudInPrints());
  win.setResizable(enabled);
  win.setMaximizable(enabled);
  // No Windows setResizable(false) congela os dois limites no tamanho atual.
  // Limpe-os depois para permitir as mudanças programáticas do Orb e seus painéis.
  win.setMinimumSize(0, 0);
  win.setMaximumSize(0, 0);
  if (enabled) {
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const width = Math.min(1562, area.width);
    const height = Math.min(768, area.height);
    win.setMinimumSize(Math.min(720, width), Math.min(460, height));
    win.setBounds({ width, height, x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2) });
  }
}

export function bindHudWindow(win: BrowserWindow, isHud: () => boolean, owner = win) {
  // A voz usa backgroundThrottling=false. A visibilidade do documento por si só não basta.
  const report = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (owner.isDestroyed()) return;
    owner.webContents.send('hud:window-state', {
      visible: win.isVisible() && !win.isMinimized() && onDisplay(win),
      maximized: win.isMaximized(),
    });
  };
  // A barra flutuante não deve ficar acima do cabeçalho do HUD no portal.
  if(owner!==win){
    const syncLayer=()=>{
      if(owner.isDestroyed())return;
      const shown=!win.isDestroyed() && win.isVisible() && !win.isMinimized();
      owner.setAlwaysOnTop(!shown);
    };
    win.on('show',syncLayer);
    win.on('hide',syncLayer);
    win.on('minimize',syncLayer);
    win.on('restore',syncLayer);
    win.on('focus',syncLayer);
    win.on('closed',syncLayer);
  }
  win.on('show', report);
  win.on('hide', report);
  win.on('minimize', report);
  win.on('restore', report);
  win.on('maximize', report);
  win.on('unmaximize', report);
  const ipc = owner.webContents.ipc;
  ipc.handle('hud:prints', (event, visible?: boolean) => {
    if (event.senderFrame !== owner.webContents.mainFrame || !isHud()) throw Error('HUD indisponível');
    if (typeof visible === 'boolean') {
      writeFileSync(printPreference(), JSON.stringify({ visible }));
      refreshProtection();
    }
    return showHudInPrints();
  });
  ipc.handle('hud:window', (event, action: string) => {
    if (event.senderFrame !== owner.webContents.mainFrame || !isHud()) return;
    if (action === 'show') {
      if (win.isMinimized()) win.restore();
      if (!onDisplay(win)) configureHudWindow(win, true);
      revealOrb(owner,owner===win);
      win.show();
      win.focus();
    }
    if (action === 'minimize') win.minimize();
    if (action === 'toggle-maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
    report();
    return win.isVisible() && !win.isMinimized() && onDisplay(win);
  });
  win.once('closed', () => {
    if (!owner.isDestroyed()) {
      ipc.removeHandler('hud:window');
      ipc.removeHandler('hud:prints');
    }
  });
}

function revealOrb(win: BrowserWindow, topmost:boolean) {
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.showInactive();
  win.setAlwaysOnTop(topmost);
}

export function attachHudWindow(win: BrowserWindow) {
  let hudWindow: BrowserWindow | null = null;
  // Portal React vazio. Apenas o Orb inicializa App e os serviços de voz.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank' || frameName !== 'jarvis-hud' || hudWindow) return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: {
      frame: false, transparent: true, show: false, alwaysOnTop: false, resizable: true,
      webPreferences: { ...portalPreferences },
    } };
  });
  win.webContents.on('did-create-window', child => {
    hudWindow = child;
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', event => event.preventDefault());
    hudWindows.add(child);
    child.once('closed', () => { hudWindows.delete(child); hudWindow = null; });
    configureHudWindow(child, true);
    bindHudWindow(child, () => hudWindow === child, win);
    // A solicitação de exibição vem do renderer após obter o documento do portal.
  });
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) hudWindow?.destroy();
  });

  return () => hudWindow;
}
