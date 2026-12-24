import WebSocket from 'ws';
import { isInworldTts, routerSocket, systemVoice, type Engine } from './schema';

type Connect = (url:string, key:string) => WebSocket;
const connect: Connect = (url,key) => new WebSocket(url,{
  headers:{Authorization:'Bearer '+key}, followRedirects:false, handshakeTimeout:6000, maxPayload:2**21
});

// One approved passage, one context. No retries after partial playback.
export async function inworldTts(model:Engine, key:Promise<string>, contextId:string,
  text:string, signal:AbortSignal, play:(pcm:string)=>void, trace:(stage:string)=>void,
  open:Connect=connect):Promise<void> {
  if (!isInworldTts(model) || !systemVoice(model.voice) || !text.trim() || text.length>64000)
    throw Error('Confira o modelo e a voz de sistema Inworld.');
  const secret=await key;
  if (!secret.trim() || signal.aborted) throw Error('Síntese indisponível.');
  await new Promise<void>((resolve,reject)=>{
    const ws=open(routerSocket+'?model='+encodeURIComponent(model.model),secret);
    let done=false, received=false, sent=false;
    // Stay below the provider's automatic flush threshold, including UTF-16 pairs.
    const passages:string[]=[];
    let rest=text;
    while (rest.length>1600) {
      let cut=rest.lastIndexOf(' ',1599)+1;
      if (cut<800) cut=/[\uD800-\uDBFF]/.test(rest[1599]) ? 1599 : 1600;
      passages.push(rest.slice(0,cut));
      rest=rest.slice(cut);
    }
    if (rest.trim()) passages.push(rest);
    const send=(frame:object)=>ws.send(JSON.stringify({contextId,...frame}));
    const cancel=()=>finish('Síntese interrompida.');
    let timer=setTimeout(()=>finish('Conexão TTS expirou.'),8000);
    function finish(error?:string) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      if (ws.readyState===WebSocket.OPEN) {
        try {
          send(error ? {cancelContext:{}} : {closeContext:{}});
          ws.close();
        } catch { ws.terminate(); }
        const guard=setTimeout(()=>ws.terminate(),800);
        ws.once('close',()=>clearTimeout(guard));
      } else if (ws.readyState===WebSocket.CONNECTING) ws.terminate();
      if (error) reject(Error(error)); else resolve();
    }
    const deadline=()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>finish('Tempo esgotado na síntese Inworld.'),15000);
    };
    signal.addEventListener('abort',cancel,{once:true});
    ws.on('error',()=>finish('Erro de conexão TTS.'));
    ws.on('close',()=>finish('Conexão encerrada antes do fim da síntese.'));
    ws.on('unexpected-response',(_,res)=>{
      res.resume();
      finish('OpenRouter TTS indisponível. Confira acesso e cota (HTTP '+res.statusCode+').');
    });
    ws.on('open',()=>{
      if (done) return;
      deadline();
      send({create:{voiceId:model.voice,language:'pt-BR',autoMode:false,
        bufferCharThreshold:2000,audioConfig:{audioEncoding:'PCM',sampleRateHertz:24000}}});
    });
    function nextPassage() {
      received=false;
      send({sendText:{text:passages.shift()}});
      send({flushContext:{}});
      deadline();
    }
    ws.on('message',raw=>{
      if (done) return;
      try {
        const {result:r,error}=JSON.parse(raw.toString());
        if (r?.contextId && r.contextId!==contextId) return;
        if (error || r?.error || Number(r?.status?.code ?? 0)!==0 || r?.contextClosed)
          return finish('Síntese recusada. Confira a voz Inworld e o acesso ao modelo selecionado.');
        if (r?.contextId!==contextId) return;
        if (r.contextCreated && !sent) {
          sent=true;
          trace('tts.primeiro_texto');
          nextPassage();
        }
        if (!sent) return;
        const pcm=r.audioChunk?.audioContent;
        if (pcm) {
          const bytes=Buffer.from(pcm,'base64');
          if (!bytes.length || bytes.length%2 || bytes.toString('base64')!==pcm) return finish('PCM inválido.');
          if (!received) trace('tts.primeiro_chunk');
          received=true;
          play(pcm);
          deadline();
        }
        if (r.flushCompleted) {
          if (!received) return finish('O modelo não retornou áudio.');
          if (passages.length) nextPassage();
          else finish();
        }
      } catch { finish('Resposta inválida da síntese Inworld.'); }
    });
  });
}
