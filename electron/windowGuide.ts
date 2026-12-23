import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import {
  arrowPosition,
  askGuideModel,
  GuideError,
  DEFAULT_GUIDE,
  guideOptions,
  resolveGuideModel,
  pointOnce,
  type GuideModel,
  type GuideSelection,
  type Point,
  type Shot,
} from './guideCore';

export type Choice = { hwnd: number; title: string; pid: number; tid: number };
export const executable = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'jarvis-window-guide.exe')
    : path.join(app.getAppPath(), 'native/window-guide/target/release/jarvis-window-guide.exe');
const unavailable = 'Guia indisponível. Verifique a instalação do componente Rust no Windows, senhor.';
const changed = 'A janela mudou, senhor. Faça um novo pedido.';
const failure = 'Não foi possível capturar essa janela, senhor. Verifique se está visível e permite captura.';

// Never pass API keys or the question to the Windows process.
function options() {
  return { windowsHide: true, env: { SystemRoot: process.env.SystemRoot } };
}

type Trace = {
  model: GuideModel;
  httpStatus: number | null;
  sendToArrowMs: number | null;
  sendToHttpMs?: number;
  stage: string;
  upload: string;
  native?: string;
  event?: number;
  object?: number;
  root?: boolean;
  sameCaption?: number;
};

function startHelper(choice: Choice, controller: AbortController, trace: Trace) {
  const child = spawn(executable(), [], options());
  const lines = createInterface({ input: child.stdout });
  let pending: { resolve: (value: any) => void; reject: (error: Error) => void } | undefined;
  const fail = (message: string, code = 'capture_failed') => controller.abort(new GuideError(message, code));
  controller.signal.addEventListener(
    'abort',
    () => {
      pending?.reject(controller.signal.reason);
      pending = undefined;
      lines.close();
      child.kill();
    },
    { once: true },
  );
  child.once('error', () => fail(unavailable));
  child.stdin.on('error', () => fail(failure));
  child.once('close', () => fail(failure));
  lines.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (Number.isSafeInteger(msg.sameCaption)) trace.sameCaption = msg.sameCaption;
      if (msg.error) {
        trace.native = [msg.stage, msg.error, msg.reason]
          .filter((s) => typeof s === 'string' && /^[a-z_]{1,40}$/.test(s))
          .join('/');
        if (
          Array.isArray(msg.event) &&
          Number.isSafeInteger(msg.event[0]) &&
          Number.isSafeInteger(msg.event[1])
        ) {
          [trace.event, trace.object] = msg.event;
          trace.root = msg.event[2] === true;
        }
      }
      if (msg.error === 'focus') return fail('A janela não recebeu foco a tempo, senhor.', 'focus_timeout');
      if (msg.error === 'covered') return fail('O alvo está encoberto ou fora da tela, senhor.', 'covered');
      if (msg.error === 'changed') return fail(changed, 'window_changed');
      if (msg.error || !pending) return fail(failure);
      const task = pending;
      pending = undefined;
      task.resolve(msg);
    } catch {
      fail(failure);
    }
  });
  function exchange<T>(command: string): Promise<T> {
    controller.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      child.stdin.write(command + '\n');
    });
  }
  return {
    async capture() {
      const shot = await exchange<Shot>(JSON.stringify(choice));
      trace.stage = 'after_capture';
      return shot;
    },
    async check(p?: Point) {
      trace.stage = p ? 'before_arrow' : 'before_upload';
      const result = await exchange<{ valid: boolean }>(p ? JSON.stringify([p.x, p.y]) : 'check');
      if (result.valid !== true) throw new GuideError(changed);
    },
  };
}

