import { matching, webUrl } from '../../electron/uiTools';
import { chromeProfiles } from '../../electron/windowsApps';
import { stepName, outcome } from '../../electron/uiSequence';
import { validatePlan, literalPlan } from '../../electron/uiPlan';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JarvisStreamService } from '../../src/services/geminiStream';
import { toolRegistry } from '../../src/services/toolRegistry';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import * as ui from '../../electron/uiAutomation';

const query = 'abra o Chrome, selecione o perfil Ana e vá ao meu perfil no Instagram';
type Call = {name:string;args:Record<string,string>};
function fixture(fail = '') {
  const calls: Call[] = [];
  const service = new JarvisStreamService();
  const replies:string[] = [];
  const record = (name:string,args:Call['args']) => {
    calls.push({name,args});
    return name===fail ? {ok:false,verified:false,message:'Sem efeito.'} :
      {ok:true,verified:true,message:'Verificado.',profile:'Profile 2',controls:[{name:'Ana',role:'Button'}]};
  };
  Object.assign(globalThis,{window:{electronAPI:{
    getConfig:async()=>({}),
    voicePreferences:async()=>({requireBiometrics:false,stt:'local'}),
    localAction:async(action:any)=>record(action.kind,action),
    completeModel:async()=>{throw Error('Sem provedor neste teste');},
    beginUiTask:async()=> 'test',
    executeUiTask:async(_id:string,call:Call)=>record(call.name,call.args),
    stopUiTask:()=>{},
  }}});
  Object.assign(service,{speakTextFallback:async()=>{}});
  const cb={onComplete:(s:string)=>replies.push(s)};
  return {calls,replies,service,
    ask:(s:string)=>service.streamQuery(s,cb,undefined,'hud'),
    voice:(text:string,manualSession:boolean)=>service.streamAudioQuery(null,cb,{text,manualSession})};
}

test('Chrome, perfil e URL usam a memória e recibos em ordem',async()=>{
  const f=fixture();
  memoryCompressor.upsertAtom('pref_user_site_instagram','violeta_9');
  await f.ask(query);
  assert.deepEqual(f.calls.map(c=>c.name),['launch_app','chrome_profile','open_browser']);
  assert.equal(f.calls[1].args.label,'Ana');
  assert.equal(f.calls[2].args.profile,'Profile 2');
  assert.equal(f.calls[2].args.url,'https://instagram.com/violeta_9');
});

test('falha na segunda etapa encerra o pedido sem anunciar sucesso',async()=>{
  const f=fixture('chrome_profile');
  await f.ask(query);
  assert.deepEqual(f.calls.map(c=>c.name),['launch_app','chrome_profile']);
  assert.match(f.replies[0],/etapa 2/);
  assert.doesNotMatch(f.replies[0],/\bfeito|concluí|verificado/i);
});

test('cliques naturais usam o mesmo executor com observação',async()=>{
  const f=fixture();
  await f.ask('clica em Ana');
  await f.ask('pode clicar no meu perfil');
  assert.deepEqual(f.calls.map(c=>c.name),['ui_list_windows','ui_observe','ui_click','ui_list_windows','ui_observe','ui_click']);
  assert.deepEqual(f.calls.filter(c=>c.name==='ui_click').map(c=>c.args.label),['Ana','meu perfil']);
  for(const name of ['ui_list_windows','ui_observe','ui_click','ui_type','ui_key','ui_scroll','open_browser','chrome_profile'])
    assert(toolRegistry.has(name),name);
});

test('botão inequívoco, ação destrutiva e ícone sem texto',async()=>{
  const pick=async(name:string)=>{
    const events:string[]=[];
    await ui.authorizeTarget({op:'click',label:name||'Enviar'}, {name,role:'Button',id:''},
      async()=>{events.push('confirmar')});
    events.push('clicar');
    return events;
  };
  assert.deepEqual(await pick('Ana'),['clicar']);
  assert.deepEqual(await pick('Excluir'),['confirmar','clicar']);
  assert.deepEqual(await pick(''),['confirmar','clicar']);
});

