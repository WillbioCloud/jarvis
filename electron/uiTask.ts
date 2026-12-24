import {app,BrowserWindow,ipcMain,screen} from 'electron';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import {activeGuide,executable,locateForAction,prepareArrow,type Choice} from './windowGuide';
import {GuideError,resolveGuideModel,type Point,type Frame} from './guideCore';
import {automation,powershell,authorizeTarget,risky} from './uiAutomation';
import {browserDestination,requestedControl,controlData,needsNavigation,observedTarget,stepLimit,callPlan,desktopRequest,directUrl,matching,parseCall,requestedChromeProfile,requestedSite,webUrl,type Control,type UiResult} from './uiTools';
import {readChromeProfiles,navigateBrowser} from './windowsApps';
import {norm,safeRequest,type UiStep,type UiPlan} from './uiPlan';
import {sequence,outcome,stepName,TaskFault,type Progress,type Receipt} from './uiSequence';

const errors:Record<string,string>={
  stopped:'Tarefa interrompida, senhor.',
  click:'Parei por um clique do usuário, senhor.',
  escape:'Parei ao receber Esc, senhor.',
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
function worker(rust:boolean,signal:AbortSignal,onFailure?:(e:TaskFault)=>void,onRecover?:()=>void){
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
      if(msg.recovering===true){onRecover?.();return;}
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

export const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>*{box-sizing:border-box}body{margin:4px;background:transparent;color:#e5e2e1;font:14px/1.35 'Segoe UI'}
main{border-radius:12px;border:1px solid #46464b;background:#1c1b1c;padding:14px 20px;max-height:207px;display:flex;flex-direction:column;gap:8px}
strong{color:#e5e2e1}p{margin:0;overflow:auto;overflow-wrap:anywhere;white-space:pre-line}
footer{display:flex;gap:6px;flex-wrap:wrap;overflow:auto;flex-shrink:0;max-height:96px}
button{font:600 13px 'Segoe UI';border-radius:6px;background:#c8c6c9;border:0;color:#303033;padding:6px 12px;cursor:pointer;max-width:100%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
button:last-child{background:#353435;color:#e5e2e1;order:-1}button:hover{filter:brightness(1.2)}</style>
<main><strong></strong><p></p><footer></footer></main>`;

export class Display {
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
    if(done)setTimeout(()=>{if(!this.win.isDestroyed())this.win.destroy();},10000).unref();
  }
  confirmPending(){this.answer?.(0);}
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

function preferencePath(){
  return path.join(app.getPath('userData'),'desktop-capture.json');
}
export function automaticCapture(){
  try{return JSON.parse(fs.readFileSync(preferencePath(),'utf8')).enabled===true;}catch{return false;}
}

// Project events locally. Never serialize raw tools, model output, titles, values or screenshots.
class TaskLog {
  private file?:string;
  private readonly privateInput:boolean;
  constructor(id:string,query:string){
    this.privateInput=/\b(?:digit|escrev|preench|col[eai]|insir|senha|password|token|credencial|pin|secret)\w*/.test(norm(query));
    try{
      const dir=path.join(app.getPath('userData'),'desktop-tasks');
      fs.mkdirSync(dir,{recursive:true});
      this.file=path.join(dir,id+'.jsonl');
      this.event('pedido',this.privateInput?'[entrada omitida]':query.replace(/https?:\/\/\S+/gi,'[URL]'));
    }catch{/* unavailable in isolated tests */}
  }
  event(event:string,detail:unknown){
    if(!this.file)return;
    try{fs.appendFileSync(this.file,JSON.stringify({time:new Date().toISOString(),event,detail})+'\n');}
    catch{this.file=undefined;}
  }
  seen(controls:Control[]){
    this.event('controles',this.privateInput?{total:controls.length}:controlData(controls));
  }
}

class Task {
  id=randomUUID();
  readonly log:TaskLog;
  cancel=new AbortController();
  view:Display;
  progress:Progress={index:0,completed:0,receipt:'ready',message:''};
  chosen?:Choice;
  running=false;
  private monitor:ReturnType<typeof worker>;
  private timer:NodeJS.Timeout;
  private inventory!: {active:number;choices:Choice[]};
  constructor(main:BrowserWindow,readonly query:string,readonly cycle:boolean){
    this.log=new TaskLog(this.id,query);
    this.view=new Display(main,this.cancel);
    this.monitor=worker(true,this.cancel.signal,e=>this.cancel.abort(e),()=>this.log.event('foco','recuperando'));
    this.timer=setTimeout(()=>this.cancel.abort(fault('timeout')),110000);
  }
  async begin(){
    const [inventory]=await Promise.all([
      this.monitor.read(),
      this.view.win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)),
    ]);
    this.cancel.signal.throwIfAborted();
    this.view.show('Executando','Identificando a janela e as etapas…');
    this.inventory=inventory;
    if(!Array.isArray(this.inventory.choices)) throw fault('worker');
    return this.id;
  }
  finish(error?:unknown,receipt?:UiResult){
    clearTimeout(this.timer);
    const result=receipt?.message??outcome(this.progress,error);
    const names=receipt?.windows??receipt?.controls?.map(c=>c.name||c.role);
    this.log.event('parada',error instanceof TaskFault?error.message:error?'falha':receipt?.verified?'verificado':result.endsWith('?')?'pergunta':'sem confirmação');
    this.view.show(result.endsWith('?')?'Pergunta':error?'Interrompido':'Resultado',result+(names?'\n'+names.join(' · '):'')+(this.progress.completed && error?
      '\nEtapas verificadas: '+this.progress.completed:''),[],true);
    if(!this.cancel.signal.aborted)this.cancel.abort();
    return result;
  }
  private async ask(detail:string,options:string[]){
    // Only pause mouse cancellation for explicit choices on our non-focusable
    // panel. The keyboard, Escape, foreground and geometry guards stay armed.
    await this.monitor.read({op:'pause'});
    const answer=await this.view.ask(detail,options);
    await this.monitor.read({op:'resume'});
    return answer;
  }
  private async select(window:string) {
    const available=this.inventory.choices.filter(c=>c.pid!==process.pid);
    const candidates=window?matching(available,window,c=>c.title):available;
    const current=available.find(c=>c.hwnd===this.inventory.active && (!window || matching([c],window,x=>x.title).length));
    this.log.event('seleção',{matches:candidates.length,active:!!current});
    if(!candidates.length)throw new TaskFault('Não encontrei uma janela visível para esse pedido, senhor.');
    let target=current ?? (window && candidates.length===1?candidates[0]:undefined);
    if(!target) {
      const index=await this.ask('Qual janela devo ativar e controlar?',candidates.map(c=>'#'+c.hwnd+' · '+c.title));
      target=candidates[index];
    }
    this.chosen=target;
    this.view.show('Executando',target.title+'\n'+(target===current?'Conferindo a janela…':'Ativando a janela.'));
    const reply=await this.monitor.read({op:'bind',hwnd:target.hwnd,activate:target!==current});
    this.frame=reply.frame as Frame;
    this.window=window;
  }
  private frame?:Frame;
  private window='';
  private calls=0;
  private selector=false;
  private observed?:Control[];
  private boundControl?:Control;
  private navigating=false;
  private awaitingObservation=false;
  async run(proposal:unknown):Promise<UiResult>{
    // End the cycle only after a fresh observation following a verified action.
    if(this.cycle && (proposal as {name?:string})?.name==='ui_finish'){
      if(!this.observed || !this.progress.completed || this.progress.receipt!=='verified')throw fault('unsafe');
      await this.monitor.read({op:'check'});
      return {ok:true,verified:true,message:outcome(this.progress)};
    }
    const call=parseCall(proposal);
    if(!call||++this.calls>(this.cycle?2+stepLimit*2:4))throw fault('unsafe');
    const {name,args}=call;
    this.log.event('operação',name);
    if(name==='ui_click' && this.observed){
      this.log.event('alvo',controlData(this.observed).findIndex(c=>c.name===args.label));
    }
    const {signal}=this.cancel;
    signal.throwIfAborted();
    if(name==='chrome_profile' && this.calls===1){
      if(requestedChromeProfile(this.query,true)!==args.label)throw fault('unsafe');
      const profiles=matching(await readChromeProfiles(),args.label,p=>p.name);
      if(!profiles.length){
        this.selector=true;
        return {ok:false,verified:false,missing:true,message:'Perfil não identificado.'};
      }
      const index=profiles.length===1?0:await this.ask('Qual perfil do Chrome, senhor?',
        profiles.map(p=>p.name+' · '+p.directory));
      const {directory,name:displayName}=profiles[index];
      if(args.mode==='activate'){
        await this.monitor.read({op:'navigate'});
        this.progress.receipt='dispatching';
        if(!await navigateBrowser(undefined,directory,signal,true))throw fault('dispatch');
        this.progress.receipt='verified';
        return {ok:true,verified:true,profile:directory,message:'Conferi o perfil ativo no Chrome, senhor.'};
      }
      return {ok:true,verified:true,profile:directory,message:'Localizei o perfil '+displayName+', senhor.'};
    }
    if(name==='open_browser' && this.calls===1){
      const url=webUrl(args.url),site=requestedSite(this.query);
      const requested=browserDestination(this.query);
      if(requested?.chrome && !args.profile && args.browser!=='chrome')throw fault('unsafe');
      if(!url || !(directUrl(this.query)===url.href ||
        site && url.protocol==='https:' && url.hostname.replace(/^www\./,'')===site.host && url.pathname!=='/'))throw fault('unsafe');
      if(risky(decodeURIComponent(url.pathname+url.search+url.hash)))
        await this.ask('Autorizar a navegação para '+url.href+'?',['Autorizar uma vez']);
      await this.monitor.read({op:'navigate'});
      this.progress.receipt='dispatching';
      if(!await navigateBrowser(url.href,args.profile,signal,args.browser==='chrome'))throw fault('dispatch');
      signal.throwIfAborted();
      this.progress.receipt='verified';
      return {ok:true,verified:true,message:args.browser==='chrome'||args.profile?
        'Conferi '+url.hostname+' na barra de endereços do Chrome, senhor.':'Conferi o endereço no navegador, senhor.'};
    }
    if(name==='ui_list_windows'){
      const windows=this.inventory.choices.filter(c=>c.pid!==process.pid).map(c=>c.title);
      return {ok:true,verified:true,windows,message:'Encontrei '+windows.length+' janelas visíveis, senhor.'};
    }
    if(name==='ui_observe' && (!this.chosen || this.cycle)){
      const title=args.window||'';
      if(!norm(this.query).includes(norm(title)))throw fault('unsafe');
      if(!this.chosen)await this.select(title);
      else {
        if(!this.awaitingObservation || title!==this.window)throw fault('unsafe');
        await this.monitor.read({op:'next'});
        this.awaitingObservation=false;
      }
      const reader=worker(false,signal);
      try {
        const reply=await reader.read({op:'observe',hwnd:this.chosen!.hwnd,pid:this.chosen!.pid,chrome:this.selector});
        if(!Array.isArray(reply.controls))throw fault('worker');
        const controls:Control[]=reply.controls;
        this.log.seen(controls);
        this.log.event('menus',controls.filter(c=>typeof c.expanded==='boolean').map(c=>[c.role,c.expanded]));
        if(this.cycle && !this.progress.completed)this.navigating=needsNavigation(this.query,controls);
        this.observed=controls;
        return {ok:true,verified:true,controls,message:'Encontrei '+controls.length+' controles visíveis, senhor.'};
      } finally {reader.dispose();}
    }
    let plan=callPlan(this.query,call);
    if(this.cycle){
      if(!this.observed || this.progress.completed>=stepLimit)throw fault('unsafe');
      if(this.navigating){
        if(name!=='ui_click' || (args.window||'')!==this.window)throw fault('unsafe');
        this.boundControl=observedTarget(this.observed,args.label);
        if(!this.boundControl && (args.label!==requestedControl(this.query) || risky(args.label) ||
           controlData(this.observed).some(c=>norm(c.name)===norm(args.label))))throw fault('unsafe');
        plan={window:this.window,steps:[{op:'click',label:args.label}]};
      } else if(this.progress.completed || !['ui_click','ui_key','ui_type','ui_scroll'].includes(name)){
        throw fault('unsafe');
      }
      this.observed=undefined;
    }
    const frame=this.frame;
    if(!plan||!frame||plan.window!==this.window)throw fault('unsafe');
    await sequence(plan,signal,this.progress,(step,report)=>this.perform(step,plan,frame,report));
    this.awaitingObservation=this.cycle;
    return {ok:true,verified:true,message:outcome(this.progress)};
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
        chrome:this.selector || /^(?:google )?chrome$/i.test(plan.window)});
      if(reply.missing)return;
      const all:Control[]=reply.candidates;
      if(!Array.isArray(all)||!all.length)throw fault('worker');
      let matches=all;
      if(this.boundControl){
        const bound=this.boundControl;
        matches=all.filter(c=>c.name===bound.name && c.id===bound.id && c.role===bound.role);
        if(matches.length!==1)throw fault('changed');
      } else if('label' in step){
        matches=matching(all,step.label,c=>c.name);
        if(!matches.length)matches=matching(all,step.label,c=>c.id);
        if(!matches.length && step.op==='click'){
          const noun=step.label.replace(/^(?:meu|minha|meus|minhas|este|esta|esse|essa)\s+/i,'');
          if(noun!==step.label)matches=matching(all,noun,c=>c.name);
        }
        if(!matches.length && !point)return;
        if(point && !matches.length){
          if(step.op==='type'||tab && all[0].role==='TabItem')throw fault('changed');
          matches=[all[0]];
        }
      }
      if(step.op==='click' && matches.length>1 && !risky(step.label)){
        const preferred=observedTarget(matches,step.label);
        if(preferred)matches=matches.filter(c=>c.id===preferred.id && c.role===preferred.role && c.name===preferred.name);
      }
      if(step.op==='key' && matches.length!==1)throw fault('unsafe');
      const index=matches.length===1?0:await this.ask('Qual controle, senhor?',
        matches.map(c=>(c.name||c.id||'Sem nome')+' · '+c.role+' #'+(all.indexOf(c)+1)));
      const selected=matches[index];
      const ready=await uia.read(all.indexOf(selected));
      await authorizeTarget(step,selected,async detail=>{
        await this.ask(detail+'\n'+target.title,['Autorizar uma vez']);
      },!!point && !automaticCapture());
      return ready.point;
    };
    try {
      let coords=await prepare();
      if(!coords&&(this.boundControl || step.op==='key'))throw fault('unsafe');
      let visualCheck:(()=>Promise<void>)|undefined;
      if(!coords){
        const selection=activeGuide(),route=resolveGuideModel(selection)!;
        this.log.event('reserva','visão');
        if(!automaticCapture())await this.ask('Posso enviar uma captura desta janela para '+route.provider+' ('+route.model+')?\n'+target.title+' · #'+target.hwnd+'\n'+label,['Autorizar 1 captura']);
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
      }
      await check(coords);
      await visualCheck?.();
      signal.throwIfAborted();
      vision.abort();
      show('Conferindo');
      const channel=native?this.monitor:uia!;

      if(!native)await this.monitor.read({op:'dispatch'});
      report('dispatching');
      const receipt=await channel.read(native?{op:step.op,point:coords}:'dispatch');
      if(receipt.input){
        const action=step.op==='scroll'?step.direction:step.op;
        const sent=await this.monitor.read({op:'input',point:coords,action,key:step.op==='key'?step.key:undefined});
        if(!sent.applied)throw fault('dispatch');
        report('applied');
        cursor.pulse();
        const result=await channel.read('verify');
        if(!result.verified)return false;
      } else if(receipt.applied){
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

export function registerUiTasks(main:()=>BrowserWindow|null, onPermissionChange?:()=>void) {
  let active:Task|undefined,previous:Display|undefined;
  const trusted=(e:Electron.IpcMainEvent|Electron.IpcMainInvokeEvent)=>!!main()&&e.senderFrame===main()?.webContents.mainFrame;
  function finish(task:Task,error?:unknown,receipt?:UiResult){
    if(active!==task)return task.cancel.signal.reason instanceof TaskFault?task.cancel.signal.reason.message:'Tarefa interrompida, senhor.';
    active=undefined;
    previous=task.view;
    return task.finish(error,receipt);
  }
  function stop(){
    if(active)active.cancel.abort(new TaskFault('Tarefa interrompida, senhor.'));
  }
  ipcMain.handle('ui:capture-setting',(e,enabled)=>{
    if(!trusted(e))return false;
    if(typeof enabled==='boolean' && enabled!==automaticCapture()){
      fs.writeFileSync(preferencePath(),JSON.stringify({enabled}));
      onPermissionChange?.();
    }
    return automaticCapture();
  });
  ipcMain.on('ui:decision',(e,id,decision)=>{
    if(trusted(e)&&active?.id===id&&active&&['ask','done','ui_click','visual','invalid','local','unavailable','limit','unchanged'].includes(decision))
      active.log.event('decisão',decision);
  });
  ipcMain.on('ui:end',(e,id,reason)=>{
    if(!trusted(e)||!active||active.id!==id||active.running)return;
    active.log.event('fim',reason==='ask'?'pergunta':reason==='launch'?'abrir aplicativo':'falha');
    const message=reason==='launch'?'Abrindo o aplicativo, senhor.':reason==='ask'?'Qual controle devo usar, senhor?':'Não consegui verificar o resultado, senhor.';
    finish(active,undefined,{ok:false,verified:false,message});
  });
  ipcMain.on('ui:stop',e=>{if(trusted(e))stop();});
  app.on('before-quit',stop);
  ipcMain.handle('ui:begin',async(e,query,cycle)=>{
    if(!trusted(e)||!safeRequest(query)||!desktopRequest(query)||process.platform!=='win32')return null;
    stop();
    if(previous&&!previous.win.isDestroyed())previous.win.destroy();
    const task=active=new Task(main()!,query,cycle===true);
    task.cancel.signal.addEventListener('abort',()=>finish(task,task.cancel.signal.reason),{once:true});
    try{return await task.begin();}
    catch(err){finish(task,err);return null;}
  });
  ipcMain.handle('ui:execute',async(e,id,call):Promise<UiResult>=>{
    const task=active;
    if(!trusted(e)||!task||id!==task.id||task.running)
      return {ok:false,verified:false,message:'Tarefa interrompida, senhor.'};
    task.running=true;
    try{
      const result=await task.run(call);
      task.cancel.signal.throwIfAborted();
      const read=call.name==='ui_list_windows'||call.name==='ui_observe';
      const terminalRead=call.name==='ui_list_windows' ? /\bjanelas\b/i.test(task.query) :
        /^(?:observe|inspecione)/i.test(task.query);
      if(!result.missing && (task.cycle ? call.name==='ui_finish' : !read || terminalRead))
        finish(task,undefined,result);
      return result;
    }catch(error){
      return {ok:false,verified:false,message:finish(task,error)};
    }finally{task.running=false;}
  });
}
