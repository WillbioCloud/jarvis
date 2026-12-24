import test from 'node:test';
import './geminiConversation.test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import { discover } from '../../electron/engines/discovery';
import { connections } from '../../electron/engines/schema';
import { EngineCatalog } from '../../electron/engines/catalog';
import { chooseNext } from '../../electron/engines/decision';
import { traceCommand } from '../../electron/engines/log';
import { complete } from '../../electron/engines/completion';
import { defaults, initial, preset, supports, warning } from '../../electron/engines/schema';
import { chat, probe, transcribe, synthesize } from '../../electron/engines/providers';
import { MemoryIndex, benchmark, compatibility, download } from '../../electron/engines/semantic';
import { liveSession } from '../../electron/engines/realtime';
import { hybridMemory } from '../../src/services/hybridMemory';

import { vocabularySource } from '../../electron/engines/vocabulary';

test('Whisper vocabulary is dynamic, bounded and respects consent at dispatch',async t=>{
  let allowed=false, scans=0;
  const names=vocabularySource(()=>allowed,async()=>Array.from({length:80},(_,i)=>({name:'Aplicativo '+i})),
    async()=>{scans++;return ['Claude - Meu navegador','secret token=abc','<command>','login@empresa.com']});
  let prompt='';
  t.mock.method(globalThis,'fetch',async(_:string,options:RequestInit)=>{
    prompt=String((options.body as FormData).get('prompt'));
    return json({text:'oi'});
  });
  const whisper={...gemma,provider:'openai' as const,model:'whisper-large-v3'};
  await transcribe(whisper,'',Buffer.alloc(100),names);
  assert.match(prompt,/Aplicativo 0/);
  assert.equal(scans,0);
  assert.equal(await names(true),'');
  allowed=true;
  await transcribe(whisper,'',Buffer.alloc(100),names);
  assert.match(prompt,/Claude/);
  assert.doesNotMatch(prompt,/secret|command|empresa/);
  assert.ok(prompt.length<=410);
  const revoked=vocabularySource(()=>allowed,async()=>[{name:'App'}],async()=>{allowed=false;return ['Privado']});
  assert.equal(await revoked(true),'');
});

const [gemma, nemo, free, gemini, gpt] = initial;
const fakeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s: string) => Buffer.from('mock-' + s.split('').reverse().join('')),
  decryptStringAsync: async (b: Buffer) => ({
    result: b.toString().slice(5).split('').reverse().join(''),
    shouldReEncrypt: false,
  }),
};
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, c: new EngineCatalog(dir, fakeStorage) };
}
const llm = preset('', 'Teste', 'local', 'modelo', ['text', 'tools', 'vision']);
const json = (value: unknown) => Response.json(value);

const router = connections.find(p => p.name === 'OpenRouter')!;
const streamingIds = [
  'inworld/inworld-stt-1.5-realtime:free',
  'inworld/inworld-tts-2-flash-realtime:free',
  'inworld/inworld-tts-2-realtime:free',
];

test('OpenRouter · ID manual libera STT e exige voz para TTS gratuito e preserva funções e voz', async t => {
  const {dir,c} = setup(t);
  t.mock.method(globalThis, 'fetch', () => { throw Error('cadastro é local'); });
  await c.save(llm);
  c.assign({planner:c.view().models.at(-1)!.id,stt:'groq',tts:'profiles'});
  const before = c.view();
  for(const model of streamingIds)
    await c.save({...router, id:'', name:model, model, caps:['text','tools'], audio:['realtime']});
  const saved = new EngineCatalog(dir, fakeStorage).view();
  assert.deepEqual(saved.choices, before.choices);
  assert.equal(JSON.stringify(saved.models.slice(0,before.models.length)), JSON.stringify(before.models));
  for(const [i,m] of saved.models.slice(-3).entries()) {
    assert.deepEqual(m.caps,['audio']);
    assert.deepEqual(m.audio,[i ? 'tts':'stt']);
    assert.equal(m.audioProtocol,i ? 'inworld_tts':'inworld_stt');
    for(const role of ['stt','tts','planner','realtime'] as const)
      assert.equal(supports(m,role),i===0 && role==='stt');
    assert.equal(supports({...m, model:m.model.replace(':free','')},'stt'),i===0);
    assert(!supports({...m,voice:'Dennis',model:m.model+':free'},i?'tts':'stt'));
    if (i) {
      assert(supports({...m,voice:'Dennis'},'tts'));
      assert(!supports({...m,voice:'clone:fish.mp3'},'tts'));
      assert(supports({...m,voice:'Dennis',model:m.model.replace(':free','')},'tts'));
    }
  }
  await c.save({...llm,model:streamingIds[0]});
  assert(supports(c.view().models.at(-1)!, 'planner'));
});

