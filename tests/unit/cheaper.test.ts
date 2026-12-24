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
      await assert.rejects(
        result,
        mode === 'budget_reached' ? /custo/ : mode === 'error' ? /recusou/ : /duração/,
      );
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

import { gptLive } from '../../electron/engines/gptLive';
import { InworldTurn } from '../../electron/engines/inworldStt';
import { inworldTts } from '../../electron/engines/inworldTts';

for(const mode of ['segments','tail','partial','empty','paid','language','pending'] as const){
  test('Inworld STT · boundaries · '+mode,{timeout:3000},async t=>{
    const server=new WebSocketServer({host:'127.0.0.1',port:0});
    await once(server,'listening');
    t.after(()=>{for(const s of server.clients)s.terminate();server.close()});
    const ready=Promise.withResolvers<void>();
    const stages:string[]=[];
    let language='',frames=0;
    server.on('connection',ws=>ws.on('message',raw=>{
      const msg=JSON.parse(raw.toString());
      const emit=(transcript:string,isFinal=true)=>ws.send(JSON.stringify({result:{transcription:{transcript,isFinal}}}));
      if(msg.transcribeConfig)language=msg.transcribeConfig.language;
      if(msg.audioChunk && ++frames===1){
        if(mode==='partial')emit('rascunho',false);
        if(['segments','tail','empty','pending'].includes(mode)){
          emit('boa noite');emit('boa noite');
          if(mode==='segments')emit('senhor');
          if(mode==='pending'||mode==='tail')emit('abra',false);
        }
        ws.once('pong',()=>ready.resolve());ws.once('close',()=>ready.resolve());ws.ping();
      }
      if(msg.endTurn){
        if(mode==='empty'||mode==='pending')emit('');
        if(mode==='tail'){emit('abra o chat');emit('abra o chat')}
        if(mode==='language'||mode==='paid')emit('teste');
      }
    }));
    const name='inworld/inworld-stt-1.5-realtime'+(mode==='paid'?'':':free');
    const model={...preset('mock','STT','openai',name,['audio'],['stt']),
      base:'https://openrouter.ai/api/v1',audioProtocol:'inworld_stt' as const};
    const turn=new InworldTurn('id','owner',model,Promise.resolve('fake'),()=>{},url=>{
      assert.equal(new URL(url).searchParams.get('model'),name);
      return new WebSocket('ws://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port);
    },500,s=>stages.push(s));
    turn.append(Buffer.alloc(2000));
    if(mode!=='paid')await ready.promise;
    const result=turn.finish('owner',Buffer.alloc(4000));
    if(mode==='partial'||mode==='pending'){
      await assert.rejects(result,/repita/i);
      assert(stages.includes('ws.cancel.parcial'));
    }else{
      assert.equal(await result,mode==='segments'?'boa noite senhor':mode==='empty'?'boa noite':
        mode==='tail'?'boa noite abra o chat':'teste');
      assert.equal(language,'pt');
      assert.equal(frames,2);
    }
    assert(!stages.join(' ').includes('boa noite'));
  });
}
for(const name of ['inworld/inworld-tts-2-realtime','inworld/inworld-tts-2-flash-realtime']){
  test('Inworld TTS · paid ID on loopback '+name,async t=>{
    const server=new WebSocketServer({host:'127.0.0.1',port:0});
    await once(server,'listening');
    t.after(()=>{for(const s of server.clients)s.terminate();server.close()});
    server.on('connection',ws=>ws.on('message',raw=>{
      const m=JSON.parse(raw.toString());
      const emit=(result:object)=>ws.send(JSON.stringify({result:{...result,contextId:m.contextId}}));
      if(m.create)emit({contextCreated:{}});
      if(m.flushContext){emit({audioChunk:{audioContent:'AQA='}});emit({flushCompleted:{}})}
    }));
    await inworldTts({...preset('mock','TTS','openai',name,['audio'],['tts']),
      voice:'Dennis',base:'https://openrouter.ai/api/v1',audioProtocol:'inworld_tts'},
      Promise.resolve('fake'),'test','teste',new AbortController().signal,()=>{},()=>{},url=>{
        assert.equal(new URL(url).searchParams.get('model'),name);
        return new WebSocket('ws://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port);
      });
  });
}

for (const mode of ['final','cancel','profile','mismatch','timeout','error','access','retry','quota'] as const) {
  test('Inworld STT · local socket · ' + mode, {timeout: 4000}, async t => {
    const server = new WebSocketServer({host:'127.0.0.1',port:0,
      verifyClient:(_,done)=>{
        if(mode==='retry' && connections===1) return done(false,503);
        if(mode==='quota') return done(false,429);
        done(mode!=='access');
      }});
    await once(server,'listening');
    t.after(()=>{for(const s of server.clients)s.terminate();server.close();});
    const port=(server.address() as import('node:net').AddressInfo).port;
    const frames: Buffer[] = [], events:string[] = [], previews:string[]=[];
    const partial = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    let recording=true;
    server.on('connection', ws=>{
      ws.on('close',()=>closed.resolve());
      ws.on('message',raw=>{
        const msg=JSON.parse(raw.toString());
        const emit=(transcript:string,isFinal:boolean)=>ws.send(JSON.stringify({result:{transcription:{transcript,isFinal}}}));
        events.push(Object.keys(msg).find(k=>k!=='audioProtocol')!);
        if(msg.transcribeConfig){
          assert.equal(msg.transcribeConfig.sampleRateHertz,16000);
          assert.equal(msg.transcribeConfig.numberOfChannels,1);
          assert.equal(msg.transcribeConfig.audioEncoding,'LINEAR16');
          assert.equal(msg.transcribeConfig.modelId,undefined);
        }
        if(msg.audioChunk){
          frames.push(Buffer.from(msg.audioChunk.content,'base64'));
          if(frames.length===1){
            assert(recording);
            emit('abra',false);
            emit('abra o',false);
          }
        }
        if(msg.endTurn && (mode==='final'||mode==='retry')){
          emit('abra o chat',true);
          emit('abra o chat',true);
        }
        if(msg.endTurn && mode==='error')ws.send(JSON.stringify({error:{code:'unavailable'}}));
      });
    });
    const model={...preset('mock','Inworld','openai','inworld/inworld-stt-1.5-realtime:free',['audio'],['stt']),
      base:'https://openrouter.ai/api/v1',audioProtocol:'inworld_stt' as const};
    const stages:string[]=[];
    let connections=0;
    const turn=new InworldTurn('id','a',model,Promise.resolve('fake'),text=>{
      previews.push(text);
      if(previews.length===2)partial.resolve();
    },(url,key)=>{
      assert.equal(new URL(url).searchParams.get('model'),model.model);
      assert.equal(key,'fake');
      connections++;
      return new WebSocket('ws://127.0.0.1:'+port);
    },250,stage=>stages.push(stage));
    const pcm=Buffer.alloc(6400,8);
    turn.append(pcm.subarray(0,3200));
    if(mode==='access'||mode==='quota'){
      await assert.rejects(turn.finish('a',pcm),mode==='access'?/HTTP 401/:/HTTP 429/);
      assert(stages.includes(mode==='access'?'ws.http_401':'ws.http_429'));
      assert(!stages.includes('ws.primeiro_envio'));
      assert.equal(connections,1);
      return;
    }
    await partial.promise;
    assert.deepEqual(previews,['abra','abra o']);
    assert.deepEqual(events,['transcribeConfig','audioChunk']);
    recording=false;
    if(mode==='cancel')turn.cancel();
    const final=turn.finish(mode==='profile'?'b':'a',mode==='mismatch'?Buffer.alloc(6400):pcm);
    if(mode==='final'||mode==='retry'){
      if(mode==='retry')assert(stages.includes('ws.reconectando'));
      assert.equal(await final,'abra o chat');
      assert.throws(()=>turn.finish('a',pcm),/consumido/);
      assert.deepEqual(Buffer.concat(frames),pcm);
      assert.deepEqual(previews,['abra','abra o']);
    } else await assert.rejects(final,/interrompida|perfil|prazo|recusou/);
    await closed.promise;
    assert.equal(connections,mode==='retry'?2:1);
    assert.equal(events.filter(x=>x==='closeStream').length,1);
    assert.equal(events.filter(x=>x==='endTurn').length,['cancel','mismatch','profile'].includes(mode)?0:1);
  });
}

for (const mode of ['delegation', 'transcript', 'cancel', 'limit', 'error', 'silence', 'budget', 'budget-error', 'deadline'] as const) {
  test('GPT Live local WebSocket ' + mode, async (t) => {
    const m = {
      ...preset('solotest', 'GPT Live', 'cheaper', 'gpt-live-1', ['audio'], ['realtime']),
      maxSessionUsd: 0.1,
    };
    assert(supports(m, 'realtime'));
    assert(!supports({ ...m, base: 'https://example.invalid' }, 'realtime'));
    assert.deepEqual(
      cheaperDraft(m, [{ id: m.model, endpoints: ['/v1/live/sessions'], tools: false }]).audio,
      ['realtime'],
    );
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(wss, 'listening');
    const port = (wss.address() as import('node:net').AddressInfo).port;
    t.after(() => {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    });
    const controller = new AbortController();
    const frames: Buffer[] = [];
    const events: string[] = [];
    const played: string[] = [];
    const speech = Buffer.alloc(1920, 8).toString('base64');
    let tail: NodeJS.Timeout | undefined;
    t.after(() => clearInterval(tail));
    let startTime = 0;
    wss.on('connection', (ws, req) => {
      assert.equal(req.headers.authorization, 'Bearer test-only');
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        events.push(msg.type);
        const reply = (type: string, data = {}) => ws.send(JSON.stringify({ type, ...data }));
        if (msg.type === 'session.start') {
          assert.equal(msg.session.model, 'gpt-live-1');
          assert.equal(msg.session.audio.format.rate, 24000);
          assert.equal(msg.session.delegation.type, 'client');
          reply('session.started');
        } else if (msg.type === 'session.input_audio.append') {
          if (!frames.length) startTime = Date.now();
          frames.push(Buffer.from(msg.audio, 'base64'));
          if (frames.length === 1) {
            if (mode === 'cancel') {
              controller.abort();
              return;
            }
            if (mode === 'limit') {
              reply('session.closed', { usage: { seconds: 0.04 } });
              return;
            }
            if (mode === 'error') {
              reply('error', { error: 'test-only' });
              return;
            }
            reply('session.input_transcript.delta', { delta: 'Abra ' });
            reply('session.input_transcript.delta', { delta: 'o chat' });
            if (mode === 'delegation')
              reply('session.delegation.created', { delegation: { id: 'x', target: 'client' } });
            reply('session.output_transcript.delta', { delta: 'Não use como instrução' });
            reply('session.output_audio.delta', { delta: speech });
            if (mode === 'budget') {
              reply('session.closed', { reason: 'budget_reached', usage: { seconds: 0.04 } });
            }
            if (mode === 'budget-error') reply('error', {error:{code:'budget_reached'}});
            if (mode === 'silence' || mode === 'deadline') {
              tail = setInterval(() => {
                reply('session.output_audio.delta', {delta: mode === 'silence' ? 'AAAAAA==' : speech});
                reply('session.output_transcript.delta', {delta: ''});
              }, 30);
              ws.once('close', () => clearInterval(tail));
            }
          }
        } else if (msg.type === 'session.close') reply('session.closed', { usage: { seconds: 1.1 } });
      });
    });
    const mic = Buffer.alloc(3200, 7);
    const result = gptLive(
      m,
      'test-only',
      mic,
      controller.signal,
      (url, headers) => {
        assert.equal(url, 'wss://api.cheaperinference.com/v1/live/sessions?max_session_usd=0.10');
        return new WebSocket('ws://127.0.0.1:' + port, { headers });
      },
      80,
      (chunk: string) => {
        assert(!events.includes('session.close'));
        played.push(chunk);
      },
      mode === 'deadline' ? 400 : 20000,
    );
    const watchdog = setTimeout(() => controller.abort(), 3000);
    t.after(() => clearTimeout(watchdog));
    if (mode === 'silence' || mode === 'budget' || mode === 'budget-error' || mode === 'deadline') {
      const turn = await result;
      assert.equal(turn.input, 'Abra o chat');
      assert.equal(turn.text, 'Não use como instrução');
      assert.equal(played[0], speech);
      assert.equal(!!turn.partial, mode !== 'silence');
      if (mode !== 'deadline') assert.equal(played.length, 1);
      if (mode !== 'budget') assert.equal(events.filter(x => x === 'session.close').length, 1);
      if (mode === 'deadline') assert(Date.now() - startTime < 1000);
      return;
    }
    if (mode === 'delegation' || mode === 'transcript') {
      const turn = await result;
      assert.equal(turn.input, 'Abra o chat');
      assert.equal(turn.delegated, mode === 'delegation');
      assert.deepEqual(played, [speech]);
      assert.equal(Buffer.concat(frames).length, 4800 + 48000);
      assert(Date.now() - startTime >= 1030);
    } else await assert.rejects(result, /interrompida|limite|antes da conclusão/);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(events[0], 'session.start');
    if (mode !== 'limit') assert.equal(events.filter((x) => x === 'session.close').length, 1);
  });
}
