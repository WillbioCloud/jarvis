import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket,{WebSocketServer} from 'ws';
import { queryLiveAtoms } from '../../src/services/liveMemoryQuery';
import {LiveCoordinator,type Reply,type TaskContext} from '../../electron/engines/liveCoordinator';
import {OrbDiagnostics} from '../../electron/engines/orbDiagnostics';
import { GeminiConversation, type LiveNotice, type DesktopResult } from '../../electron/engines/geminiConversation';

test('isolamento Live encerra a sessão anterior sem devolver áudio nem memória após troca',async()=>{
  for (const match of [false,'outro']) {
    const notices:LiveNotice[]=[];
    const socket=Object.assign(new EventEmitter(),{readyState:1,send:()=>{},close:()=>socket.emit('close',1000)});
    let reads=0;
    const session=new GeminiConversation({
      key:'fake',open:()=>socket as unknown as WebSocket,isolate:true,verify:async()=>match,
      vocabulary:async()=>'',emit:e=>notices.push(e),execute:async()=> 'failed',
      memory:async()=>{reads++;return undefined;},
    });
    const emit=(event:any)=>socket.emit('message',JSON.stringify(event));
    await session.start();
    socket.emit('open');
    emit({setupComplete:{}});
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'Consulte a memória'},
      modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm',data:'AA=='}}]}}});
    emit({toolCall:{functionCalls:[{id:'q',name:'consultar_memoria',args:{pedido:'Consulte a memória'}}]}});
    session.endSpeech(new ArrayBuffer(32044));
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(reads,0);
    assert(!notices.some(n=>n.type==='audio' || n.type==='caption'));
    assert(notices.some(n=>n.type==='identity' && n.data===(match || 'guest')));
    assert.equal(notices.at(-1)?.type,'closed');
  }
});

test('Gemini Live · espera do agente não expira como silêncio, ociosidade volta após resposta',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const socket=Object.assign(new EventEmitter(),{readyState:1,send:()=>{},close:()=>socket.emit('close',1000)});
  const events:LiveNotice[]=[];
  let release!:(status:DesktopResult)=>void;
  const session=new GeminiConversation({
    key:'fake',open:()=>socket as unknown as WebSocket,
    vocabulary:async()=>'',verify:async()=>true,emit:event=>events.push(event),
    execute:async(_goal,_signal,waiting)=>{
      waiting();
      return new Promise<DesktopResult>(resolve=>{release=resolve});
    },
  });
  await session.start();
  socket.emit('open');
  socket.emit('message',JSON.stringify({setupComplete:{}}));
  session.beginSpeech();
  session.endSpeech(new ArrayBuffer(16044));
  socket.emit('message',JSON.stringify({serverContent:{inputTranscription:{text:'teste local'}}}));
  socket.emit('message',JSON.stringify({toolCall:{functionCalls:[
    {id:'waiting',name:'executar_no_computador',args:{pedido:'teste local'}},
  ]}}));
  await new Promise<void>(done=>setImmediate(done));
  assert.equal(events.at(-1)?.type,'limit');
  t.mock.timers.tick(125000);
  assert.equal(events.at(-1)?.type,'limit');
  release('limited');
  await new Promise<void>(done=>setImmediate(done));
  t.mock.timers.tick(120001);
  assert.equal(events.at(-1)?.type,'closed');
});

