import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket,{WebSocketServer} from 'ws';
import { GeminiConversation, type LiveNotice, type DesktopResult } from '../../electron/engines/geminiConversation';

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

async function until(check:()=>boolean) {
  for(let i=0;i<200;i++) { if(check()) return; await sleep(10); }
  assert.fail('Evento Live esperado não chegou');
}
test('Gemini Live · servidor local, áudio simultâneo, VAD, delegação, limite, retomada e parada', async t=>{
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
    key:'fake-secret',open:(url,key)=>{
      assert.equal(key,'fake-secret');
      assert(!url.includes(key));
      return new WebSocket('ws://127.0.0.1:'+address.port);
    },
    vocabulary:async()=>'["Meu aplicativo"]',
    emit:e=>events.push(e),
    verify:async()=>owner,
    execute:async(goal,signal,wait)=>{
      calls++;
      assert.equal(goal,'comando local privado');
      signal.addEventListener('abort',()=>{aborted=true;resolve('cancelled')});
      wait();wait();
      return new Promise<DesktopResult>(done=>{resolve=done});
    },
  });
  t.after(()=>{session.stop();for(const ws of sockets) ws.terminate();server.close()});
  await session.start();
  await until(()=>events.some(e=>e.type==='ready'));
  const setup=frames[0].setup;
  assert.equal(setup.model,'models/gemini-3.8-live');
  assert.equal(setup.tools[0].functionDeclarations[0].behavior,'NON_BLOCKING');
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled,false);
  assert.match(JSON.stringify(setup.systemInstruction),/Meu aplicativo/);
  const call=(id:string)=>send({toolCall:{functionCalls:[{id,name:'executar_no_computador',args:{pedido:'comando local privado'}}]}});
  const responses=()=>frames.flatMap(f=>f.toolResponse?.functionResponses||[]);
  const speech=()=>{
    session.beginSpeech();session.pcm(new ArrayBuffer(3200));session.endSpeech(new ArrayBuffer(16044));
  };
  owner=false; speech(); call('guest');
  await until(()=>responses().length===1);
  assert.equal(responses()[0].response.status,'denied');
  assert.equal(calls,0);
  owner=true; session.beginSpeech();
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
  assert.deepEqual(responses()[1].response,{status:'unverified'});
  assert.equal(responses()[1].scheduling,'WHEN_IDLE');
  assert.equal(frames.filter(f=>f.realtimeInput).length,2);
  assert.equal(frames[1].realtimeInput.audio.mimeType,'audio/pcm;rate=16000');
  send({sessionResumptionUpdate:{resumable:true,newHandle:'resume'}});
  send({goAway:{timeLeft:'2s'}});
  await until(()=>events.filter(e=>e.type==='ready').length===2);
  assert.equal(frames.at(-1).setup.sessionResumption.handle,'resume');
  speech();call('one');call('two');
  await until(()=>calls===2);
  resolve('verified');
  await until(()=>responses().length===3);
  assert.equal(responses()[2].id,'two');
  assert.deepEqual(responses()[2].response,{status:'verified'});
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
