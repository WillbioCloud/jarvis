import { diagnoseProject } from './projectReader';
import { createNote } from './notes';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { app, ipcMain, screen, type BrowserWindow } from 'electron';
import { createHands, eligibleWindow } from './agentHands';
import { protectHudForTask } from './hudWindow';
import { automaticCapture, Display, html } from './uiTask';
import { ModelFailure, decideWith, describeScreen, route, runAgent, type TaskContext } from './desktopAgent';
import { executable } from './windowGuide';
import type { EngineCatalog } from './engines/catalog';
import { chooseNext } from './engines/decision';
import { isLocal, type Engine } from './engines/schema';

export function voiceDecision(text: string, owner: boolean, echo: boolean, action = 'Enviar') {
  if (!owner || echo || /[?¿]/.test(text)) return 'wait';
  const clean = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[,!.]/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  const reply = clean(text)
    .replace(/^(?:jarvis |por favor )/, '')
    .replace(/ por favor$/, '');
  if (/^(?:nao|nunca|cancelar|cancela|cancele|pare|parar|negativo|desista|deixa pra la)(?: |$)/.test(reply))
    return 'cancel';
  if (
    [
      'sim',
      'confirmo',
      'confirmar',
      'confirme',
      'autorizo',
      'pode',
      'pode confirmar',
      'sim pode',
      'pode prosseguir',
      'pode fazer',
      'sim confirmo',
      'sim autorizo',
    ].includes(reply)
  )
    return 'approve';
  const verb = clean(action);
  if (verb === 'enviar' && ['pode mandar', 'envia', 'manda'].includes(reply)) return 'approve';
  return ['pode ' + verb, 'sim pode ' + verb, 'confirmo ' + verb].includes(reply) ? 'approve' : 'wait';
}
type ApprovalAudio = (wav: ArrayBuffer, localOnly: boolean) => Promise<{ text: string; owner: boolean }>;
type DesktopProgress = { lastStep?: string; dispatched?: string; approved?: boolean };
export function reason(error: unknown, progress?: DesktopProgress) {
  const code = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    unverified: 'não consegui verificar o resultado na tela',
    stalled: 'a tela não avançou em duas tentativas',
    project: 'não encontrei evidência suficiente no código disponível',
    steps: 'atingi o limite de passos',
    timeout: 'a tarefa atingiu o limite de tempo',
    changed: 'o alvo mudou antes da ação',
    focus: 'a janela não ficou em primeiro plano',
    password: 'o campo é protegido',
    capture: 'a captura da janela falhou',
    protocol: 'a leitura dos controles falhou',
    privacy: 'não consegui proteger os campos privados para a captura',
    edited: 'houve edição manual após a digitação e não posso confiar no rascunho anterior',
    uia: 'o Windows não forneceu os controles',
    privilege: 'a janela está protegida',
    input: 'o atalho não é permitido',
    covered: 'o alvo está encoberto',
    decision: 'o modelo não escolheu uma ação válida',
    captureOff: 'a captura automática para o modelo externo está desativada',
  };
  console.info('[Desktop] fim', messages[code] || 'falha do agente');
  if (['escape', 'stop', 'stopped', 'Tarefa interrompida, senhor.'].includes(code))
    return 'Tarefa interrompida, senhor.';
  if (progress?.dispatched && ['send', 'delete', 'publish', 'buy', 'push'].includes(progress.dispatched))
    return 'Fiz a ação, mas não consegui confirmar, senhor.' + (error instanceof ModelFailure ? ' '+error.message : '');
  if (progress?.approved) {
    const detail=error instanceof ModelFailure ? error.message : messages[code] || 'não consegui validar o alvo';
    return 'Não concluí, senhor. Recebi a aprovação, mas não confirmei o disparo da ação. '+
      detail[0].toUpperCase()+detail.slice(1)+'.';
  }
  const cause = error instanceof ModelFailure ? error.message : messages[code] || 'o modelo ou o controle local falhou';
  if (progress || code === 'unverified') {
    const step = progress?.lastStep ? 'Por último, ' + progress.lastStep : 'Nenhum passo foi executado';
    return 'Não concluí, senhor. ' + step + '. ' + cause[0].toUpperCase() + cause.slice(1) + '.';
  }
  return 'Não consegui, senhor. ' + cause + '.';
}
export function registerAgent(
  main: () => BrowserWindow | null,
  store: EngineCatalog,
  transcribe?: ApprovalAudio,
  diagnostics?: import('./engines/orbDiagnostics').OrbDiagnostics,
) {
  let pending:
    | { id: number; action: string; controller: AbortController; view: Display; ready: number; busy: boolean }
    | undefined;
  let sequence = 0;
  const recentTasks: TaskContext['recent'] = [];
  ipcMain.on('desktop:clear-context', (e) => {
    if (e.senderFrame === main()?.webContents.mainFrame) recentTasks.length = 0;
  });
  ipcMain.handle(
    'desktop:approval-audio',
    async (e, id: number, wav: ArrayBuffer, started: number, localOnly: boolean) => {
      const p = pending;
      if (
        !p ||
        p.id !== id ||
        p.busy ||
        p.controller.signal.aborted ||
        !transcribe ||
        e.senderFrame !== main()?.webContents.mainFrame ||
        !(wav instanceof ArrayBuffer) ||
        wav.byteLength < 500 ||
        wav.byteLength > 480044 ||
        !Number.isFinite(started) ||
        started < p.ready ||
        started > Date.now()
      )
        return;
      p.busy = true;
      try {
        const { text, owner } = await transcribe(wav, localOnly === true || store.selected('realtime')?.provider==='gemini');
        if (pending !== p || p.controller.signal.aborted) return;
        const response = voiceDecision(text, owner, false, p.action);
        console.info('[Desktop] aprovação por voz',p.id,response);
        if (response === 'approve') p.view.confirmPending();
        if (response === 'cancel') p.controller.abort(Error('stop'));
      } finally {
        p.busy = false;
      }
    },
  );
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
  ipcMain.handle('desktop:agent', (e, goal: unknown, voice = false, classify = false, traceId?:string) => {
    const owner=main();
    if (!owner || e.senderFrame !== owner.webContents.mainFrame) return null;
    return execute(owner,goal,voice,classify,traceId);
  });
  async function execute(owner:BrowserWindow, goal:unknown, voice:boolean, classify:boolean, traceId?:string,
    live?:{signal:AbortSignal; waiting:()=>void; task:import('./engines/liveCoordinator').TaskContext}) {
    if (
      process.platform !== 'win32' ||
      typeof goal !== 'string' ||
      !goal.trim() ||
      goal.length > 12000
    )
      return null;
    if (pending) return { message: 'Aguardo sua confirmação no cartão, senhor.' };
    const capable = (m: Engine | undefined): m is Engine =>
      !!m && m.caps.includes('tools') && m.caps.includes('vision') && m.caps.includes('text');
    // A desktop turn must not load another local model or switch providers by itself.
    const vision = store.selected('vision');
    const model = capable(vision) ? vision : store.selected('planner');
    const classifier = capable(vision) ? vision : store.selected('fast') ?? vision;
    const advisory = !voice && classify === true && !!store.selected('decision');
    if (!capable(model) && !advisory) return { unavailable: true };
    stop();
    const controller = (active = new AbortController());
    const cancel=()=>controller.abort(Error('stop'));
    live?.signal.addEventListener('abort',cancel,{once:true});
    const timer = setTimeout(() => controller.abort(Error('timeout')), 178000);
    let view: Display | undefined;
    let restoreHud: (() => void) | undefined;
    const execution: DesktopProgress = {};
    let awaitingApproval=false;
    let started = false,
      appName = '';
    let outcome = 'failed';
    try {
      const next = advisory ? await chooseNext(store, goal, controller.signal) : undefined;
      controller.signal.throwIfAborted();
      if (next === 'fast' || next === 'planner' || next === 'heavy')
        return { answerRole: next };
      if (!capable(model)) return { unavailable: true };
      if (!classifier) return { unavailable: true };
      // Both screen inspection and execution require the normal desktop intent
      // check. A recommendation never supplies a tool, effect or permission.
      const exe = executable();
      const hands = createHands(exe, controller);
      const { windows, active: foreground } = await hands.list();
      const other = windows.filter((w) => eligibleWindow(w) && w.choice.pid !== process.pid);
      const previous = recent.find((r) =>
        other.some(({ choice: c }) => c.hwnd === r.hwnd && c.pid === r.pid && c.tid === r.tid),
      );
      const initial =
        other.find((w) => w.choice.hwnd === foreground)?.choice.hwnd ??
        previous?.hwnd ??
        other[0]?.choice.hwnd;
      const local = (m: Engine) =>
        isLocal(m) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(m.base).hostname);
      // Resolve the desktop model key only once a desktop operation is requested.
      const chooseModel = async (m: Engine) => decideWith(m, await store.key(m), q => {
        if (!local(m) && q.messages.some(msg => Array.isArray(msg.content)) && !automaticCapture())
          throw Error('captureOff');
      },live?.waiting);
      const classifyRequest = await chooseModel(classifier);
      let predict = classifier === model ? classifyRequest : undefined;
      const decide: typeof classifyRequest = async (q, signal) => {
        const routing = q.agentTools?.some(t=>t.name==='desktop');
        const call = routing ? classifyRequest : (predict ??= await chooseModel(model));
        const selected = routing ? classifier : model;
        const start=performance.now();
        if(live){
          live.task.event('modelo',selected.provider+' · '+selected.model);
          try {
            const selection=await call(q,signal);
            const allowed=q.agentTools?.find(t=>t.name===selection.name);
            live.task.event('decisão',allowed?.name??'operação não oferecida');
            return selection;
          }
          finally {live.task.event('latência',Math.round(performance.now()-start)+' ms')}
        }
        console.info('[Desktop] modelo', selected.provider, selected.model);
        if (!voice || !traceId || !diagnostics?.enabled) return call(q, signal);
        diagnostics.mark(traceId, 'llm.agente.inicio');
        return call(q, signal).finally(() => diagnostics.mark(traceId, 'llm.agente.fim'));
      };
      appName = other.find((w) => w.choice.hwnd === initial)?.app || '';
      if(live?.task.mode==='read'){
        live.task.event('rota','Observação passiva da janela em foco');
        if(!automaticCapture()) throw Error('captureOff');
        const window=other.find(w=>w.choice.hwnd===foreground);
        if(!window) throw Error('focus');
        restoreHud=protectHudForTask();
        const description=await describeScreen(goal,window,hands,decide,controller.signal);
        live.task.event('evidência',description);
        return {result:'verified' as const};
      }
      const context: TaskContext = { app: appName, recent: live ? [] : recentTasks.slice(-3) };
      const suggestion = next === 'vision' && model !== store.selected('vision') ? undefined : next;
      let intent: string | null;
      try {
        intent = await route(goal, decide, controller.signal, context, suggestion);
      } catch (error) {
        if (error instanceof ModelFailure) throw error;
        live?.task.event('recaptura','Classificação inválida. Nova tentativa sem sugestão.');
        controller.signal.throwIfAborted();
        intent = await route(goal, decide, controller.signal, context);
      }
      live?.task.event('rota',intent?'desktop · '+intent:context.project?'projeto':'conversa');
      if(live?.task.mode==='project'){
        if(context.project!=='chat') {
          live.task.event('motivo','Leitura do projeto não autorizada pelo classificador.');
          return {result:'denied' as const};
        }
        const result=await diagnoseProject(app.getAppPath(),goal+'\nResuma em uma frase de até 200 caracteres, sem transcrever código, caminhos ou dados privados.',decide,controller.signal);
        controller.signal.throwIfAborted();
        if(!result || /[{}`]|=>|<\/?\w+>|[A-Z]:\\/.test(result))return {result:'unavailable' as const};
        live.task.event('evidência',result);
        return {result:'verified' as const};
      }
      if (live && (context.project || !intent)) {
        live.task.event('motivo','O classificador não autorizou ação de desktop para esse pedido.');
        return { result:'denied' as const };
      }
      if (context.project) {
        console.info('[Desktop] rota project', context.project);
        const message = await diagnoseProject(app.getAppPath(), goal, decide, controller.signal);
        controller.signal.throwIfAborted();
        if (context.project === 'note') {
          try {
            createNote({ title: 'Diagnóstico do Jarvis', content: message, kind: 'note' }, main);
            return { message: 'Criei uma nova nota com o diagnóstico, senhor.\n\n' + message };
          } catch {
            return { message: 'Não consegui salvar a nota, senhor.\n\n' + message };
          }
        }
        return { message };
      }
      console.info('[Desktop] rota', intent ? 'agent' : 'chat');
      if (!intent) return context.conversation ? {answerRole:'fast' as const} : null;
      started = true;
      restoreHud = protectHudForTask();
      if (!local(model) && !automaticCapture()) throw Error('captureOff');
      view = new Display(owner, controller);
      view.win.setContentProtection(true);
      await view.win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const progress = (step: number) =>
        view!.show('Executando', 'Etapa ' + step + ' de 18 · Esc duas vezes para parar');
      await runAgent(goal, intent, {
        live:live?.task,
        openFolder:async(folder,checkpoint)=>{
          const {desktopFiles}=await import('./tools');
          const {openRecycleBin}=await import('./windowsApps');
          await checkpoint();
          const result=folder==='@lixeira' ? await openRecycleBin() :
            await desktopFiles(checkpoint)({kind:'open_folder',folder});
          return result.ok && result.verified===true;
        },
        exe,
        initial,
        card:view.win.getNativeWindowHandle().readUInt32LE(),
        paused:()=>{
          live?.task.event('pausa','Entrada física detectada');
          if (!pending && !controller.signal.aborted)
            view?.show('Pausado','Aguardando o mouse e o teclado · Esc duas vezes para parar');
        },
        hands,
        decide,
        controller,
        ignore: [process.pid],
        progress:step=>{live?.task.event('passo',String(step));progress(step)},
        context,
        onAction: (step, risk) => {
          live?.task.event('disparo',step);
          execution.lastStep = step;
          if (risk) execution.dispatched = risk;
        },
        onApp: (name) => {
          appName = name;
        },
        approve: async (detail) => {
          const action = detail.split(' · ')[0];
          awaitingApproval=true;
          live?.task.event('aprovação',action);
          const p = (pending = {
            id: ++sequence,
            action,
            controller,
            view: view!,
            ready: Infinity,
            busy: false,
          });
          owner.webContents.send('desktop:approval', p.id, false, voice === true);
          const card = view!.ask(detail, ['Confirmar']);
          // Fixed local speech only. Screen text and message bodies never reach the synthesizer.
          const questions: Record<string, string> = {
            Enviar: 'Autoriza o envio',
            Excluir: 'Autoriza a exclusão',
            Publicar: 'Autoriza a publicação',
            Push: 'Autoriza o push',
            Comprar: 'Autoriza a compra',
          };
          const question = (questions[action] || 'Autoriza esta ação') + ', senhor?';
          const speech = live || store.selected('realtime')?.provider==='gemini' ? undefined : spawn(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              'Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak($env:JARVIS_QUESTION)',
            ],
            {
              windowsHide: true,
              stdio: 'ignore',
              env: { SystemRoot: process.env.SystemRoot, JARVIS_QUESTION: question },
            },
          );
          const ready = () => {
            if (pending !== p || controller.signal.aborted) return;
            p.ready = Date.now() + 600;
            setTimeout(() => {
              if (pending === p && !owner.isDestroyed())
                owner.webContents.send('desktop:approval', p.id, true, voice === true);
            }, 620);
          };
          if (speech) {
            speech.on('error', () => console.warn('[Desktop] Pergunta de voz indisponível'));
            speech.once('close', ready);
          } else ready();
          try {
            await card;
            execution.approved=true;
            awaitingApproval=false;
            live?.task.event('autorizada',action+' · ainda sem disparo');
            console.info('[Desktop] cartão',p.id,'aprovado · disparo ainda não confirmado');
          } finally {
            if (speech?.exitCode === null) speech.kill();
            if (pending === p) pending = undefined;
            if (!owner.isDestroyed()) owner.webContents.send('desktop:approval', 0, false, false);
          }
          view!.show('Executando', 'Conferindo o alvo…');
        },
        origin: () => {
          if (owner.isDestroyed() || !owner.isVisible()) return;
          const b = owner.getBounds();
          const point = screen.dipToScreenPoint({ x: b.x + Math.round(b.width / 2) - 103, y: b.y + 28 });
          return [point.x, point.y];
        },
      });
      controller.signal.throwIfAborted();
      outcome = 'verified';
      console.info('[Desktop] tarefa conferida');
      if (live) return {result:'verified' as const};
      return { message: 'Concluído e conferido na tela, senhor.' };
    } catch (e) {
      const failure = e instanceof ModelFailure && controller.signal.reason?.message==='timeout'
        ? e : controller.signal.reason ?? e;
      const interrupted = ['escape', 'stop', 'stopped', 'Tarefa interrompida, senhor.'].includes(
        failure?.message,
      );
      outcome = interrupted ? 'cancelled' : execution.dispatched ? 'unverified' : 'failed';
      if (live) {
        if(awaitingApproval){
          live.task.event('motivo','Aprovação não concedida. Sem disparo autorizado.');
          return {result:'denied' as const};
        }
        live.task.event('motivo',reason(failure,execution));
        if (interrupted) return {result:'cancelled' as const};
        if (execution.dispatched) return {result:'unverified' as const};
        if(failure?.message==='stalled') return {result:'stalled' as const};
        if(failure?.message==='captureOff'||failure?.message==='password') return {result:'denied' as const};
        if(execution.lastStep && failure?.message==='unverified') return {result:'unverified' as const};
        if (failure instanceof ModelFailure && failure.status===429) return {result:'limited' as const};
        return {result:'failed' as const};
      }
      return { message: reason(failure, started ? execution : undefined) };
    } finally {
      try {
        restoreHud?.();
      } catch {
        console.warn('[HUD] Falha ao restaurar a preferência de prints');
      }
      if (!live && started && active === controller && outcome !== 'cancelled') {
        recentTasks.push({ goal: goal.slice(0, 1200), app: appName, result: outcome });
        if (recentTasks.length > 3) recentTasks.shift();
      }
      clearTimeout(timer);
      controller.abort();
      if (view && !view.win.isDestroyed()) view.win.destroy();
      live?.signal.removeEventListener('abort',cancel);
      if (active === controller) active = undefined;
    }
  }
  const delegate:import('./engines/geminiConversation').Delegate = async(goal,signal,waiting,task)=>{
    const owner=main();
    if (!owner || owner.isDestroyed() || signal.aborted) return 'cancelled';
    if (active || pending) return 'busy';
    const reply=await execute(owner,goal,true,false,undefined,{signal,waiting,task});
    return reply?.result ?? 'unavailable';
  };
  return delegate;
}