test('Live · terminal principal, catálogo, autorização, consulta por ID e transcrição opcional',async t=>{
  const lines:string[]=[];
  const original=process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout,'write',(data:any,...args:any[])=>{
    if(typeof data==='string' && data.startsWith('[Live ')) {lines.push(data);return true}
    return (original as any)(data,...args);
  });
  for(const enabled of [false,true]){
    const diagnostics=new OrbDiagnostics();
    diagnostics.set(true);
    diagnostics.liveOutput=enabled;
    const frames:any[]=[], notices:LiveNotice[]=[];
    const socket=Object.assign(new EventEmitter(),{readyState:1,send:(s:string,cb?:()=>void)=>{
      frames.push(JSON.parse(s));cb?.();
    },close:()=>socket.emit('close',1000)});
    const emit=(event:any)=>socket.emit('message',JSON.stringify(event));
    let calls=0;
    const session=new GeminiConversation({
      key:'key-internal',diagnostics,isolate:true,open:()=>socket as unknown as WebSocket,
      vocabulary:async()=>'',verify:async()=>true,emit:event=>notices.push(event),
      canObserve:()=>true,memory:async goal=>queryLiveAtoms([
        {k:'cafe',v:'Prefere café',w:3,t:1,c:'preferencias'},
        {k:'bio',v:'MARCADOR_BIO_PRIVADO',c:'biometria',w:8,t:1,source:'biometric'},
        {k:'proj_a',title:'Projeto: Órbita',c:'projetos',v:'Primeira pista',source:'project_auditor',w:4,t:1},
        {k:'proj_b',title:'orbita',c:'projetos',v:'Segunda pista',source:'project_auditor',w:4,t:1},
        {k:'stack',title:'Stack',c:'projetos',v:'Tecnologias',w:4,t:1},
        {k:'secret',v:'senha falsa 123456',w:10,t:1,c:'comportamento'},
        {k:'lembrar_sempre_importante',title:'Início de sessão',c:'comportamento',
          v:'Resumo reservado à abertura.',pinned:true,w:10,t:1},
        ...[1,2,3].map(i=>({k:'habito'+i,v:'Rotina '+i,w:i,t:i,c:'comportamento' as const})),
      ],'owner',goal,a=>a.k==='lembrar_sempre_importante',()=>false,''),
      execute:async(_goal,_signal,_wait,ctx)=>{
        calls++;
        ctx.event('modelo','provedor modelo');
        ctx.event('rota',ctx.mode);
        ctx.event('decisão','descrever');
        ctx.event('evidência','Painel aberto');
        return 'verified';
      },
    });
    t.after(()=>session.stop());
    await session.start();
    socket.emit('open');
    emit({setupComplete:{}});
    assert.equal('outputAudioTranscription' in frames[0].setup,enabled);
    assert.equal(frames[0].setup.tools[0].functionDeclarations.length,6);
    const responses=()=>frames.flatMap(f=>f.toolResponse?.functionResponses??[]);
    const turn=async(id:string,name:string,text:string,args:any={pedido:text})=>{
      session.beginSpeech();
      emit({serverContent:{inputTranscription:{text}}});
      session.endSpeech(new ArrayBuffer(16044));
      emit({toolCall:{functionCalls:[{id,name,args}]}});
      await until(()=>responses().some(r=>r.id===id&&!r.willContinue));
      emit({serverContent:{turnComplete:true}});
      return responses().find(r=>r.id===id&&!r.willContinue).response;
    };
    const read=await turn('a','observar_tela','Descreva a tela');
    session.renderer('áudio.agendado');
    session.renderer('senha arbitrária');
    assert.equal(read.evidencia,'Painel aberto');
    assert.equal(read.disparos,0);
    const receipt=await turn('b','consultar_tarefa','Como ficou?',{pedido:'Como ficou?',tarefa:read.tarefa});
    assert.equal(receipt.tarefa,read.tarefa);
    const memory=await turn('c','consultar_memoria','Como gosto de café?');
    assert.equal(memory.memoria.registros[0].conteudo,'Prefere café');
    const first=await turn('m1','consultar_memoria','Liste os comportamentos');
    assert.equal(first.memoria.total,5);
    assert.equal(first.memoria.compartilhaveis,4);
    assert.equal(first.memoria.registros.length,3);
    assert.equal(first.memoria.proximaPagina,2);
    const second=await turn('m2','consultar_memoria','Próxima página');
    assert.equal(second.memoria.registros.length,1);
    assert.equal(second.memoria.registros[0].conteudo,'Rotina 1');
    assert.equal(second.memoria.proximaPagina,null);
    const title=await turn('m3','consultar_memoria','Título Início da sessão, categoria Comportamento');
    assert.equal(title.status,'verified');
    assert.deepEqual(title.memoria.registros,[{titulo:'Início de sessão',categoria:'Comportamento',
      conteudo:'Resumo reservado à abertura.',pinned:true,prioridade:10,parcial:false,uso:'abertura'}]);
    const empty=await turn('m4','consultar_memoria','Título inexistente na categoria Comportamento');
    assert.equal(empty.memoria.consultaExecutada,true);
    assert.equal(empty.memoria.encontrado,false);
    assert.equal(empty.verificado,false);
    const count=await turn('m5','consultar_memoria','Quantos comportamentos tenho?');
    assert.equal(count.memoria.total,5);
    assert.equal(count.memoria.compartilhaveis,4);
    assert.deepEqual(count.memoria.registros,[]);
    assert.equal(count.verificado,true);
    const profiles=await turn('m6','consultar_memoria','Quantos perfis cadastrados?');
    assert.equal(profiles.memoria.metrica,'perfis_cadastrados');
    assert.equal(profiles.memoria.total,1);
    assert.doesNotMatch(JSON.stringify(profiles),/profileTag|vault_id|diskRevision/);
    const projects=await turn('m7','consultar_memoria','Quantos projetos tenho na memória?');
    assert.equal(projects.memoria.metrica,'projetos_identificados');
    assert.equal(projects.memoria.total,3);
    assert.equal(projects.memoria.projetosIdentificados,1);
    assert.equal(projects.memoria.candidatosAuditoria,1);
    assert.doesNotMatch(JSON.stringify(projects),/Órbita|Primeira pista|Segunda pista/);
    assert.doesNotMatch(JSON.stringify(frames),/123456|lembrar_sempre_importante/);
    assert.match(lines.join(''),/consulta de memória.*elegiveis.*retornados.*metodo.*ids.*ms/);
    assert.doesNotMatch(lines.join(''),/Resumo reservado|Prefere café|lembrar_sempre_importante/);
    assert.equal((await turn('d','executar_no_computador','Leia o texto',{pedido:'Enviar mensagem'})).status,'denied');
    assert.equal((await turn('e','observar_tela','Veja',{pedido:'Veja',extra:true})).status,'denied');
    assert.equal(calls,1);
    emit({serverContent:{outputTranscription:{text:'Resposta exclusiva'},turnComplete:true}});
    assert.equal(lines.some(s=>s.includes('Resposta exclusiva')),enabled);
    assert(!notices.some(n=>JSON.stringify(n).includes('Resposta exclusiva')));
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'minha senha é '}}});
    emit({serverContent:{inputTranscription:{text:'ultrassecreto'},outputTranscription:{text:'ultrassecreto'},turnComplete:true}});
    diagnostics.set(false);
    session.beginSpeech();
    emit({serverContent:{inputTranscription:{text:'frase sem diagnóstico'},turnComplete:true}});
    session.stop();
    const log=lines.join('');
    assert.match(log,/turno 1 tarefa .*ms retorno escrito no WebSocket/);
    for(const marker of ['Descreva a tela','provedor modelo','Painel aberto','áudio.agendado','fim verified','fim denied','sessão encerrada'])
      assert(log.includes(marker),marker);
    assert.doesNotMatch(log,/ultrassecreto|123456|key-internal|frase sem diagnóstico|inlineData|audio\/pcm|senha arbitrária/);
    assert.doesNotMatch(log+JSON.stringify(frames),/MARCADOR_BIO_PRIVADO|centroid|samplesCount|voiceHint|lastScore/);
    lines.length=0;
  }
});

