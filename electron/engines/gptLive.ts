import WebSocket from 'ws';
import { EngineError } from './catalog';
import { supports, type Engine } from './schema';
import { resample } from './realtime';

type Connect = (url: string, headers: Record<string, string>) => WebSocket;
const connect: Connect = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 9000, followRedirects: false, maxPayload: 1024 * 1024 });
export type Turn = { input: string; text: string; delegated: boolean; partial?: boolean };
const types = new Set(['session.started', 'session.closed', 'session.error', 'error',
  'session.delegation.created', 'session.input_transcript.delta', 'session.output_transcript.delta',
  'session.output_audio.delta', 'session.output_audio.done', 'session.usage']);
const limited = (code: unknown) => ['budget_reached', 'budget_exceeded', 'session_expired',
  'max_session_usd', 'timeout', 'time_limit'].includes(String(code));

function audible(pcm: Buffer) {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy > (pcm.length / 2) * 48 ** 2;
}

// One bounded microphone utterance per connection. Never replay a partial turn or
// dispatch an event payload as an instruction. Only the user's transcript can be routed.
export async function gptLive(
  m: Engine,
  key: string,
  pcm16: Buffer,
  signal: AbortSignal,
  open = connect,
  idleMs = 2200,
  onAudio: (chunk: string) => void = () => {},
  deadlineMs = 20000,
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
    const result: Turn = { input: '', text: '', delegated: false };
    const start = performance.now();
    const counts = new Map<string, number>();
    const log = (type: string) => {
      const count = (counts.get(type) ?? 0) + 1;
      counts.set(type, count);
      if (count === 1 || count % 100 === 0)
        console.info('[Live]', type, count, Math.round(performance.now() - start), 'ms');
    };
    let seconds: number | undefined;
    let heard = false;
    let failure: string | undefined;
    const hasContent = () => heard || !!result.input.trim() || !!result.text.trim();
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
      console.info('[Live] fim', Math.round(performance.now() - start), 'ms, segundos cobrados informados',
        seconds ?? 'indisponíveis');
      if (error) reject(new EngineError(error));
      else if (!hasContent())
        reject(new EngineError('A sessão não devolveu resposta.'));
      else resolve(result);
    };
    let acknowledged = false;
    const close = (error?: string, partial = false) => {
      if (settled) return;
      if (partial) result.partial = true;
      if (error && !(partial && hasContent())) failure = error;
      if (finishing) return;
      finishing = true;
      stopTimers();
      // Hold the session slot until the underlying WebSocket has actually closed.
      grace = setTimeout(() => socket.terminate(), 1000);
      if (socket.readyState === WebSocket.OPEN) {
        try {
          log('session.close');
          socket.send(JSON.stringify({ type: 'session.close' }));
          if (error || partial) socket.close();
        } catch {
          socket.terminate();
        }
      } else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    };
    const abort = () => close('Sessão de voz interrompida.');
    const expire = () => close('Duração máxima da sessão atingida.', true);
    // The microphone turn is already complete. Count connection and paced upload
    // against the same cap, independently of silence, output and event traffic.
    // Leave room for Windows timer granularity and flushing session.close.
    const timeout = setTimeout(expire, Math.max(0, Math.min(20000, deadlineMs) - 250));
    const handshake = setTimeout(() => close('Tempo esgotado ao iniciar a sessão.'), 10000);
    const resetIdle = () => {
      if (finishing || offset < pcm.length + 48000) return;
      clearTimeout(idle);
      idle = setTimeout(
        () => close(),
        heard || result.text.trim() || result.delegated ? idleMs : Math.max(5000, idleMs),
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
        close('Falha no envio de áudio.');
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
      if (offset === pcm.length) {
        log('input.end');
      }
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
    socket.on('error', () => close('Falha de conexão com a sessão Live.'));
    socket.on('close', (_, reason) => {
      if (!acknowledged) result.partial = true;
      if (!finishing && !limited(reason.toString())) failure = 'Sessão encerrada sem confirmação.';
      settle(failure);
    });
    socket.on('message', (raw) => {
      if (settled) return;
      try {
        const event = JSON.parse(raw.toString());
        log(types.has(event.type) ? event.type : 'unknown');
        if (Number.isFinite(event.usage?.seconds)) seconds = event.usage.seconds;
        const limitHit = limited(event.error?.code ?? event.code ?? event.reason);
        if (event.type === 'error' || event.type === 'session.error')
          return close('Erro no serviço Live. Confira o limite e o saldo.', limitHit);
        if (event.type === 'session.closed') {
          acknowledged = true;
          if (!finishing || limitHit) {
            result.partial = true;
            if (!hasContent()) failure = 'Sessão encerrada antes da conclusão. Confira o limite.';
          }
          finishing = true;
          stopTimers();
          grace = setTimeout(() => socket.terminate(), 1000);
          socket.close();
          return;
        }
        if (event.type === 'session.started') {
          if (started || finishing) return;
          started = true;
          clearTimeout(handshake);
          pump();
          return;
        }
        if (!started || finishing) return;
        if (event.type === 'session.delegation.created') {
          result.delegated = true;
          return;
        }
        if (typeof event.delta !== 'string' || !event.delta) return;
        if (event.type === 'session.input_transcript.delta') result.input += event.delta;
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
          if (!audible(audio)) return;
          heard = true;
          onAudio(event.delta);
        } else return;
        if (result.input.length > 12000 || result.text.length > 24000) throw Error();
        if (event.type === 'session.output_audio.delta' ||
            (event.type === 'session.output_transcript.delta' && event.delta.trim() && !heard)) resetIdle();
      } catch {
        close('Resposta Live inválida.');
      }
    });
  });
}
