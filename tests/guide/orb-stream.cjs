const {app,BrowserWindow,ipcMain,session}=require('electron');
const {WebSocketServer,WebSocket}=require('ws');
const {once}=require('node:events');
const path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict');
const out=path.resolve('node_modules/.cache/jarvis-engines');
const {InworldTurn}=require(path.join(out,'engines/inworldStt'));
const {OrbDiagnostics,safeVoiceText}=require(path.join(out,'engines/orbDiagnostics'));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.setPath('userData',fs.mkdtempSync(path.join(app.getPath('temp'),'orb-stream-')));
app.commandLine.appendSwitch('disable-background-networking');
app.whenReady().then(async()=>{
  session.defaultSession.setPermissionRequestHandler((_,__,allow)=>allow(false));
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','wss://*/*']},(_,cb)=>cb({cancel:true}));
  global.fetch=async()=>{throw Error('network disabled')};
  const win=new BrowserWindow({show:false,width:332,height:70,webPreferences:{
    backgroundThrottling:false,preload:path.join(out,'preload.js')}});
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const lines=[], goals=[];
  ipcMain.handle('memory:load',()=>({success:true,data:{atoms:[]}}));
  ipcMain.handle('window:get-config',()=>({}));
  const debug=new OrbDiagnostics(line=>lines.push(line));
  const model={base:'https://openrouter.ai/api/v1',provider:'openai',model:'inworld/inworld-stt-1.5-realtime:free',
    audioProtocol:'inworld_stt',audio:['stt'],caps:['audio']};
  const id=require('node:crypto').randomUUID();
  debug.mark(id,'fala.inicio');
  assert.equal(lines.length,0);
  debug.set(true);
  debug.mark(id,'fala.inicio','local');
  debug.mark(id,'usuario.final','minha senha é teste');
  debug.mark(id,'jarvis.final','teste');
  assert(lines.slice(-2).every(line=>line.endsWith('[oculto]')));
  debug.set(false);
  lines.length=0;
  for(const s of ['minha senha é teste','Bearer xyz','sk-or-v1-fake','CPF 12345678910','dados restritos','foo@bar.test'])
    assert.equal(safeVoiceText(s),'[oculto]');
  ipcMain.handle('orb:usage',()=>null);
  ipcMain.handle('orb:diagnostics',(_,v)=>{debug.set(v);return v});
  ipcMain.on('orb:diagnostic-event',(_,id,stage,text)=>debug.mark(id,stage,text));
  ipcMain.handle('orb:preview',()=> ''); // custom STT disables local preview
  ipcMain.handle('voice:preferences',()=>({streamingStt:true,engineStt:true,requireBiometrics:true}));
  const {inworldTts}=require(path.join(out,'engines/inworldTts'));
  const synth=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(synth,'listening');
  const frames=[];
  let active,finishAudio,overlapText='pare',verified=true;
  synth.on('connection',ws=>ws.on('message',raw=>{
    const msg=JSON.parse(raw);
    const contextId=msg.contextId;
    frames.push(msg);
    assert.equal(contextId,active.id);
    const send=result=>ws.send(JSON.stringify({result:{contextId,...result}}));
    if(msg.create){
      assert.equal(msg.create.voiceId,'Dennis');
      assert.equal(msg.create.audioConfig.audioEncoding,'PCM');
      assert.equal(msg.create.language,'pt-BR');
      assert(!msg.create.modelId);
      send({contextCreated:{}});
    }
    if(msg.flushContext){
      send({contextId:'outro',audioChunk:{audioContent:'AwA='}});
      send({audioChunk:{audioContent:'AQA='}});
      finishAudio=()=>{send({audioChunk:{audioContent:'AgA='}});send({flushCompleted:{}})};
    }
    if(msg.cancelContext) send({audioChunk:{audioContent:'BAA='}});
  }));
  ipcMain.on('orb:cancel-tts',(_,id)=>{if(active?.id===id)active.controller.abort()});
  ipcMain.handle('orb:tts',async(event,id,text,trace)=>{
    const controller=new AbortController();
    active={controller,id};
    const engine={...model,voice:'Dennis',audio:['tts'],audioProtocol:'inworld_tts',
      model:'inworld/inworld-tts-2'+(frames.length?'-flash':'')+'-realtime:free'};
    try{
      await inworldTts(engine,Promise.resolve('fake'),id,text,controller.signal,
        pcm=>event.sender.send('orb:tts-pcm',id,pcm),stage=>debug.mark(trace,stage),
        url=>{
          assert.equal(new URL(url).searchParams.get('model'),engine.model);
          return new WebSocket('ws://127.0.0.1:'+synth.address().port);
        });
      return engine;
    }catch{return {error:'cancelado'}}
  });
  let turn,chunks=0,end=0,client,mode='normal';
  server.on('connection',ws=>{
    client=ws;
    ws.on('message',raw=>{
      const m=JSON.parse(raw);
      if(m.audioChunk)chunks++;
      if(m.endTurn){
        end++;
        if(mode==='overlap')emit(overlapText,true);
        else if(mode==='late')emit('Chegou durante o processamento',false);
        else {emit('Abra o chat agora',true);emit('Abra o chat agora',true)}
      }
    });
  });
  const emit=(transcript,isFinal)=>client.send(JSON.stringify({result:{transcription:{transcript,isFinal}}}));
  ipcMain.on('orb:stt-pcm',(event,id,profile,pcm,first)=>{
    if(first)turn=new InworldTurn(id,profile,model,Promise.resolve('mock'),
      text=>event.sender.send('orb:stt-preview',id,text),
      ()=>new WebSocket('ws://127.0.0.1:'+server.address().port),2000,stage=>debug.mark(id,stage));
    turn.append(Buffer.from(pcm));
  });
  ipcMain.handle('cloudflare:transcribe',async(_,wav,_mode,hints)=>{
    assert.equal(hints.streamId,turn.id);
    if(mode==='refused'){
      turn.cancel();
      return {success:false,error:'OpenRouter STT indisponível (HTTP 429). secret-data'};
    }
    assert.equal(hints.passiveSpeakerCheck,true);
    const text=await turn.finish(hints.id,Buffer.from(wav).subarray(44));
    return {success:true,text,speakerVerification:{verified,role:'owner',ownerEnrolled:true,vault_id:'owner'}};
  });
  ipcMain.handle('desktop:agent',(_,goal)=>{goals.push(goal);return {message:'Resposta simulada'}});
  const run=s=>win.webContents.executeJavaScript(s);
  win.webContents.on('console-message',e=>{if(e.level==='error')console.error(e.message.slice(0,220))});
  const file=path.join(app.getPath('userData'),'test.html');
  fs.writeFileSync(file,'<div id="root"></div>');
  await win.loadFile(file);
  await win.webContents.insertCSS(fs.readFileSync(path.join(out,'orb-stream.css'),'utf8'));
  await run('try{const process={env:{},platform:"win32"};'+fs.readFileSync(path.join(out,'orb-stream.js'),'utf8')+'\n}catch(e){console.error(String(e));throw e}');
  await run('window.electronAPI.orbDiagnostics(true)');
  assert(await run('sim.start()'));
  await wait(500);
  await run('sim.talk(true)');
  const until=async fn=>{
    for(let i=0;i<100;i++){if(await fn())return;await wait(40)}
    throw Error('Timeout '+await run('document.querySelector("output")?.innerText')+' '+await run('sim.phase()')+' '+JSON.stringify({chunks,end,lines}));
  };
  await until(()=>chunks>0);
  for(const text of ['Abra', 'Abra o chat', 'Abra o chat agora com uma frase bem longa para testar a legenda']){
    emit(text,text==='Abra'?undefined:false);
    await until(()=>run(`document.querySelector('output')?.innerText===${JSON.stringify(text)}`));
    assert.equal(await run('sim.phase()'),'capturing_speech');
    assert.equal(end,0);
    assert.equal(goals.length,0);
  }
  assert(await run('document.querySelector("output").scrollLeft>0'));
  await run('sim.talk(false)');
  await until(()=>goals.length>0);
  await wait(150);
  assert.deepEqual(goals,['Abra o chat agora']);
  assert.equal(end,1);
  assert(lines.findIndex(x=>x.includes('legenda.renderizada'))>=0);
  assert(lines.findIndex(x=>x.includes('legenda.renderizada'))<lines.findIndex(x=>x.includes('fala.fim')));
  assert(lines.some(x=>x.includes('usuario.final · Abra o chat agora')));
  assert(lines.some(x=>x.includes('jarvis.final · Resposta simulada')));
  assert.equal(lines.filter(x=>x.includes('legenda.renderizada')).length,1);
  assert(!lines.some(x=>x.includes('frase bem longa')));
  const firstCount=chunks;
  mode='late';
  await run('sim.talk(true)');
  await until(()=>chunks>firstCount);
  await run('sim.talk(false)');
  await until(()=>run('document.querySelector("output").innerText==="Chegou durante o processamento"'));
  assert.equal(await run('sim.phase()'),'transcribing');
  assert.equal(goals.length,1);
  emit('Abra o chat agora',true);
  await until(()=>goals.length===2);
  await wait(250);
  mode='final-only';
  await run('sim.talk(true)');
  await until(()=>run('document.querySelector("output").innerText==="Sem prévia até agora"'));
  assert.equal(goals.length,2);
  await run('sim.talk(false)');
  await until(()=>goals.length===3);
  assert.equal(end,3);
  assert.equal(lines.filter(x=>x.includes('ws.sem_parcial')).length,1);
  assert.equal(lines.filter(x=>x.includes('legenda.renderizada')).length,2);
  assert.deepEqual(await run('testVoice.cases()'),[
    'ruido','ruido','ruido','ruido','eco','locutor','incerta','incerta',
    'ordem','ordem','ordem','incisiva','incerta','repetida']);
  debug.mark(id,'fala.inicio','local');
  const start='testVoice.play('+JSON.stringify(id)+')';
  await run(start);
  await until(()=>run('testVoice.samples().length===1'));
  assert.equal(await run('testVoice.done'),false);
  assert.equal(frames.filter(f=>f.sendText).map(f=>f.sendText.text).join('').replace(/\s+/g,' '),'Uma frase aprovada. Segunda frase.');
  finishAudio();
  assert(await run('testVoice.promise'));
  await until(()=>frames.some(f=>f.closeContext));
  assert.deepEqual(await run('testVoice.samples().map(x=>x[0])'),[1,2]);
  for(const stage of ['tts.primeiro_texto','tts.primeiro_chunk','audio.primeira_reproducao'])
    assert.equal(lines.filter(l=>l.includes(id)&&l.includes(stage)).length,1);
  await run(start);
  await until(()=>run('testVoice.samples().length===3'));
  await run('testVoice.cancel()');
  assert.equal(await run('testVoice.promise'),false);
  await until(()=>frames.filter(f=>f.cancelContext).length===1);
  assert(await run('testVoice.stopped()>0'));
  mode='overlap';
  await run(start);
  await until(()=>run('testVoice.samples().length===4'));
  for(const [phrase,owner,reason] of [['pare',false,'locutor'],['Uma frase aprovada',true,'eco'],['hum',true,'incerta'],['pare',true,'ordem']]){
    overlapText=phrase;
    verified=owner;
    const prev=chunks;
    await run('sim.talk(true)');
    await until(()=>chunks>prev);
    emit('pare',false);
    await wait(120);
    assert.equal(await run('testVoice.done'),false);
    await run('sim.talk(false)');
    await until(()=>lines.some(l=>l.includes('interrupcao.')&&l.endsWith(' · '+reason)));
  }
  await until(()=>frames.filter(f=>f.cancelContext).length===2);
  assert.equal(await run('testVoice.promise'),false);
  await until(()=>synth.clients.size===0);
  assert.equal(goals.length,3);
  assert.equal(await run('testVoice.samples().length'),4);
  const long='Primeira sentença. '+ 'Muito texto aprovado. '.repeat(160)+'Última sentença.';
  const offset=frames.length;
  await run('window.longResult=window.electronAPI.streamOrbTts(crypto.randomUUID(),'+JSON.stringify(long)+',()=>{});void 0');
  for(let i=1;i<=3;i++){
    await until(()=>frames.slice(offset).filter(x=>x.flushContext).length===i);
    finishAudio();
  }
  assert((await run('longResult')).model);
  await until(()=>synth.clients.size===0);
  const sent=frames.slice(offset).filter(x=>x.sendText).map(x=>x.sendText.text);
  assert.equal(sent.join(''),long);
  assert(sent.every(t=>t.length<2000));
  assert(frames.at(-1).closeContext);
  synth.close();
  console.log('PASS · PCM order before flushCompleted, approved prefix once, late frames, cancellation, noise, echo and verified stop');
  mode='refused';
  const beforeError=chunks;
  await run('sim.talk(true)');
  await until(()=>chunks>beforeError);
  await run('sim.talk(false)');
  await until(()=>run('document.querySelector("output").innerText.includes("429")'));
  assert.equal(await run('sim.phase()'),'awaiting_speech');
  assert(!await run('document.body.innerText.includes("secret-data")'));
  assert.equal(goals.length,3);
  console.log('PASS · STT quota visible, no raw provider message, listening restored');
  // Card approval uses a separate, owner-bound complete WAV. No STT partial
  // or normal desktop goal can approve or execute this simulated action.
  const beforeCard=chunks, approvals=[];
  ipcMain.handle('desktop:approval-audio',(_,card,wav,started,localOnly)=>{
    approvals.push({card,bytes:wav.byteLength,started,localOnly});
  });
  win.webContents.send('desktop:approval',811,true,true);
  await wait(100);
  await run('sim.talk(true)');
  await wait(1000);
  assert.equal(chunks,beforeCard);
  assert.equal(approvals.length,0);
  await run('sim.talk(false)');
  await until(()=>approvals.length>0);
  assert.equal(approvals.length,1);
  assert.equal(approvals[0].card,811);
  assert(approvals[0].bytes>500);
  assert.equal(approvals[0].localOnly,false);
  assert.equal(goals.length,3);
  win.webContents.send('desktop:approval',0,false,false);
  console.log('PASS · pending approval bypasses normal STT chunks, one complete WAV bound to card, no new goal');
  await run('sim.stop()');
  console.log('PASS · PCM before endTurn, three rendered captions, late preview, final only. One command per turn.',firstCount);
  server.close();win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
