import { EngineError } from './catalog';
import { type Engine, type Cap } from './schema';
import { uiTools } from '../uiTools';

export type Chat = {
  messages: { role: string; content: any }[];
  maxTokens: number;
  desktopTools?: boolean;
  agentTools?: {name:string;description:string;parameters:object}[];
  directAnswer?: boolean;
};
export const endpoint = (m: Engine, path: string) => m.base + (m.provider === 'ollama' ? '/v1' : '') + path;
// Only canonical provider codes may cross into logs. Bodies can echo prompts or credentials.
export class ModelFailure extends EngineError {
  constructor(message:string, readonly status:number, readonly retryAfter=0) { super(message); }
}
export function retryDelay(value:string|null,now=Date.now()) {
  if (!value) return 0;
  const delay=/^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value)*1000 : Date.parse(value)-now;
  return Number.isNaN(delay) ? 0 : Math.max(0,Math.ceil(delay));
}
async function providerCode(r:Response) {
  const known=new Set(['rate_limit_exceeded','insufficient_quota','invalid_api_key','invalid_request_error',
    'invalid_model','model_not_found','context_length_exceeded','unsupported_parameter','server_error',
    'resource_exhausted','overloaded_error','permission_denied','unavailable','unauthenticated',
    'invalid_argument','bad_request','too_many_requests','content_filter','service_unavailable']);
  try {
    const error=(await r.json() as any)?.error;
    for(const field of [error?.code,error?.type,error?.status]) {
      if(typeof field==='string' && known.has(field.toLowerCase())) return ' · '+field.toLowerCase();
    }
  } catch { /* Do not expose arbitrary error pages. */ }
  return '';
}
export async function request(
  m: Engine,
  key: string,
  path: string,
  body: any,
  signal = AbortSignal.timeout(60000),
  binary = false,
) {
  const form = body instanceof FormData;
  const headers: Record<string, string> = form ? {} : { 'Content-Type': 'application/json' };
  if (key) {
    if (m.provider === 'gemini') headers['x-goog-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
  }
  if (!key && m.provider === 'gemini') throw new EngineError('Informe a chave do Gemini.');
  const r = await fetch(path, {
    method: 'POST',
    redirect: 'error',
    headers,
    signal,
    body: form ? body : JSON.stringify(body),
  });
  if (!r.ok) {
    const reasons: Record<number, string> = {
      400: 'O provedor recusou o formato ou o tamanho do pedido.',
      401: 'Confira a chave do provedor.',
      402: 'Confira o saldo do provedor.',
      403: 'A chave não tem acesso ao recurso.',
      404: 'Confira o ID do modelo e a URL base.',
      413: 'O pedido excede o tamanho permitido.',
      422: 'O provedor recusou os parâmetros.',
      429: 'Limite de solicitações ou cota atingido.',
      500: 'Erro interno no serviço do modelo.',
      502: 'O gateway recebeu uma resposta inválida do serviço do modelo.',
      503: 'Serviço temporariamente indisponível.',
      504: 'O serviço do modelo não respondeu ao gateway a tempo.',
    };
    const code = await providerCode(r);
    throw new ModelFailure('HTTP '+r.status+code+' · '+(reasons[r.status] || 'Falha no serviço do modelo.'),
      r.status,retryDelay(r.headers?.get('retry-after') ?? null));
  }
  if (binary) {
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length || /json|text\//.test(r.headers.get('content-type') || ''))
      throw new EngineError('O servidor não retornou áudio.');
    return { audioBase64: bytes.toString('base64'), mimeType: r.headers.get('content-type') || 'audio/mpeg' };
  }
  try {
    return (await r.json()) as any;
  } catch (error) {
    if (error instanceof SyntaxError) throw new EngineError('O serviço não retornou uma resposta JSON válida.');
    throw error;
  }
}
function geminiUrl(m: Engine, op: string) {
  return m.base + '/models/' + encodeURIComponent(m.model.replace(/^models\//, '')) + ':' + op;
}
function geminiPart(p: any) {
  if (p.type === 'text') return { text: p.text };
  const media = /^data:([^;]+);base64,(.+)$/.exec(p.image_url?.url || '');
  if (!media) throw new EngineError('Imagem inválida.');
  return { inlineData: { mimeType: media[1], data: media[2] } };
}
export async function chat(m: Engine, key: string, q: Chat, signal?: AbortSignal) {
  if (m.caps.includes('decision')) throw new EngineError('Modelo de decisão incompatível com chat.');
  const maxTokens = Math.min(q.maxTokens, m.maxOutput ?? q.maxTokens);
  const tools = q.agentTools ?? (q.desktopTools
    ? uiTools.map(({ name, description, argsSchema }) => ({ name, description, parameters: argsSchema }))
    : undefined);
  if(q.agentTools && m.provider==='ollama'){
    const messages=q.messages.map(({role,content})=>Array.isArray(content)
      ? {role,content:content.map(p=>p.text||'').join(' '),images:content.filter(p=>p.image_url).map(p=>p.image_url.url.split(',')[1])}
      : {role,content});
    const r=await request(m,key,m.base+'/api/chat',{model:m.model,messages,think:false,stream:false,
      options:{num_ctx:4096,temperature:0,num_predict:maxTokens},tools:tools?.map(fn=>({type:'function',function:fn}))},signal);
    const calls=r.message?.tool_calls;
    if(calls?.length!==1)throw new EngineError('Esperava uma ação por vez.');
    const fn=calls[0].function;
    return {toolCall:{name:fn.name,args:fn.arguments},text:'',truncated:false,provider:m.provider,model:m.model};
  }
  let text: string | undefined,
    toolCall: any,
    truncated = false;
  if (m.provider === 'gemini') {
    const sys = q.messages.filter((v) => v.role === 'system').map((v) => ({ text: v.content }));
    const r = await request(
      m,
      key,
      geminiUrl(m, 'generateContent'),
      {
        systemInstruction: sys.length ? { parts: sys } : undefined,
        contents: q.messages
          .filter((v) => v.role !== 'system')
          .map((v) => ({
            role: v.role === 'assistant' ? 'model' : 'user',
            parts: typeof v.content === 'string' ? [{ text: v.content }] : v.content.map(geminiPart),
          })),
        generationConfig: { maxOutputTokens: maxTokens },
        tools: tools
          ? [
              {
                functionDeclarations: tools.map(({ parameters, ...fn }) => ({
                  ...fn,
                  parametersJsonSchema: parameters,
                })),
              },
            ]
          : undefined,
      },
      signal,
    );
    const candidate = r.candidates?.[0];
    const parts: any[] = candidate?.content?.parts || [];
    const calls = parts.filter((p) => p.functionCall);
    if (calls.length > 1) throw new EngineError('Esperava uma ação por vez.');
    if (calls.length) {
      const { name, args } = calls[0].functionCall;
      toolCall = { name, args: args || {} };
    }
    text = parts
      .filter((p) => !p.thought)
      .map((p) => p.text || '')
      .join('');
    truncated = candidate?.finishReason === 'MAX_TOKENS';
  } else {
    // Match the tested text-only format. Keep multimodal parts intact.
    const messages = q.messages.map((msg) =>
      Array.isArray(msg.content) && msg.content.every((p: any) => p.type === 'text')
        ? { ...msg, content: msg.content.map((p: any) => p.text).join('\n') }
        : msg,
    );
    const direct =
      m.base === 'https://integrate.api.nvidia.com/v1' &&
      /^nvidia\/nemotron-3(?:\.5)?-(?:nano-omni|lightning|ultra)-/.test(m.model) &&
      q.directAnswer;
    const r = await request(
      m,
      key,
      endpoint(m, '/chat/completions'),
      {
        model: m.model,
        messages,
        ...(direct ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        max_tokens: maxTokens,
        stream: false,
        tools: tools?.map((fn) => ({ type: 'function', function: fn })),
      },
      signal,
    );
    const choice = r.choices?.[0];
    const calls = choice?.message?.tool_calls;
    if (calls?.length) {
      if (calls.length !== 1) throw new EngineError('Esperava uma ação por vez.');
      const fn = calls[0].function;
      toolCall = { name: fn.name, args: JSON.parse(fn.arguments) };
    }
    text = choice?.message?.content;
    truncated = choice?.finish_reason === 'length';
  }
  if (!toolCall && (typeof text !== 'string' || !text.trim()))
    throw new EngineError(
      truncated
        ? 'O limite de tokens acabou antes da resposta. Confira o limite de saída do modelo.'
        : 'O modelo não retornou texto.',
    );
  return { text, toolCall, truncated, provider: m.provider, model: m.model };
}
export function wav(pcm: Buffer, rate: number) {
  const h = Buffer.alloc(44);
  h.write('RIFF');
  h.writeUInt32LE(pcm.length + 36, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
export async function transcribe(m: Engine, key: string, bytes: Buffer, vocabulary?: import('./vocabulary').Vocabulary) {
  let text: string;
  if (m.provider === 'gemini') {
    const r = await request(m, key, geminiUrl(m, 'generateContent'), {
      contents: [
        {
          parts: [
            { text: 'Transcreva literalmente em português. Se houver silêncio, retorne texto vazio.' },
            { inlineData: { mimeType: 'audio/wav', data: bytes.toString('base64') } },
          ],
        },
      ],
    });
    text = r.candidates?.[0]?.content?.parts?.[0]?.text;
  } else {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }), 'fala.wav');
    form.append('model', m.model);
    form.append('language', 'pt');
    if (vocabulary && /whisper/i.test(m.model)) {
      const names=await vocabulary(false);
      if(names) form.append('prompt','Vocabulário de nomes próprios em português: '+names);
    }
    text = (await request(m, key, endpoint(m, '/audio/transcriptions'), form)).text;
  }
  if (typeof text !== 'string') throw new EngineError('Transcrição inválida.');
  return text.trim();
}
export async function synthesize(m: Engine, key: string, text: string) {
  if (m.provider === 'gemini') {
    const r = await request(m, key, geminiUrl(m, 'generateContent'), {
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: m.voice || 'Kore' } } },
      },
    });
    const audio = r.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
    if (!audio?.data) throw new EngineError('Áudio indisponível.');
    return {
      audioBase64: wav(Buffer.from(audio.data, 'base64'), 24000).toString('base64'),
      mimeType: 'audio/wav',
    };
  }
  return request(
    m,
    key,
    endpoint(m, '/audio/speech'),
    { model: m.model, input: text, voice: m.voice || 'alloy', response_format: 'wav' },
    undefined,
    true,
  );
}
export async function vectors(m: Engine, key: string, input: string[], signal?: AbortSignal): Promise<number[][]> {
  let rows: number[][];
  if (m.provider === 'ollama') {
    const response = await request(
      m,
      key,
      m.base + '/api/embed',
      { model: m.model, input, options: { num_gpu: 0, num_thread: 4, num_ctx: 2048 }, keep_alive: '2m' },
      signal,
    );
    rows = response.embeddings;
  } else if (m.provider === 'gemini') {
    const r = await request(
      m,
      key,
      geminiUrl(m, 'batchEmbedContents'),
      {
        requests: input.map((text) => ({
          model: 'models/' + m.model.replace(/^models\//, ''),
          content: { parts: [{ text }] },
        })),
      },
      signal,
    );
    rows = r.embeddings?.map((item: any) => item.values);
  } else {
    const r = await request(
      m,
      key,
      endpoint(m, '/embeddings'),
      { model: m.model, input, encoding_format: 'float' },
      signal,
    );
    rows = r.data?.sort((a: any, b: any) => a.index - b.index).map((item: any) => item.embedding);
  }
  if (
    !Array.isArray(rows) ||
    rows.length !== input.length ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        !row.length ||
        row.length !== rows[0].length ||
        !row.every(Number.isFinite) ||
        !row.some(Boolean),
    )
  )
    throw new EngineError('Vetores ausentes ou incompatíveis.');
  return rows;
}
export async function probe(m: Engine, key: string, cap?: Cap | 'stt' | 'tts' | 'realtime') {
  const kind = cap || m.caps[0];
  if (kind === 'decision' || m.caps.includes('decision'))
    throw new EngineError('Teste de decisão estruturada indisponível.');
  if (kind === 'embedding') return (await vectors(m, key, ['Teste em português.']))[0].length + ' dimensões';
  if (kind === 'tts') {
    await synthesize(m, key, 'Teste de voz.');
    return 'Áudio recebido';
  }
  if (kind === 'stt') {
    await transcribe(m, key, wav(Buffer.alloc(32000), 16000));
    return 'Transcrição aceita';
  }
  if (kind === 'audio' || kind === 'realtime') throw new EngineError('Selecione o modo de áudio.');
  const content =
    kind === 'vision'
      ? [
          { type: 'text', text: 'Descreva esta imagem.' },
          {
            type: 'image_url',
            image_url: {
              url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a3sAAAAASUVORK5CYII=',
            },
          },
        ]
      : kind === 'tools'
        ? 'Chame ui_list_windows sem argumentos.'
        : 'Responda apenas OK.';
  const out = await chat(m, key, {
    messages: [{ role: 'user', content }],
    maxTokens: 256,
    directAnswer: true,
    desktopTools: kind === 'tools',
  });
  if (kind === 'tools' && out.toolCall?.name !== 'ui_list_windows')
    throw new EngineError('Chamada de ferramenta não confirmada.');
  return 'Resposta recebida';
}
