import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {voicePreferences} from '../../electron/voicePreferences';
import {enoughSpeech,openMicrophone,isPlaybackInput,transcriptionAudio} from '../../src/services/captureInput';
import {VoiceRecorder,downsampleAndEncodeWav} from '../../src/services/voiceRecorder';
import {neuralInput,neuralStatus} from '../../src/services/neuralInput';
import {SentinelVADStateMachine} from '../../src/services/wakeWordService';
import {InterruptionGate, OrbAudioGate} from '../../src/services/orbAudioGate';

test('938,7 ms com 282 ms acima do limiar não autorizam STT nem interrupção',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls:number[]=[];
  const vad=new SentinelVADStateMachine({
    onSpeechValid:(duration,active)=>{assert.equal(duration,938.7);calls.push(active)},
    onDiscard:()=>assert.fail(),
  },{hysteresisMs:700,debounceMs:200});
  vad.processFrame(25,0,94);
  vad.processFrame(0,100,94);
  vad.processFrame(25,470,94);
  vad.processFrame(0,560,94);
  vad.processFrame(25,938.7,94);
  vad.processFrame(0,1700,94);
  t.mock.timers.tick(201);
  assert.deepEqual(calls,[282]);
  assert(!enoughSpeech(calls[0]));
  const metrics={speechMs:282,activeDb:-20,rawPeak:.3,snrOverAmbientDb:18,startedDuringTts:true} as any;
  assert(!new OrbAudioGate().evaluatePreStt(metrics,true).acceptForStt);
  assert.equal(new InterruptionGate().decide(1,'owner','pare',false,metrics),'ruido');
});
import {hudResult,onHudResult,type HudResult} from '../../src/services/hudResult';

test('RNNoise opt-in, leitura legada, reinício e recusa de escrita',()=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'audio-'));
  const file=join(dir,'voice-preferences.json');
  const old={requireBiometrics:true,stt:'local',tts:'profiles'};
  fs.writeFileSync(file,JSON.stringify(old));
  const settings=voicePreferences(dir,{});
  assert.equal(settings.read().rnnoise,false);
  assert.equal(settings.save({rnnoise:true}).rnnoise,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{...old,rnnoise:true});
  assert.equal(voicePreferences(dir,{}).read().rnnoise,true);
  fs.mkdirSync(file+'.tmp');
  assert.throws(()=>settings.save({rnnoise:false}));
  assert.equal(settings.read().rnnoise,true);
  assert.equal(voicePreferences(dir,{}).read().rnnoise,true);
  fs.rmdirSync(file+'.tmp');
  settings.save({rnnoise:false});
  assert.equal(voicePreferences(dir,{}).read().rnnoise,false);
  fs.unlinkSync(file);
  fs.rmdirSync(dir);
});

test('Uma aquisição por tentativa e rejeição de entradas digitais antes do grafo',async()=>{
  let opens=0,stops=0,label='';
  const device={kind:'audio',get label(){return label},stop(){stops++}};
  const getUserMedia=async(opts:MediaStreamConstraints)=>{
    opens++;
    assert.equal(opts.video,false);
    assert.equal((opts.audio as MediaTrackConstraints).noiseSuppression,true);
    return {getTracks:()=>[device]};
  };
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia}}});
  const inputs=['Mixagem estéreo','Stereo Mix','What U Hear','Loop-back','CABLE Output','VoiceMeeter Output','Monitor of Speakers'];
  for(label of inputs) {
    assert(isPlaybackInput(label));
    await assert.rejects(openMicrophone(),/reprodução bloqueada/);
  }
  assert.equal(stops,inputs.length);
  label='Microfone';
  const mic=await openMicrophone();
  assert.equal(opens,inputs.length+1);
  mic.getTracks()[0].stop();
  assert.equal(stops,opens);
  assert(!enoughSpeech(319));
  assert(!enoughSpeech(NaN));
  assert(enoughSpeech(400));
});