test('Live · estado no meio da tarefa, cancelamento e correção invalidam plano e autorização antiga',async()=>{
  const sent:Reply[]=[];
  let calls=0;
  let task!:TaskContext;
  const bridge=new LiveCoordinator({
    execute:async(_,signal,_wait,ctx)=>{
      calls++;task=ctx;
      ctx.event('pedido','click');
      ctx.event('aprovação','Enviar');
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve('cancelled')));
    },
  },r=>sent.push(r),()=>{},()=>{});
  for(const op of ['cancelar_tarefa','executar_no_computador']){
    const id='job-'+op;
    const run=bridge.dispatch(id,'executar_no_computador',{pedido:'Envie'},1,async()=>'Envie');
    await until(()=>sent.some(r=>r.id===id && r.response.status==='approval'));
    const tarefa=sent.at(-1)!.response.tarefa;
    bridge.pause();
    await bridge.dispatch('status','consultar_tarefa',{pedido:'Como está?',tarefa},2,async()=>'Como está?');
    const status=sent.at(-1)!;
    assert.equal(status.response.status,'approval');
    assert.equal(status.response.disparos,0);
    assert.equal(status.response.verificado,false);
    await assert.rejects(task.checkpoint(),/stale-frame/);
    bridge.pause();
    const hold=assert.rejects(task.checkpoint());
    const args=op==='cancelar_tarefa'?{pedido:'Pare',tarefa}:{pedido:'Não, abra o outro perfil'};
    await bridge.dispatch('correction',op,args,3,async()=>args.pedido);
    await hold;
    await run;
    const final=sent.filter(r=>r.id===id&&!r.willContinue);
    assert.equal(final.length,1);
    assert.equal(final[0].response.status,'cancelled');
    assert.deepEqual(final[0].response.executado,[]);
  }
  assert.equal(calls,2);
});