test('OpenRouter · quatro catálogos GET, deduplicação, modalidades V2 e falha parcial', async t => {
  const {c}=setup(t);
  const requests:string[]=[];
  let denied=false;
  t.mock.method(globalThis,'fetch',async(url:string, opts: RequestInit)=>{
    assert.equal(opts.method,'GET');
    const path=url.replace('https://openrouter.ai/api/','');
    requests.push(path);
    if (path==='v1/models?output_modalities=all') return json({data:[
      {id:'chat',architecture:{output_modalities:['text']},supported_parameters:['tools']},
      {id:'speech'}, {id:streamingIds[0],architecture:{output_modalities:['text']}},
    ]});
    if (path==='v1/audio/speech/models') return json({data:[{id:'speech'}]});
    if (path==='v1/audio/transcriptions/models') return json({data:[{id:'transcription'}]});
    if (path==='alpha/realtime/models' && !denied) return json({data:[
      ...streamingIds.map(id=>({id})),
      {id:'another',endpoints:[{event_schema:'inworld_stt'}]},
      {id:'duplex',input_modalities:[{type:'audio'}],output_modalities:[{type:'audio'}]},
    ]});
    return new Response(null,{status:401});
  });
  const rows=await discover(c,router);
  assert.equal(new Set(requests).size,4);
  assert.equal(rows.length,8);
  const row=(id:string)=>rows.find(m=>m.id===id)!;
  assert.deepEqual(row('chat').caps,['text','tools']);
  assert.deepEqual(row('speech').audio,['tts']);
  assert.deepEqual(row('transcription').audio,['stt']);
  assert.deepEqual(row('duplex').audio,['realtime']);
  assert.deepEqual(row('another').audio,['stt']);
  assert.deepEqual(streamingIds.map(id=>row(id).audio),[['stt'],['tts'],['tts']]);
  denied=true;
  assert.equal((await discover(c,router)).length,4);
  requests.length=0;
  await discover(c,router,true);
  assert.deepEqual(requests,['v1/models?output_modalities=all']);
});

async function decisionFixture(t: test.TestContext) {
  const { c } = setup(t);
  await c.save(llm);
  const chat = c.view().models.at(-1)!.id;
  const nim = connections.find(p => p.name === 'NVIDIA NIM')!;
  await c.save({ ...llm, ...nim, model: 'simulated', caps: ['decision'] });
  const decision = c.view().models.at(-1)!.id;
  assert.throws(() => c.assign({ decision: chat }));
  assert.throws(() => c.assign({ fast: decision }));
  c.assign({ fast: chat, heavy: chat, vision: chat, planner: chat, decision });
  t.mock.method(c, 'key', async () => 'fixture-only');
  return c;
}

function choice(choice: string, confidence = 0.95) {
  const labels = ['fast', 'heavy', 'planner', 'vision', 'execution', 'defer'];
  const probabilities = Object.fromEntries(labels.map(k => [k, k === choice ? confidence : (1-confidence)/5]));
  return { type: 'choice', choice, probabilities, confidence };
}

test('System One routes text without sending history, chat messages or credentials to logs', async t => {
  const c = await decisionFixture(t);
  const logs: string[] = [];
  t.mock.method(console, 'info', (line: string) => logs.push(line));
  const calls: {url: string; options: RequestInit}[] = [];
  let answer: unknown;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({ url, options });
    return json({ answers: { route: answer } });
  });
  const signal = new AbortController().signal;
  for (const [goal, role] of [
    ['Qual a capital da França?', 'fast'],
    ['Compare a complexidade de três algoritmos de ordenação', 'heavy'],
    ['Planeje uma migração por etapas', 'planner'],
    ['O que aparece nesta janela?', 'vision'],
    ['Abra o navegador', 'execution'],
  ]) {
    answer = choice(role);
    assert.equal(await chooseNext(c, goal, signal), role);
    const {url, options} = calls.at(-1)!;
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/systemone');
    assert.equal(options.method, 'POST');
    const body = JSON.parse(String(options.body));
    assert.deepEqual(Object.keys(body).sort(), ['model', 'questions', 'state']);
    assert.equal(body.state, goal);
    assert.equal(body.questions.route.type, 'choice');
    assert.ok(Object.hasOwn(body.questions.route.criteria, role));
    assert.ok(!logs.join('').includes(goal));
  }
  assert.ok(!logs.join('').includes('fixture-only'));
  assert.equal(calls.length, 5);
  const prompt = 'Explique a teoria das cores';
  for (answer of [null, choice('unknown'), choice('heavy', 0.55), choice('defer'),
    {...choice('fast'), type: 'score'}, {...choice('heavy'), confidence: 0.99},
    {...choice('fast'), probabilities: { fast: 0.95 }}]) {
    assert.equal(await chooseNext(c, prompt, signal), undefined);
  }
  answer = choice('fast');
  c.assign({ decision: c.selected('decision')!.id });
  assert.equal(await chooseNext(c, prompt, signal), undefined);
  const count = calls.length;
  for (const text of ['Oi', 'Muito obrigado!', 'A senha é privada'])
    assert.equal(await chooseNext(c, text, signal), undefined);
  c.assign({});
  assert.equal(await chooseNext(c, prompt, signal), undefined);
  assert.equal(calls.length, count);
});

