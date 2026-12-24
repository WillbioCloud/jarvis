// Offline regression fixtures. No real pointer, microphone, network or OS inputs.
const { app, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'agent-a-')));
const out = path.resolve('node_modules/.cache/jarvis-agent');
const agent = require(path.join(out, 'desktopAgent'));
const runtime = require(path.join(out, 'agentRuntime'));
const cursor = require(path.join(out, 'nativeCursor'));
const providers = require(path.join(out, 'engines/providers'));
const results = [];
const tool = (name, args = {}) => ({ name, args });
const done = tool('done', { evidence: 'A conversa pedida já ocupa o painel central' });
const key = (key, effect = 'ordinary') => tool('key', { key, effect });
const test = async (label, fn) => {
  try {
    await fn();
    console.log('PASS', label);
  } catch (e) {
    results.push(label);
    console.log('FAIL', label, String(e).slice(0, 130));
  }
};
app
  .whenReady()
  .then(async () => {
    const image = nativeImage
      .createFromBitmap(Buffer.alloc(1600 * 180 * 4, 255), { width: 1600, height: 180 })
      .toPNG()
      .toString('base64');
    const choice = { hwnd: 1, pid: 3, tid: 4, title: 'Mensagens' };
    const control = (name, i = 0) => ({
      role: 'Button',
      id: String(i),
      name,
      point: [10 + i, 20],
      box: [5 + i, 15, 15 + i, 25],
      focus: false,
    });
    const fixture = (queue, controls = [control('Chat')]) => {
      const acts = [],
        asks = [],
        moves = [],
        calls = [];
      cursor.takeCursor = async () => ({ move: async (x, y) => moves.push([x, y]), restore: async () => {} });
      const ctx = {
        controller: new AbortController(),
        exe: '',
        ignore: [],
        progress() {},
        approve: async (detail) => asks.push(detail),
        hands: {
          list: async () => ({ active: 1, windows: [{ choice, app: 'Client.exe' }] }),
          observe: async () => ({
            choice,
            png: image,
            frame: { x: 0, y: 0, width: 1600, height: 180, dpi: 96 },
            controls,
            password: false,
          }),
          hover: async (p) => {
            assert.deepEqual(p, [15, 28]);
            return true;
          },
          act: async (a) => acts.push(a),
        },
        decide: async (q) => {
          calls.push(q);
          const item = queue.shift();
          if (!item) throw Error('empty queue');
          return item;
        },
      };
      return {
        acts,
        asks,
        moves,
        calls,
        ctx,
        run: (goal = 'Abra o chat', intent = 'ordinary') => agent.runAgent(goal, intent, ctx),
      };
    };
    const yes = tool('verify', { complete: true }),
      no = tool('verify', { complete: false });
    await test('HUD print preference, recreation and concurrent agent protection', async () => {
      const { EventEmitter } = require('node:events');
      const { attachHudWindow, configureHudWindow, protectHudForTask } = require(path.join(out, 'hudWindow'));
      const handlers = new Map();
      const fakeWindow = () => Object.assign(new EventEmitter(), {
        webContents: Object.assign(new EventEmitter(), {
          mainFrame: {}, setWindowOpenHandler() {},
          ipc: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
        }),
        setContentProtection(value) { this.protected = value; },
        isDestroyed: () => false, isVisible: () => false, isMaximized: () => false,
        getBounds: () => ({x:0,y:0,width:800,height:600}),
        setResizable() {}, setMaximizable() {}, setMinimumSize() {}, setMaximumSize() {},
        setBounds() {}, setAlwaysOnTop() {},
      });
      const owner = fakeWindow();
      configureHudWindow(owner, false);
      attachHudWindow(owner);
      const create = () => {
        const win = fakeWindow();
        owner.webContents.emit('did-create-window', win);
        return win;
      };
      let hud = create();
      const set = value => handlers.get('hud:prints')({senderFrame:owner.webContents.mainFrame}, value);
      assert.equal(hud.protected, false);
      assert.equal(set(), true);
      set(false);
      assert.equal(hud.protected, true);
      hud.emit('closed');
      hud = create();
      assert.equal(hud.protected, true);
      set(true);
      assert.equal(hud.protected, false);
      const end = protectHudForTask();
      assert.equal(hud.protected, true);
      configureHudWindow(hud, true);
      assert.equal(hud.protected, true);
      const next = protectHudForTask();
      end();
      hud.emit('closed');
      hud = create();
      assert.equal(hud.protected, true);
      set(false);
      next();
      assert.equal(hud.protected, true);
      const finish = protectHudForTask();
      set(true);
      assert.equal(hud.protected, true);
      finish();
      assert.equal(hud.protected, false);
      assert.equal(owner.protected, true);
      hud.emit('closed');
    });
    await test('chat scroll observer tolerates a detached HUD document', () => {
      const source = fs.readFileSync('src/App.tsx', 'utf8');
      const start = source.indexOf('const list = messagesContainerRef.current;', source.indexOf('// Ao redimensionar'));
      const body = source.slice(start, source.indexOf('}, [hud.container, activeTab]', start));
      const mount = new Function('messagesContainerRef', body);
      assert.equal(mount({current:{ownerDocument:{defaultView:null}}}), undefined);
      const calls = [];
      class ResizeObserver {
        observe() { calls.push('observe'); }
        disconnect() { calls.push('disconnect'); }
      }
      mount({current:{ownerDocument:{defaultView:{ResizeObserver}},addEventListener(){},removeEventListener(){}}})();
      assert.deepEqual(calls, ['observe','disconnect']);
    });
    await test('already open + visual evidence', async () => {
      let f = fixture([done, yes]);
      await f.run();
      assert.equal(f.calls.length, 2);
      assert.equal(f.acts.length, 0);
    });
    await test('rejected done does not stall', async () => {
      let f = fixture([done, no, done, no, done, yes]);
      await f.run();
      assert.equal(f.acts.length, 0);
    });
    await test('no repeat send / accurate outcome', async () => {
      let f = fixture([key('Enter', 'send'), key('Enter', 'send')]);
      let effect;
      f.ctx.onAction = (_, risk) => { effect = risk; };
      await assert.rejects(f.run(), /unverified/);
      assert.equal(f.acts.length, 1);
      assert.equal(effect, 'send');
      assert.equal(runtime.reason(Error('unverified'), { dispatched: effect }), 'Fiz a ação, mas não consegui confirmar, senhor.');
    });
    await test('ordinary incomplete steps and approval without dispatch', async () => {
      const f = fixture([key('Ctrl+L'), key('Enter', 'send')]);
      let lastStep, dispatched;
      f.ctx.onAction = (step, risk) => { lastStep = step; dispatched ||= risk; };
      f.ctx.hands.act = async a => { if (a.key === 'Enter') throw Error('focus'); };
      await assert.rejects(f.run(), /focus/);
      assert.equal(f.asks.length, 1);
      assert.equal(dispatched, undefined);
      assert.match(runtime.reason(Error('unverified'), { lastStep, dispatched }), /^Não concluí, senhor\..*Ctrl\+L/);
      assert.match(runtime.reason(Error('stalled'), {}), /^Não concluí, senhor\./);
      for (const risk of ['send', 'delete', 'publish', 'buy', 'push'])
        assert.match(runtime.reason(Error('timeout'), { dispatched: risk }), /^Fiz a ação/);
    });
    const icon = (offset, hover = false, different = false) => {
      const pixels = Buffer.alloc(1600 * 180 * 4, 255);
      for (let y = 0; y < 150; ++y) for (let x = 0; x < 220; ++x) {
        const dx = Math.abs(x - 80 - offset), dy = Math.abs(y - 80);
        const ink = dx <= 8 && dy <= 8 && (different ? dx === dy : dx <= 1 || dy <= 1);
        const shade = ink ? 30 : hover && y > 96 ? 48 : hover && x < 120 ? 180 : 255;
        const i = (y * 1600 + x) * 4;
        pixels.fill(shade, i, i + 3);
      }
      return nativeImage.createFromBitmap(pixels, {width:1600,height:180}).toPNG().toString('base64');
    };
    for (const [label, patch, clicks] of [
      ['highlight, tooltip and animation', {png:icon(0, true)}, 1],
      ['moved icon', {png:icon(12, true)}, 0],
      ['replaced icon', {png:icon(0, true, true)}, 0],
      ['other window', {choice:{...choice, hwnd:5}}, 0],
      ['new frame', {frame:{x:2,y:0,width:1600,height:180,dpi:96}}, 0],
    ]) await test('coordinate guard: ' + label, async () => {
      const f = fixture([tool('point',{x:80,y:80,action:'click',effect:'ordinary'}),done,yes], []);
      const observe = f.ctx.hands.observe;
      f.ctx.hands.observe = async () => ({...await observe(), png:icon(0), ...(f.moves.length ? patch : {})});
      await f.run();
      assert.equal(f.moves.length, 1);
      assert.equal(f.acts.length, clicks);
    });
    await test('physical movement while aiming: no stale click, reobserve and replan after idle',async()=>{
      const click=x=>tool('point',{x,y:80,action:'click',effect:'ordinary'});
      const f=fixture([click(80),click(92),done,yes],[]);
      let busy=false, shifted=false, waits=0, observations=0, pulses=0;
      cursor.takeCursor=async()=>({
        move:async()=>{if(!shifted)busy=true}, restore:async()=>{}, pulse:async()=>pulses++
      });
      f.ctx.hands.begin=async()=>{
        if(busy) {
          assert.equal(f.acts.length,0);
          if(++waits===2){busy=false;shifted=true}
          return {idle:false,edits:0};
        }
        return {idle:true,edits:0};
      };
      f.ctx.hands.check=async()=>{if(busy) throw Error('paused')};
      const observe=f.ctx.hands.observe;
      f.ctx.hands.observe=async()=>{
        assert(!busy); observations++;
        return {...await observe(),png:icon(shifted?12:0)};
      };
      await f.run();
      assert.equal(waits,2);
      assert(observations>=4);
      assert.deepEqual(f.acts,[{action:'click',point:[92,80]}]);
      assert.equal(pulses,1);
    });
    await test('cancel while idle wait is pending never resumes',async()=>{
      const f=fixture([key('Enter','ordinary')]);
      let attempts=0;
      f.ctx.hands.begin=async()=>({idle:++attempts>1,edits:1});
      f.ctx.paused=()=>f.ctx.controller.abort(Error('stop'));
      await assert.rejects(f.run());
      assert.equal(attempts,1);
      assert.equal(f.calls.length+f.acts.length,0);
    });
    await test('UIA failure: independent privacy masks, visual click, fail closed without masks',async()=>{
      const {readControls}=require(path.join(out,'agentHands'));
      const fail=async()=>{throw Error('uia')};
      const f=fixture([tool('point',{x:80,y:80,action:'click',effect:'ordinary'}),done,yes],[]);
      const observe=f.ctx.hands.observe;
      f.ctx.hands.observe=async()=>({...await observe(),png:icon(0),
        ...await readControls(fail,async()=>({masks:[[5,5,10,10]]}),f.ctx.controller.signal)});
      await f.run();
      assert.equal(f.acts.length,1);
      assert(!f.calls[0].agentTools.some(t=>['text','key','control'].includes(t.name)));
      await assert.rejects(readControls(fail,fail,f.ctx.controller.signal),/privacy/);
    });
    await test('approval click pauses, same scoped decision dispatches once after fresh observation',async()=>{
      const enter=key('Enter','send'), f=fixture([enter,enter,done,yes]);
      let paused=false,receipts=0;
      f.ctx.approve=async d=>{f.asks.push(d);paused=true};
      f.ctx.hands.check=async()=>{if(paused){paused=false;throw Error('paused')}};
      f.ctx.onAction=()=>receipts++;
      await f.run('Envie','send');
      assert.deepEqual([f.asks.length,receipts,f.acts.length],[1,1,1]);
    });
    await test('two approvals are not dispatch receipts when focus moves',async()=>{
      const enter=key('Enter','send'), f=fixture([enter,enter]);
      const observe=f.ctx.hands.observe;
      let count=0,receipts=0;
      f.ctx.hands.observe=async()=>({...await observe(),controls:[{...control('Enviar',count++),focus:true}]});
      f.ctx.approve=async detail=>{
        assert.equal(runtime.voiceDecision('Pode enviar',true,false),'approve');
        f.asks.push(detail);
      };
      f.ctx.onAction=()=>receipts++;
      await assert.rejects(f.run('Envie','send'),/stalled/);
      assert.deepEqual([f.asks.length,receipts,f.acts.length],[2,0,0]);
      assert.match(runtime.reason(Error('stalled'),{approved:true}),/não confirmei o disparo/);
    });
    await test('physical keyboard input during typing never duplicates partial text',async()=>{
      const type=tool('text',{text:'teste'});
      const f=fixture([type,type],[{...control(''),role:'Edit',focus:true}]);
      let partial=false;
      f.ctx.hands.begin=async()=>({idle:true,edits:partial?1:0});
      f.ctx.hands.act=async()=>{
        assert(!partial);
        partial=true;
        throw Error('partial-text');
      };
      await assert.rejects(f.run('Digite teste'),/edited/);
      assert.equal(f.calls.length,2);
      assert.equal(f.asks.length,0);
    });
    await test('unverified delete cannot be replayed by Enter or point',async()=>{
      const f=fixture([key('Delete','delete'),tool('point',{x:80,y:80,action:'click',effect:'ordinary'})]);
      await assert.rejects(f.run('Exclua','delete'),/unverified/);
      assert.deepEqual([f.acts.length,f.asks.length],[1,1]);
    });
    await test('owner send aliases only apply to sending', () => {
      for (const phrase of ['Pode mandar!', 'envia', 'manda']) {
        assert.equal(runtime.voiceDecision(phrase,true,false,'Enviar'), 'approve');
        assert.equal(runtime.voiceDecision(phrase,true,false,'Comprar'), 'wait');
        assert.equal(runtime.voiceDecision(phrase,false,false), 'wait');
        assert.equal(runtime.voiceDecision(phrase,true,true), 'wait');
        assert.equal(runtime.voiceDecision('não ' + phrase,true,false), 'cancel');
        assert.equal(runtime.voiceDecision(phrase + '?',true,false), 'wait');
      }
    });
    await test('point and visibility', async () => {
      let f = fixture(
        [done, yes],
        [control('Chat'), ...Array.from({ length: 78 }, (_, i) => control('option', i)), control('CN', 90)],
      );
      await f.run('Abra o Chat CN').catch(() => {});
      let q = f.calls[0];
      assert(q.agentTools.some((t) => t.name === 'point'));
      assert(q.messages[1].content[0].text.includes('"CN"'));
      assert.match(q.messages[0].content, /before (using )?(search|filter)/i);
    });
    await test('resolution', async () => {
      let f = fixture([done, yes]);
      await f.run().catch(() => {});
      assert(
        nativeImage.createFromDataURL(f.calls[0].messages[1].content[1].image_url.url).getSize().width >=
          1500,
      );
    });
    await test('hover without click', async () => {
      let f = fixture([tool('hover', { x: 15, y: 28 }), done, yes]);
      await f.run();
      assert.deepEqual(f.moves, [[15, 28]]);
      assert.equal(f.acts.length, 0);
      assert(f.calls[1].messages[1].content[0].text.includes('hover'));
    });
    await test('context and route', async () => {
      let q;
      await agent.route(
        'não, o ícone CN',
        async (r) => {
          q = r;
          return tool('desktop', { effect: 'ordinary' });
        },
        new AbortController().signal,
        { app: 'Client.exe', recent: [{ goal: 'Abra o chat', result: 'unverified' }] },
      );
      assert.match(q.messages[1].content, /Client.exe/);
      assert.match(q.messages[1].content, /unverified/);
      assert.match(q.messages[0].content, /correç/i);
    });
    await test('decision suggestions cannot grant desktop intent or permissions', async () => {
      for (const suggestion of ['vision', 'execution']) {
        const intent = await agent.route('Explique o conceito de janela', async q => {
          assert.equal(JSON.parse(q.messages[1].content).suggestedRoute, suggestion);
          return tool('chat', { category: 'question' });
        }, new AbortController().signal, { app: '', recent: [] }, suggestion);
        assert.equal(intent, null);
      }
    });
    await test('normalized text', async () => {
      assert(agent.authorizedText('Digite: OLÁ, mundo!', 'ola mundo'));
      assert(!agent.authorizedText('Digite oi', 'oi\n'));
      assert(!agent.authorizedText('escreva só oi', 'copy from page'));
    });
    await test('compose preview', async () => {
      let f = fixture(
        [tool('draft', { text: 'Olá, tudo bem?' }), key('Enter', 'send'), done, yes],
        [{ ...control(''), role: 'Edit', focus: true }],
      );
      f.ctx.compose = true;
      await f.run('Redija e envie uma saudação', 'send');
      assert.equal(f.acts[0].text, 'Olá, tudo bem?');
      assert.equal(f.asks.length, 1);
      assert.match(f.asks[0], /Olá, tudo bem/);
    });
    await test('voice authorization, echo, doubt and cancellation', () => {
      const d = runtime.voiceDecision;
      for (const text of ['Pode enviar', 'Confirmar', 'Sim, pode enviar.'])
        assert.equal(d(text, true, false), 'approve');
      for (const text of ['cancelar', 'não', 'não confirmar']) assert.equal(d(text, true, false), 'cancel');
      for (const text of ['pode enviar?', 'talvez', 'acho que sim', 'confirmar ou cancelar'])
        assert.equal(d(text, true, false), 'wait');
      assert.equal(d('confirmar', false, false), 'wait');
      assert.equal(d('confirmar', true, true), 'wait');
    });
    await test('pending voice before stop', () => {
      const s = fs
        .readFileSync('src/services/geminiStream.ts', 'utf8')
        .split('public async streamAudioQuery(')[1];
      assert(s.slice(0, s.indexOf('this.stopCurrent()')).includes('desktopApproval'));
    });
    await test('no legacy fallback for capable agent', () => {
      const s = fs
        .readFileSync('src/services/geminiStream.ts', 'utf8')
        .split('private async visualAgent(')[1]
        .split('private async desktopTurn')[0];
      assert(!s.includes("!this.authorizedOwner(voice))return 'legacy'"));
      assert.match(s, /console.info/);
    });
    await test('timing + single verification', async () => {
      let log = [];
      const info = console.info;
      const chat = providers.chat;
      try {
        console.info = (...a) => log.push(a.join(' '));
        providers.chat = async () => ({ toolCall: done });
        await agent.decideWith({ provider: 'openai' }, '')(
          { messages: [], agentTools: [] },
          new AbortController().signal,
        );
        assert(log.some((l) => l.includes('ms')));
      } finally {
        console.info = info;
        providers.chat = chat;
      }
      let f = fixture([key('Enter'), done, yes]);
      await f.run();
      assert.equal(f.calls.length, 3);
    });
    const snapshot=q=>JSON.parse(q.messages[1].content[0].text.split('\nDATA: ')[1]);
    const click=target=>tool('control',{target,action:'click',effect:'ordinary'});
    await test('same executable: skip topmost, tool and transparent windows, rank titles by sound',async()=>{
      const f=fixture([done,yes],[{...control('Inbox'),role:'TabItem'},{...control('Claude',20),role:'TabItem'}]);
      const windows=[8,128,32,0,0].map((exStyle,i)=>({exStyle,app:'Client.exe',
        choice:{...choice,hwnd:i+1,title:i===4?'Claude - Chat':'Other '+i}}));
      f.ctx.hands.list=async()=>({active:1,windows});
      const obs=f.ctx.hands.observe;
      f.ctx.hands.observe=async c=>{assert.equal(c.hwnd,4);return {...await obs(),choice:c}};
      await f.run('Abra Cloud');
      const data=snapshot(f.calls[0]);
      assert.deepEqual(data.windows,[[1,'Client.exe','Claude - Chat'],[0,'Client.exe','Other 3']]);
      assert.equal(data.controls[0][2],'Claude');
    });
    await test('window focus requires matching index and title',async()=>{
      const f=fixture([tool('focus',{window:1,title:'Other'}),tool('focus',{window:1,title:'Claude'}),done,yes]);
      const target={...choice,hwnd:2,title:'Claude'};
      const focused=[];
      f.ctx.hands.list=async()=>({active:1,windows:[choice,target].map(c=>({choice:c,app:'Client.exe'}))});
      const obs=f.ctx.hands.observe;
      f.ctx.hands.observe=async c=>({...await obs(),choice:c});
      f.ctx.hands.focus=async c=>focused.push(c);
      await f.run('Abra Cloud');
      assert.deepEqual(focused,[target]);
    });
    await test('icon without tab title is not clicked',async()=>{
      const f=fixture([click('0 TabItem'),done,yes],[{...control(''),role:'TabItem'}]);
      await f.run('Abra Cloud');
      assert.equal(f.acts.length,0);
      assert.match(snapshot(f.calls[1]).feedback,/title/);
    });
    await test('owned popup, no refocus, disappearance before click, alternate tab search',async()=>{
      const f=fixture([click('0 Button'),click('0 TabItem'),click('0 Button'),key('Ctrl+Shift+A'),done,yes]);
      const obs=f.ctx.hands.observe;
      let n=0;
      f.ctx.hands.focus=async()=>assert.fail('focus stolen');
      f.ctx.hands.observe=async()=>{
        const frame=await obs();
        if (++n===3 || f.acts.length===2) return {...frame,surface:{...choice,hwnd:9,title:''},
          controls:[{...control('Claude'),role:'TabItem'}]};
        return frame;
      };
      await f.run('Procure a guia Cloud');
      assert(snapshot(f.calls[1]).popup);
      assert(!f.calls[1].agentTools.some(t=>t.name==='focus'));
      assert.match(snapshot(f.calls[2]).feedback,/Ctrl\+Shift\+A/);
      assert.deepEqual(f.acts.map(a=>a.key||a.action),['click','Ctrl+Shift+A']);
    });
    await test('ordinary chat selects the fast response',async()=>{
      const context={app:'',recent:[]};
      const action=await agent.route('boa noite',async()=>tool('chat',{category:'conversation'}),new AbortController().signal,context);
      assert.equal(action,null);
      assert.equal(context.conversation,true);
    });
    await test('text-only fast model can classify conversation but cannot supply screen actions',async()=>{
      const chat=providers.chat;
      try {
        let answer=tool('chat',{category:'conversation'});
        providers.chat=async(m,k,q)=>{
          assert.equal(q.agentTools,undefined);
          return {text:JSON.stringify(answer)};
        };
        const decide=agent.decideWith({provider:'openai',caps:['text'],model:'fast'},'');
        const context={recent:[],app:''};
        const run=()=>agent.route('Como vai?',decide,new AbortController().signal,context);
        assert.equal(await run(),null);
        assert(context.conversation);
        answer=key('Enter','send');
        await assert.rejects(run(),/decision/);
      } finally {providers.chat=chat}
    });
    async function fakeModel(queue,run) {
      const requests=[],warnings=[];
      const server=require('node:http').createServer(async(req,res)=>{
        let body='';
        for await (const b of req) body+=b;
        requests.push({body,time:Date.now()});
        const reply=queue.shift();
        if(reply==='reset') return req.socket.destroy();
        res.setHeader('Content-Type','application/json');
        if(typeof reply==='number') {
          if(reply===429) res.setHeader('Retry-After','1');
          res.writeHead(reply);
          res.end(JSON.stringify({error:{code:reply===429?'rate_limit_exceeded':'secret-provider-code',message:'secret-body'}}));
        } else if(reply?.message) res.end(JSON.stringify({choices:[reply]}));
        else res.end(JSON.stringify({choices:[{message:{tool_calls:[{function:{
          name:reply?.name,arguments:JSON.stringify(reply?.args||{})}}]}}]}));
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      const warn=console.warn;
      try {
        console.warn=(...a)=>warnings.push(a.join(' '));
        const waits=[];
        const decide=agent.decideWith({provider:'openai',base:'http://127.0.0.1:'+server.address().port+'/v1',
          model:'fake',caps:['text','tools','vision']},'secret-key',undefined,()=>waits.push('limit'));
        await run(decide,requests,warnings,waits);
        assert.doesNotMatch(warnings.join(' '),/secret/);
      } finally {
        console.warn=warn;
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
      }
    }
    await test('429 then 503 retry only inference, preserve history and dispatch once',()=>
      fakeModel([key('Enter','send'),429,503,done,yes],async(decide,requests,warnings,waits)=>{
        const f=fixture([]);
        f.ctx.decide=decide;
        await f.run('Enviar secret-goal','send');
        assert.equal(f.acts.length,1);
        assert.equal(f.asks.length,1);
        assert.equal(requests.length,5);
        assert.deepEqual(waits,['limit']);
        assert.match(requests[1].body,/key Enter/);
        assert.match(requests[1].body,/secret-goal/);
        assert.equal(requests[1].body,requests[2].body);
        assert.equal(requests[2].body,requests[3].body);
        assert(requests[2].time-requests[1].time>=990);
        assert.match(warnings.join(' '),/HTTP 429 · rate_limit_exceeded/);
        assert.match(warnings.join(' '),/HTTP 503/);
        assert.equal(providers.retryDelay('Wed, 01 Jan 2025 00:00:02 GMT',Date.UTC(2025,0,1)),2000);
      }));
    await test('cancel during Retry-After does not retry',()=>fakeModel([429],async(decide,requests)=>{
      const f=fixture([]);
      f.ctx.decide=decide;
      const timer=setInterval(()=>{if(requests.length) f.ctx.controller.abort(Error('stop'))},50);
      try {
        await assert.rejects(f.run(),/stop/);
        assert.equal(requests.length,1);
      } finally {clearInterval(timer)}
    }));
    for(const [failure,count,reason] of [[401,1,/HTTP 401/],[502,3,/HTTP 502/],['reset',3,/rede/]]) {
      await test('bounded model failures '+failure,()=>fakeModel(Array(count).fill(failure),async(decide,requests)=>{
        const f=fixture([]);
        f.ctx.decide=decide;
        await assert.rejects(f.run(),e=>e instanceof agent.ModelFailure && reason.test(runtime.reason(e,{})));
        assert.equal(requests.length,count);
        assert.equal(f.acts.length,0);
      }));
    }
    await test('Live read-only visual observation never focuses, clicks or types',async()=>{
      const f=fixture([tool('descrever',{resumo:'Painel de tarefas aberto'})]);
      const hands=f.ctx.hands,observe=hands.observe;
      hands.begin=async()=>({idle:true});
      hands.check=async()=>{};
      hands.observe=async(c,passive)=>{assert.equal(passive,true);return observe(c)};
      hands.focus=()=>assert.fail('unexpected focus');
      const result=await agent.describeScreen('Descreva o painel',{app:'Demo',choice},hands,f.ctx.decide,f.ctx.controller.signal);
      assert.equal(result,'Painel de tarefas aberto');
      assert.equal(f.acts.length,0);
      assert.deepEqual(f.calls[0].agentTools.map(t=>t.name),['descrever']);
      assert(f.calls[0].messages[1].content.some(p=>p.type==='image_url'));
    });
    await test('Live passive text or descrever reaches Gemini once, invalid results never verify',async()=>{
      const {GeminiConversation}=require(path.join(out,'engines/geminiConversation'));
      const text=(content,finish_reason='stop')=>({message:{content},finish_reason});
      const cases=[text('  Calendário aberto.  '),tool('descrever',{resumo:'Lista aberta.'}),
        text(' '),text('Lista cortada','length'),text('[[ACTION:click]]'),text('senha: exemplo'),
        tool('descrever',{resumo:'  '}),tool('descrever',{resumo:'Lista',extra:true}),tool('click')];
      await fakeModel([...cases,text('Clicar'),text('Confirmado')],async(decide,requests)=>{
        const f=fixture([]),frames=[];
        const hands={...f.ctx.hands,begin:async()=>({idle:true}),check:async()=>{},
          focus:()=>assert.fail('focus'),observe:(c,passive)=>{assert.equal(passive,true);return f.ctx.hands.observe(c)}};
        const socket=Object.assign(new (require('node:events').EventEmitter)(),{
          readyState:1,send:(data,cb)=>{frames.push(JSON.parse(data));cb?.()},close:()=>socket.emit('close',1000)});
        const session=new GeminiConversation({open:()=>socket,key:'fixture',vocabulary:async()=>'',
          canObserve:()=>true,emit:()=>{},verify:async()=>true,execute:async(goal,signal,wait,ctx)=>{
            assert.equal(ctx.mode,'read');
            ctx.event('evidência',await agent.describeScreen(goal,{app:'Demo',choice},hands,decide,signal));
            return 'verified';
          }});
        const emit=data=>socket.emit('message',JSON.stringify(data));
        try {
          await session.start();socket.emit('open');emit({setupComplete:{}});
          for(let i=0;i<cases.length;i++){
            const id='read-'+i,pedido='Descreva a tela';
            session.beginSpeech();emit({serverContent:{inputTranscription:{text:pedido}}});
            session.endSpeech(new ArrayBuffer(16044));
            emit({toolCall:{functionCalls:[{id,name:'observar_tela',args:{pedido}}]}});
            const results=()=>frames.flatMap(x=>x.toolResponse?.functionResponses??[]).filter(x=>x.id===id&&!x.willContinue);
            for(let n=0;n<200&&!results().length;n++) await new Promise(r=>setTimeout(r,10));
            assert.equal(results().length,1);
            const receipt=results()[0].response;
            assert.equal(receipt.verificado,i<2,id);
            if(i<2) assert.equal(receipt.evidencia,['Calendário aberto.','Lista aberta.'][i]);
            assert.equal(receipt.disparos,0);
            emit({serverContent:{turnComplete:true}});
          }
          assert.equal(f.acts.length,0);
          for(const name of ['click','verify']) await assert.rejects(decide({
            messages:[{role:'user',content:'teste'}],agentTools:[{name,parameters:{}}]
          },f.ctx.controller.signal),/decision/);
          assert.equal(requests.length,cases.length+2);
        } finally {session.stop()}
      });
    });
    await test('Live two stale attempts: do not toggle twice or resend the same image',async()=>{
      const f=fixture([click('0 Button'),click('0 Button')]);
      const events=[];
      f.ctx.live={mode:'action',checkpoint:async()=>{},event:(k,v)=>events.push(k)};
      await assert.rejects(f.run(),/stalled/);
      assert.equal(f.acts.length,1);
      assert.equal(f.calls.flatMap(q=>q.messages[1].content).filter(p=>p.type==='image_url').length,1);
      assert(events.filter(k=>k==='sem avanço').length>=2);
    });
    await test('Live approval denied or allowed separates planned operation and dispatch',async()=>{
      for (const allowed of [false,true]) {
        const f=fixture([key('Enter','send'),done,yes]);
        const events=[];
        f.ctx.live={mode:'action',checkpoint:async()=>{},event:(k,v)=>events.push(k)};
        f.ctx.approve=async()=>{events.push('approval');if(!allowed)throw Error('stop')};
        f.ctx.onAction=()=>events.push('disparo');
        if(allowed) await f.run('Envie','send'); else await assert.rejects(f.run('Envie','send'),/stop/);
        assert(events.includes('pedido'));
        assert(events.includes('approval'));
        assert.equal(events.includes('disparo'),allowed);
        assert.equal(events.includes('evidência'),allowed);
      }
    });
    await test('Live IPC: isolated sender, one session, capture permission revocation, cleanup',async()=>{
      const {ipcMain}=require('electron');
      const {EventEmitter}=require('node:events');
      const {registerEngines}=require(path.join(out,'engines/runtime'));
      const {registerUiTasks}=require(path.join(out,'uiTask'));
      const {GeminiConversation}=require(path.join(out,'engines/geminiConversation'));
      const {initial}=require(path.join(out,'engines/schema'));
      const original=GeminiConversation.prototype.start, handle=ipcMain.handle;
      const handlers=new Map(),sent=[];
      const sender=Object.assign(new EventEmitter(),{
        mainFrame:{},isDestroyed:()=>false,send:(...args)=>sent.push(args),
      });
      const event={sender,senderFrame:sender.mainFrame};
      const main=()=>({webContents:sender});
      let starts=0;
      try {
        ipcMain.handle=(name,fn)=>handlers.set(name,fn);
        GeminiConversation.prototype.start=async function(){starts++};
        const engines=registerEngines(main);
        engines.store.selected=()=>initial.find(m=>m.model==='gemini-3.8-live');
        engines.store.key=async()=> 'private-test-key';
        engines.enableConversation(async()=> 'failed',async()=>false);
        registerUiTasks(main,engines.closeConversation);
        const open=handlers.get('gemini:open'), permission=handlers.get('ui:capture-setting');
        const id='11111111-2222-3333-4444-555555555555';
        permission(event,true);
        assert.equal(await open({...event,senderFrame:{}},id,'owner'),false);
        assert.equal(await open(event,id,'owner'),true);
        assert.equal(await open(event,id,'owner'),false);
        assert.equal(starts,1);
        permission(event,false);
        assert.deepEqual(sent,[['gemini:event',id,{type:'closed'}]]);
        assert.equal(sender.listenerCount('destroyed'),0);
        assert.equal(await open(event,id,'owner'),true);
        sender.emit('render-process-gone');
        assert.equal(sent.length,2);
        assert.equal(sender.listenerCount('did-start-navigation'),0);
      } finally {
        ipcMain.handle=handle;
        GeminiConversation.prototype.start=original;
      }
    });
    console.log('Failures:', results.length);
    app.exit(results.length ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
