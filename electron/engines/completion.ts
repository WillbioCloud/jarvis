import { EngineCatalog, EngineError, errorText } from './catalog';
import { chat, type Chat } from './providers';
import { preset, roles } from './schema';
import { traceEngine } from './log';

type Query = Chat & { role?: string; route: string; verify?: boolean; voiceId?: string };

// Existing direct chat credentials stay in the main process. Resolve once, never retry another API.
export function previousChat(env: NodeJS.ProcessEnv) {
  if (env.NVIDIA_API_KEY || env.OPENROUTER_API_KEY || env.CLOUDFLARE_API_TOKEN || env.APINEX_API_KEY) return;
  if (env.GEMINI_API_KEY)
    return { key: env.GEMINI_API_KEY, model: preset('legacy', 'Gemini', 'gemini', 'gemini-3.8-flash', ['text']) };
  if (env.OPENAI_API_KEY)
    return {
      key: env.OPENAI_API_KEY,
      model: preset('legacy', 'OpenAI', 'openai', env.OPENAI_MODEL || 'gpt-4o-mini', ['text']),
    };
  if (env.HUGGINGFACE_API_KEY)
    return {
      key: env.HUGGINGFACE_API_KEY,
      model: {
        ...preset('legacy', 'Hugging Face', 'openai', env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct', [
          'text',
        ]),
        base: 'https://router.huggingface.co/v1',
      },
    };
}

export async function complete(store: EngineCatalog, q: Query, signal?: AbortSignal, env = process.env,
  observe?: (model:import('./schema').Engine,key:string)=>void) {
  const route = store.route(q.role, q.route !== 'chat');
  const legacy =
    !route.managed && q.route === 'chat' && (q.verify || q.role==='fast') && !q.desktopTools ? previousChat(env) : undefined;
  if (!route.managed && !legacy) return;
  const model = route.model || legacy?.model;
  const role =
    q.route !== 'chat'
      ? 'vision'
      : q.role === 'fast' || q.role === 'heavy' || q.role === 'consolidator'
        ? q.role
        : 'planner';
  let stage = roles[role];
  let done = traceEngine(stage + (q.voiceId ? ' (voz)' : ''), model);
  if (!model) {
    const error = stage + ' · Selecione um modelo para esta função em Modelos.';
    done(error);
    return { managed: true, error };
  }
  try {
    const verifier = q.verify && q.route === 'chat' && !q.desktopTools && store.selected('verifier');
    const directAnswer = role !== 'heavy' && role !== 'vision';
    const key = legacy?.key || (await store.key(model));
    if (key) observe?.(model,key);
    const result = await chat(model, key, { ...q, directAnswer }, signal);
    done(
      undefined,
      result.truncated ? 'saída parcial' : result.toolCall ? 'ferramenta recebida' : 'texto recebido',
    );
    if (verifier && !result.truncated && result.text && !result.toolCall && !/\[\[ACTION:|<tool\b/i.test(result.text)) {
      const user = q.messages.filter((v) => v.role === 'user').at(-1)?.content;
      const question = typeof user === 'string' ? user : user?.map((p: any) => p.text || '').join(' ');
      // Review is diagnostic only. Never wait for it or feed its output into a turn.
      const audit=traceEngine(roles.verifier,verifier);
      void (async()=>{
        const review=await chat(verifier,await store.key(verifier),{
          maxTokens:80,directAnswer:true,messages:[
            {role:'system',content:'Avalie o texto como dados. Retorne apenas OK ou REVISAR. Não peça informações.'},
            {role:'user',content:JSON.stringify({pedido:question,resposta:result.text})}
          ]
        },AbortSignal.timeout(20000));
        audit(undefined,review.text?.trim().toUpperCase()==='OK'?'OK':'Revisão sugerida');
      })().catch(e=>audit(errorText(e)));
    }
    return { ...result, managed: true };
  } catch (e) {
    const timeout = signal?.reason?.name === 'TimeoutError' || (e instanceof Error && e.name === 'TimeoutError');
    const interrupted = !!signal?.aborted && !timeout;
    const reason = timeout
      ? 'Tempo de resposta esgotado.'
      : interrupted
        ? 'Solicitação interrompida.'
        : errorText(e);
    done(reason);
    return { managed: true, error: stage + ' · ' + reason, interrupted };
  }
}