test('decision selects an existing answer model and preserves independent verification', async t => {
  const c = await decisionFixture(t);
  const choices = c.view().choices;
  for (const role of ['fast', 'planner', 'heavy', 'verifier'] as const) {
    await c.save({ ...llm, model: role });
    choices[role] = c.view().models.at(-1)!.id;
  }
  c.assign(choices);
  const calls: string[] = [];
  let next = 'fast';
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const { model } = JSON.parse(String(opts.body));
    calls.push(model);
    if (url.endsWith('/systemone')) return json({model, answers: {route: choice(next)}});
    return json({choices: [{message: {content: model === 'verifier' ? 'OK' : 'Resposta'}}]});
  });
  const goal = 'Explique a teoria das cores';
  for (next of ['fast', 'planner', 'heavy']) {
    const role = await chooseNext(c, goal, new AbortController().signal);
    const result = await complete(c, {
      route: 'chat', role, verify: true, messages: [{role: 'user', content: goal}], maxTokens: 100,
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(result && 'text' in result && result.text === 'Resposta');
    assert.deepEqual(calls.splice(0), ['simulated', next, 'verifier']);
  }
});

test('System One fails closed on preview denial and timeout, with no retry', async t => {
  const goal = 'Analise este problema de lógica';
  const signal = new AbortController().signal;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    if (++calls === 1) return new Response(null, {status: 403});
    return new Promise((_resolve, reject) => {
      opts.signal!.addEventListener('abort', () => reject(opts.signal!.reason), { once: true });
    });
  });
  const denied = await decisionFixture(t);
  assert.equal(await chooseNext(denied, goal, signal), undefined);
  assert.equal(await chooseNext(denied, goal, signal), undefined);
  assert.equal(calls, 1);
  const timer = setTimeout(() => {}, 3000);
  try {
    assert.equal(await chooseNext(await decisionFixture(t), goal, signal), undefined);
    assert.equal(calls, 2);
  } finally {
    clearTimeout(timer);
  }
});

test('structured decision survives edits without chat roles or chat probes', async (t) => {
  const { dir, c } = setup(t);
  const nim = connections.find((p) => p.name === 'NVIDIA NIM')!;
  const model = 'nvidia/nemotron-3.5-decision-8b';
  assert.ok(!c.view().models.some((m) => m.model === model));
  await c.save({ ...llm, ...nim, model, caps: ['decision'] });
  const saved = c.view().models.at(-1)!;
  await c.save({ ...saved, name: 'Decisão NIM' });
  const edited = new EngineCatalog(dir, fakeStorage).view().models.find(m => m.id === saved.id)!;
  assert.equal(edited.name, 'Decisão NIM');
  assert.deepEqual(edited.caps, ['decision']);
  assert.equal(supports(edited, 'fast'), false);
  assert.equal(supports(edited, 'planner'), false);
  assert.equal(supports(edited, 'decision'), true);
  assert.equal(supports({...edited, base: defaults.openai}, 'decision'), false);
  await assert.rejects(chat(edited, '', { messages: [], maxTokens: 1 }), /incompatível com chat/);
  await assert.rejects(c.save({ ...edited, caps: ['decision', 'text'] }));
  await assert.rejects(probe(edited, '', 'decision'), /decisão estruturada/);
});

