import {app,BrowserWindow,ipcMain,screen} from 'electron';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {activeGuide,executable,locateForAction,prepareArrow,type Choice} from './windowGuide';
import {GuideError,resolveGuideModel,type Point,type Frame} from './guideCore';
import {automation,powershell} from './uiAutomation';
import {isUiRequest,validatePlan,type UiStep,type UiPlan} from './uiPlan';
import {sequence,outcome,stepName,TaskFault,type Progress,type Receipt} from './uiSequence';

const errors:Record<string,string>={
  ambiguous:'Encontrei mais de uma aba compatível. Qual é o título completo, senhor?',
  changed:'A janela ou o controle mudou. Interrompi a tarefa, senhor.',
  focus:'Não consegui ativar a janela, senhor.',
  privilege:'Não posso controlar uma janela elevada ou protegida, senhor.',
  covered:'O controle está encoberto, senhor.',
  occupied:'O campo está ocupado ou não permite edição, senhor.',
  edge:'A rolagem já chegou ao limite, senhor.',
  unsafe:'Não há uma operação segura para esse controle, senhor.',
  timeout:'O tempo da tarefa terminou, senhor.',
  dispatch:'O Windows recusou a ação, senhor.',
};
const fault=(code:string)=>new TaskFault(errors[code]||'O controle local ficou indisponível, senhor.');
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

// A worker has a single ordered stream. A lost reply never causes another write.
function worker(rust:boolean,signal:AbortSignal,onFailure?:(e:TaskFault)=>void){
  signal.throwIfAborted();
  const {SystemRoot,TEMP,TMP}=process.env;
  const child=spawn(rust?executable():powershell,rust?['ui']:['-NoLogo','-NoProfile','-NonInteractive','-Command',automation],{
    windowsHide:true,shell:false,env:{SystemRoot,TEMP,TMP,PATH:path.join(SystemRoot!,'System32')},
  });
  const lines=createInterface({input:child.stdout});
  const buffer:any[]=[];
  let pending:{resolve:(msg:any)=>void;reject:(err:unknown)=>void}|undefined;
  let failure:unknown;
  let finished=false;
  function fail(err:unknown){
    if(failure)return;
    failure=err;
    pending?.reject(err);
    pending=undefined;
    if(!finished && err instanceof TaskFault) onFailure?.(err);
  }
  function dispose(){
    finished=true;
    signal.removeEventListener('abort',dispose);
    fail(signal.reason||fault('stopped'));
    lines.close();
    child.kill();
  }
  signal.addEventListener('abort',dispose,{once:true});
  child.once('error',()=>fail(fault('worker')));
  child.stdin.on('error',()=>fail(fault('worker')));
  child.stderr.resume();
  child.once('close',()=>fail(fault('worker')));
  lines.on('line',line=>{
    try {
      const msg=JSON.parse(line);
      if(msg.error) return fail(fault(msg.error));
      if(typeof msg.verified==='boolean'||msg.missing) finished=true;
      if(pending){const p=pending;pending=undefined;p.resolve(msg);}
      else buffer.push(msg);
    } catch {fail(fault('worker'));}
  });
  async function read(message?:unknown){
    signal.throwIfAborted();
    if(message!==undefined){
      if(failure)throw failure;
      child.stdin.write((typeof message==='string'?message:JSON.stringify(message))+'\n');
    }
    if(buffer.length)return buffer.shift();
    if(failure) throw failure;
    return new Promise<any>((resolve,reject)=>{pending={resolve,reject};});
  }
  return {read,dispose};
}

