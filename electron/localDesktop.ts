import { BrowserWindow, clipboard, ipcMain, screen } from 'electron';
import path from 'node:path';
import { openInstalled, openRecycleBin, populateComposer } from './windowsApps';
import { desktopFiles, launch_app } from './tools';
import type { LocalAction, LocalResult } from './localTypes';

export const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}body{margin:0;padding:6px 22px;color:#e7f3ff;font:13px/1.4 "Segoe UI",sans-serif}
main{background:#091525fa;border:1px solid #35566f;border-radius:18px;padding:14px 16px;display:flex;flex-direction:column;gap:9px;height:270px}
header{font-weight:600;font-size:15px;-webkit-app-region:drag}small{font:bold 10px "Segoe UI";display:block;letter-spacing:2px;color:#68e1f9;margin-bottom:5px}
textarea,#rows{overflow:auto;flex:1;min-height:0;margin:0;padding:9px 11px;border:1px solid #344960;border-radius:9px;background:#060e1c;color:#e6f0ff;font:13px/1.45 "Segoe UI";resize:none;overflow-wrap:anywhere}
strong{display:block;color:#88e2f8}#rows div+div{border-top:1px solid #243447;padding-top:7px;margin-top:7px}
#status{color:#a9c2d9;font-size:12px}footer{display:flex;gap:6px;justify-content:end}
button{border:1px solid #38506a;border-radius:8px;padding:6px 10px;color:#deebf9;background:#142337;cursor:pointer}
button:hover:enabled{background:#253d59}button:disabled{opacity:.55;cursor:default}
#copy:enabled{background:#8ee9fa;color:#041525;font-weight:600}#pointer{position:fixed;top:131px;font-size:22px;color:#87edff;text-shadow:0 1px 3px black}
.left{left:0;transform:scaleX(-1)}.right{right:0}
body.speech{padding:0;position:relative;overflow:hidden;width:394px;height:252px}
.speech main{position:absolute;inset:44px;height:auto;border-radius:41px;background:#081d33;border:1.5px solid #67e6ff;padding:15px 22px;gap:5px;box-shadow:0 5px 15px #00172944}
.speech small,.speech #send{display:none}
.speech header{text-align:center;font:600 16px "Segoe UI";color:#edfbff}
.speech textarea{border:none;background:transparent;padding:1px 4px;scrollbar-width:thin;scrollbar-color:#367494 transparent;color:#cce1f6;font:13px/18px "Segoe UI"}
.speech textarea:focus{outline:1px solid #62ddf9}
.speech #status{text-align:center;font-size:12px;color:#86d9ec}
.speech footer{justify-content:center;flex-direction:row-reverse;gap:5px}
.speech button{border-radius:20px;padding:5px 12px;font:600 12px "Segoe UI";background:#173852;border-color:#2f5671}
.speech #cancel{background:transparent;border-color:transparent;color:#bfd5e7}
.speech button:hover:enabled{filter:brightness(1.22);text-decoration:underline}
#tail{position:absolute;width:46px;height:48px;transform-origin:1px 24px;pointer-events:none}
#tail.right{left:348px;top:102px;transform:none}
#tail.left{left:44px;top:102px;transform:rotate(180deg)}
#tail.top{left:196px;top:21px;transform:rotate(-90deg)}
#tail.bottom{left:196px;top:183px;transform:rotate(90deg)}
#tail #pointer{position:static}
#pointer[hidden]{display:none}
</style><main><header><small>JARVIS</small><span id="title"></span></header>
<textarea id="draft" aria-label="Rascunho para o Antigravity" maxlength="4000" spellcheck="false" readonly></textarea>
<section id="rows"></section><div role="status" id="status"></div>
<footer><button id="cancel">Cancelar</button><button id="review">Revisar</button><button id="copy">Copiar</button>
<button id="send" disabled title="Envio exclusivo pelo botão do Antigravity para evitar duplicação">Enviar ↗</button></footer></main>
<div id="tail" hidden><svg width="46" height="48" aria-hidden="true">
<path d="M0 3 Q5 18 28 24 Q9 24 0 34" fill="#081d33" stroke="#67e6ff" stroke-width="1.5"/>
<path id="pointer" hidden d="M32 24 L13 29 L19 33 L13 41 L17 44 L23 36 L27 42 Z" fill="#79eeff" stroke="#071526" stroke-width="1.6" stroke-linejoin="round"/>
</svg></div></html>`;

const fallback = 'Envie pelo Antigravity.';
const bubble = {width:394,height:252};
export function bubblePosition(a:Electron.Rectangle, area:Electron.Rectangle, target:boolean) {
  const {width:w,height:h} = bubble;
  const cx = a.x+a.width/2, cy = a.y+a.height/2;
  const options = [
    {x:a.x-w-2,y:cy-h/2,side:'right'},
    {x:a.x+a.width+2,y:cy-h/2,side:'left'},
    {x:cx-w/2,y:a.y-h-2,side:'bottom'},
    {x:cx-w/2,y:a.y+a.height+2,side:'top'},
  ];
  const order = target ? [0,1,2,3] : [2,3,0,1];
  const clamp = (v:number,min:number,max:number) => Math.round(Math.max(min,Math.min(max,v)));
  for (const i of order) {
    const p = options[i];
    const x = clamp(p.x,area.x,area.x+area.width-w);
    const y = clamp(p.y,area.y,area.y+area.height-h);
    if (i<2 ? Math.abs(x-p.x)>1 : Math.abs(y-p.y)>1) continue;
    const shift = i<2 ? clamp(p.y-y,-42,42) : clamp(p.x-x,-110,110);
    return {x,y,side:p.side,shift,target};
  }
  return {x:clamp(cx-w/2,area.x,area.x+area.width-w),y:clamp(a.y+a.height-h-60,area.y,area.y+area.height-h),side:'bottom',shift:0,target:false};
}
function placement(main:BrowserWindow, button?:Electron.Rectangle) {
  const anchor = button ? screen.screenToDipRect(null,button) : main.getBounds();
  const pos = bubblePosition(anchor,screen.getDisplayMatching(anchor).workArea,!!button);
  if (button && !pos.target) {
    const b = main.getBounds();
    return bubblePosition(b,screen.getDisplayMatching(b).workArea,false);
  }
  return pos;
}

export function registerLocalDesktop(getMain: () => BrowserWindow | null) {
  let panel: BrowserWindow | undefined;
  let generation = 0;
  let task: AbortController | undefined;
  let draftActive = false;
  let visibleFolder: string | undefined;
  function cancel() {
    generation++;
    task?.abort();
    draftActive = false;
    visibleFolder = undefined;
    const old = panel;
    panel = undefined;
    old?.destroy();
  }
  function review() {
    task?.abort();
    if (draftActive) panel?.webContents.send('local:edit');
  }
  function fromPanel(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, token: number) {
    return panel && e.senderFrame === panel.webContents.mainFrame && generation === token;
  }
  ipcMain.on('local:cancel', (e, token) => { if (fromPanel(e, token)) cancel(); });
  ipcMain.on('local:review', (e, token) => { if (fromPanel(e, token)) task?.abort(); });
  ipcMain.handle('local:copy', async (e, token, text) => {
    if (!fromPanel(e,token) || !draftActive || typeof text !== 'string' || text.length > 4000) return false;
    task?.abort();
    try {
      await clipboard.writeText(text);
      return true;
    } catch { return false; }
  });
  ipcMain.on('local:dismiss', e => { if (e.senderFrame === getMain()?.webContents.mainFrame) cancel(); });
  ipcMain.handle('local:action', async (e, action: LocalAction | {kind:'review'|'cancel'|'send'}): Promise<LocalResult | null> => {
    const main = getMain();
    if (!main || e.senderFrame !== main.webContents.mainFrame || !action) return null;
    if (action.kind === 'review' || action.kind === 'cancel' || action.kind === 'send') {
      if (!draftActive) return null;
      if (action.kind === 'send') return { ok:false, message:'O envio é exclusivo do botão do Antigravity, senhor.' };
      if (action.kind === 'review') {
        review();
        return { ok:true, message:'Mantive o rascunho para revisão, senhor.' };
      }
      cancel();
      return { ok:true, message:'Cancelei a preparação, senhor. Confira qualquer texto já colocado no Antigravity.' };
    }
    // Resolve "dela" only while the panel displays a single directory.
    if (action.kind === 'create_folder' && action.parent === '@painel' ||
        action.kind === 'open_folder' && action.folder === '@painel') {
      if (!panel?.isVisible() || !visibleFolder) return {ok:false,message:'Qual pasta, senhor?'};
      if (action.kind === 'create_folder') action.parent = visibleFolder;
      else action.folder = visibleFolder;
    }
    cancel();
    const token = generation;
    const controller = task = new AbortController();
    async function show(message: string, draft?: string, result?: LocalResult) {
      if (token !== generation || !main || main.isDestroyed()) return;
      const pos = placement(main);
      const {width,height} = draft ? bubble : {width:456,height:282};
      const win = panel = new BrowserWindow({ x:pos.x, y:pos.y, width, height, parent:main,
        frame:false, transparent:true, show:false, alwaysOnTop:true, skipTaskbar:true, resizable:false,
        webPreferences:{sandbox:true, contextIsolation:true, nodeIntegration:false,
          preload:path.join(__dirname,'localPanelPreload.js')} });
      win.on('closed', () => { if (panel === win) { panel = undefined; cancel(); } });
      win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
      win.webContents.on('will-navigate', event => event.preventDefault());
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      if (token !== generation) return;
      draftActive = !!draft;
      if (result?.items?.length === 1 && result.items[0].folder) visibleFolder = result.items[0].path;
      const ready = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Painel indisponível')), 3000);
        const done = () => { clearTimeout(timeout); resolve(); };
        win.webContents.ipc.once('local:ready',done);
        win.once('closed',done);
      });
      win.webContents.send('local:show', { generation:token, draft, message, pos,
        title:result?.choices ? 'Qual aplicativo, senhor?' : 'No seu computador',
        items:result?.items || result?.choices?.map(name => ({name,path:''})) });
      try { await ready; }
      catch (error) {
        if (panel === win) cancel();
        throw error;
      }
      if (token === generation) win.showInactive();
    }

    if (action.kind === 'prepare_antigravity') {
      if (typeof action.draft !== 'string' || !action.draft.trim() || action.draft.length > 4000 || action.draft.includes('\0'))
        return {ok:false, message:'Preciso de um rascunho válido, senhor.'};
      await show('Rascunho local. Envio somente pelo Antigravity.', action.draft);
      const {signal} = controller;
      if (signal.aborted) return null;
      const app = await openInstalled('Antigravity', true);
      if (signal.aborted) return null;
      const info = app.target ? await populateComposer(app.target, action.draft, signal) : {inserted:false};
      if (signal.aborted || !panel || main.isDestroyed()) return null;
      const pos = placement(main,info.inserted ? info.button : undefined);
      panel.setPosition(pos.x,pos.y);
      panel.webContents.send('local:status',token, !app.ok ? app.message :
        info.inserted ? 'Confira e envie no Antigravity.' : fallback, pos);
      return {ok:app.ok, message: !app.ok ? app.message + ' O rascunho está no painel.' : info.inserted ?
        'Deixei o texto no Antigravity para sua revisão, senhor.' : 'O rascunho está pronto para copiar, senhor.'};
    }
    let result: LocalResult;
    switch (action.kind) {
      case 'launch_app': {
        const r = await launch_app(action.appName,'user');
        result = {ok:r.success, verified:r.data?.verified, message:r.message || r.error || 'Não consegui iniciar o aplicativo, senhor.', notFound:r.data?.notFound, choices:r.data?.choices};
        break;
      }
      case 'search_files': case 'create_folder': case 'open_folder':
        result = action.kind==='open_folder' && action.folder==='@lixeira' ? await openRecycleBin() : await desktopFiles()(action);
        break;
      default: return null;
    }
    if (result.items?.length || result.choices?.length) await show(result.message, undefined, result);
    return {ok:result.ok, verified:result.verified, notFound:result.notFound, message:result.message};
  });
}