test('shared provider secret survives reload and cannot follow a changed URL or protocol', async (t) => {
  const { dir, c } = setup(t);
  const nim = connections.find((p) => p.name === 'NVIDIA NIM')!;
  await c.saveConnection({ ...nim, key: 'provider-key' });
  for (const model of ['one', 'two']) await c.save({ ...llm, ...nim, name: 'N'.repeat(95), model });
  const reload = new EngineCatalog(dir, fakeStorage);
  const [a, b] = reload.view().models.slice(-2);
  assert.equal(await reload.key(a), 'provider-key');
  assert.equal(await reload.key(b), 'provider-key');
  assert.ok(!JSON.stringify(reload.view()).includes('provider-key'));
  assert.ok(!readFileSync(join(dir, 'engines.json'), 'utf8').includes('provider-key'));
  assert.equal(await reload.connectionKey({ ...nim, base: nim.base + '/other' }), '');
  assert.equal(await reload.connectionKey({ ...nim, provider: 'gemini' }), '');
  await reload.save({ ...a, key: 'override' });
  await reload.saveConnection({ ...nim, key: 'replacement' });
  assert.equal(await reload.key(a), 'override');
  assert.equal(await reload.key(b), 'replacement');
  await reload.saveConnection({ ...nim, clearKey: true });
  assert.equal(await reload.key(b), '');
  const env = new EngineCatalog(dir, fakeStorage, { NVIDIA_API_KEY: 'env-key' });
  assert.equal(await env.key(b), 'env-key');
  assert.equal(await env.connectionKey({ ...nim, base: 'https://another.example/v1' }), '');
});

test('provider discovery reads metadata, protects secrets, restricts URLs and only uses GET', async (t) => {
  const { c } = setup(t);
  const custom = { provider: 'openai' as const, base: 'https://example.org/api/v1', name: 'Empresa' };
  await c.saveConnection({ ...custom, key: 'abc-private' });
  assert.ok(c.view().connections?.some((p) => p.name === custom.name));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls++;
    assert.equal(url, custom.base + '/models');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
    assert.equal((opts.headers as Record<string, string>).Authorization, 'Bearer abc-private');
    return json({
      data: [
        {
          id: 'lab/test',
          name: 'Texto',
          architecture: { input_modalities: ['image'], output_modalities: ['text'] },
          supported_parameters: ['tools'],
          context_length: 16384,
          top_provider: { max_completion_tokens: 512 },
        },
        { id: 'lab/test2', owned_by: 'lab' },
        { id: 'lab/test2' },
        { id: '../other' },
        { id: 'abc-private' },
      ],
    });
  });
  const rows = await discover(c, custom);
  assert.deepEqual(
    rows.map((m) => m.id),
    ['lab/test', 'lab/test2'],
  );
  assert.deepEqual(rows[0].caps, ['text', 'tools', 'vision']);
  assert.equal(rows[0].maxOutput, 512);
  assert.equal(rows[0].contextWindow, 16384);
  assert.deepEqual(rows[1].caps, []);
  for (const base of ['http://unsafe.example', 'https://example.org?key=secret', 'https://test:pass@example.org'])
    await assert.rejects(() => discover(c, { ...custom, base }));
  assert.equal(calls, 1);
  await c.saveConnection(custom, true);
  assert.equal(await c.connectionKey(custom), '');
});

test('Gemini follows page tokens on same host, Ollama uses tags and authorization errors omit raw bodies', async (t) => {
  const { c } = setup(t);
  const gem = { name: 'Gemini', provider: 'gemini' as const, base: defaults.gemini, key: 'secret-1' };
  let pages = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    if (url === defaults.ollama + '/api/tags') return json({ models: [{ model: 'test:q4' }] });
    if (url.startsWith(gem.base + '/models?')) {
      pages++;
      assert.equal((opts.headers as Record<string, string>)['x-goog-api-key'], gem.key);
      if (!new URL(url).searchParams.has('pageToken'))
        return json({
          models: [{ name: 'models/first', supportedGenerationMethods: ['generateContent'] }],
          nextPageToken: 'A=B',
        });
      assert.equal(new URL(url).searchParams.get('pageToken'), 'A=B');
      return json({ models: [{ name: 'models/second', supportedGenerationMethods: ['embedContent'] }] });
    }
    return new Response('unsafe raw body', { status: 401 });
  });
  assert.deepEqual(
    (await discover(c, gem)).map((m) => [m.id, m.caps]),
    [
      ['first', ['text']],
      ['second', ['embedding']],
    ],
  );
  assert.equal(pages, 2);
  assert.equal((await discover(c, { provider: 'ollama', name: 'local', base: defaults.ollama }))[0].id, 'test:q4');
  await assert.rejects(
    () => discover(c, connections[0]),
    (e) => String(e).includes('401') && !String(e).includes('unsafe'),
  );
});