test('sem biometria só a sessão por clique mantém histórico e ferramentas',async()=>{
  const f=fixture();
  await f.voice('clica em Ana',true);
  assert.equal(f.calls.at(-1)?.name,'ui_click');
  assert(f.service.getOrbSessionTurns().some(t=>JSON.stringify(t).includes('Ana')));
  memoryCompressor.upsertAtom('pref_user_site_exemplo.net','lua_7');
  await f.voice('vá ao meu perfil em exemplo.net',true);
  assert.equal(f.calls.at(-1)?.args.url,'https://exemplo.net/lua_7');
  f.calls.length=0;
  await f.voice('clica em Ana',false);
  assert.deepEqual(f.calls,[]);
  assert.match(f.replies.at(-1)!,/HUD/);
});

test('correspondência exata, sem acentos, parcial e ambígua',()=>{
  const options=['Anália','Ana','Ana Maria','ANA'];
  assert.deepEqual(matching(options,'Ana',s=>s),['Ana']);
  assert.deepEqual(matching(options,'analia',s=>s),['Anália']);
  assert.deepEqual(matching(options,'ana',s=>s),['Ana','ANA']);
  assert.deepEqual(matching(options,'an',s=>s),options);
  assert.deepEqual(matching(options,' ',s=>s),[]);
});

test('perfil usa somente diretórios locais e a pergunta pelo usuário é feita uma vez',async()=>{
  assert.deepEqual(chromeProfiles({profile:{info_cache:{
    Default:{name:'Pessoal'},'Profile 3':{name:'Trabalho'},'../fora':{name:'Inválido'},'Profile 9':{},
  }}}),[{directory:'Default',name:'Pessoal'},{directory:'Profile 3',name:'Trabalho'}]);
  const f=fixture();
  const visit='vá ao meu perfil em exemplo.org';
  await f.ask(visit);
  assert.match(f.replies.at(-1)!,/@usuário/);
  assert.equal(f.calls.length,0);
  await f.ask('@marfim');
  await f.ask(visit);
  assert.deepEqual(f.calls.map(c=>c.args.url),['https://exemplo.org/marfim','https://exemplo.org/marfim']);
  assert.equal(f.replies.filter(s=>s.includes('@usuário')).length,1);
});

test('roteador nativo e JSON validado usam a mesma ferramenta e rejeitam injeção',async()=>{
  for(const native of [true,false]){
    const f=fixture();
    const request='Marque a opção Avisos';
    const call={name:'ui_click',args:{label:'Avisos'}};
    const requests:any[]=[];
    window.electronAPI!.completeModel=async req=>{
      requests.push(req);
      return native?{toolCall:call}:{text:JSON.stringify(call)};
    };
    await f.ask(request);
    assert.equal(requests[0].desktopTools,true);
    assert.equal(requests[0].messages.at(-1).content,request);
    assert.equal(f.calls.at(-1)?.name,'ui_click');
    assert.equal(f.calls.at(-1)?.args.label,'Avisos');
    f.calls.length=0;
    for(const invalid of [{name:'ui_click',args:{label:'Excluir'}},
        {name:'ui_click',args:{label:'Avisos',confirmed:true}},
        {name:'run_shell_command',args:{command:'invalid'}}]){
      window.electronAPI!.completeModel=async()=>native?{toolCall:invalid}:{text:JSON.stringify(invalid)};
      await f.ask(request);
    }
    assert.deepEqual(f.calls,[]);
  }
  assert.equal((await toolRegistry.execute('ui_click',{label:'Avisos'})).ok,false);
});

