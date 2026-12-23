import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { cheaperModels, cheaperDraft, cheaperSession } from '../../electron/engines/cheaper';
import { EngineCatalog } from '../../electron/engines/catalog';
import { preset, defaults, supports } from '../../electron/engines/schema';
import { chat } from '../../electron/engines/providers';

const model = preset('', 'CI', 'cheaper', 'gemini-3.8-live', ['audio'], ['realtime']);
test('CheaperInference · authenticated models, capabilities and chat tools', async (t) => {
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    assert.equal(req.headers.authorization, 'Bearer dummy');
    if (req.url === '/v1/models') {
      assert.equal(req.method, 'GET');
      return res.end(
        JSON.stringify({
          data: [
            { id: 'muse-realtime-voice-1.0', supported_endpoints: ['/v1/realtime'] },
            { id: model.model, supported_endpoints: ['/v1/realtime'] },
            { id: 'fixture', supported_endpoints: ['/v1/chat/completions'], features: ['tool-use'] },
            { id: 'gpt-realtime-2.1', supported_endpoints: ['/v1/realtime'] },
            { id: 'future-live', supported_endpoints: ['/v1/realtime'] },
            { id: 'gpt-realtime-whisper', supported_endpoints: ['/v1/audio/transcriptions'] },
            { id: 'other', supported_endpoints: ['/v1/responses'] },
          ],
        }),
      );
    }
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    for await (const bytes of req) raw += bytes;
    assert.ok(JSON.parse(raw).tools.length);
    res.end(
      JSON.stringify({
        choices: [{ message: { tool_calls: [{ function: { name: 'ui_list_windows', arguments: '{}' } }] } }],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = (server.address() as import('node:net').AddressInfo).port;
  const original = global.fetch;
  t.mock.method(global, 'fetch', (url: string, init: RequestInit) => {
    assert.ok(url.startsWith(defaults.cheaper + '/'));
    return original('http://127.0.0.1:' + port + new URL(url).pathname, init);
  });
  const rows = await cheaperModels({} as EngineCatalog, { ...model, key: 'dummy' });
  for (const id of [model.model, 'future-live', 'gpt-realtime-2.1', 'muse-realtime-voice-1.0']) {
    assert.deepEqual(cheaperDraft({ ...model, model: id }, rows).audio, ['realtime']);
  }
  assert.throws(() => cheaperDraft({ ...model, model: 'gpt-realtime-whisper' }, rows));
  assert.equal(rows[1].tools, false);
  assert.equal(supports(model, 'realtime'), false);
  assert.throws(() => cheaperDraft({ ...model, model: 'other' }, rows));
  assert.throws(() => cheaperDraft({ ...model, model: 'absent' }, rows));
  const m = { ...cheaperDraft({ ...model, model: 'fixture' }, rows), hasKey: true };
  assert.ok(supports(m, 'planner'));
  const response = await chat(m, 'dummy', {
    messages: [{ role: 'user', content: 'teste' }],
    maxTokens: 50,
    desktopTools: true,
  });
  assert.equal(response.toolCall.name, 'ui_list_windows');
});

for (const mode of ['ok', 'budget_reached', 'session_expired', 'error'])
  test('CheaperInference WebSocket · ' + mode, async (t) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(wss, 'listening');
    t.after(() => wss.close());
    const events: any[] = [];
    wss.on('connection', (ws, req) => {
      assert.equal(req.headers.authorization, 'Bearer dummy');
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        if (msg.type === 'session-update') ws.send(JSON.stringify({ type: 'session-created' }));
        if (msg.type === 'response-create') {
          if (mode === 'ok') {
            ws.send(JSON.stringify({ type: 'audio-delta' }));
            ws.send(JSON.stringify({ type: 'response-done' }));
          } else if (mode === 'error') ws.send(JSON.stringify({ type: 'error', message: 'dummy' }));
          else ws.close(1000, mode);
        }
      });
    });
    const result = cheaperSession(
      { ...model, maxSessionUsd: mode === 'ok' ? undefined : 0.25 },
      'dummy',
      'Olá',
      AbortSignal.timeout(3000),
      (url, headers) => {
        assert.equal(
          url,
          'wss://api.cheaperinference.com/v1/realtime?model=gemini-3.8-live&max_session_usd=' +
            (mode === 'ok' ? '0.10' : '0.25'),
        );
        return new WebSocket('ws://127.0.0.1:' + (wss.address() as import('node:net').AddressInfo).port, {
          headers,
        });
      },
    );
    if (mode === 'ok') assert.match(await result, /áudio/);
    else
      await assert.rejects(result, mode === 'budget_reached' ? /custo/ : mode === 'error' ? /recusou/ : /duração/);
    assert.deepEqual(
      events.map((x) => x.type),
      ['session-update', 'conversation-item-create', 'response-create'],
    );
    assert.deepEqual(events[1].item, { type: 'text-message', role: 'user', text: 'Olá' });
  });
test('CheaperInference · rejects invalid spending limits before upgrade', async () => {
  for (const maxSessionUsd of [0, -1, 25.01, NaN, 0.012]) {
    await assert.rejects(
      cheaperSession({ ...model, maxSessionUsd }, 'dummy', 'Olá', new AbortController().signal, () => {
        throw Error('unexpected connection');
      }),
      /limite/,
    );
  }
});
