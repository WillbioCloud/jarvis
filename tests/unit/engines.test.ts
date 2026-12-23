import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import { EngineCatalog } from '../../electron/engines/catalog';
import { complete } from '../../electron/engines/completion';
import { defaults, initial, preset, supports, warning } from '../../electron/engines/schema';
import { probe, transcribe, synthesize } from '../../electron/engines/providers';
import { MemoryIndex, benchmark, compatibility, download } from '../../electron/engines/semantic';
import { liveSession } from '../../electron/engines/realtime';
import { hybridMemory } from '../../src/services/hybridMemory';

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

for (const m of [gpt, gemini])
  test('WebSocket input, output, transcript and cancellation · ' + m.name, async () => {
    const sent: any[] = [],
      chunks: string[] = [];
    const controller = new AbortController();
    const google = m === gemini;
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
    assert.equal(await result, 'Olá');
    assert.deepEqual(chunks, ['YWE=']);
    const pending = run();
    controller.abort();
    await assert.rejects(pending, /interrompida/);
  });