test('catalog saves only ciphertext and drops credentials on endpoint change', async (t) => {
  const { c, dir } = setup(t);
  await c.save({ ...llm, key: 'private-key' });
  const saved = c.view().models.at(-1)!;
  assert.equal(saved.hasKey, true);
  assert.equal(await new EngineCatalog(dir, fakeStorage).key(saved), 'private-key');
  assert.ok(!JSON.stringify(c.view()).includes('private-key'));
  assert.ok(!readFileSync(join(dir, 'engines.json'), 'utf8').includes('private-key'));
  await c.save({ ...saved, base: 'http://localhost:8800/v1' });
  assert.equal(await c.key(saved), '');
  await assert.rejects(() => c.save({ ...saved, base: 'https://example.org' }));
  await assert.rejects(() => c.save({ ...saved, model: 'remote:cloud' }));
  c.remove(saved.id);
  assert.equal(c.view().models.length, initial.length);
});

test('roles validate capabilities and inheritance, including after edits', async (t) => {
  const { c } = setup(t);
  await c.save(llm);
  const model = c.view().models.at(-1)!;
  c.assign({ planner: model.id, fast: '@planner', verifier: '@fast', vision: '@planner', tts: 'builtin' });
  assert.equal(c.route('fast').model?.id, model.id);
  assert.equal(c.route('heavy').model?.id, model.id);
  assert.equal(c.route('consolidator').model?.id, model.id);
  assert.equal(c.route('', true).model?.id, model.id);
  assert.throws(() => c.assign({ fast: '@planner', planner: '@fast' }));
  assert.throws(() => c.assign({ stt: model.id }));
  await assert.rejects(() => c.save({ ...model, caps: ['text'] }));
  assert.throws(() => c.remove(model.id));
  assert.equal(supports(gpt, 'tts'), false);
  assert.equal(supports({ ...gpt, model: 'unknown' }, 'realtime'), false);
  assert.equal(supports({ ...gemini, base: 'https://bad.invalid' }, 'realtime'), false);
});

test('saved roles migrate once and heavy, verifier and consolidation are independent', (t) => {
  const { c } = setup(t);
  c.migrate({ planner: 'nim:fixture', heavy: 'test-heavy', consolidator: 'test-verify' }, 'groq', 'pocket');
  c.migrate({}, 'local', 'profiles');
  assert.equal(c.view().choices.stt, 'groq');
  assert.equal(c.view().choices.tts, 'builtin');
  assert.equal(c.route('router').previous, 'nim:fixture');
  assert.equal(c.route('heavy').previous, 'test-heavy');
  assert.equal(c.route('consolidator').previous, 'test-verify');
  assert.equal(c.route('verifier').previous, undefined);
});
test('remote memory requires endpoint-specific approval even via inheritance', async (t) => {
  const { c } = setup(t);
  assert.equal(c.selected('embedding'), undefined);
  assert.match(warning(free), /registra/);
  assert.throws(() => c.assign({ embedding: free.id }));
  c.assign({ embedding: free.id }, free.id);
  await assert.rejects(() => c.save({ ...free, base: 'https://elsewhere.invalid' }));
  c.assign({ embedding: gemma.id });
  assert.equal(c.view().approved, undefined);
  await c.save({ ...free, caps: ['embedding', 'text'] });
  assert.throws(() => c.assign({ embedding: '@fast', fast: free.id }));
});

test('chat uses only selected models and rejects failures without paid fallback', async (t) => {
  const { c } = setup(t);
  await c.save(llm);
  const m = c.view().models.at(-1)!;
  c.assign({ planner: m.id, fast: '@planner', verifier: '@fast' });
  const calls: string[] = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    if (fail) return new Response('sensitive', { status: 429 });
    return json({ choices: [{ message: { content: calls.length === 1 ? 'Resposta' : 'OK' } }] });
  });
  const q = {
    route: 'chat',
    role: 'fast',
    verify: true,
    messages: [{ role: 'user', content: 'pergunta' }],
    maxTokens: 100,
  };
  const r = await complete(c, q);
  assert.ok(r && 'text' in r && r.text === 'Resposta');
  await new Promise<void>(r=>setImmediate(r));
  assert.deepEqual(calls, Array(2).fill(defaults.local + '/chat/completions'));
  fail = true;
  const error = await complete(c, q, undefined, { OPENAI_API_KEY: 'fake' } as NodeJS.ProcessEnv);
  assert.ok(
    error?.managed && 'error' in error && error.error?.includes('429') && !error.error.includes('sensitive'),
  );
  assert.equal(calls.length, 3);
  await complete(c, { ...q, route: 'vision' });
  assert.equal(calls.length, 3);
});

