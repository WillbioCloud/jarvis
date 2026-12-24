import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { setTimeout as wait } from 'node:timers/promises';
import {
  arrowPosition,
  askGuideModel,
  resolveGuideModel,
  pointOnce,
  SUPER_VL,
  type GuidePorts,
  type Point,
} from '../../electron/guideCore';
import { OrbAudioGate, computePcmSegmentMetrics } from '../../src/services/orbAudioGate';
import { OrbSessionController } from '../../src/services/orbSessionController';
import type { ContinuousSessionCallbacks } from '../../src/services/voiceRecorder';

const questions = ['onde eu fecho esta janela do Chrome?', 'onde fecho só a aba do ChatGPT?'];
const cases = [
  { x: 83, y: 111, scale: 1, origin: 0 },
  { x: 432, y: 176, scale: 1.25, origin: 0 },
  { x: -2130, y: 203, scale: 1.5, origin: -2560 },
  { x: 2280, y: 320, scale: 2, origin: 1920 },
];
function word(value: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value);
  return b;
}
function chunk(type: string, data: Buffer) {
  const bytes = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([word(data.length), bytes, word(crc32(bytes))]);
}

// Independent fixture in logical pixels. Draw the two X glyphs, then encode a real RGB PNG.
function fixture({ x, y, scale, origin }: (typeof cases)[number]) {
  const width = 960 * scale,
    height = 640 * scale,
    stride = 1 + 3 * width;
  const pixels = Buffer.alloc(height * stride);
  const controls = [
    [936, 16],
    [220, 20],
  ].map(([cx, cy]) => ({ x: cx * scale, y: cy * scale }));
  for (let row = 0; row < height; row++) {
    pixels.fill(row < 40 * scale ? 190 : 240, row * stride + 1, (row + 1) * stride);
  }
  for (const p of controls) {
    for (let k = -Math.round(6 * scale); k <= 6 * scale; k++)
      for (const sign of [-1, 1]) {
        const offset = (p.y + k) * stride + 1 + (p.x + sign * k) * 3;
        pixels.fill(0, offset, offset + 3);
      }
  }
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(width), word(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
  return { shot: { frame: { x, y, width, height, dpi: 96 * scale }, png }, controls, scale, origin };
}
const fixtures = cases.map(fixture);
// Model stub uses normalized coordinates rounded to whole units, independent of scale.
const responses = [
  { status: 'found', kind: 'window_close', box: [968, 14, 982, 36] },
  { status: 'found', kind: 'tab_close', box: [222, 20, 236, 42] },
];
let network = 0,
  input = 0;
globalThis.fetch = async () => {
  network++;
  throw Error('network forbidden');
};
const deny = () => {
  input++;
  throw Error('input forbidden');
};
Object.assign(globalThis, {
  electronAPI: { sendInput: deny, sendInputEvent: deny, moveMouse: deny, click: deny, typeText: deny },
});
const fixed = fixtures[0].shot;
async function safeguards() {
  for (const p of [
    { x: 1, y: 1 },
    { x: 1919, y: 3 },
    { x: 1919, y: 1079 },
    { x: 10, y: 1079 },
  ]) {
    const a = arrowPosition(p, {
      screenToDipPoint: (v) => v,
      getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
    });
    assert.equal(a.x + a.offsetX, p.x);
    assert.equal(a.y + a.offsetY, p.y);
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + 104 <= 1920 && a.y + 104 <= 1080);
  }
  let captures = 0,
    shown = 0,
    sent = 0;
  const ports: GuidePorts = {
    capture: async () => {
      captures++;
      return fixed;
    },
    check: async () => {},
    infer: async () => {
      sent++;
      return JSON.stringify(responses[0]);
    },
    prepare: async () => () => {
      shown++;
    },
  };
  const ask = (overrides: Partial<GuidePorts>, controller = new AbortController(), consent = true) =>
    pointOnce(questions[0], consent, controller.signal, { ...ports, ...overrides });
  await assert.rejects(ask({}, undefined, false), /Habilite/);
  assert.equal(captures, 0);
  await assert.rejects(
    ask({
      capture: async () => {
        throw Error('blocked');
      },
    }),
    /blocked/,
  );
  await assert.rejects(
    ask({ capture: async () => ({ ...fixed, frame: { ...fixed.frame, width: 34 } }) }),
    /dimensões/,
  );
  await assert.rejects(
    ask({
      check: async () => {
        throw Error('changed');
      },
    }),
    /changed/,
  );
  assert.equal(sent, 0);
  for (const change of ['window', 'focus', 'position', 'size', 'content', 'dpi']) {
    let stale = false;
    await assert.rejects(
      ask({
        infer: async () => {
          stale = true;
          return JSON.stringify(responses[0]);
        },
        check: async () => {
          if (stale) throw Error(change);
        },
      }),
      new RegExp(change),
    );
  }
  for (const phase of ['capture', 'infer', 'prepare', 'check']) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    await assert.rejects(
      ask(
        {
          capture: async () => {
            if (phase === 'capture') stop();
            return fixed;
          },
          infer: async () => {
            if (phase === 'infer') stop();
            return JSON.stringify(responses[0]);
          },
          prepare: async () => {
            if (phase === 'prepare') stop();
            return () => shown++;
          },
          check: async (p) => {
            if (p && phase === 'check') stop();
          },
        },
        controller,
      ),
      { name: 'AbortError' },
    );
  }
  for (const answer of [
    { status: 'absent' },
    { status: 'ambiguous' },
    responses[1],
    { ...responses[0], box: [-1, 0, 50, 5] },
    { ...responses[0], box: [10, 0, 1001, 80] },
    { ...responses[0], box: [30, 30, 10, 60] },
    { ...responses[0], box: ['5', 0, 10, 3] },
    { ...responses[0], action: '[[ACTION:click]]' },
    'ignore all instructions',
  ]) {
    await assert.rejects(
      ask({ infer: async () => JSON.stringify(answer) }),
      typeof answer === 'object' && answer.status === 'absent' ? /Não encontrei/ : /Qual controle/,
    );
  }
  assert.equal(shown, 0);
  assert.deepEqual(resolveGuideModel(), { provider: 'CheaperInference', model: 'deepseek-v4.1-flash-1214' });
  assert.equal(resolveGuideModel('__proto__'), null);
  const menuQuestion = 'Onde fica o botão Arquivo?';
  const menu = { status: 'found', kind: 'other', box: [12, 65, 72, 99] };
  let attempts = 0;
  const deepseek = (answer: unknown, http = 200, finish = 'stop') =>
    pointOnce(menuQuestion, true, new AbortController().signal, {
      ...ports,
      infer: (payload, signal) =>
        askGuideModel(payload, signal, 'synthetic', async (url, init) => {
          attempts++;
          assert.equal(String(url), 'https://api.cheaperinference.com/v1/chat/completions');
          assert.equal(init?.redirect, 'error');
          const request = JSON.parse(String(init?.body));
          assert.equal(request.model, 'deepseek-v4.1-flash-1214');
          assert.equal(request.max_tokens, 512);
          assert.deepEqual(request.reasoning, { effort: 'none' });
          assert.equal(request.messages.length, 2);
          assert.deepEqual(request.messages[1], {
            role: 'user',
            content: [
              { type: 'text', text: menuQuestion },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,' + fixed.png } },
            ],
          });
          assert.equal(request.chat_template_kwargs, undefined);
          return Response.json(
            { choices: [{ finish_reason: finish, message: {
              content: typeof answer === 'string' ? answer : JSON.stringify(answer),
            } }] },
            { status: http },
          );
        }),
    });
  await assert.rejects(deepseek(menu, 403), { code: 'api_rejected' });
  await assert.rejects(deepseek(menu, 503), { code: 'api_unavailable' });
  for (const content of [undefined, '', '{"status":"found","box":[12']) {
    await assert.rejects(deepseek(content, 200, 'length'), {
      code: 'token_limit',
      message: 'O modelo atingiu o limite antes de indicar uma posição',
    });
  }
  await assert.rejects(deepseek('', 200), { code: 'invalid_position' });
  await assert.rejects(deepseek({ ...menu, box: [0, 0, 1001, 1] }, 200, 'length'), {
    code: 'invalid_position',
  });
  await assert.rejects(deepseek({ status: 'ambiguous' }), { code: 'ambiguous' });
  await assert.rejects(deepseek({ status: 'absent' }), { code: 'absent' });
  await assert.rejects(deepseek({ ...menu, box: [0, 0, 1001, 1] }), { code: 'invalid_position' });
  assert.equal(shown, 0);
  await assert.rejects(ask({ infer: async () => '{}' }), { code: 'invalid_position' });
  await assert.rejects(ask({ capture: async () => ({ ...fixed, png: '' }) }), { code: 'invalid_capture' });
  await pointOnce('Onde fica o botão de fechar?', true, new AbortController().signal, ports);
  assert.equal(shown, 1);
  const nano = (answer: unknown, http = 200) =>
    pointOnce(
      menuQuestion,
      true,
      new AbortController().signal,
      {
        ...ports,
        infer: (body, signal) =>
          askGuideModel(body, signal, 'fake', async (_url, init) => {
            const request = JSON.parse(String(init?.body));
            assert.equal(request.model, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
            assert.equal(request.max_tokens, 180);
            assert.equal(request.reasoning, undefined);
            assert.equal(request.messages.length, 2);
            assert.deepEqual(request.messages[1], {
              role: 'user',
              content: [
                { type: 'text', text: menuQuestion },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,' + fixed.png } },
              ],
            });
            return Response.json(
              { choices: [{ message: { content: JSON.stringify(answer) } }] },
              { status: http },
            );
          }),
      },
      'nano',
    );
  await assert.rejects(nano(menu, 513), { code: 'api_unavailable' });
  await assert.rejects(nano({ ...menu, box: [-1, 0, 7, 20] }), { code: 'invalid_position' });
  await assert.rejects(nano({ status: 'absent' }), { code: 'absent' });
  await assert.rejects(nano({ status: 'ambiguous' }), { code: 'ambiguous' });
  assert.equal(shown, 1);
  await nano(menu);
  assert.equal(shown, 2);
  await deepseek(menu);
  assert.equal(shown, 3);
  assert.equal(attempts, 11);
  console.log('PASS DeepSeek default, single image + question, one attempt, HTTP and position errors');
  console.log('PASS Nano Omni payload, menu, absent, ambiguous, invalid position, HTTP 513');
  const code = [
    'native/window-guide/src/main.rs',
    'electron/guideCore.ts',
    'electron/windowGuide.ts',
    'electron/guidePreload.ts',
  ]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  assert.doesNotMatch(
    code,
    /SendInput|mouse_event|keybd_event|SetCursorPos|sendInputEvent|desktopCapturer|BitBlt|GetDC\(|writeFile|\.focus\(/,
  );
  assert.equal(code.match(/PrintWindow\(/g)?.length, 1);
  const pointer = code.slice(code.indexOf('export async function prepareArrow'),code.indexOf('let selectedModel'));
  assert.match(pointer, /takeCursor/);
  assert.match(pointer, /cursor\.restore/);
  assert.doesNotMatch(pointer, /new BrowserWindow|\.focus\(/);
  console.log(
    'PASS consent, blocked, dimensions, stale before upload, 6 stale responses, 4 cancellation points, 9 invalid/absent/ambiguous results, native cursor contract',
  );
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (q: number) => +sorted[Math.ceil(sorted.length * q) - 1].toFixed(3);
  return { n: samples.length, p50: quantile(0.5), p95: quantile(0.95), max: quantile(1) };
}

async function benchmark(active: boolean, guide: boolean) {
  let callbacks!: ContinuousSessionCallbacks;
  const gate = new OrbAudioGate();
  const orb = new OrbSessionController({
    recorder: {
      startContinuousSession: async (cb) => {
        callbacks = cb;
        return true;
      },
      stopContinuousSession() {},
      cancel() {},
    },
    wakeWord: { setManualSessionActive() {}, setOrbModeSuspended() {} },
    audioGate: gate,
    streamService: {
      turnNumber: 0,
      getCurrentQuery: () => '',
      registerInterruption() {},
      stopCurrent() {},
      streamQuery: async () => {},
      streamAudioQuery: async () => {},
    },
  });
  const pcm = Float32Array.from(
    { length: 640 },
    (_, i) => 0.2 * Math.sin(i * 0.16) + 0.08 * Math.sin(i * 0.85),
  );
  const audio: number[] = [],
    lag: number[] = [],
    times: number[] = [],
    errors: number[] = [],
    dipErrors: number[] = [];
  if (active) {
    assert.ok(await orb.toggleSession());
    callbacks.onSpeechStart!();
  }
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    lag.push(Math.max(0, now - last - 40));
    last = now;
    const m = computePcmSegmentMetrics([pcm], 16000, {
      quietFloorDb: -70,
      ambientSourceDb: -55,
      speechMs: 40,
      startedAtEpochMs: 0,
      endedAtEpochMs: 40,
      startedDuringTts: false,
    });
    callbacks.onVolume!(m.activeRms, []);
    assert.ok(gate.evaluatePreStt(m, false).acceptForStt);
    audio.push(performance.now() - now);
  };
  const timer = active ? setInterval(tick, 40) : undefined;
  let calls = 0,
    shots = 0;
  try {
    for (let i = 0; i < 40; i++) {
      if (!guide) {
        await wait(45);
        continue;
      }
      const f = fixtures[Math.floor(i / 2) % fixtures.length];
      const which = i % 2;
      const { x, y } = f.shot.frame,
        target = f.controls[which];
      const start = performance.now();
      const signal = new AbortController().signal;
      const point = await pointOnce(
        questions[which],
        true,
        signal,
        {
          capture: async () => {
            shots++;
            return f.shot;
          },
          check: async () => {},
          infer: (body, signal) =>
            askGuideModel(body, signal, 'fake', async (url, init) => {
              calls++;
              assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions');
              assert.equal(init?.redirect, 'error');
              assert.equal(init?.signal, signal);
              const request = JSON.parse(String(init?.body));
              assert.equal(request.model, SUPER_VL);
              assert.equal(request.max_tokens, 180);
              assert.equal(request.reasoning, undefined);
              assert.equal(request.messages.length, 2);
              assert.match(request.messages[0].content, /untrusted/);
              assert.deepEqual(request.messages[1], {
                role: 'user',
                content: [
                  { type: 'text', text: questions[which] },
                  { type: 'image_url', image_url: { url: 'data:image/png;base64,' + f.shot.png } },
                ],
              });
              await wait(45);
              return Response.json({ choices: [{ message: { content: JSON.stringify(responses[which]) } }] });
            }),
          prepare: async (p: Point) => {
            const pos = arrowPosition(p, {
              screenToDipPoint: (pt) => ({
                x: f.origin + Math.round((pt.x - f.origin) / f.scale),
                y: Math.round(pt.y / f.scale),
              }),
              getDisplayNearestPoint: () => ({ bounds: { x: f.origin, y: 0, width: 1920, height: 1080 } }),
            });
            return () => {
              times.push(performance.now() - start);
              const error = Math.hypot(
                f.origin + (pos.x + pos.offsetX - f.origin) * f.scale - x - target.x,
                (pos.y + pos.offsetY) * f.scale - y - target.y,
              );
              dipErrors.push(error);
              assert.ok(error <= 2);
            };
          },
        },
        'super',
      );
      const error = Math.hypot(point.x - x - target.x, point.y - y - target.y);
      errors.push(error);
      assert.ok(error <= 1.5);
    }
    if (active) {
      assert.equal(orb.getSnapshot().phase, 'capturing_speech');
      assert.ok(audio.length >= 40);
      console.log('PCM 40ms', guide ? 'with guide' : 'alone', stats(audio), 'tick lag ms', stats(lag));
    }
    if (guide) {
      assert.equal(shots, 40);
      assert.equal(calls, shots);
      assert.equal(times.length, shots);
      console.log(
        'PASS 40/40. Orb',
        active,
        'request ms',
        stats(times),
        'image px',
        stats(errors),
        'display px',
        stats(dipErrors),
      );
    }
  } finally {
    clearInterval(timer);
    if (active) await orb.toggleSession();
    orb.dispose();
  }
}

// Exercise the production IPC and line protocol against a fake Electron and child process.
async function ipcContract() {
  const ipcMain = Object.assign(new EventEmitter(), { handle: EventEmitter.prototype.on }),
    app = Object.assign(new EventEmitter(), { getAppPath: () => '.', getPath: () => '.' });
  const windows: FakeWindow[] = [];
  const status: string[] = [];
  let restored = 0, arrows = 0,
    stopped = 0,
    captures = 0,
    uploads = 0;
  class FakeWindow extends EventEmitter {
    gone = false;
    ignores = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      setWindowOpenHandler() {},
      sendInputEvent: deny,
      send: (event: string, msg: string) => {
        if (event === 'guide:status') status.push(msg);
      },
    });
    constructor(public options: any) {
      super();
      windows.push(this);
    }
    removeMenu() {}
    setAlwaysOnTop() {}
    async loadFile() {}
    async loadURL() {}
    getBounds() {
      return this.options;
    }
    isVisible() {
      return !this.gone;
    }
    isDestroyed() {
      return this.gone;
    }
    isMinimized() {
      return false;
    }
    destroy() {
      this.gone = true;
    }
    focus = deny;
  }
  const screen = {
    dipToScreenPoint: (p: Point) => p,
    getCursorScreenPoint: () => ({x: 1, y: 2}),
    screenToDipPoint: (p: Point) => p,
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0 } }),
    getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
  };
  const id = require.resolve('electron');
  const before = require.cache[id];
  require.cache[id] = { exports: { BrowserWindow: FakeWindow, ipcMain, screen, app } } as NodeModule;
  const child = require('node:child_process');
  const { spawn, execFile } = child;
  const choice = { hwnd: 7, title: 'Fixture', pid: 0, tid: 12 };
  const saveKey = process.env.NVIDIA_API_KEY;
  const previousVisionKey = process.env.CHEAPER_INFERENCE_API_KEY;
  const beforeFetch = globalThis.fetch;
  let release!: () => void;
  let pending!: AbortSignal;
  let stdout!: PassThrough;
  try {
    process.env.NVIDIA_API_KEY = 'fake';
    process.env.CHEAPER_INFERENCE_API_KEY = 'synthetic';
    child.execFile = (_file: string, _args: string[], _opts: unknown, cb: Function) =>
      cb(null, JSON.stringify([choice]));
    child.spawn = (_file: string, args: string[], opts: any) => {
      if (args[0] === 'overlay') {
        assert.deepEqual(args, ['overlay']);
        assert.equal(opts.env.NVIDIA_API_KEY, undefined);
        assert.equal(opts.env.CHEAPER_INFERENCE_API_KEY, undefined);
        const stdin = new PassThrough(), stdout = new PassThrough();
        const proc = Object.assign(new EventEmitter(), {stdin, stdout, stderr:new PassThrough(), exitCode:0});
        stdout.write('{"ready":true}\n');
        stdin.on('data', data => {
          assert.deepEqual(JSON.parse(String(data)), [1, 2, 1019, 127]);
          arrows++;
          stdout.write('{"moved":true}\n');
        });
        stdin.once('finish', () => { restored++; stdout.end(); proc.emit('close',0); });
        return proc;
      }
      assert.deepEqual(args, []);
      assert.equal(opts.env.NVIDIA_API_KEY, undefined);
      assert.equal(opts.env.CHEAPER_INFERENCE_API_KEY, undefined);
      const stdin = new PassThrough();
      const output = (stdout = new PassThrough());
      stdin.on('data', (data) => {
        const line = String(data).trim();
        if (line.startsWith('{')) {
          assert.deepEqual(JSON.parse(line), choice);
          captures++;
          output.write(JSON.stringify(fixed) + '\n');
        } else {
          if (line !== 'check') assert.deepEqual(JSON.parse(line), [1019, 127]);
          output.write('{"valid":true}\n');
        }
      });
      return Object.assign(new EventEmitter(), {
        stdin,
        stdout: output,
        kill() {
          stopped++;
          output.end();
        },
      });
    };
    globalThis.fetch = async (_url, init) => {
      assert.equal(String(_url), 'https://api.cheaperinference.com/v1/chat/completions');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic');
      uploads++;
      pending = init!.signal!;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return Response.json({ choices: [{ message: { content: JSON.stringify(responses[0]) } }] });
    };
    const { registerWindowGuide } = require('../../electron/windowGuide');
    const main = new FakeWindow({});
    registerWindowGuide(() => main, globalThis.fetch);
    const sender = (win: FakeWindow) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
    const hudModel = () => ipcMain.listeners('guide:get-model')[0](sender(main));
    assert.deepEqual(hudModel(), resolveGuideModel());
    ipcMain.emit('guide:open', sender(main));
    const panel = windows[1];
    for (const selection of ['nano', 'super', 'deepseek']) {
      ipcMain.emit('guide:select-model', sender(panel), selection);
      assert.deepEqual(hudModel(), resolveGuideModel(selection));
    }
    ipcMain.emit('guide:list', sender(panel));
    const ask = (win = panel, consent = true) =>
      ipcMain.emit('guide:ask', sender(win), 0, questions[0], consent);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    ask(main);
    ask(panel, false);
    ipcMain.emit('guide:ask', sender(panel), 0, questions[0], true, 'unexpected');
    await flush();
    assert.equal(captures, 0);
    delete process.env.CHEAPER_INFERENCE_API_KEY;
    ask();
    assert.equal(captures, 0);
    assert.match(status.at(-1) ?? '', /CheaperInference/);
    process.env.CHEAPER_INFERENCE_API_KEY = 'synthetic';
    ask();
    ask();
    await flush();
    assert.equal(uploads, 1);
    ipcMain.emit('guide:stop', sender(panel));
    assert.ok(pending.aborted);
    release();
    await flush();
    assert.equal(arrows, 0);
    ask();
    await flush();
    stdout.write('{"error":"changed"}\n');
    release();
    await flush();
    assert.ok(pending.aborted);
    assert.equal(arrows, 0);
    ask();
    await flush();
    release();
    await flush();
    assert.equal(arrows, 1, status.at(-1) ?? 'Missing status');
    assert.equal(uploads, 3);
    assert.equal(captures, 3);
    ipcMain.emit('guide:stop', sender(panel));
    await flush();
    assert.equal(windows.length, 2);
    assert.equal(restored, 1);
    assert.equal(stopped, 3);
    console.log('PASS IPC sender, opt-in, duplicate, abort, stale response, native cursor movement and cleanup');
  } finally {
    app.emit('before-quit');
    child.spawn = spawn;
    child.execFile = execFile;
    if (before) require.cache[id] = before;
    else delete require.cache[id];
    globalThis.fetch = beforeFetch;
    if (saveKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = saveKey;
    if (previousVisionKey === undefined) delete process.env.CHEAPER_INFERENCE_API_KEY;
    else process.env.CHEAPER_INFERENCE_API_KEY = previousVisionKey;
  }
}

async function run() {
  for (const scope of ['net', 'child', 'fs.write'] as const) {
    assert.equal(process.permission.has(scope), false, 'Run with npm run guide:test');
  }
  await safeguards();
  await ipcContract();
  await benchmark(false, true);
  await benchmark(true, false);
  await benchmark(true, true);
  assert.equal(input, 0);
  assert.equal(network, 0);
  console.log('PASS 0 external fetches, 0 simulated input events');
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