test('Isolamento de canal, falha de worklet e fallback sem segundo microfone',async()=>{
  let clones=0,stops=0,native=true,shared=false;
  const track={
    getSettings:()=>({noiseSuppression:native}),getConstraints:()=>({}),
    applyConstraints:async()=>{native=true},
    clone:()=>{
      clones++;
      return {readyState:'live',getSettings:()=>({noiseSuppression:false}),
        applyConstraints:async()=>{if(shared) native=false},stop:()=>{stops++},addEventListener(){}};
    },
  } as unknown as MediaStreamTrack;
  const node={connect(){},disconnect(){}} as unknown as MediaStreamAudioSourceNode;
  const ctx={sampleRate:48000,audioWorklet:{},createChannelMerger:()=>node,
    createMediaStreamSource:()=>node} as unknown as AudioContext;
  let processor:any;
  Object.assign(globalThis,{MediaStream:class {},AudioWorkletNode:class {
    port={close(){}};
    constructor(){processor=this}
    connect(){} disconnect(){}
  }});
  const load=async()=>new ArrayBuffer(1);
  assert.equal(await neuralInput(ctx,node,track,async()=>{throw Error()}),undefined);
  assert.equal(await neuralInput(ctx,node,track,()=>new Promise<ArrayBuffer>(()=>{})),undefined);
  assert.match(neuralStatus(),/tempo esgotado/);
  assert.equal(await neuralInput({...ctx,sampleRate:44100} as AudioContext,node,track,load),undefined);
  assert.match(neuralStatus(),/48 kHz/);
  shared=true;
  assert.equal(await neuralInput(ctx,node,track,load),undefined);
  assert(native);
  assert.match(neuralStatus(),/captura nativa · supressão compartilhada/);
  shared=false;
  const path=await neuralInput(ctx,node,track,load);
  assert.match(neuralStatus(),/^RNNoise ativo/);
  const raw=new Float32Array([.25,-.25]),clean=new Float32Array([.05,-.05]);
  const buffer={numberOfChannels:2,getChannelData:(n:number)=>n?clean:raw} as AudioBuffer;
  assert.deepEqual(path?.read(buffer),clean);
  processor.onprocessorerror();
  assert.match(neuralStatus(),/captura nativa · erro no processador/);
  assert.equal(path?.read(buffer),undefined);
  assert.deepEqual(raw,new Float32Array([.25,-.25]));
  path?.close();
  assert.equal(clones,4);
  assert.equal(stops,clones);
});

test('Resultado público do HUD é a mesma mensagem da cápsula, sem histórico',()=>{
  const results:HudResult[]=[];
  const off=onHudResult(r=>results.push(r));
  const ok=hudResult('Preferência de voz salva.');
  const fail=hudResult('Falha ao salvar o perfil.',true);
  const session=hudResult('Diagnóstico do Orb ativado nesta sessão.');
  off();
  hudResult('Ignorar');
  assert.deepEqual(results,[{message:ok,error:false},{message:fail,error:true},{message:session,error:false}]);
});

test('A/B do gravador mantém o WAV biométrico idêntico e separa o canal STT por fala',async()=>{
  const native=Float32Array.from({length:48000},(_,i)=>.2*Math.sin(i*.04));
  const reduced=Float32Array.from(native,v=>v*.01);
  const pcm={getChannelData:()=>native} as unknown as AudioBuffer;
  const results:Blob[]=[];
  for (const enabled of [false,true]){
    const recorder=new VoiceRecorder();
    if (enabled) Object.assign(recorder,{neural:{read:()=>reduced,close(){}}});
    const block=recorder['captureBlock'](pcm);
    assert.deepEqual(block,native);
    Object.assign(recorder,{audioContext:{sampleRate:48000,state:'closed'},pcmBuffers:[block],
      hasSpoken:true,speechMs:900});
    const blob=await recorder.stop();
    assert(blob);
    results.push(blob);
  }
  assert.deepEqual(await results[0].arrayBuffer(),await results[1].arrayBuffer());
  assert(!transcriptionAudio.has(results[0]));
  assert.deepEqual(transcriptionAudio.get(results[1]),downsampleAndEncodeWav([reduced],48000));
  assert.notDeepEqual(transcriptionAudio.get(results[1]),await results[1].arrayBuffer());
});