export async function prepareArrow(point: Point, signal: AbortSignal) {
  signal.throwIfAborted();
  const { offsetX, offsetY, x, y } = arrowPosition(point, screen);
  const dx = offsetX < 52 ? -1 : 1;
  const dy = offsetY > 52 ? -1 : 1;
  const arrow = new BrowserWindow({
    width: 104,
    height: 104,
    x,
    y,
    transparent: true,
    show: false,
    frame: false,
    focusable: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    movable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  signal.addEventListener(
    'abort',
    () => {
      if (!arrow.isDestroyed()) arrow.destroy();
    },
    { once: true },
  );
  arrow.setIgnoreMouseEvents(true);
  arrow.setAlwaysOnTop(true, 'screen-saver');
  const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{margin:0;overflow:hidden}svg{filter:drop-shadow(0 1px 3px #0003)}</style>
    <svg width="104" height="104" viewBox="${-offsetX} ${-offsetY} 104 104" xmlns="http://www.w3.org/2000/svg">
    <g transform="scale(${offsetX > 80 ? -1 : 1} ${offsetY > 80 ? -1 : 1})">
      <svg width="28" height="28" viewBox="0 0 313 307">
        <defs><path id="pointer" d="M3.15862 55.4351C-9.75164 24.4153 19.0196 -7.73654 51.2774 1.66242L284.153 69.5153C324.32 81.2189 321.83 138.941 280.804 147.142L214.096 160.478C196.937 163.908 183.999 178.094 182.159 195.495L174.185 270.896C169.828 312.098 113.398 320.31 97.4778 282.059L3.15862 55.4351Z"/>
          <clipPath id="inside"><use href="#pointer"/></clipPath>
        </defs>
        <use href="#pointer" fill="#FDF8F8" stroke="#121315" stroke-width="28" clip-path="url(#inside)"/>
      </svg>
    </g></svg>`;
  await arrow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  signal.throwIfAborted();
  const actual = arrow.getBounds();
  if (Math.abs(actual.x - x) > 1 || Math.abs(actual.y - y) > 1)
    throw new GuideError('Não pude posicionar a seta com precisão, senhor.');
  return Object.assign(() => arrow.showInactive(), {
    async approach() {
      const bounds = screen.getDisplayNearestPoint({x,y}).bounds;
      const startX = Math.max(bounds.x, Math.min(bounds.x + bounds.width - 104, x - dx * 145));
      const startY = Math.max(bounds.y, Math.min(bounds.y + bounds.height - 104, y + dy * 72));
      for(let i=0;i<=16;i++) {
        signal.throwIfAborted();
        const remaining = (1-i/16)**2;
        arrow.setPosition(Math.round(x+(startX-x)*remaining), Math.round(y+(startY-y)*remaining));
        if (!i) arrow.showInactive();
        await new Promise(resolve => setTimeout(resolve,16));
      }
    },
    pulse() {
      if (signal.aborted || arrow.isDestroyed()) return;
      void arrow.webContents.insertCSS(`body::after{content:"";position:fixed;left:${offsetX-7}px;top:${offsetY-7}px;width:10px;height:10px;border:2px solid #c8c6c9;border-radius:50%;animation:pulse .46s ease-out forwards}@keyframes pulse{to{transform:scale(3);opacity:0}}`).catch(()=>{});
    }
  });
}

let selectedModel: GuideSelection = DEFAULT_GUIDE;
export const activeGuide = () => selectedModel;

// One explicitly authorized shot. Keep the helper watching until the final hit test.
export async function locateForAction(choice:Choice, question:string, selection:GuideSelection, controller:AbortController) {
  const route=resolveGuideModel(selection);
  if (!route || selection!==selectedModel) throw new GuideError('A seleção de Visão mudou, senhor.');
  const key=process.env[route.provider==='NVIDIA'?'NVIDIA_API_KEY':'CHEAPER_INFERENCE_API_KEY']?.trim();
  if (!key) throw new GuideError('O provedor de Visão não está configurado, senhor.');
  const helper=startHelper(choice,controller,{model:route.model,httpStatus:null,sendToArrowMs:null,stage:'action',upload:'not_sent'});
  const point=await pointOnce(question,true,controller.signal,{
    ...helper,
    infer:(body,signal)=>{
      if (selection!==selectedModel) throw new GuideError('A seleção de Visão mudou, senhor.');
      return askGuideModel(body,signal,key);
    },
    prepare:async()=>()=>{}
  },selection);
  return {point,check:()=>helper.check(point)};
}

export function registerWindowGuide(main: () => BrowserWindow | null, mockRequest?: typeof fetch) {
  let panel: BrowserWindow | null = null;
  let choices: Choice[] = [];
  let current: AbortController | undefined;
  let revision = 0;
  let guideVault = '';
  let observed: { vaultId: string; provider: string; model: string } | undefined;
  selectedModel = DEFAULT_GUIDE;
  function stop(code = 'stopped') {
    revision++;
    current?.abort(new GuideError('Sessão encerrada, senhor.', code));
    current = undefined;
  }
  function notifyModel() {
    const win = main();
    const resolved = resolveGuideModel(selectedModel);
    if (win && !win.isDestroyed() && resolved) win.webContents.send('guide:model-changed', resolved);
  }
  function status(text: string, busy = false) {
    if (panel && !panel.isDestroyed()) panel.webContents.send('guide:status', text, busy);
  }
  ipcMain.handle('guide:get-model', (event, vaultId?: string) => {
    if (event.sender !== main()?.webContents || event.senderFrame !== event.sender.mainFrame) return null;
    const selected = resolveGuideModel(selectedModel);
    return selected && observed && observed.vaultId === vaultId ? { ...selected, observed } : selected;
  });
  ipcMain.on('guide:select-model', (e, selection: unknown) => {
    if (e.sender !== panel?.webContents || e.senderFrame !== e.sender.mainFrame) return;
    if (current || !resolveGuideModel(selection) || typeof selection !== 'string') return;
    selectedModel = selection as GuideSelection;
    notifyModel();
  });
  ipcMain.on('guide:open', (event, vaultId: string) => {
    if (event.sender !== main()?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    guideVault = vaultId;
    if (panel) {
      panel.show();
      return;
    }
    const { x, y } = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      x: x + 16,
      y: y + 48,
      width: 410,
      height: 428,
      useContentSize: true,
      resizable: false,
      autoHideMenuBar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#041326',
      webPreferences: {
        preload: path.join(__dirname, 'guidePreload.js'),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        partition: 'guide',
      },
    });
    panel = win;
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('minimize', () => {
      stop();
      status('Sessão encerrada, senhor.');
    });
    win.webContents.on('render-process-gone', () => win.destroy());
    win.webContents.on('did-start-loading', () => {
      stop('reload');
      selectedModel = DEFAULT_GUIDE;
      notifyModel();
    });
    win.once('closed', () => {
      stop();
      panel = null;
      choices = [];
      selectedModel = DEFAULT_GUIDE;
      notifyModel();
    });
    win.once('ready-to-show', () => win.show());
    void win.loadFile(path.join(app.getAppPath(), 'electron/guide.html')).catch(() => win.destroy());
  });
  app.on('before-quit', () => stop('quit'));
  ipcMain.on('guide:stop', (e, reason) => {
    if (e.sender !== panel?.webContents) return;
    stop(reason === 'target' ? 'target_changed' : 'stopped');
    status('Sessão encerrada, senhor.');
  });
  ipcMain.on('guide:list', (e) => {
    if (e.sender !== panel?.webContents || e.senderFrame !== e.sender.mainFrame) return;
    stop();
    choices = [];
    panel.webContents.send('guide:models', guideOptions, selectedModel, DEFAULT_GUIDE);
    const version = revision;
    execFile(executable(), ['list'], { ...options(), timeout: 4000, encoding: 'utf8' }, (error, stdout) => {
      if (version !== revision || !panel) return;
      try {
        if (error) throw error;
        choices = (JSON.parse(stdout) as Choice[]).filter((c) => c.pid !== process.pid);
        panel.webContents.send(
          'guide:choices',
          choices.map((c) => c.title + ' · #' + c.hwnd),
        );
        status(
          choices.length
            ? 'Escolha a janela que o senhor deseja consultar.'
            : 'Nenhuma janela disponível, senhor.',
        );
      } catch {
        status(unavailable);
      }
    });
  });
  ipcMain.on(
    'guide:ask',
    async (e, index: number, question: string, consent: boolean, selection: unknown = selectedModel) => {
      if (
        !panel ||
        e.sender !== panel.webContents ||
        e.senderFrame !== e.sender.mainFrame ||
        !panel.isVisible() ||
        panel.isMinimized() ||
        current
      )
        return;
      const choice = choices[index];
      if (!Number.isInteger(index) || !choice || consent !== true)
        return status('Selecione e autorize a janela, senhor.');
      const resolved = resolveGuideModel(selectedModel);
      if (!resolved || selection !== selectedModel)
        return status('Confirme o modelo visual e autorize novamente, senhor.');
      const { provider, model } = resolved;
      const vaultId = guideVault;
      const keyName = provider === 'CheaperInference' ? 'CHEAPER_INFERENCE_API_KEY' : 'NVIDIA_API_KEY';
      const key = process.env[keyName]?.trim();
      if (!key) return status(`Falta configurar a credencial de ${provider}, senhor.`);
      const controller = (current = new AbortController());
      const signal = controller.signal;
      const trace: Trace = {
        model,
        stage: 'await_capture',
        upload: 'not_sent',
        httpStatus: null,
        sendToArrowMs: null,
      };
      let sentAt = 0;
      let timeout = setTimeout(
        () => controller.abort(new GuideError('Tempo esgotado, senhor.', 'timeout')),
        35000,
      );
      const finish = (message: string) => {
        clearTimeout(timeout);
        if (current !== controller) return;
        console.info(
          '[Guide]',
          JSON.stringify({
            ...trace,
            reason: signal.reason instanceof GuideError ? signal.reason.code : 'cancelled',
          }),
        );
        current = undefined;
        status(message);
      };
      signal.addEventListener(
        'abort',
        () =>
          finish(signal.reason instanceof GuideError ? signal.reason.message : 'Sessão encerrada, senhor.'),
        { once: true },
      );
      try {
        status('Traga a janela selecionada para frente em até 10 s, senhor.', true);
        await pointOnce(
          question,
          consent,
          signal,
          {
            ...startHelper(choice, controller, trace),
            infer: async (body, signal) => {
              status(`Consultando ${provider}. Mantenha a janela em foco, senhor.`, true);
              trace.stage = 'inference';
              trace.upload = mockRequest ? 'mock_not_sent' : 'attempted_unconfirmed';
              sentAt = performance.now();
              const answer = await askGuideModel(body, signal, key, mockRequest, (http) => {
                trace.httpStatus = http;
                trace.sendToHttpMs = Math.round(performance.now() - sentAt);
                if (!mockRequest) trace.upload = 'http_' + http;
              });
              if (vaultId && !mockRequest && !signal.aborted) observed = { vaultId, provider, model };
              trace.stage = 'validate_position';
              return answer;
            },
            prepare: (point) => {
              trace.stage = 'prepare_arrow';
              return prepareArrow(point, signal);
            },
          },
          selectedModel,
        );
        if (signal.aborted) return;
        trace.sendToArrowMs = Math.round(performance.now() - sentAt);
        trace.stage = 'shown';
        status('Alvo indicado, senhor.', true);
        clearTimeout(timeout);
        timeout = setTimeout(
          () => controller.abort(new GuideError('Indicação concluída, senhor.', 'completed')),
          3200,
        );
      } catch (error) {
        controller.abort(
          error instanceof GuideError ? error : new GuideError('A consulta falhou, senhor. Tente novamente.'),
        );
      }
    },
  );
}
