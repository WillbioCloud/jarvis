import WebSocket from 'ws';
import { EngineError } from './catalog';
import { isInworldStt, routerSocket, type Engine } from './schema';

type Connect = (url: string, key: string) => WebSocket;
const connect: Connect = (url, key) => new WebSocket(url, {
  headers: { Authorization: 'Bearer ' + key }, followRedirects: false,
  handshakeTimeout: 6000, maxPayload: 128 * 1024,
});

// One locally delimited utterance. Only the owner of the matching WAV can consume it.
export class InworldTurn {
  private socket?: WebSocket;
  private queue: Buffer[] = [];
  private prefix: Buffer[] = [];
  private size = 0;
  private ended = false;
  private sentEnd = false;
  private sawPreview = false;
  private sentAudio = false;
  private closed = false;
  private retry?: NodeJS.Timeout;
  private timer: NodeJS.Timeout;
  private resolve!: (text: string) => void;
  private reject!: (error: Error) => void;
  private readonly result = new Promise<string>((resolve,reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });

  constructor(readonly id: string, readonly profile: string, readonly model: Engine,
    key: Promise<string>, private preview: (text:string)=>void, open = connect, private finalMs = 6000,
    private trace: (stage:string)=>void = () => {}) {
    this.result.catch(() => {}); // failure can precede the end of recording
    this.timer = setTimeout(() => this.cancel('Tempo esgotado ao conectar ao STT.'), 8000);
    void key.then(secret => {
      if (this.closed) return;
      if (!isInworldStt(model)) return this.cancel('Modelo STT não autorizado.');
      if (!secret.trim()) return this.cancel('Configure a chave do OpenRouter para transcrição.','ws.chave');
      const start=(second=false)=>{
      if (this.closed) return;
      this.trace('ws.conectando');
      let ws:WebSocket;
      try { ws=this.socket=open(routerSocket+'?model='+encodeURIComponent(model.model),secret); }
      catch { return this.cancel('Não consegui abrir o STT do OpenRouter.','ws.conexao'); }
      const failure=(stage:string,message:string,temporary=false)=>{
        if (this.closed || this.socket!==ws) return;
        this.trace(stage);
        // Never replay a submitted frame, even if the final receipt was lost.
        if (!temporary || second || this.sentAudio || this.sentEnd) return this.cancel(message);
        this.socket=undefined;
        ws.terminate();
        this.trace('ws.reconectando');
        this.retry=setTimeout(()=>start(true),300);
      };
      ws.on('unexpected-response', (_, res) => {
        res.resume();
        const code=res.statusCode ?? 0;
        failure('ws.http_'+code,'OpenRouter STT indisponível. Confira acesso e cota (HTTP '+code+').',
          [408,500,502,503,504].includes(code));
      });
      ws.on('error',err=>{
        const code=(err as NodeJS.ErrnoException).code || '';
        const kind=['ENOTFOUND','EAI_AGAIN'].includes(code) ? 'dns'
          : /CERT|TLS|SSL/.test(code) ? 'tls' : 'conexao';
        failure('ws.'+kind,'Falha de conexão com o STT do OpenRouter ('+kind+').',
          ['EAI_AGAIN','ECONNRESET','ETIMEDOUT','EPIPE'].includes(code));
      });
      ws.on('close',code=>failure('ws.fechado_'+code,'O STT encerrou sem confirmar a transcrição.',code===1006));
      ws.on('open', () => {
        if (this.closed || this.socket!==ws) return;
        this.trace('ws.aberto');
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.cancel('Tempo de captura do STT esgotado.'), 35000);
        this.send({audioProtocol:'JSON', transcribeConfig:{
          audioEncoding:'LINEAR16', sampleRateHertz:16000, numberOfChannels:1,
          inworldSttV1Config:{vadThreshold:0},
        }});
        this.flush();
      });
      ws.on('message', raw => {
        if (this.closed || this.socket!==ws) return;
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.error || msg.result?.error || msg.type === 'error')
            return this.cancel('OpenRouter recusou o STT. Confira acesso, modelo e cota.','ws.recusado');
          const t = msg.result?.transcription;
          if (!t) {
            if (!msg.result?.speechStarted && !msg.result?.speechStopped && !msg.result?.usage)
              this.trace('ws.formato_desconhecido');
            return;
          }
          if (typeof t.transcript !== 'string' || t.transcript.length > 12000) {
            this.trace('ws.formato_desconhecido');
            throw Error();
          }
          // Some JSON encoders omit a default false. Missing flags are display-only.
          if (t.isFinal === false || t.isFinal === undefined) {
            if (!t.transcript.trim()) return;
            this.sawPreview = true;
            this.trace(t.isFinal === false ? 'ws.parcial' : 'ws.parcial_sem_flag');
            this.preview(t.transcript);
          } else if (t.isFinal === true) {
            this.trace('ws.final');
            if (!this.sawPreview) this.trace('ws.sem_parcial');
            if (!this.sentEnd || !t.transcript.trim()) return this.cancel('Turno STT incompleto.');
            this.resolve(t.transcript.trim());
            this.shutdown();
          } else this.trace('ws.formato_desconhecido');
        } catch { this.cancel('Resposta inválida do STT.'); }
      });
      };
      start();
    }).catch(() => this.cancel('Não consegui acessar a chave do OpenRouter.','ws.chave'));
  }
  private send(frame: object) {
    if (this.closed) return;
    try { this.socket!.send(JSON.stringify(frame)); }
    catch { this.cancel('Falha ao enviar áudio ao STT.'); }
  }
  private flush() {
    if (this.closed || this.socket?.readyState !== WebSocket.OPEN) return;
    for (const bytes of this.queue.splice(0))
      for (let i=0; i<bytes.length; i+=3200) {
        this.send({audioChunk:{content:bytes.subarray(i,i+3200).toString('base64')}});
        if (!this.sentAudio && !this.closed) {
          this.sentAudio = true;
          this.trace('ws.primeiro_envio');
        }
      }
    if (this.ended && !this.sentEnd && !this.closed) {
      this.sentEnd = true;
      this.trace('ws.endTurn');
      this.send({endTurn:{}});
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.cancel('Sem confirmação final do STT no prazo.'), this.finalMs);
    }
  }
  append(pcm: Buffer) {
    if (this.closed || this.ended) return;
    if (!pcm.length || pcm.length%2 || this.size + pcm.length > 32_000*35)
      return this.cancel('Áudio STT inválido.');
    this.size += pcm.length;
    this.prefix.push(pcm);
    this.queue.push(pcm);
    this.flush();
  }
  finish(profile: string, pcm: Buffer) {
    if (this.ended) throw new EngineError('Turno STT já consumido.');
    if (!pcm.length || profile !== this.profile || !Buffer.concat(this.prefix).equals(pcm.subarray(0,this.size))) {
      this.cancel('O perfil ou áudio mudou durante a transcrição.');
    }
    if (this.size < pcm.length) this.append(pcm.subarray(this.size));
    this.ended = true;
    this.flush();
    return this.result;
  }
  cancel(message = 'Transcrição interrompida.',stage?:string) {
    if (this.closed) return;
    this.trace(stage ?? (/esgotado|prazo/.test(message)?'ws.prazo':'ws.interrompido'));
    this.reject(new EngineError(message));
    this.shutdown();
  }
  private shutdown() {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.timer);
    this.prefix = [];
    this.queue = [];
    const ws = this.socket;
    if (!ws) return;
    if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    else if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({closeStream:{}})); ws.close(); }
      catch { ws.terminate(); }
      const guard = setTimeout(() => ws.terminate(), 800);
      ws.once('close', () => clearTimeout(guard));
    }
  }
}