test('NVIDIA · resposta rápida, verificador e mensagens como no canal de voz', async (t) => {
  const { c } = setup(t);
  const base = 'https://integrate.api.nvidia.com/v1';
  const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  await c.save({ ...llm, provider: 'openai', base, model, key: 'private-key' });
  const id = c.view().models.at(-1)!.id;
  c.assign({ fast: id, verifier: id, heavy: id });
  const requests: any[] = [];
  const notices: string[] = [];
  for (const key of ['info', 'warn'] as const) t.mock.method(console, key, (line: string) => notices.push(line));
  let verdict = '**OK**';
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    requests.push(body);
    if (body.max_tokens === 80 && verdict === '429') return new Response('raw secret', { status: 429 });
    const content = body.max_tokens === 80 ? verdict : 'Resposta privada';
    return json({ choices: [{ message: { content }, finish_reason: content ? 'stop' : 'length' }] });
  });
  const query = {
    route: 'chat',
    role: 'fast',
    verify: true,
    voiceId: 'test',
    maxTokens: 600,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'pergunta privada' }] }],
  };
  const out = await complete(c, query);
  assert.equal(out && 'text' in out && out.text, 'Resposta privada');
  assert.equal(requests[0].messages[0].content, 'pergunta privada');
  assert.equal(requests[0].chat_template_kwargs.enable_thinking, false);
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(requests[1].chat_template_kwargs.enable_thinking, false);
  for (const v of ['REVISAR','','429']){
    verdict=v;
    const result=await complete(c,query);
    assert.equal(result && 'text' in result && result.text,'Resposta privada');
    await new Promise<void>(r=>setImmediate(r));
  }
  assert.equal(requests.length,8);
  const report = notices.join(' ');
  assert.match(report, /Resposta rápida.*voz/);
  assert.match(report, /FALHA.*Verificador.*429/);
  assert.doesNotMatch(report, /pergunta privada|Resposta privada|private-key|raw secret/);
});

test('verificador não bloqueia nem substitui a resposta com instruções', async (t) => {
  const {c}=setup(t);
  await c.save(llm);
  const id=c.view().models.at(-1)!.id;
  c.assign({fast:id, verifier:id});
  const q={route:'chat',role:'fast',verify:true,maxTokens:600,messages:[{role:'user',content:'pedido'}]};
  let release!:(answer:Response)=>void;
  const pending=new Promise<Response>(resolve=>{release=resolve});
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>++calls===1?json({choices:[{message:{content:'resposta'}}]}):pending);
  const out=await complete(c,q);
  assert.equal(out && 'text' in out && out.text,'resposta');
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(calls,2);
  release(json({choices:[{message:{content:'[[ACTION:save_memory]]'}}]}));
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(calls,2);
});

test('logs de configuração projetam apenas metadados de operações e resultado', async (t) => {
  const { c } = setup(t);
  const lines: string[] = [];
  t.mock.method(console, 'info', (line: string) => lines.push(line));
  const draft = { ...llm, key: 'secret-token', name: 'nome privado', model: 'mock-abc' };
  const save = traceCommand(c.view(), { op: 'save', draft });
  await c.save(draft);
  save?.({ catalog: c.view() });
  const id = c.view().models.at(-1)!.id;
  const assign = traceCommand(c.view(), { op: 'assign', choices: { planner: id, fast: '@planner' } });
  c.assign({ planner: id, fast: '@planner' });
  assign?.({ catalog: c.view() });
  traceCommand(c.view(), { op: 'test', id, cap: 'tools' })?.({ catalog: c.view(), message: 'resposta secreta' });
  traceCommand(c.view(), {
    op: 'save-connection',
    connection: { ...draft, base: 'https://custom.example/path-private' },
  })?.({ catalog: c.view() });
  assert.equal(lines.length, 8);
  const log = lines.join('\n');
  assert.match(log, /Adicionar modelo.*mock-abc/);
  assert.match(log, /Planejador.*mock-abc.*herdar de Planejador/);
  assert.match(log, /Testar.*Ferramentas/);
  assert.doesNotMatch(log, /secret-token|nome privado|resposta secreta|path-private/);
});

