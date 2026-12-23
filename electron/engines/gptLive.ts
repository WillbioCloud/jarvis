import WebSocket from 'ws';
import { EngineError } from './catalog';
import { supports, type Engine } from './schema';
import { resample } from './realtime';

type Connect = (url: string, headers: Record<string, string>) => WebSocket;
const connect: Connect = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 9000, followRedirects: false, maxPayload: 1024 * 1024 });
export type Turn = { input: string; text: string; audio: string[]; delegated: boolean };

// One bounded microphone utterance per connection. Never replay a partial turn or
// dispatch an event payload as an instruction. Only the user's transcript can be routed.
export async function gptLive(
  m: Engine,
  key: string,
  pcm16: Buffer,
  signal: AbortSignal,
  open = connect,
  idleMs = 2200,
): Promise<Turn> {
  const limit = m.maxSessionUsd ?? 0.1;
  if (
    m.provider !== 'cheaper' ||
    !supports(m, 'realtime') ||
    !key.trim() ||
    !Number.isFinite(limit) ||
    limit < 0.01 ||
    limit > 25 ||
    Number(limit.toFixed(2)) !== limit
  )
    throw new EngineError('Confira o modelo, a chave e o limite da sessão Live.');
  if (pcm16.length < 3200 || pcm16.length % 2 || pcm16.length > 32000 * 180)
    throw new EngineError('Trecho de voz inválido.');
  signal.throwIfAborted();
  const pcm = resample(pcm16);
  const socket = open('wss://api.cheaperinference.com/v1/live/sessions?max_session_usd=' + limit.toFixed(2), {
    Authorization: 'Bearer ' + key,
  });
  return new Promise((resolve, reject) => {
    const result: Turn = { input: '', text: '', audio: [], delegated: false };
    let started = false,
      finishing = false,
      settled = false,
      offset = 0,
      bytes = 0;
    let next: NodeJS.Timeout | undefined, idle: NodeJS.Timeout | undefined, grace: NodeJS.Timeout | undefined;
    const stopTimers = () => {
      clearTimeout(next);
      clearTimeout(idle);
      clearTimeout(grace);
      clearTimeout(timeout);
      clearTimeout(handshake);
    };
    const settle = (error?: string) => {
      if (settled) return;
      settled = true;
      stopTimers();
      signal.removeEventListener('abort', abort);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.close();
      if (error) reject(new EngineError(error));
      else if (!result.input.trim() && !result.audio.length && !result.text.trim())
        reject(new EngineError('A sessão não devolveu resposta.'));
      else resolve(result);
    };
    const close = (error?: string) => {
      if (settled) return;
      if (!finishing) {
        finishing = true;
        clearTimeout(next);
        clearTimeout(idle);
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: 'session.close' }));
          } catch {
            settle('Falha ao fechar a sessão.');
            return;
          }
        }
      }
      if (error) settle(error);
      else grace = setTimeout(() => settle('O provedor não confirmou o encerramento da sessão.'), 4000);
    };
    const abort = () => close('Sessão de voz interrompida.');
    const timeout = setTimeout(() => close('Duração máxima da sessão atingida.'), 240000);
    const handshake = setTimeout(() => close('Tempo esgotado ao iniciar a sessão.'), 10000);
    const resetIdle = () => {
      if (finishing || offset < pcm.length + 48000) return;
      clearTimeout(idle);
      idle = setTimeout(
        () => close(),
        result.audio.length || result.text || result.delegated ? idleMs : Math.max(5000, idleMs),
      );
    };
    const send = (payload: object) => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 192000) {
        close('Conexão de voz congestionada.');
        return false;
      }
      try {
        socket.send(JSON.stringify(payload));
        return true;
      } catch {
        settle('Falha no envio de áudio.');
        return false;
      }
    };
    const pump = () => {
      if (finishing || settled) return;
      // 40 ms at 24 kHz, followed by one second of silence for end-of-speech detection.
      if (offset >= pcm.length + 48000) {
        resetIdle();
        return;
      }
      const chunk = offset < pcm.length ? pcm.subarray(offset, offset + 1920) : Buffer.alloc(1920);
      if (!send({ type: 'session.input_audio.append', audio: chunk.toString('base64') })) return;
      offset += chunk.length;
      next = setTimeout(pump, chunk.length / 48);
    };
    signal.addEventListener('abort', abort, { once: true });
    socket.on('open', () =>
      send({
        type: 'session.start',
        session: {
          model: m.model,
          store: false,
          delegation: { type: 'client' },
          audio: { format: { type: 'audio/pcm', rate: 24000 } },
        },
      }),
    );
    socket.on('error', () => settle('Falha de conexão com a sessão Live.'));
    socket.on('close', () => settle('Sessão encerrada sem confirmação.'));
    socket.on('message', (raw) => {
      if (settled) return;
      try {
        const event = JSON.parse(raw.toString());
        if (event.type === 'error' || event.type === 'session.error')
          return close('Erro no serviço Live. Confira o limite e o saldo.');
        if (event.type === 'session.closed') {
          console.info('[Live] segundos de voz', Number(event.usage?.seconds) || 0);
          return settle(
            finishing && offset >= pcm.length
              ? undefined
              : 'Sessão encerrada antes da conclusão. Confira o limite.',
          );
        }
        if (event.type === 'session.started') {
          if (started || finishing) return;
          started = true;
          clearTimeout(handshake);
          pump();
          return;
        }
        if (!started) return;
        if (event.type === 'session.delegation.created') result.delegated = true;
        else if (typeof event.delta !== 'string') return;
        else if (event.type === 'session.input_transcript.delta') result.input += event.delta;
        else if (event.type === 'session.output_transcript.delta') result.text += event.delta;
        else if (event.type === 'session.output_audio.delta') {
          const audio = Buffer.from(event.delta, 'base64');
          bytes += audio.length;
          if (
            !audio.length ||
            audio.length % 2 ||
            bytes > 48000 * 180 ||
            audio.toString('base64') !== event.delta
          )
            throw Error();
          result.audio.push(event.delta);
        } else return;
        if (result.input.length > 12000 || result.text.length > 24000) throw Error();
        resetIdle();
      } catch {
        close('Resposta Live inválida.');
      }
    });
  });
}