test('sem recibo, cancelamento e limite de passos não permitem novas ações',async()=>{
  const f=fixture();
  const events:string[]=[];
  window.electronAPI!.executeUiTask=async(_,call)=>{
    events.push(call.name);
    return {ok:true,verified:call.name!=='ui_click',message:'Resposta do executor.'};
  };
  await f.ask('clique em Arquivo e clique em Abrir');
  assert.deepEqual(events,['ui_list_windows','ui_observe','ui_click']);
  assert.match(f.replies.at(-1)!,/Parei na etapa 1/);
  events.length=0;
  await f.ask(Array(9).fill('clique em Arquivo').join(' e '));
  assert.equal(events.length,0);
  assert.match(f.replies.at(-1)!,/limite/);
  window.electronAPI!.executeUiTask=async(_,call)=>{
    events.push(call.name);
    if(call.name==='ui_observe')f.service.stopCurrent();
    return {ok:true,verified:true,message:'Ok'};
  };
  await f.ask('clique em Arquivo e clique em Abrir');
  assert.deepEqual(events,['ui_list_windows','ui_observe']);
  await f.ask('para');
  assert.equal(f.replies.at(-1),'Parei, senhor.');
});

test('risco também no identificador e em teclas, localização sem conclusão',async()=>{
  for(const id of ['sendMessage','publish','gitPush','confirmPayment','deleteButton','comprar']){
    await assert.rejects(ui.authorizeTarget({op:'click',label:'Prosseguir'},
      {name:'Prosseguir',role:'Button',id},async()=>{throw Error('cancelado')}),/cancelado/);
  }
  await assert.rejects(ui.authorizeTarget({op:'key',key:'Enter'},
    {name:'Editor',role:'Edit',id:''},async()=>{throw Error('cancelado')}),/cancelado/);
  const text=outcome({index:0,completed:1,message:stepName({op:'locate',label:'Status'}),receipt:'verified'});
  assert.equal(text,'Localizei “Status”, senhor.');
  assert(!validatePlan('Digite algo no campo Senha',literalPlan('Digite algo no campo Senha')));
  assert.equal(webUrl('javascript:alert(1)'),null);
  assert.equal(webUrl('https://user:password@example.org'),null);
});