test('Gemini multimodal and tools, OpenAI-compatible STT and TTS', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(opts.redirect, 'error');
    if (url.includes('generateContent')) {
      assert.equal((opts.headers as any)['x-goog-api-key'], 'stub');
      assert.ok(!url.includes('stub'));
      const body = JSON.parse(String(opts.body));
      if (body.tools)
        return json({
          candidates: [{ content: { parts: [{ functionCall: { name: 'ui_list_windows', args: {} } }] } }],
        });
      assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png');
      return json({ candidates: [{ content: { parts: [{ text: 'foto' }] } }] });
    }
    if (url.endsWith('transcriptions')) {
      assert.ok(opts.body instanceof FormData);
      return json({ text: 'Bom dia' });
    }
    assert.ok(url.endsWith('speech'));
    return new Response('RIFF', { headers: { 'content-type': 'audio/wav' } });
  });
  const google = preset('test', 'Google', 'gemini', 'test', ['vision', 'tools']);
  assert.ok(await probe(google, 'stub', 'vision'));
  assert.ok(await probe(google, 'stub', 'tools'));
  assert.equal(await transcribe(llm, '', Buffer.alloc(100)), 'Bom dia');
  assert.equal((await synthesize(llm, '', 'Oi')).mimeType, 'audio/wav');
});

test('CPU index updates changes, rebuilds after switching, never pulls on search, fails closed', async (t) => {
  const index = new MemoryIndex();
  const data = {
    vault: 'owner',
    query: 'veículo',
    rows: [
      { id: 'a', text: 'carro' },
      { id: 'b', text: 'chá' },
    ],
  };
  const original = structuredClone(data);
  const calls: any[] = [];
  let broken = false;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const body = JSON.parse(String(opts.body));
    calls.push({ url, ...body });
    return json({
      embeddings: broken ? [] : body.input.map((s: string) => (s.includes('chá') ? [0, 1] : [1, 0])),
    });
  });
  assert.deepEqual(await index.search(gemma, '', data), [{ id: 'a', score: 1 }]);
  await index.search(gemma, '', data);
  assert.equal(calls.length, 3);
  assert.deepEqual(data, original);
  data.rows[1].text = 'novo';
  await index.search(gemma, '', data);
  assert.equal(calls[3].input.length, 1);
  await index.search(nemo, '', data);
  assert.equal(calls[5].input.length, 2);
  assert.equal(calls[6].input[0], 'query: veículo');
  assert.ok(calls.every((r) => r.url.endsWith('/api/embed') && r.options.num_gpu === 0));
  broken = true;
  assert.deepEqual(await index.search(gemma, '', data), []);
});

test('keyword ranking survives embedding failure, biometric facts stay out of vectors', async (t) => {
  const api = {
    engineSearch: async (data: any) => {
      assert.deepEqual(
        data.rows.map((r: any) => r.id),
        ['a', 'b'],
      );
      return [{ id: 'b', score: 0.8 }];
    },
  };
  const original = globalThis.window;
  Object.assign(globalThis, { window: { electronAPI: api } });
  t.after(() => Object.assign(globalThis, { window: original }));
  const facts = [
    { k: 'a', v: 'carro', t: 1, w: 1 },
    { k: 'b', v: 'automóvel', t: 1, w: 1 },
    { k: 'c', v: 'voz', t: 1, w: 1, c: 'biometria' as const },
  ];
  assert.deepEqual(
    (await hybridMemory(facts, 'carro', [facts[0]])).map((a) => a.k),
    ['a', 'b'],
  );
  api.engineSearch = async () => {
    throw Error();
  };
  assert.deepEqual(await hybridMemory(facts, 'carro', [facts[0]]), [facts[0]]);
});

test('API errors and slow indexing preserve the original keyword order', async (t) => {
  const original = globalThis.window;
  const facts = [{ k: 'a', v: 'carro', t: 1, w: 1 }];
  const api = { engineSearch: () => new Promise<[]>(() => {}) };
  Object.assign(globalThis, { window: { electronAPI: api } });
  t.after(() => Object.assign(globalThis, { window: original }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = hybridMemory(facts, 'carro', facts);
  t.mock.timers.tick(2501);
  assert.deepEqual(await result, facts);
});

test('only explicit pull downloads, synthetic benchmark and vector divergence', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls.push(url);
    if (url.endsWith('/ps'))
      return json({ models: [gemma, nemo].map((m) => ({ name: m.model, size: 1048576, size_vram: 0 })) });
    const body = JSON.parse(String(opts.body));
    if (url.endsWith('/pull')) return json({ status: 'success' });
    if (url.endsWith('/embeddings'))
      return json({ data: body.input.map((_: string, index: number) => ({ index, embedding: [0, 1] })) });
    return json({ embeddings: body.input.map(() => [1, 0]) });
  });
  assert.match(await benchmark(initial), /1 MiB/);
  assert.match(await compatibility(initial, free, 'mock'), /divergência/);
  assert.equal(calls.filter((x) => x.endsWith('/pull')).length, 0);
  await download(gemma);
  assert.ok(calls.at(-1)?.endsWith('/pull'));
  await assert.rejects(download(free));
});