test('Live · falha concreta, aprovação negada e sucesso sem evidência não confirmam nada',async()=>{
  const sent:Reply[]=[];
  const bridge=new LiveCoordinator({
    execute:async(goal,_signal,_wait,ctx)=>{
      ctx.event('pedido','click');
      if(goal==='negar') {ctx.event('aprovação','Enviar');return 'denied'}
      if(goal==='falhar'){ctx.event('motivo','Janela mudou');return 'failed'}
      if(goal==='consulta'){assert.equal(ctx.mode,'project');ctx.event('evidência','Função encontrada')}
      return 'verified';
    },
  },r=>sent.push(r),()=>{},()=>{});
  for(const pedido of ['negar','falhar','incerto','consulta']){
    await bridge.dispatch(pedido,pedido==='consulta'?'consultar_projeto':'executar_no_computador',{pedido},1,async()=>pedido);
  }
  const results=sent.filter(r=>!r.willContinue).map(r=>r.response);
  assert.deepEqual(results.map(r=>r.status),['denied','failed','unverified','verified']);
  assert.equal(results[1].motivo,'Janela mudou');
  assert(results.every(r=>r.disparos===0));
});

async function until(check:()=>boolean) {
  for(let i=0;i<200;i++) { if(check()) return; await sleep(10); }
  assert.fail('Evento Live esperado não chegou');
}
for (const model of ['gemini-3.8-live','gemini-4-live'])
test(model+' · servidor local, áudio simultâneo, VAD, delegação, limite, retomada e parada', async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  assert(address && typeof address!=='string');
  const sockets:WebSocket[]=[], frames:any[]=[], events:LiveNotice[]=[];
  const send=(event:object)=>sockets.at(-1)!.send(JSON.stringify(event));
  server.on('connection',socket=>{
    sockets.push(socket);
    socket.on('message',bytes=>{
      const frame=JSON.parse(bytes.toString());
      frames.push(frame);
      if(frame.setup) socket.send(JSON.stringify({setupComplete:{}}));
    });
  });
  let calls=0,owner=true,aborted=false;
  let resolve!:(result:DesktopResult)=>void;
  const session=new GeminiConversation({
    model,key:'fake-secret',open:(url,key)=>{
      assert.equal(key,'fake-secret');
      assert(!url.includes(key));
      return new WebSocket('ws://127.0.0.1:'+address.port);
    },
    vocabulary:async()=>'["Meu aplicativo"]',
    emit:e=>events.push(e),
    verify:async()=>owner,
    execute:async(goal,signal,wait,task)=>{
      calls++;
      assert.equal(goal,'comando local privado');
      signal.addEventListener('abort',()=>{aborted=true;resolve('cancelled')});
      task.event('pedido','click');
      task.event('disparo','cliquei no alvo');
      task.event('evidência','Janela visível');
      wait();wait();
      return new Promise<DesktopResult>(done=>{resolve=done});
    },
  });
  t.after(()=>{session.stop();for(const ws of sockets) ws.terminate();server.close()});
  await session.start();
  await until(()=>events.some(e=>e.type==='ready'));
  const setup=frames[0].setup;
  assert.equal(setup.model,'models/'+model);
  assert.deepEqual(setup.generationConfig,{responseModalities:['AUDIO']});
  assert.ok(setup.tools[0].functionDeclarations.every((f:any)=>f.behavior==='NON_BLOCKING'));
  assert.equal(setup.tools[0].functionDeclarations[0].behavior,'NON_BLOCKING');
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled,false);
  assert.match(JSON.stringify(setup.systemInstruction),/Meu aplicativo/);
  assert.equal(setup.outputAudioTranscription,undefined);
  assert(!setup.tools[0].functionDeclarations.some((d:any)=>['consultar_memoria','observar_tela'].includes(d.name)));
  const call=(id:string)=>send({toolCall:{functionCalls:[{id,name:'executar_no_computador',args:{pedido:'comando local privado'}}]}});
  const allResponses=()=>frames.flatMap(f=>f.toolResponse?.functionResponses||[]);
  const responses=()=>allResponses().filter(r=>r.willContinue===false);
  const transcript=()=>send({serverContent:{inputTranscription:{text:'comando local privado'}}});
  const speech=()=>{
    session.beginSpeech();transcript();session.pcm(new ArrayBuffer(3200));session.endSpeech(new ArrayBuffer(16044));
  };
  owner=false; speech(); call('guest');
  await until(()=>responses().length===1);
  assert.equal(responses()[0].response.status,'denied');
  assert.equal(calls,0);
  owner=true; session.beginSpeech();transcript();
  call('one');call('one');
  await sleep(50);
  assert.equal(calls,0);
  session.endSpeech(new ArrayBuffer(16044));
  await until(()=>calls===1);
  assert.equal(events.filter(e=>e.type==='limit').length,1);
  session.pcm(new ArrayBuffer(1600));
  send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AAAA'}}]}}});
  send({serverContent:{interrupted:true,inputTranscription:{text:'outra fala'}}});
  await until(()=>events.some(e=>e.type==='interrupted'));
  assert(events.some(e=>e.type==='audio'));
  assert(events.some(e=>e.type==='caption'));
  assert.equal(responses().length,1);
  resolve('unverified');
  await until(()=>responses().length===2);
  const first=responses()[1];
  assert.equal(first.response.status,'unverified');
  assert.equal(first.response.verificado,false);
  assert.equal(first.response.disparos,1);
  assert.equal(first.id,'one');
  const progress=allResponses().filter(r=>r.id==='one'&&r.willContinue);
  assert(progress.length>=2 && progress.every(r=>r.scheduling==='SILENT' && r.response.tarefa===first.response.tarefa));
  assert.equal(responses()[1].scheduling,'WHEN_IDLE');
  assert.equal(frames.filter(f=>f.realtimeInput).length,2);
  assert.equal(frames[1].realtimeInput.audio.mimeType,'audio/pcm;rate=16000');
  send({sessionResumptionUpdate:{resumable:true,newHandle:'resume'}});
  send({goAway:{timeLeft:'2s'}});
  await until(()=>events.filter(e=>e.type==='ready').length===2);
  assert.equal(frames.at(-1).setup.sessionResumption.handle,'resume');
  assert.equal(frames.at(-1).setup.model,setup.model);
  speech();call('one');call('two');
  await until(()=>calls===2);
  resolve('verified');
  await until(()=>responses().length===3);
  assert.equal(responses()[2].id,'two');
  const receipt=responses()[2].response;
  assert.equal(receipt.status,'verified');
  assert.equal(receipt.verificado,true);
  assert.equal(receipt.evidencia,'Janela visível');
  assert.deepEqual(receipt.executado,['cliquei no alvo']);
  assert.equal(receipt.restante,'');
  assert.notEqual(receipt.tarefa,first.response.tarefa);
  assert.doesNotMatch(JSON.stringify(frames),/fake-secret|privado|image|outra fala/);
  speech();call('three');
  await until(()=>calls===3);
  session.stop();
  assert(aborted);
  await until(()=>sockets.every(s=>s.readyState===WebSocket.CLOSED));
  assert.equal(events.at(-1)?.type,'closed');
  assert.equal(responses().length,3);
});

