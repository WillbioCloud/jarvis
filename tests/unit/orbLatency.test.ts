import assert from 'node:assert/strict';
import { VoiceRecorder, turnSilenceMs } from '../../src/services/voiceRecorder';
import { OrbSessionController } from '../../src/services/orbSessionController';
import { OrbSpeech, usefulProse } from '../../src/services/orbSpeech';
import { JarvisStreamService, type StreamCallbacks } from '../../src/services/geminiStream';
import { LocalSttService, setLocalSttMockForTesting } from '../../electron/localStt';

async function run() {
  const spoken: string[] = [];
  const early = new OrbSpeech(async text => { spoken.push(text); return true; });
  early.observe('<think>Raciocínio. </think>');
  early.observe('[[ACTION:teste. ');
  early.observe('Uhum. ');
  early.observe('A capital é');
  assert.equal(spoken.length, 0);
  assert.equal(usefulProse('Uhum. '), '');
  early.observe('A capital é Brasília. ');
  early.observe('A capital é Brasília. Foi inaugurada em 1960.');
  assert.deepEqual(spoken, ['A capital é Brasília.']);
  assert.equal(await early.remainder('A capital é Brasília. Foi inaugurada em 1960.'), 'Foi inaugurada em 1960.');
  assert.equal(turnSilenceMs('Quero marcar para') > turnSilenceMs('Tudo bem?'), true);

  const service = new LocalSttService();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  setLocalSttMockForTesting(async () => {
    calls++;
    await gate;
    return { success: true, text: 'Teste', engine: 'mock', reason: 'sucesso' };
  });
  const bytes = new ArrayBuffer(4096);
  const active = service.transcribeBuffer(bytes, { orb: true, partial: true });
  const dropped = service.transcribeBuffer(bytes, { orb: true, partial: true });
  const old = service.transcribeBuffer(bytes, { orb: true });
  const latest = service.transcribeBuffer(bytes, { orb: true });
  assert.ok((await dropped).skipped && (await old).skipped);
  assert.equal(calls, 1);
  release();
  await Promise.all([active, latest]);
  assert.equal(calls, 2);
  setLocalSttMockForTesting(null);

  const opens: Array<(s: unknown) => void> = [];
  let now = 0, level = 0;
  let tick!: () => void;
  let processor: any;
  const node = { connect() {}, disconnect() {} };
  class Context {
    sampleRate = 48000;
    state = 'running';
    createMediaStreamSource() { return node; }
    createGain() { return { ...node, gain: { value: 0 } }; }
    createScriptProcessor() { processor = { ...node }; return processor; }
    createAnalyser() {
      return {
        ...node, frequencyBinCount: 512, minDecibels: -100, maxDecibels: -30,
        getByteTimeDomainData(buf: Uint8Array) { buf.fill(128 + level); },
        getByteFrequencyData(buf: Uint8Array) { buf.fill(0); if (level) buf.fill(245, 4, 9); },
      };
    }
    async close() { this.state = 'closed'; }
  }
  const fakeStream = () => {
    const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    return { track, getTracks: () => [track], getAudioTracks: () => [track] };
  };
  let previews = 0;
  const globals = globalThis as any;
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  const recorder = new VoiceRecorder();
  let sent = 0, interrupted = 0, typed = 0;
  let cb!: StreamCallbacks;
  const stream = {
    turnNumber: 0, getCurrentQuery: () => '',
    stopCurrent() { this.turnNumber++; },
    async checkOverlap(){return 'incisiva'},
    registerInterruption() { interrupted++; this.stopCurrent(); },
    async streamQuery() { typed++; this.turnNumber++; },
    async streamAudioQuery(_blob: Blob | null, callbacks: StreamCallbacks) {
      this.turnNumber++;
      sent++;
      cb = callbacks;
      if (sent === 1) { cb.onTranscriptDetected?.('Teste'); cb.onAudioStart?.(); }
      else throw Error('timeout');
    },
  };
  const ctrl = new OrbSessionController({
    recorder, streamService: stream,
    wakeWord: { setManualSessionActive() {}, setOrbModeSuspended() {} },
  });
  try {
    Object.defineProperty(globals, 'navigator', { configurable: true, value: {
      mediaDevices: { getUserMedia: () => new Promise(resolve => opens.push(resolve)) },
    } });
    Object.defineProperty(globals, 'performance', { configurable: true, value: { now: () => now } });
    globals.window = { AudioContext: Context, electronAPI: {
      previewOrbSpeech: async () => { previews++; return previews === 1 ? 'Marque para' : 'Marque para amanhã'; },
    } };
    globals.setInterval = (fn: () => void) => { tick = fn; return 1; };
    globals.clearInterval = () => {};
    const frames = async (count: number, volume: number) => {
      level = volume;
      for (let i = 0; i < count; i++) {
        now += 40;
        if (i % 2 === 0) processor.onaudioprocess({inputBuffer: {getChannelData: () => new Float32Array(4096).fill(level/(i%4 ? 128 : 256))}});
        tick();
        await Promise.resolve();
      }
    };
    const stale = ctrl.toggleSession();
    await ctrl.toggleSession();
    const fresh = ctrl.toggleSession();
    assert.equal(ctrl.getSnapshot().phase, 'opening');
    const a = fakeStream(), b = fakeStream();
    opens[1](b);
    assert.ok(await fresh);
    opens[0](a);
    assert.equal(await stale, false);
    assert.equal(a.track.readyState, 'ended');
    assert.equal(b.track.readyState, 'live');
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 1);
    await frames(25, 0);
    await frames(33, 16);
    assert.equal(previews,1);
    assert.equal(ctrl.getSnapshot().transcript,'','A hipótese local só orienta a pausa');
    await frames(28, 0); // pausa de 1120 ms após preposição
    assert.equal(sent, 0);
    await frames(36, 16);
    assert.ok(previews>=2);
    assert.equal(ctrl.getSnapshot().transcript,'');
    await frames(26, 0);
    assert.equal(sent, 1);
    assert.equal(ctrl.getSnapshot().phase, 'speaking');
    const obsolete = cb;
    await frames(5, 1); // ruído distante breve durante TTS
    await frames(10, 0);
    assert.equal(interrupted, 0);
    await frames(13, 18);
    assert.equal(interrupted,0);
    assert.equal(ctrl.getSnapshot().phase,'speaking');
    await frames(30, 0);
    assert.equal(interrupted,1);
    obsolete.onAudioEnd?.();
    assert.equal(sent, 2);
    assert.equal(ctrl.getSnapshot().phase, 'awaiting_speech');
    await ctrl.submitText('Teste');
    assert.equal(typed, 1);
    ctrl.stopSession();
    assert.equal(b.track.readyState, 'ended');
    assert.equal(ctrl.getActivePhysicalCaptureCount(), 0);
    assert.equal(ctrl.getSnapshot().transcript, '');
  } finally {
    ctrl.stopSession();
    for (const key of ['navigator', 'window', 'performance', 'setInterval', 'clearInterval']) {
      if (saved[key]) Object.defineProperty(globals, key, saved[key]);
      else delete globals[key];
    }
  }

  const jarvis = new JarvisStreamService();
  const internals = jarvis as any;
  let reject!: (e: Error) => void;
  internals.transcribeClean = () => new Promise((_, r) => { reject = r; });
  let errors = 0;
  const voice = () => jarvis.streamAudioQuery(new Blob([bytes]), { onError: () => { errors++; } }, { text: '', manualSession: true });
  const pending = voice();
  await Promise.resolve();
  const rejectOld = reject;
  const second = voice();
  rejectOld(Error('timeout'));
  await pending;
  assert.equal(errors, 0);
  reject(Error('timeout'));
  await second;
  assert.equal(errors, 1);
  assert.equal(jarvis.isTurnInFlight, false);

  // Interrompa durante a geração, antes de descartar a possibilidade de uma ação tardia.
  const requests: string[] = [];
  const played: string[] = [];
  const answers: string[] = [];
  let resume!: () => void;
  const generating = new Promise<void>(resolve => { resume = resolve; });
  internals.hasNvidia = true;
  internals.loadKeys = async () => {};
  internals.detectLocalToolIntent = async () => null;
  internals.getStreamResponse = async function* (...args: any[]) {
    requests.push(args[2]);
    const progress = args[7];
    if (requests.length === 1) {
      progress('A visita será na sexta. ');
      await generating;
      yield { text: 'A visita será na sexta. À tarde.' };
    } else {
      progress('A visita será no sábado. ');
      yield { text: 'A visita será no sábado. À tarde.' };
    }
  };
  internals.speakTextFallback = async (s: string, callbacks: StreamCallbacks) => {
    played.push(s);
    callbacks.onAudioStart?.();
    if (played.length === 1) await generating;
    callbacks.onAudioEnd?.();
    return true;
  };
  const ask = (text: string) => jarvis.streamAudioQuery(null, {
    onComplete: answer => answers.push(answer),
    onError: err => { throw Error(String(err)); },
  }, { manualSession: true, text });
  const prior = ask('Escreva uma mensagem sobre a visita de sexta.');
  for (let i = 0; !requests.length && i < 40; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(requests.length, 1);
  assert.deepEqual(played, []);
  jarvis.registerInterruption();
  resume();
  await prior;
  await ask('Na verdade, sábado à tarde.');
  assert.match(requests[1], /visita de sexta/);
  assert.match(requests[1], /sábado à tarde/);
  assert.deepEqual(answers, ['A visita será no sábado. À tarde.']);
  assert.deepEqual(played, ['A visita será no sábado.', 'À tarde.']);
  // The streaming engine receives the approved response once, without replaying
  // the first sentence via OrbSpeech. No unfinished model output can be spoken.
  const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
  try {
    globals.window={electronAPI:{voicePreferences:async()=>({streamingTts:true,requireBiometrics:true})}};
    const before=played.length;
    internals.getStreamResponse=async function* (...args:any[]){
      args[7]('Uma frase aprovada. ');
      yield {text:'Uma frase aprovada. '};
      assert.equal(played.length,before);
      yield {text:'Segunda frase.'};
    };
    await ask('Explique a programação para domingo.');
    assert.deepEqual(played.slice(before),['Uma frase aprovada. Segunda frase.']);
  } finally {
    if(previousWindow) Object.defineProperty(globalThis,'window',previousWindow);
    else delete globals.window;
  }
  console.log('Orb: sessão, parcial, pausa, interrupção, timeout, texto e liberação das tracks OK');
}
run().catch(e => { console.error(e); process.exitCode = 1; });