test('Gemini · catálogo e ID manual distinguem conversa, transcrição e tradução',async t=>{
  const {c}=setup(t);
  c.assign({realtime:gemini.id,stt:'builtin',tts:'profiles'});
  const original=c.view().choices;
  const rows=[
    {name:'models/gemini-4-live',supportedGenerationMethods:['bidiGenerateContent']},
    {name:'models/gemini-transcribe-live-1',supportedGenerationMethods:['bidiGenerateContent']},
    {name:'models/gemini-4-live-translate',supportedGenerationMethods:['bidiGenerateContent']},
    {name:'models/gemini-3.8-live-extended-thinking'},
    {name:'models/gemini-live-unknown'},
    {name:'models/test-stream',supportedActions:['bidiGenerateContent'],inputModalities:['AUDIO'],outputModalities:['TEXT']},
  ];
  t.mock.method(globalThis,'fetch',async()=>json({models:rows}));
  const list=await discover(c,{provider:'gemini',name:'Gemini',base:defaults.gemini,key:'mock'});
  const expected=['gemini_live','gemini_transcribe','gemini_translate','gemini_bidi_pending','gemini_pending','gemini_transcribe'];
  for(const [i,row] of rows.entries()){
    const found=list.find(item=>'models/'+item.id===row.name)!;
    assert.equal(found.audioProtocol,expected[i]);
    assert.deepEqual(found.caps,['audio']);
    await c.save({...gemini,id:'',model:row.name,caps:[],audio:undefined,
      audioProtocol:found.id==='test-stream'?found.audioProtocol:undefined});
    const saved=c.view().models.at(-1)!;
    assert.equal(saved.model,found.id);
    assert.equal(saved.audioProtocol,found.audioProtocol);
    assert.deepEqual(saved.audio,found.audio);
    assert.equal(supports(saved,'realtime'),i===0);
    for(const role of ['stt','tts','planner','fast'] as const) assert.equal(supports(saved,role),false);
    if(i>0) assert.throws(()=>c.assign({realtime:saved.id}));
  }
  assert.deepEqual(c.view().choices,original);
  const four=c.view().models.find(m=>m.model==='gemini-4-live')!;
  c.assign({...original,realtime:four.id});
  assert.equal(c.selected('realtime')?.model,'gemini-4-live');
  assert.equal(c.view().choices.tts,'profiles');
});
for (const m of [gpt, gemini, {...gemini,name:'Gemini 4 Live',model:'gemini-4-live'}])
  test('WebSocket input, output, transcript and cancellation · ' + m.name, async () => {
    const sent: any[] = [],
      chunks: string[] = [];
    const controller = new AbortController();
    const google = m.provider==='gemini';
    const socket = Object.assign(new EventEmitter(), {
      send: (x: string) => sent.push(JSON.parse(x)),
      close: () => {},
      readyState: 1,
    });
    const connect = () => socket as unknown as WebSocket;
    const run = () =>
      liveSession(m, 'mock', Buffer.alloc(3200), (data) => chunks.push(data), controller.signal, connect);
    const emit = (message: unknown) => socket.emit('message', Buffer.from(JSON.stringify(message)));
    const result = run();
    socket.emit('open');
    if (google) {
      assert.equal(sent[0].setup.model, 'models/' + m.model);
      assert.equal(sent[0].setup.outputAudioTranscription,undefined);
      emit({ setupComplete: {} });
      assert.equal(sent[2].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
      assert.ok(sent[3].realtimeInput.activityEnd);
      emit({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'YWE=' } }] },
          outputTranscription: { text: 'Olá' },
          turnComplete: true,
        },
      });
    } else {
      assert.equal(sent[0].session.audio.input.format.rate, 24000);
      emit({ type: 'session.updated' });
      assert.equal(Buffer.from(sent[1].audio, 'base64').length, 4800);
      assert.equal(sent[3].type, 'response.create');
      emit({ type: 'response.output_audio.delta', delta: 'YWE=' });
      emit({ type: 'response.output_audio_transcript.done', transcript: 'Olá' });
      emit({ type: 'response.done', response: { status: 'completed' } });
    }
    assert.equal(await result, google ? '' : 'Olá');
    assert.deepEqual(chunks, ['YWE=']);
    const pending = run();
    controller.abort();
    await assert.rejects(pending, /interrompida/);
  });
