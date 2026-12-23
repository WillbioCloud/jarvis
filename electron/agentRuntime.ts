import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { app, ipcMain, screen, type BrowserWindow } from 'electron';
import { createHands } from './agentHands';
import { automaticCapture, Display, html } from './uiTask';
import { decideWith, route, runAgent } from './desktopAgent';
import { executable } from './windowGuide';
import type { EngineCatalog } from './engines/catalog';
import { isLocal, type Engine } from './engines/schema';

function reason(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    unverified: 'não confirmei o resultado e evitei repetir a ação',
    stalled: 'a tela não avançou em duas tentativas',
    steps: 'atingi o limite de passos',
    timeout: 'a tarefa atingiu o limite de tempo',
    changed: 'o alvo mudou antes da ação',
    focus: 'a janela não ficou em primeiro plano',
    password: 'o campo é protegido',
    capture: 'a captura da janela falhou',
    protocol: 'a leitura dos controles falhou',
    uia: 'o Windows não forneceu os controles',
    privilege: 'a janela está protegida',
    input: 'o atalho não é permitido',
    covered: 'o alvo está encoberto',
    decision: 'o modelo não escolheu uma ação válida',
    captureOff: 'a captura automática para o modelo externo está desativada',
  };
  console.info('[Desktop] fim', messages[code] || 'falha do agente');
  return code === 'escape' || code === 'stop' || code === 'stopped' || code === 'Tarefa interrompida, senhor.'
    ? 'Tarefa interrompida, senhor.'
    : 'Não consegui, senhor. ' + (messages[code] || 'O modelo ou o controle local falhou') + '.';
}
export function registerAgent(main: () => BrowserWindow | null, store: EngineCatalog) {
  let recent: { hwnd: number; pid: number; tid: number }[] = [];
  if (process.platform === 'win32') {
    const watcher = spawn(executable(), ['history'], {
      windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot },
    });
    watcher.on('error', () => console.warn('[Desktop] Histórico de foco indisponível.'));
    watcher.stderr.resume();
    watcher.stdin.on('error', () => {});
    createInterface({ input: watcher.stdout }).on('line', (line) => {
      try {
        const item = JSON.parse(line);
        if (item.hwnd && item.pid !== process.pid)
          recent = [item, ...recent.filter((w) => w.hwnd !== item.hwnd)].slice(0, 12);
      } catch {}
    });
    app.once('before-quit', () => watcher.stdin.end());
  }
  let active: AbortController | undefined;
  const stop = () => active?.abort(Error('stop'));
  app.on('before-quit', stop);
  ipcMain.on('ui:stop', (e) => {
    if (e.senderFrame === main()?.webContents.mainFrame) stop();
  });
  ipcMain.handle('desktop:agent', async (e, goal: unknown) => {
    const owner = main();
    if (
      !owner ||
      e.senderFrame !== owner.webContents.mainFrame ||
      process.platform !== 'win32' ||
      typeof goal !== 'string' ||
      !goal.trim() ||
      goal.length > 12000
    )
      return null;
    const capable = (m: Engine | undefined): m is Engine =>
      !!m && m.caps.includes('tools') && m.caps.includes('vision') && m.caps.includes('text');
    // A desktop turn must not load another local model or switch providers by itself.
    const model = [store.selected('vision'), store.selected('planner')].find(capable);
    if (!model) return { unavailable: true };
    stop();
    const controller = (active = new AbortController());
    const timer = setTimeout(() => controller.abort(Error('timeout')), 178000);
    let view: Display | undefined;
    try {
      const exe = executable();
      const hands = createHands(exe, controller);
      const { windows, active: foreground } = await hands.list();
      const other = windows.filter((w) => w.choice.pid !== process.pid);
      const previous = recent.find((r) =>
        other.some(({ choice: c }) => c.hwnd === r.hwnd && c.pid === r.pid && c.tid === r.tid),
      );
      const initial =
        other.find((w) => w.choice.hwnd === foreground)?.choice.hwnd ??
        previous?.hwnd ??
        other[0]?.choice.hwnd;
      const local = (m: Engine) =>
        isLocal(m) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(m.base).hostname);
      console.info('[Desktop] modelo', model.provider, model.model);
      const predict = decideWith(model, await store.key(model));
      const decide: typeof predict = (q, signal) => {
        if (!local(model) && q.messages.some((m) => Array.isArray(m.content)) && !automaticCapture())
          throw Error('captureOff');
        return predict(q, signal);
      };
      let intent: string | null;
      try {
        intent = await route(goal, decide, controller.signal);
      } catch {
        controller.signal.throwIfAborted();
        intent = await route(goal, decide, controller.signal);
      }
      if (!intent) return null;
      if (!local(model) && !automaticCapture()) throw Error('captureOff');
      view = new Display(owner, controller);
      view.win.setContentProtection(true);
      await view.win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const progress = (step: number) =>
        view!.show('Executando', 'Etapa ' + step + ' de 18 · Esc duas vezes para parar');
      await runAgent(goal, intent, {
        exe,
        initial,
        hands,
        decide,
        controller,
        ignore: [process.pid],
        progress,
        approve: async (detail) => {
          await view!.ask(detail, ['Confirmar']);
          view!.show('Executando', 'Conferindo o alvo…');
        },
        origin: () => {
          if (owner.isDestroyed() || !owner.isVisible()) return;
          const b = owner.getBounds();
          const point = screen.dipToScreenPoint({ x: b.x + Math.round(b.width / 2) - 103, y: b.y + 28 });
          return [point.x, point.y];
        },
      });
      console.info('[Desktop] tarefa conferida');
      return { message: 'Concluído e conferido na tela, senhor.' };
    } catch (e) {
      return { message: reason(controller.signal.reason ?? e) };
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (view && !view.win.isDestroyed()) view.win.destroy();
      if (active === controller) active = undefined;
    }
  });
}