const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>*{box-sizing:border-box}body{margin:4px;background:transparent;color:#eaf7ff;font:14px/1.35 'Segoe UI'}
main{border-radius:26px;border:1px solid #62d8ff;background:#071e33;padding:14px 20px;max-height:207px;display:flex;flex-direction:column;gap:8px}
strong{color:#8cefff}p{margin:0;overflow:auto;overflow-wrap:anywhere;white-space:pre-line}
footer{display:flex;gap:6px;flex-wrap:wrap;overflow:auto;flex-shrink:0;max-height:96px}
button{font:600 13px 'Segoe UI';border-radius:18px;background:#90ecff;border:0;color:#062338;padding:6px 12px;cursor:pointer;max-width:100%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
button:last-child{background:#1e425f;color:white;order:-1}button:hover{filter:brightness(1.2)}</style>
<main><strong></strong><p></p><footer></footer></main>`;

class Display {
  readonly win:BrowserWindow;
  private version=0;
  private answer?: (index:number)=>void;
  private done=false;
  constructor(main:BrowserWindow,private controller:AbortController){
    const b=main.getBounds(), a=screen.getDisplayMatching(b).workArea;
    this.win=new BrowserWindow({width:404,height:216,
      x:Math.round(Math.max(a.x,Math.min(a.x+a.width-404,b.x+b.width/2-202))),
      y:b.y-a.y>=216?b.y-216:Math.min(a.y+a.height-216,b.y+b.height),
      frame:false,show:false,transparent:true,focusable:false,alwaysOnTop:true,resizable:false,skipTaskbar:true,
      webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,preload:path.join(__dirname,'uiTaskPreload.js')}});
    this.win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    this.win.webContents.on('will-navigate',e=>e.preventDefault());
    this.win.on('closed',()=>{if(!this.done)controller.abort(fault('changed'));});
    this.win.webContents.ipc.on('task:pick',(e,id,index)=>{
      if(this.win.isDestroyed()||e.senderFrame!==this.win.webContents.mainFrame||id!==this.version)return;
      if(this.done){this.win.destroy();return;}
      this.answer?.(index);
    });
  }
  show(title:string,detail:string,options:string[]=[],done=false){
    if(this.win.isDestroyed())return;
    this.done=done;
    const id=++this.version;
    this.answer=index=>{
      if(!Number.isInteger(index)||index<0||index>=options.length)
        this.controller.abort(new TaskFault('Tarefa interrompida, senhor.'));
    };
    this.win.webContents.send('task:view',{title,detail,options,done,id});
    this.win.showInactive();
    if(done)setTimeout(()=>{if(!this.win.isDestroyed())this.win.destroy();},10000);
  }
  async ask(detail:string,options:string[]){
    const {signal}=this.controller;
    signal.throwIfAborted();
    this.show('Aguardando aprovação',detail,options);
    return new Promise<number>((resolve,reject)=>{
      const abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      const stop=this.answer!;
      this.answer=index=>{
        stop(index);
        if(signal.aborted)return;
        signal.removeEventListener('abort',abort);
        this.version++;
        resolve(index);
      };
    });
  }
}

class Task {
  id=randomUUID();
  cancel=new AbortController();
  view:Display;
  progress:Progress={index:0,completed:0,receipt:'ready',message:''};
  chosen?:Choice;
  running=false;
  private monitor:ReturnType<typeof worker>;
  private timer:NodeJS.Timeout;
  private inventory!: {active:number;choices:Choice[]};
  constructor(main:BrowserWindow,readonly query:string){
    this.view=new Display(main,this.cancel);
    this.monitor=worker(true,this.cancel.signal,e=>this.cancel.abort(e));
    this.timer=setTimeout(()=>this.cancel.abort(fault('timeout')),110000);
  }
  async begin(){
    const list=this.monitor.read();
    await this.view.win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    this.cancel.signal.throwIfAborted();
    this.view.show('Executando','Identificando a janela e as etapas…');
    this.inventory=await list;
    if(!Array.isArray(this.inventory.choices)) throw fault('worker');
    return this.id;
  }
  finish(error?:unknown){
    clearTimeout(this.timer);
    const result=outcome(this.progress,error);
    this.view.show(error?'Interrompido':'Concluído',result+(this.progress.completed && error?
      '\nEtapas verificadas: '+this.progress.completed:''),[],true);
    if(!this.cancel.signal.aborted)this.cancel.abort();
    return result;
  }
  private async select(plan:UiPlan) {
    const normalize=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
    const candidates=this.inventory.choices.filter(c=>c.pid!==process.pid &&
      normalize(c.title).includes(normalize(plan.window)));
    const current=candidates.find(c=>c.hwnd===this.inventory.active);
    if(!candidates.length)throw new TaskFault('Não encontrei uma janela visível para esse pedido, senhor.');
    let target=plan.window ? (candidates.length===1?candidates[0]:undefined) : current;
    if(!target) {
      const index=await this.view.ask('Qual janela devo ativar e controlar?',candidates.map(c=>'#'+c.hwnd+' · '+c.title));
      target=candidates[index];
    }
    this.chosen=target;
    this.view.show('Executando',target.title+'\n'+(target===current?'Conferindo a janela…':'Ativando a janela. Se necessário, traga-a para frente.'));
    const reply=await this.monitor.read({op:'bind',hwnd:target.hwnd,activate:target!==current});
    return reply.frame as Frame;
  }
  async run(proposal:unknown){
    const plan=validatePlan(this.query,proposal);
    if(!plan)throw new TaskFault('Preciso de uma instrução clara sobre o controle e a janela, senhor.');
    const frame=await this.select(plan);
    await sequence(plan,this.cancel.signal,this.progress,(step,report)=>this.perform(step,plan,frame,report));
  }
  private async perform(step:UiStep,plan:UiPlan,frame:Frame,report:(s:Receipt)=>void) {
    const {signal}=this.cancel, target=this.chosen!;
    const label=stepName(step);
    const show=(stage:string)=>this.view.show(stage+' · '+(this.progress.index+1)+' de '+plan.steps.length,
      label+'\n'+target.title+(this.progress.next?'\nDepois, '+stepName(this.progress.next):''));
    const check=async(point?:number[])=>{await this.monitor.read({op:'check',point});};
    show('Executando');
    await check();
    if(step.op==='activate')return true;
    const tab=step.op==='click' && step.tab;
    const caption=step.op==='minimize'||step.op==='close';
    const arrow=new AbortController(), vision=new AbortController();
    const stop=()=>{arrow.abort();vision.abort();};
    signal.addEventListener('abort',stop,{once:true});
    let uia:ReturnType<typeof worker>|undefined;
    let native=false;
    const prepare=async(point?:Point):Promise<number[]|undefined>=>{
      if(caption){
        if(point)return [point.x,point.y];
        const hit=await this.monitor.read({op:step.op==='close'?'closeButton':'minButton'});
        if(hit.point){native=true;return hit.point;}
        if(step.op==='close')return;
      }
      uia?.dispose();
      uia=worker(false,signal);
      const reply=await uia.read({...step,hwnd:target.hwnd,pid:target.pid,point,
        chrome: /^(?:google )?chrome$/i.test(plan.window)});
      return reply.point;
    };
    try {
      let coords=plan.visual && !tab?undefined:await prepare();
      let visualCheck:(()=>Promise<void>)|undefined;
      if(!coords){
        const selection=activeGuide(),route=resolveGuideModel(selection)!;
        await this.view.ask('Posso enviar uma captura desta janela para '+route.provider+' ('+route.model+')?\n'+target.title+' · #'+target.hwnd+'\n'+label,['Autorizar 1 captura']);
        await check();
        show('Localizando pela Visão');
        const question=tab?'Localize o centro da aba “'+step.label+'” na barra de abas. Se houver mais de uma, responda ambiguous.':step.op==='type'?'Localize o campo '+step.label:step.op==='scroll'?'Localize a área de rolagem vertical':
          caption?'Localize o botão de '+(step.op==='close'?'fechar':'minimizar')+' da janela':label;
        const found=await locateForAction(target,question,selection,vision);
        visualCheck=found.check;
        if(caption)native=true;
        coords=await prepare(found.point);
      }
      if(!coords||coords.length!==2||!coords.every(Number.isSafeInteger))throw fault('unsafe');
      const [x,y]=coords;
      if(x<frame.x||y<frame.y||x>=frame.x+frame.width||y>=frame.y+frame.height)throw fault('covered');
      await check(coords);
      show('Executando');
      const cursor=await prepareArrow({x,y},arrow.signal);
      await cursor.approach();
      if(step.op==='close'){
        await this.monitor.read({op:'armClose'});
        await this.view.ask('Fechar esta janela? Alterações não salvas podem ser perdidas.\n'+target.title+' · #'+target.hwnd,['Fechar esta janela']);
      }
      await check(coords);
      await visualCheck?.();
      signal.throwIfAborted();
      vision.abort();
      show('Conferindo');
      const channel=native?this.monitor:uia!;
      if (tab && !this.progress.next) await this.monitor.read({op:'selectTab'});
      report('dispatching');
      const receipt=await channel.read(native?{op:step.op,point:coords}:'dispatch');
      if(receipt.applied){
        report('applied');
        if(step.op!=='type')cursor.pulse();
        const result=await channel.read();
        if(!result.verified)return false;
      } else if(!receipt.verified)return false;
      report('verified');
      await delay(step.op==='locate'?1500:450);
      return true;
    } catch(error){
      if(error instanceof GuideError)throw new TaskFault(error.message);
      throw error;
    } finally {
      signal.removeEventListener('abort',stop);
      stop();
      uia?.dispose();
    }
  }
}

export function registerUiTasks(main:()=>BrowserWindow|null) {
  let active:Task|undefined,previous:Display|undefined;
  const trusted=(e:Electron.IpcMainEvent|Electron.IpcMainInvokeEvent)=>!!main()&&e.senderFrame===main()?.webContents.mainFrame;
  function finish(task:Task,error?:unknown){
    if(active!==task)return 'Tarefa interrompida, senhor.';
    active=undefined;
    previous=task.view;
    return task.finish(error);
  }
  function stop(){
    if(active)active.cancel.abort(new TaskFault('Tarefa interrompida, senhor.'));
  }
  ipcMain.on('ui:stop',e=>{if(trusted(e))stop();});
  app.on('before-quit',stop);
  ipcMain.handle('ui:begin',async(e,query)=>{
    if(!trusted(e)||typeof query!=='string'||!isUiRequest(query)||query.length>900||process.platform!=='win32')return null;
    stop();
    if(previous&&!previous.win.isDestroyed())previous.win.destroy();
    const task=active=new Task(main()!,query);
    task.cancel.signal.addEventListener('abort',()=>finish(task,task.cancel.signal.reason),{once:true});
    try{return await task.begin();}
    catch(err){finish(task,err);return null;}
  });
  ipcMain.handle('ui:execute',async(e,id,plan)=>{
    const task=active;
    if(!trusted(e)||!task||id!==task.id||task.running)return 'Tarefa interrompida, senhor.';
    task.running=true;
    try{await task.run(plan);return finish(task);}
    catch(error){return finish(task,error);}
  });
}
