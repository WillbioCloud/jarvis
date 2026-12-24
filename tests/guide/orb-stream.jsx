import React, {useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {OrbBar} from '../../src/components/OrbBar';
import {OrbSessionController} from '../../src/services/orbSessionController';
import {VoiceRecorder} from '../../src/services/voiceRecorder';
import {JarvisStreamService} from '../../src/services/geminiStream';

// Numeric input fixtures only. No device, speakers or live inference.
import {InterruptionGate} from '../../src/services/orbAudioGate';
const played=[];
let stopped=0;
let active=false, block=0, timer;
const track={readyState:'live',stop(){clearInterval(timer)}};
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({
  getTracks:()=>[track], getAudioTracks:()=>[track]
})}});
const wire={connect(){},disconnect(){}};
window.AudioContext=class {
  sampleRate=48000;
  state='running';
  currentTime=0;
  createBuffer(_,length,rate){return {duration:length/rate,copyToChannel(samples){this.first=samples[0]}}}
  createBufferSource(){return {...wire,
    start(at){played.push([Math.round(this.buffer.first*32767),at]);setTimeout(()=>this.onended?.(),80)},
    stop(){stopped++}
  }}
  createMediaStreamSource(){return wire}
  createGain(){return {...wire,gain:{}}}
  createAnalyser(){return {...wire,frequencyBinCount:512,minDecibels:-100,maxDecibels:-30,
    getByteFrequencyData(a){a.fill(0);if(active)a[9]=200},
    getFloatTimeDomainData(a){a.fill(active?0.12:0.0001)}
  }}
  createScriptProcessor(){
    const node={...wire};
    timer=setInterval(()=>{
      const data=new Float32Array(4096);
      if(active) data.fill(block++%2?0.12:0.06);
      node.onaudioprocess?.({inputBuffer:{getChannelData:()=>data}});
    },85);
    return node;
  }
  async close(){clearInterval(timer)}
};
const service=new JarvisStreamService();
const sink=service.getTtsSink();
sink.updateConfig({audioPlayer:service.getAudioPlayer()});
const metrics={speechMs:900,activeDb:-20,activeMs:500,rawPeak:.4,snrOverAmbientDb:18,
  modulationDb:6,voicedFrames:15,startedDuringTts:true,startedAtEpochMs:Date.now()};
window.testVoice={
  play(id){
    sink.diagnosticId=id;
    this.done=false;
    this.promise=sink.speak('<think>segredo</think> Uma frase aprovada. [[ACTION:teste]] Segunda frase.',{
      onAudioStart:()=>ctrl.updateSnapshot({phase:'speaking'}),
      onAudioEnd:()=>ctrl.updateSnapshot({phase:'awaiting_speech'})
    }).then(r=>{this.done=true;return r.success});
  },
  samples:()=>played,
  stopped:()=>stopped,
  cancel:()=>service.stopCurrent(),
  cases(){
    const gate=new InterruptionGate();
    const decide=(text,patch={},echo=false,speaker='owner')=>gate.decide(1,speaker,text,echo,{...metrics,...patch});
    return [
      decide('ruído',{snrOverAmbientDb:1}),decide('respiração',{modulationDb:0}),
      decide('espirro',{activeMs:60}),decide('tosse',{voicedFrames:1}),
      decide('pare',{},true),decide('pare',{},false,null),
      decide('ah'),decide('outra coisa',{speechMs:320}),
      decide('pare'),decide('Calma!'),decide('espera aí'),
      decide('Jarvis troque de assunto'),decide('escuta'),decide('escuta')
    ];
  }
};
service.speakTextFallback=async(_,cb)=>{cb.onAudioEnd?.();return true};
const ctrl=new OrbSessionController({recorder:new VoiceRecorder(),streamService:service,
  wakeWord:{setManualSessionActive(){},setOrbModeSuspended(){}}});
function Panel(){
  const snap=useSyncExternalStore(ctrl.subscribe,ctrl.getSnapshot);
  return <OrbBar sessionActive={snap.sessionActive} transcript={snap.transcript} statusHint={snap.statusHint}
    partialId={snap.partialId} capturingSpeech={snap.phase==='capturing_speech'}
    operationalState={snap.phase==='capturing_speech'?'listening':'thinking'}
    onToggleSession={()=>ctrl.toggleSession()} onSubmitText={()=>{}}/>;
}
createRoot(document.getElementById('root')).render(<Panel/>);
window.sim={start:()=>ctrl.startSession(),talk:value=>{active=value},stop:()=>ctrl.stopSession(),
  phase:()=>ctrl.phase};
