import { GeminiConversation, type Delegate } from './geminiConversation';
import { spawn } from 'node:child_process';
import { OrbUsage } from './orbUsage';
import { gptLive } from './gptLive';
import { inworldTts } from './inworldTts';
import { isInworldTts } from './schema';
import { InworldTurn } from './inworldStt';
import { validLookup, type MemoryLookup } from './liveMemory';
import { OrbDiagnostics, safeVoiceText } from './orbDiagnostics';
import { SearchService } from './searchService';
import { traceCommand, traceEngine } from './log';
import { discover } from './discovery';
import { app, ipcMain, safeStorage, type BrowserWindow } from 'electron';
import { EngineCatalog, EngineError, errorText, identity } from './catalog';
import {
  resolve,
  supports,
  isLocal,
  isInworldStt,
  type EngineCommand,
  type EngineResult,
  type MemoryRequest,
} from './schema';
import { probe, synthesize, transcribe } from './providers';
import { MemoryIndex, download, benchmark, compatibility } from './semantic';
import { liveSession } from './realtime';

import { cheaperLive, routerProtocol, geminiProtocol } from './schema';
import { cheaperModels, cheaperDraft, cheaperSession, fetchCheaperModels } from './cheaper';
export function registerEngines(
  main: () => BrowserWindow | null,
  voice?: () => { stt: string; tts: string },
  vocabulary?: import('./vocabulary').Vocabulary,
) {
  const store = new EngineCatalog(app.getPath('userData'), safeStorage, process.env);
  const index = new MemoryIndex();
  const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    !!main() && event.senderFrame === main()?.webContents.mainFrame;
  const usage = new OrbUsage(app.getPath('userData'), () => store.view(), () => store.selected('realtime'), value => {
    const win = main();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      try { win.webContents.send('orb:usage',value); } catch { /* Renderer closed during delivery. */ }
    }
  },undefined,m=>store.geminiProject(m));
  ipcMain.handle('orb:usage',event=>trusted(event) ? usage.selection() : null);
  const observedKey = async (m:import('./schema').Engine) => {
    const key=await store.key(m);
    if (key) usage.engine(m,key);
    return key;
  };
  let synthesis: {id:string; controller:AbortController} | undefined;
  const stopTts=()=>synthesis?.controller.abort();
  app.once('before-quit',stopTts);
  ipcMain.on('orb:cancel-tts',(event,id:string)=>{
    if (trusted(event) && synthesis?.id===id) stopTts();
  });
  ipcMain.handle('orb:tts',async(event,id:string,text:string,traceId?:string)=>{
    if (!trusted(event) || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id) || typeof text!=='string')
      throw Error('Requisição inválida.');
    const m=store.selected('tts');
    if (!m || !isInworldTts(m)) return null;
    stopTts();
    const controller=new AbortController();
    synthesis={id,controller};
    const cancel=()=>controller.abort();
    const sender=event.sender;
    sender.once('destroyed',cancel);
    sender.once('did-start-navigation',cancel);
    sender.once('render-process-gone',cancel);
    try {
      await inworldTts(m,observedKey(m),id,text,controller.signal,
        pcm=>sender.send('orb:tts-pcm',id,pcm),
        stage=>{if (traceId) diagnostics.mark(traceId,stage)});
      return {model:m.model,voice:m.voice};
    } catch {
      return {error:'Síntese Inworld indisponível. Confira a voz, a conexão e a cota do modelo.'};
    } finally {
      sender.off('destroyed',cancel);
      sender.off('did-start-navigation',cancel);
      sender.off('render-process-gone',cancel);
      if (synthesis?.controller===controller) synthesis=undefined;
    }
  });
  let speech: InworldTurn | undefined;
  const diagnostics = new OrbDiagnostics();
  const search = new SearchService(store, diagnostics);
  const searches = new Map<string, AbortController>();
  ipcMain.on('engines:cancel-web', (event, id: string) => {
    if (trusted(event)) searches.get(id)?.abort();
  });
  ipcMain.handle('engines:web', async (event, id:string, profile:string, query:string) => {
    if (!trusted(event) || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || searches.has(id) ||
        typeof profile !== 'string' || !/^[\w-]{1,128}$/.test(profile) || typeof query !== 'string' || query.length > 4000)
      throw Error('Pesquisa inválida.');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    searches.set(id, controller);
    const sender = event.sender;
    sender.once('destroyed', cancel);
    sender.once('did-start-navigation', cancel);
    sender.once('render-process-gone', cancel);
    try {
      return await search.search(profile, query, controller.signal);
    } finally {
      searches.delete(id);
      sender.off('destroyed', cancel);
      sender.off('did-start-navigation', cancel);
      sender.off('render-process-gone', cancel);
    }
  });
  ipcMain.handle('orb:live-transcript',(event,enabled?:boolean)=>{
    if(!trusted(event)) return false;
    if(typeof enabled==='boolean') diagnostics.liveOutput=enabled;
    return diagnostics.liveOutput;
  });
  ipcMain.handle('orb:diagnostics', (event, enabled?:boolean) => {
    if (!trusted(event)) return false;
    if (typeof enabled === 'boolean') diagnostics.set(enabled);
    return diagnostics.enabled;
  });
  ipcMain.on('orb:diagnostic-event', (event, id:string, stage:string, value?:string) => {
    if (!trusted(event)) return;
    if(live?.id===id && typeof stage==='string') {
      live.session?.renderer(stage);
      return;
    }
    if(!diagnostics.enabled)return;
    if (stage === 'fala.inicio') {
      const stt = store.selected('realtime') || store.selected('stt');
      value = stt?.model || store.view().choices.stt || voice?.().stt || 'local';
    }
    diagnostics.mark(id, stage, value);
  });
  let detach: (() => void) | undefined;
  function stopSpeech() {
    speech?.cancel();
    speech = undefined;
    detach?.();
    detach = undefined;
  }
  app.once('before-quit', stopSpeech);
  ipcMain.on('orb:cancel-stt', event => { if (trusted(event)) stopSpeech(); });
  ipcMain.on('orb:stt-pcm', (event, id:string, profile:string, chunk:ArrayBuffer, first:boolean) => {
    if (!trusted(event) || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) ||
        typeof profile !== 'string' || !profile || !(chunk instanceof ArrayBuffer)) return;
    const m = store.selected('stt');
    if (!m || !isInworldStt(m) || store.selected('realtime')) return;
    if (first && speech?.id !== id) {
      diagnostics.mark(id, 'pcm.primeiro');
      stopSpeech();
      const wc = event.sender;
      wc.once('destroyed',stopSpeech);
      wc.once('render-process-gone',stopSpeech);
      wc.once('did-start-navigation',stopSpeech);
      detach = () => {
        wc.off('destroyed',stopSpeech);
        wc.off('render-process-gone',stopSpeech);
        wc.off('did-start-navigation',stopSpeech);
      };
      speech = new InworldTurn(id,profile,m,observedKey(m), text => {
        if (speech?.id === id && !wc.isDestroyed()) wc.send('orb:stt-preview',id,text);
      }, undefined, undefined, stage => diagnostics.mark(id, stage));
    }
    if (speech?.id === id && speech.profile === profile) speech.append(Buffer.from(chunk));
  });
  let realtime: AbortController | undefined;
  let live: {id:string; session?:GeminiConversation; close:()=>void} | undefined;
  const closeConversation=()=>live?.close();
  app.once('before-quit',closeConversation);
  function enableConversation(execute:Delegate,verify:(wav:ArrayBuffer,profile:string)=>Promise<boolean|string>,
    capabilities?:()=>{desktop:boolean;screen:boolean}) {
    ipcMain.handle('gemini:open',async(e,id:string,profile:string,hasMemory=false)=>{
      const model=store.selected('realtime');
      if(!trusted(e) || !model || model.provider!=='gemini' || !supports(model,'realtime') ||
        realtime || live || typeof profile!=='string' || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return false;
      const sender=e.sender;
      let notice:ReturnType<typeof spawn>|undefined;
      const close=()=>{
        if(live?.close!==close) return;
        const current=live;
        live=undefined;
        sender.off('destroyed',close);
        sender.off('did-start-navigation',close);
        sender.off('render-process-gone',close);
        current.session?.stop();
        if(notice?.exitCode===null) notice.kill();
        if(!sender.isDestroyed()) sender.send('gemini:event',id,{type:'closed'});
      };
      live={id,close};
      sender.once('destroyed',close);
      sender.once('did-start-navigation',close);
      sender.once('render-process-gone',close);
      try {
        const key=await store.key(model);
        if(live?.close!==close || !key) {close();return false;}
        const session=live.session=new GeminiConversation({
          model:model.model,
          observe:usage.observe(model),
          sessionId:id,diagnostics,
          search:(request,signal)=>search.search(profile,request,signal),
          canDesktop:()=>profile==='owner' && !!capabilities?.().desktop,
          canObserve:()=>profile==='owner' && !!capabilities?.().screen,
          memory:profile!=='guest' && hasMemory===true ? (goal,signal)=>new Promise(resolve=>{
            const request=crypto.randomUUID();
            const finish=(values?:MemoryLookup)=>{
              clearTimeout(timer);
              signal.removeEventListener('abort',abort);
              ipcMain.off('gemini:memory-result',receive);
              resolve(values);
            };
            const abort=()=>finish();
            const receive=(event:Electron.IpcMainEvent,token:string,values:unknown)=>{
              if(!trusted(event)||token!==request||live?.close!==close)return;
              finish(validLookup(values)?values:undefined);
            };
            const timer=setTimeout(abort,3000);
            signal.addEventListener('abort',abort,{once:true});
            ipcMain.on('gemini:memory-result',receive);
            if(signal.aborted || live?.close!==close || sender.isDestroyed())return abort();
            sender.send('gemini:memory',id,request,goal);
          }):undefined,
          key,execute,verify:wav=>verify(wav,profile),isolate:true,
          vocabulary:async()=>profile==='owner' && vocabulary ? vocabulary(true) : '',
          emit:event=>{
            if(live?.close!==close || sender.isDestroyed()) return;
            if(event.type==='limit' && notice?.exitCode!==null) {
              // Fixed local announcement. No request text or second remote synthesis.
              notice=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
                "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('Senhor, aguardo a liberação do limite da API para tentar novamente.')"],
                {windowsHide:true,stdio:'ignore',env:{SystemRoot:process.env.SystemRoot}});
              notice.on('error',()=>console.warn('[Live] Aviso de limite por voz indisponível.'));
            }
            if(event.type!=='closed') sender.send('gemini:event',id,event);
            if(event.type==='error'||event.type==='closed') close();
          },
        });
        void session.start();
        return true;
      } catch {close();return false;}
    });
    ipcMain.on('gemini:input',(e,id,op,buffer)=>{
      if(!trusted(e) || !live || live.id!==id) return;
      if(op==='stop') return closeConversation();
      if(op==='begin') live.session?.beginSpeech();
      if(op==='end') live.session?.endSpeech(buffer instanceof ArrayBuffer?buffer:undefined);
      if(op==='pcm' && buffer instanceof ArrayBuffer) live.session?.pcm(buffer);
    });
  }
  let liveClosed: Promise<void> | undefined;
  app.once('before-quit', () => realtime?.abort());
  let activeTest = false;
  ipcMain.handle('engines:command', async (event, command: EngineCommand): Promise<EngineResult> => {
    if (!trusted(event)) throw Error('Janela inválida.');
    const prev = store.view();
    const finish = traceCommand(prev, command);
    const respond = (result: EngineResult) => {
      finish?.(result);
      return result;
    };
    let message: string | undefined;
    let testing = false;
    let ciController: AbortController | undefined;
    try {
      if (command.op === 'migrate' && voice) {
        const base = voice();
        store.migrate(command.previous, base.stt, base.tts);
      }
      if (command.op === 'save-connection' || command.op === 'remove-connection')
        await store.saveConnection(command.connection, command.op === 'remove-connection');
      if (command.op === 'discover' || command.op === 'check-connection') {
        if (command.connection.provider === 'search') throw new EngineError('Adicione o serviço de pesquisa por ID.');
        const found = await discover(store, command.connection, command.op === 'check-connection');
        return respond({ catalog: store.view(), found });
      }
      if (command.op === 'cheaper-list')
        return respond({ catalog: store.view(), listed: await cheaperModels(store, command.draft) });
      if (command.op === 'save') {
        const d = command.draft;
        const validated = d.provider === 'cheaper' ? cheaperDraft(d, await cheaperModels(store, d)) : d;
        if (store.view().revision !== prev.revision)
          throw new EngineError('A seleção mudou. Salve novamente.');
        await store.save(validated);
      }
      if (command.op === 'remove') store.remove(command.id);
      if (command.op === 'assign-search') store.assignSearch(command.profile, command.id);
      if (command.op === 'assign') store.assign(command.choices, command.approve);
      const state = store.view();
      if (prev.revision !== state.revision) {
        const searchOnly = command.op === 'assign-search' ||
          (command.op === 'save' && command.draft.caps.includes('search')) ||
          (command.op === 'remove' && prev.models.find(m => m.id === command.id)?.caps.includes('search')) ||
          ('connection' in command && command.connection.provider === 'search');
        if (searchOnly) {
          main()?.webContents.send('engines:changed', state, 'search');
          return respond({ catalog: state, message: command.op === 'assign-search'
            ? 'Pesquisa na web · Escolha salva' : 'Alterações aplicadas.' });
        }
        stopSpeech();
        closeConversation();
        realtime?.abort();
        const before = resolve(prev, 'embedding'),
          after = store.selected('embedding');
        if ((before && identity(before)) !== (after && identity(after))) index.reset();
        main()?.webContents.send('engines:changed', state);
        usage.reset();
        message = 'Alterações aplicadas.';
      }
      if (['compare', 'compatibility', 'pull', 'test'].includes(command.op)) {
        if (activeTest) throw new EngineError('Há outro teste ou download em andamento.');
        testing = activeTest = true;
      }
      if (command.op === 'test') {
        const m = store.model(command.id);
        if (m.caps.includes('search')) throw new EngineError('Use a função Pesquisa na web para consultar o serviço.');
        if (isInworldTts(m)) throw new EngineError('Teste a voz no orbe após selecionar o modelo.');
        if (isInworldStt(m)) throw new EngineError('STT por streaming disponível apenas durante a escuta.');
        if (routerProtocol(m)) throw new EngineError('WebSocket OpenRouter · integração pendente.');
        const cap = command.cap;
        if (geminiProtocol(m) && (cap!=='realtime' || !supports(m,'realtime')))
          throw new EngineError('Integração Gemini Live indisponível para esta modalidade.');
        const ci = cap === 'realtime' && m.provider === 'cheaper' && m.audio?.includes('realtime');
        if (
          !cap ||
          (cap === 'stt' || cap === 'tts' || cap === 'realtime'
            ? !ci && !supports(m, cap)
            : !m.caps.includes(cap))
        )
          throw new EngineError('Capacidade indisponível.');
        const start = Date.now();
        if (cap==='realtime' && live) throw new EngineError('Encerre a sessão Gemini antes de testar.');
        if (ci) {
          if (realtime) throw new EngineError('Outra sessão está ativa.');
          ciController = realtime = new AbortController();
          const rows = await fetchCheaperModels(await store.key(m));
          if (!rows.some((row) => row.id === m.model && cheaperLive(row)))
            throw new EngineError('O catálogo atual não oferece tempo real para este modelo.');
          ciController.signal.throwIfAborted();
        }
        const detail = ciController
          ? supports(m, 'realtime')
            ? 'Catálogo Live confirmado. Nenhuma sessão aberta'
            : await cheaperSession(m, await store.key(m), 'Diga apenas OK.', ciController.signal)
          : cap === 'realtime'
            ? await liveSession(m, await store.key(m), null, () => {}, new AbortController().signal)
            : await probe(m, await store.key(m), cap);
        message = detail + ' · ' + (Date.now() - start) + ' ms';
      }
      if (command.op === 'pull') message = await download(store.model(command.id));
      if (command.op === 'compare') message = await benchmark(store.view().models);
      if (command.op === 'compatibility') {
        const m = store.view().models.find((v) => v.model.endsWith('nemotron-3.5-embed-1b:free'));
        if (!m) throw new EngineError('Adicione a opção gratuita ao catálogo.');
        message = await compatibility(store.view().models, m, await store.key(m));
      }
      return respond({ catalog: store.view(), message });
    } catch (e) {
      return respond({ catalog: store.view(), error: errorText(e) });
    } finally {
      if (ciController && realtime === ciController) realtime = undefined;
      if (testing) activeTest = false;
    }
  });
  ipcMain.handle('engines:search', async (event, data: MemoryRequest) => {
    if (!trusted(event)) return [];
    const m = store.selected('embedding');
    if (
      !m ||
      data.vault === 'guest' ||
      (!isLocal(m) && (data.vault !== 'owner' || store.view().approved !== identity(m)))
    )
      return [];
    try {
      const key = await store.key(m);
      if (store.selected('embedding') !== m) return [];
      return await index.search(m, key, data);
    } catch {
      return [];
    }
  });
  ipcMain.on('engines:cancel', (e) => {
    if (trusted(e)) { realtime?.abort(); closeConversation(); }
  });
  ipcMain.handle('engines:live', async (event, id: string, audio: ArrayBuffer) => {
    const m = store.selected('realtime');
    if (!trusted(event) || !m || !supports(m, 'realtime')) return { active: false };
    if (live) return {active:true,error:'O Gemini Live já está ativo no orbe.'};
    const endBy = performance.now() + 20000;
    const previous = liveClosed;
    realtime?.abort();
    const controller = (realtime = new AbortController());
    let release!: () => void;
    const closed = liveClosed = new Promise<void>(resolve => { release = resolve; });
    const cancel = () => controller.abort();
    event.sender.once('destroyed', cancel);
    event.sender.once('render-process-gone', cancel);
    const done = traceEngine('Tempo real', m);
    try {
      if (previous) await previous;
      controller.signal.throwIfAborted();
      const stream = (chunk: string) => {
        if (!controller.signal.aborted && !event.sender.isDestroyed())
          event.sender.send('engines:pcm', id, chunk);
      };
      if (m.provider === 'cheaper') {
        if (!(audio instanceof ArrayBuffer)) throw new EngineError('Áudio inválido.');
        const key = await store.key(m);
        const remaining = endBy - performance.now();
        if (remaining <= 0) throw new EngineError('Tempo da sessão Live esgotado.');
        const turn = await gptLive(m, key, Buffer.from(audio), controller.signal,
          undefined, undefined, stream, remaining);
        controller.signal.throwIfAborted();
        done();
        return { active: true, ...turn };
      }
      const outputTranscript=m.provider==='gemini' && diagnostics.enabled && diagnostics.liveOutput;
      const text = await liveSession(
        m,
        await store.key(m),
        Buffer.from(audio),
        stream,
        controller.signal,
        undefined,
        m.provider==='gemini' ? usage.observe(m) : undefined,outputTranscript,
      );
      done();
      if(m.provider==='gemini') {
        if(outputTranscript && diagnostics.liveOutput && text)
          diagnostics.live(crypto.randomUUID(),1,'',performance.now()-endBy+20000,'resposta falada',safeVoiceText(text));
        return {active:true,text:''};
      }
      return { active: true, text };
    } catch (e) {
      done(errorText(e));
      return { active: true, error: errorText(e) };
    } finally {
      event.sender.removeListener('destroyed', cancel);
      event.sender.removeListener('render-process-gone', cancel);
      if (realtime === controller) realtime = undefined;
      if (liveClosed === closed) liveClosed = undefined;
      release();
    }
  });
  return {
    store,
    diagnostics,
    enableConversation,
    usage,
    closeConversation,
    async stt(bytes: ArrayBuffer, profile = '', streamId?: string) {
      const m = store.selected('stt')!;
      if (streamId || isInworldStt(m)) {
        if (!isInworldStt(m) || store.selected('realtime') || !profile || bytes.byteLength < 46)
          throw new EngineError('Seleção STT alterada ou áudio indisponível.');
        const wav = Buffer.from(bytes);
        if (wav.toString('ascii',0,4)!=='RIFF' || wav.readUInt16LE(20)!==1 || wav.readUInt16LE(22)!==1 ||
            wav.readUInt32LE(24)!==16000 || wav.readUInt16LE(34)!==16 || wav.toString('ascii',36,40)!=='data')
          throw new EngineError('O STT requer áudio mono PCM16 a 16 kHz.');
        if (streamId && (!speech || speech.id !== streamId || speech.model.id !== m.id)) {
          diagnostics.mark(streamId,'stt.sem_sessao');
          throw new EngineError('Sessão STT interrompida.');
        }
        if (!streamId) {
          stopSpeech();
          speech = new InworldTurn('', profile, m, observedKey(m), () => {});
        }
        const turn = speech!;
        try { return await turn.finish(profile,wav.subarray(44)); }
        finally { if (speech === turn) stopSpeech(); }
      }
      const done = traceEngine('STT', m);
      try {
        const text = await transcribe(m, await observedKey(m), Buffer.from(bytes), vocabulary);
        done();
        return text;
      } catch (e) {
        done(errorText(e));
        throw e;
      }
    },
    async tts(text: string) {
      const m = store.selected('tts')!;
      if (isInworldTts(m)) throw new EngineError('Use o player de streaming da Inworld.');
      const done = traceEngine('TTS', m);
      try {
        const result = await synthesize(m, await observedKey(m), text);
        done();
        return {
          ...result,
          success: true,
          profileId: m.id,
          profileName: m.name,
          model: m.model,
          provider: m.provider,
          providerLabel: m.name,
          voiceUsed: m.voice,
          voiceLabel: m.voice,
          fallbackUsed: false,
        };
      } catch (e) {
        done(errorText(e));
        return { success: false, error: errorText(e), fallbackUsed: false };
      }
    },
  };
}