test('Gemini Live · disconnect, fresh vocabulary and no audio replay on reconnect',async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const address=server.address();
  assert(address && typeof address!=='string');
  const frames:any[]=[],events:LiveNotice[]=[];
  let allowed=true;
  server.on('connection',socket=>socket.on('message',data=>{
    const frame=JSON.parse(data.toString());
    frames.push(frame);
    if(frame.setup) socket.send(JSON.stringify({setupComplete:{}}));
    if(frame.realtimeInput) {allowed=false; socket.terminate();}
  }));
  const session=new GeminiConversation({
    key:'test',open:()=>new WebSocket('ws://127.0.0.1:'+address.port),
    emit:event=>events.push(event),verify:async()=>false,execute:async()=> 'failed',
    vocabulary:async()=>allowed?'["NomePrivado"]':'',
  });
  t.after(()=>{session.stop();for(const ws of server.clients) ws.terminate(); server.close()});
  await session.start();
  await until(()=>events.some(e=>e.type==='ready'));
  session.pcm(new ArrayBuffer(3200));
  await until(()=>events.some(e=>e.type==='reconnecting'));
  session.pcm(new ArrayBuffer(3200));
  await until(()=>events.filter(e=>e.type==='ready').length===2);
  assert.equal(frames.length,3);
  assert.match(JSON.stringify(frames[0]),/NomePrivado/);
  assert.doesNotMatch(JSON.stringify(frames[2]),/NomePrivado/);
});
