// Windows: npx tsx scripts/bench-voice.cjs. Only synthetic PCM, only loopback.
const cp = require('node:child_process');
const os = require('node:os');
const { performance: clock } = require('node:perf_hooks');
const { once } = require('node:events');
const report = console.log;
const path = require('node:path');
const config = require('dotenv').parse(require('node:fs').readFileSync(path.resolve(__dirname, '../.env')));
for (const key of ['LOCAL_WHISPER_THREADS','LOCAL_WHISPER_TIMEOUT_MS','LOCAL_WHISPER_MODEL_PATH','LOCAL_WHISPER_BIN_PATH','LOCAL_WHISPER_ORB_MODEL_PATH','LOCAL_WHISPER_ORB_THREADS','LOCAL_STT_MIN_FREE_RAM_MB','LOCAL_WHISPER_ORB_MIN_FREE_RAM_MB']) {
  if (config[key]) process.env[key] ??= config[key];
}
delete process.env.LOCAL_WHISPER_URL;
const base = 'Qual é a capital do Brasil';
const phrase = process.argv.includes('--start') ? 'Jarvis, '+base :
  process.argv.includes('--end') ? base+', Jarvis' : base;
const powershell = script => cp.execFileSync('powershell.exe', ['-NoProfile','-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue';"+script,'utf16le').toString('base64')], {windowsHide:true, encoding:'utf8'}).trim();
const pcm = Buffer.from(powershell([
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Speech',
  '$v=New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$v.SelectVoice("Microsoft Maria Desktop")',
  '$m=New-Object IO.MemoryStream',
  '$f=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,16,1)',
  '$v.SetOutputToAudioStream($m,$f)',
  '$v.Speak("'+phrase+'?")',
  '$v.SetOutputToNull()',
  '[Convert]::ToBase64String($m.ToArray())'
].join('\n')), 'base64');
if (!pcm.length) throw Error('No audio');
const wav = Buffer.concat([Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000','hex'),pcm.subarray(0,+process.env.BENCH_MS*32 || pcm.length)]);
wav.writeUInt32LE(wav.length-8,4);
wav.writeUInt32LE(wav.length-44,40);
const orb = !process.argv.includes('--baseline');
let worker, encodeFailures = 0;
const spawn = cp.spawn;
cp.spawn = (bin, args, opts) => {
  if (!bin.endsWith('whisper-server.exe')) return spawn(bin,args,opts);
  report({model:args[args.indexOf('-m')+1],threads:args[args.indexOf('-t')+1]});
  worker = spawn(bin,args,opts);
  worker.stderr.on('data', b => {
    if (/failed to encode/.test(String(b))) encodeFailures++;
    for (const line of String(b).split('\n')) if (/using .*backend|load time|no GPU|audio_ctx\s+=|backend.*CPU/i.test(line)) report(line.trim());
  });
  return worker;
};
console.log = () => {};
const {LocalSttService,decodeWavToFloat32,ensureWav16kMonoBuffer} = require('../electron/localStt.ts');
const {executeModeAwareStt} = require('../electron/ambientSttTracker.ts');
const ab = wav.buffer.slice(wav.byteOffset,wav.byteOffset+wav.length);
const {samples,originalSampleRate} = decodeWavToFloat32(ab);
const ms = start => Math.round((clock.now()-start)*10)/10;
const norm = s => s.toLowerCase().replace(/[?.!,]/g,'').trim();
async function run(route) {
  const service = new LocalSttService();
  process.env.LOCAL_WHISPER_PORT = String(20000+Math.floor(Math.random()*20000));
  const url = service.getInferenceUrl();
  const start = clock.now();
  try {
    if (!await service.warmup(orb) || !worker) throw Error('boot');
    const boot = ms(start);
    for (const pass of ['cold','warm']) {
      const t = clock.now();
      const bytes = ensureWav16kMonoBuffer(ab);
      const conversion = ms(t);
      if (!wav.equals(bytes)) throw Error('PCM mismatch');
      let result, inference, timings;
      const t0 = clock.now();
      if (route === 'direct') {
        const body = new FormData();
        body.append('file',new Blob([bytes],{type:'audio/wav'}),'audio.wav');
        for (const [key,value] of Object.entries({language:'pt',response_format:'json',temperature:'0.0'})) body.append(key,value);
        if (orb) {
          body.append('temperature_inc','0.0');
          body.append('audio_ctx', String(Math.min(1500,Math.max(192,Math.ceil(Math.round(samples.length/16)/20)+12))));
        }
        const res = await fetch(url,{method:'POST',body,signal:AbortSignal.timeout(+process.env.LOCAL_WHISPER_TIMEOUT_MS || 8000)});
        result = await res.json();
        inference = ms(t0);
      } else {
        const outcome = await executeModeAwareStt(ab,{localOnly:true, mode:'active',tryWhisperLocal: async buf => {
          const r = await service.transcribeBuffer(buf,{orb});
          timings = r.timings;
          inference = timings?.inferenceMs ?? r.durationMs;
          return r;
        },tryGroq:()=>{throw Error('cloud disabled')}});
        result = outcome.sttRes;
      }
      const request = ms(t0);
      const peakMiB = Number(powershell('(Get-Process -Id '+worker.pid+').PeakWorkingSet64'))/1048576;
      const recognized = norm(result.text||'');
      report({route,pass,boot: pass==='cold'?boot:0,conversion,inference,request,timings,peakMiB:Math.round(peakMiB),wakeStart:recognized.startsWith('jarvis'),wakeEnd:/\bjarvis$/.test(recognized),joined:/\p{L}jarvis$/u.test(recognized),djarvis:/\bdjarvis$/.test(recognized),wakeMatch:require('../src/services/wakeWordService.ts').evaluateWakeWordMatch(result.text||'').match,suffix:recognized.endsWith('jarvis'),common:recognized.includes(norm(base)),wordMatch:recognized.replace(/[^\p{L}]+/gu,' ').trim()===norm(phrase),exact:recognized===norm(phrase),prefix:!!recognized && norm(phrase).startsWith(recognized),encodeFailures});
    }
    if (orb && route === 'jarvis' && process.argv.includes('--stress')) {
      const first = service.transcribeBuffer(ab,{orb,partial:true});
      const dropped = await service.transcribeBuffer(ab,{orb,partial:true});
      const final = service.transcribeBuffer(ab,{orb});
      report({partial:(await first).success,dropped:dropped.skipped,final:(await final).timings});
      const child = worker;
      const timeout = await service.transcribeBuffer(ab,{orb,timeoutMs:80});
      const retry = await service.transcribeBuffer(ab,{orb});
      report({timeout:timeout.reason,exited:child.exitCode!==null || child.signalCode!==null,replaced:worker!==child,recovered:retry.success,encodeFailures});
    }
  } finally {
    const done = worker && worker.exitCode===null && !worker.killed ? once(worker,'exit') : null;
    service.stopServer();
    await done;
    worker = null;
  }
}
report({cpu:os.cpus()[0].model,freeMiB:Math.round(os.freemem()/1048576),originalSampleRate,audioMs:samples.length/16});
(async()=>{ for (const route of ['direct','jarvis']) await run(route) })().catch(e=>{console.error(e.message);process.exitCode=1});
