import WebSocket from 'ws';
import { EngineError } from './catalog';
import { supports, type Engine } from './schema';

const instructions =
  'Converse em português, trate o usuário por senhor e responda de forma breve. Esta sessão só permite conversa. Não execute nem afirme ter executado ações.';
const pcm24 = { type: 'audio/pcm', rate: 24000 };

export function resample(input: Buffer) {
  const n = input.length / 2;
  const result = Buffer.alloc(2 * Math.floor(n * 1.5));
  for (let i = 0; i < result.length / 2; i++) {
    const t = (i * 2) / 3;
    const j = Math.floor(t);
    const a = input.readInt16LE(j * 2);
    const b = input.readInt16LE(Math.min(j + 1, n - 1) * 2);
    result.writeInt16LE(Math.round(a + (b - a) * (t - j)), i * 2);
  }
  return result;
}

type Connect = (url: string, headers: Record<string, string>) => WebSocket;
const connect: Connect = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 12000, followRedirects: false });

export async function liveSession(
  m: Engine,
  key: string,
  audio: Buffer | null,
  onChunk: (data: string) => void,
  signal: AbortSignal,
  open = connect,
  observe?: (event:unknown)=>void,
  outputTranscript=false,
) {
  if (m.provider==='cheaper'||!supports(m, 'realtime')) throw new EngineError('Tempo real indisponível para este ID e protocolo.');
  if (!key) throw new EngineError('Informe a chave do serviço de tempo real.');
  if (audio && (audio.length < 3200 || audio.length % 2 || audio.length > 32000 * 180))
    throw new EngineError('Trecho de voz inválido.');
  signal.throwIfAborted();
  const google = m.provider === 'gemini';
  const socket = google
    ? open(
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' +
          encodeURIComponent(key),
        {},
      )
    : open('wss://api.openai.com/v1/realtime?model=' + encodeURIComponent(m.model), {
        Authorization: 'Bearer ' + key,
      });
  return new Promise<string>((resolve, reject) => {
    let done = false,
      started = false,
      received = false,
      transcript = '';
    const finish = (error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
      if (error) reject(new EngineError(error));
      else if (audio && !received) reject(new EngineError('O serviço não devolveu áudio.'));
      else resolve(audio ? transcript.trim() : 'Conexão de áudio confirmada');
    };
    const abort = () => finish('Sessão de voz interrompida.');
    const timer = setTimeout(() => finish('Tempo de resposta esgotado.'), audio ? 90000 : 15000);
    const send = (message: unknown) => socket.send(JSON.stringify(message));
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', err => {
      if (google && !done) observe?.({error:err?.message});
      finish('Falha na conexão de voz. Confira a chave e o acesso ao modelo.');
    });
    socket.on('close', () => finish('Sessão encerrada antes de concluir a resposta.'));
    socket.on('open', () => {
      if (done) return;
      if (google)
        send({
          setup: {
            model: 'models/' + m.model,
            generationConfig: { responseModalities: ['AUDIO'] },
            systemInstruction: { parts: [{ text: instructions }] },
            ...(outputTranscript ? {outputAudioTranscription:{}} : {}),
            realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
          },
        });
      else
        send({
          type: 'session.update',
          session: {
            type: 'realtime',
            instructions,
            output_modalities: ['audio'],
            audio: { input: { format: pcm24, turn_detection: null }, output: { format: pcm24 } },
          },
        });
    });
    const start = () => {
      if (started) return;
      started = true;
      if (!audio) return finish();
      const pcm = google ? audio : resample(audio);
      if (google) send({ realtimeInput: { activityStart: {} } });
      const bytes = google ? 3200 : 4800;
      for (let i = 0; i < pcm.length; i += bytes) {
        const data = pcm.subarray(i, i + bytes).toString('base64');
        send(
          google
            ? { realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } }
            : { type: 'input_audio_buffer.append', audio: data },
        );
      }
      if (google) send({ realtimeInput: { activityEnd: {} } });
      else {
        send({ type: 'input_audio_buffer.commit' });
        send({ type: 'response.create' });
      }
    };
    const chunk = (data: string) => {
      if (!started || !data) return;
      received = true;
      onChunk(data);
    };
    socket.on('message', (raw) => {
      if (done) return;
      try {
        const event = JSON.parse(raw.toString());
        if (google) observe?.(event);
        if (event.error || event.type === 'error')
          return finish('A API recusou a sessão ou o áudio. Confira o acesso e os limites.');
        if (google) {
          if (event.setupComplete) return start();
          const content = event.serverContent;
          if (content?.interrupted) return abort();
          for (const part of content?.modelTurn?.parts || []) {
            if (part.inlineData?.mimeType?.startsWith('audio/pcm')) chunk(part.inlineData.data);
          }
          if(outputTranscript) transcript=(transcript+(content?.outputTranscription?.text || '')).slice(0,3001);
          if (content?.turnComplete) finish();
        } else {
          switch (event.type) {
            case 'session.updated':
              return start();
            case 'response.output_audio.delta':
              return chunk(event.delta);
            case 'response.output_audio_transcript.delta':
              transcript += event.delta;
              break;
            case 'response.output_audio_transcript.done':
              transcript = event.transcript || transcript;
              break;
            case 'response.done':
              finish(event.response?.status === 'completed' ? undefined : 'Resposta de áudio incompleta.');
          }
        }
      } catch {
        finish('Resposta de áudio inválida.');
      }
    });
  });
}
