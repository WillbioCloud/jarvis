import { screen, type BrowserWindow } from 'electron';

export function configureHudWindow(win: BrowserWindow, enabled: boolean) {
  if (!enabled && win.isMaximized()) win.unmaximize();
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

export function bindHudWindow(win: BrowserWindow, isHud: () => boolean) {
  // A voz usa backgroundThrottling=false. A visibilidade do documento por si só não basta.
  const report = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('hud:window-state', {
      visible: win.isVisible() && !win.isMinimized(),
      maximized: win.isMaximized(),
    });
  };
  win.on('show', report);
  win.on('hide', report);
  win.on('minimize', report);
  win.on('restore', report);
  win.on('maximize', report);
  win.on('unmaximize', report);
  win.webContents.ipc.handle('hud:window', (event, action: string) => {
    if (event.senderFrame !== win.webContents.mainFrame || !isHud()) return;
    if (action === 'minimize') win.minimize();
    if (action === 'toggle-maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
    report();
  });
}