test('IPC do uiTask vincula a janela, distingue nomes e só despacha depois da autorização',async()=>{
  // The real task state machine, with in-memory pipes instead of Windows workers.
  const {EventEmitter}=require('node:events');
  const {PassThrough}=require('node:stream');
  const cp=require('node:child_process'),spawn=cp.spawn;
  const id=require.resolve('electron'),prior=require.cache[id];
  const platform=Object.getOwnPropertyDescriptor(process,'platform')!;
  const root=process.env.SystemRoot;
  const ipc=new EventEmitter();
  const handlers:Record<string,Function>={};
  ipc.handle=(name:string,handler:Function)=>handlers[name]=handler;
  const main={webContents:{mainFrame:{}},getBounds:()=>({x:0,y:0,width:400,height:400})};
  const event={senderFrame:main.webContents.mainFrame};
  const actions:string[]=[];
  const buttons=['Ana','Ana Paula','Excluir'].map(name=>({name,role:'Button',id:''}));
  let reject=false,verified=true;
  class Panel extends EventEmitter{
    webContents={ipc:new EventEmitter(),mainFrame:{},setWindowOpenHandler(){},on(){},
      send:(_:string,v:any)=>{
        if(!v.options.length)return;
        actions.push(v.options.join(','));
        queueMicrotask(()=>this.webContents.ipc.emit('task:pick',{senderFrame:this.webContents.mainFrame},v.id,
          reject?v.options.length:0));
      }};
    isDestroyed(){return false}
    showInactive(){}
    destroy(){}
    async loadURL(){}
  }
  const screen={getDisplayMatching:()=>({workArea:{x:0,y:0,width:1500,height:1000}})};
  const guide=require.resolve('../../electron/windowGuide'),oldGuide=require.cache[guide];
  const task=require.resolve('../../electron/uiTask'),oldTask=require.cache[task];
  try {
    require.cache[id]={exports:{BrowserWindow:Panel,ipcMain:ipc,screen,app:new EventEmitter()}} as NodeModule;
    require.cache[guide]={exports:{executable:()=>'mock',prepareArrow:async()=>({approach(){},pulse(){}})}} as NodeModule;
    Object.defineProperty(process,'platform',{value:'win32'});
    process.env.SystemRoot='test';
    cp.spawn=(_:string,args:string[])=>{
      const stdin=new PassThrough(),stdout=new PassThrough(),stderr=new PassThrough();
      const child=Object.assign(new EventEmitter(),{stdin,stdout,stderr,kill:()=>stdout.end()});
      const send=(message:object)=>stdout.write(JSON.stringify(message)+'\n');
      const rust=args[0]==='ui';
      let index=-1;
      if(rust)queueMicrotask(()=>send({choices:[{hwnd:42,pid:0,title:'Teste'}],active:42}));
      stdin.on('data',(data:Buffer)=>{
        const line=String(data).trim();
        if(line==='dispatch'){
          actions.push('click '+buttons[index].name);
          send({applied:true});
          send({verified});
          return;
        }
        const request=JSON.parse(line);
        if(rust){
          if(request.op==='bind')send({frame:{x:0,y:0,width:800,height:600}});
          else send({valid:true});
        }else if(request.op==='observe')send({verified:true,controls:buttons});
        else if(request.op==='click')send({candidates:buttons});
        else {index=request;send({point:[100,100]});}
      });
      return child;
    };
    require(task).registerUiTasks(()=>main);
    const f=fixture();
    window.electronAPI!.beginUiTask=async query=>handlers['ui:begin'](event,query);
    window.electronAPI!.executeUiTask=async (id,call)=>handlers['ui:execute'](event,id,call);
    window.electronAPI!.stopUiTask=()=>ipc.emit('ui:stop',event);
    await f.ask('clica em Ana');
    assert.deepEqual(actions,['click Ana']);
    assert.match(f.replies.at(-1)!,/verifiquei/);
    actions.length=0;
    reject=true;
    await f.ask('clique no botão Excluir');
    assert.deepEqual(actions,['Autorizar uma vez']);
    assert.doesNotMatch(f.replies.at(-1)!,/verifiquei/);
    actions.length=0;
    await f.ask('clique em An');
    assert.match(actions[0],/Ana .*Ana Paula/);
    assert.equal(actions.length,1);
    reject=false;
    verified=false;
    actions.length=0;
    await f.ask('clique em Ana e clique em Excluir');
    assert.deepEqual(actions,['click Ana']);
    assert.match(f.replies.at(-1)!,/Parei na etapa 1/);
    assert.doesNotMatch(f.replies.at(-1)!,/Concluí/);
  }finally{
    Object.defineProperty(process,'platform',platform);
    if(root===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=root;
    cp.spawn=spawn;
    for(const [key,saved] of [[id,prior],[guide,oldGuide],[task,oldTask]] as const){
      if(saved)require.cache[key]=saved;else delete require.cache[key];
    }
  }
});

test('voz aguarda a tag tardia e não confirma sem recibo',async()=>{
  const f=fixture();
  const events:string[]=[];
  Object.assign(f.service,{
    hasNvidia:true, loadKeys:async()=>{}, detectLocalToolIntent:async()=>null,
    getStreamResponse:async function* (...args:any[]){
      args[7]?.('Feito, senhor. ');
      yield {text:'Feito, senhor. '};
      yield {text:'[[ACTION:launch_app, appName:"Chrome"]]'};
    },
    executeOsTool:async()=>{ events.push('ação'); return {ok:true,data:{verified:false},message:'Feito.'}; },
    speakTextFallback:async(text:string)=>{events.push(text);return true;},
  });
  await f.voice('Pode prosseguir com a sugestão?',true);
  assert.equal(events[0],'ação');
  assert.match(events[1],/verificar/);
  assert.doesNotMatch(events.join(' '),/feito/i);
});
