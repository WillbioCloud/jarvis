import { NoiseSuppressorWorklet_Name } from '@timephy/rnnoise-wasm';
import { hudResult } from './hudResult';

let status='';
const listeners=new Set<()=>void>();
export const neuralStatus=()=>status;
export function subscribeNeural(listener:()=>void) {
  listeners.add(listener);
  return ()=>{listeners.delete(listener)};
}
function publish(message:string,failed=false,notify=true) {
  if (message===status) return;
  status=message;
  for(const listener of listeners) listener();
  if (notify) hudResult(message,failed);
}
export function resetNeuralStatus() {publish('',false,false)}

let cachedBytes:ArrayBuffer|undefined;
async function loadProcessor(context:AudioContext) {
  const {source,binary}=await import('virtual:jarvis-rnnoise');
  if (!cachedBytes) {
    const bytes=atob(binary);
    const buffer=new Uint8Array(bytes.length);
    for (let i=0;i<bytes.length;i++) buffer[i]=bytes.charCodeAt(i);
    cachedBytes=buffer.buffer;
  }
  const url=URL.createObjectURL(new Blob([source],{type:'application/javascript'}));
  try { await context.audioWorklet.addModule(url); }
  finally { URL.revokeObjectURL(url); }
  return cachedBytes;
}

function bounded<T>(promise:Promise<T>) {
  let timer:ReturnType<typeof setTimeout>;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),1800);});
  return Promise.race([promise,deadline]).finally(()=>clearTimeout(timer));
}

// Channel 0 never passes through the worklet. A clone is another view of the
// same capture, not another getUserMedia. Some Chromium drivers share DSP
// constraints across views: opt out unless the native path stays independent.
export async function neuralInput(context:AudioContext,source:MediaStreamAudioSourceNode,
  track:MediaStreamTrack,load=loadProcessor) {
  let branch:MediaStreamTrack|undefined;
  let input:MediaStreamAudioSourceNode|undefined,processor:AudioWorkletNode|undefined;
  let merger:ChannelMergerNode|undefined;
  let active=false;
  const bypass=()=>{
    active=false;
    processor?.disconnect();
    processor?.port.close();
    input?.disconnect();
    branch?.stop();
    processor=undefined;
    input=undefined;
    branch=undefined;
  };
  const close=()=>{
    if (active) publish('Última captura · RNNoise ativo',false,false);
    bypass();merger?.disconnect();
  };
  let stage='formato';
  const start=performance.now();
  try {
    const settings=track.getSettings?.();
    if (!context.audioWorklet) {stage='AudioWorklet indisponível';throw Error()}
    if (context.sampleRate!==48000) {stage='taxa diferente de 48 kHz';throw Error()}
    if (settings?.noiseSuppression!==true) {stage='supressão nativa não confirmada';throw Error()}
    if (typeof track.clone!=='function') {stage='clone não suportado';throw Error()}
    stage='criação do clone';
    branch=track.clone();
    stage='restrição do clone';
    await bounded(branch.applyConstraints({...track.getConstraints(),noiseSuppression:{exact:false}}));
    const conflict=()=>{
      if (branch?.readyState!=='live' || track.readyState==='ended') return 'track encerrada';
      const native=track.getSettings(),other=branch.getSettings();
      if (native.noiseSuppression!==true) return 'supressão compartilhada';
      if (other.noiseSuppression!==false) return 'clone sem supressão independente';
      if (native.deviceId!==other.deviceId) return 'origem divergente';
      if (native.echoCancellation!==settings.echoCancellation || other.echoCancellation!==native.echoCancellation)
        return 'cancelamento de eco divergente';
      if (native.autoGainControl!==settings.autoGainControl || other.autoGainControl!==native.autoGainControl)
        return 'ganho divergente';
      return '';
    };
    stage=conflict();
    if (stage) throw Error();
    stage='worklet';
    const wasmBinary=await bounded(load(context));
    stage=conflict();
    if (stage) throw Error();
    stage='inicialização do processador';
    if (context.state==='closed') throw Error();
    input=context.createMediaStreamSource(new MediaStream([branch]));
    processor=new AudioWorkletNode(context,NoiseSuppressorWorklet_Name,{
      numberOfInputs:1,numberOfOutputs:1,channelCount:1,channelCountMode:'explicit',outputChannelCount:[1],
      processorOptions:{wasmBinary},
    });
    merger=context.createChannelMerger(2);
    source.connect(merger,0,0);
    input.connect(processor);
    processor.connect(merger,0,1);
    active=true;
    const failed=(reason:string)=>{
      if (!active) return;
      bypass();
      publish('RNNoise · captura nativa · '+reason,true);
      console.warn('[Áudio]',status);
    };
    processor.onprocessorerror=()=>failed('erro no processador');
    branch.addEventListener('ended',()=>failed('clone encerrado'),{once:true});
    publish('RNNoise ativo · STT/Live · biometria nativa');
    console.info('[Áudio] RNNoise · STT/Live · 48 kHz mono · início (ms)',Math.round(performance.now()-start));
    return {node:merger,close,read(buffer:AudioBuffer) {
      if (!active) return;
      const reason=conflict();
      if (reason || buffer.numberOfChannels!==2) {failed(reason || 'canais incompatíveis');return}
      const samples=buffer.getChannelData(1);
      if (!samples.every(Number.isFinite)) {failed('saída inválida');return;}
      return new Float32Array(samples);
    }};
  } catch (error) {
    // Never log a DOMException message, label, device id or raw settings.
    const kind=error instanceof Error && error.message==='timeout'?'tempo esgotado':
      error instanceof Error && ['OverconstrainedError','NotSupportedError','InvalidStateError','NotReadableError'].includes(error.name)
        ? error.name:'';
    const reason=stage+(kind?' · '+kind:'');
    const native=track.getSettings?.(),other=branch?.getSettings?.();
    console.warn('[Áudio] RNNoise indisponível · '+reason,{hz:context.sampleRate,
      supressaoNativa:native?.noiseSuppression,supressaoClone:other?.noiseSuppression,
      ecoNativo:native?.echoCancellation,ecoClone:other?.echoCancellation,
      ganhoNativo:native?.autoGainControl,ganhoClone:other?.autoGainControl});
    const cloned=!!branch;
    close();
    if (cloned && track.readyState!=='ended' && track.getSettings().noiseSuppression!==true) {
      try {
        await bounded(track.applyConstraints({...track.getConstraints(),noiseSuppression:{exact:true}}));
        if (!track.getSettings().noiseSuppression) throw Error();
      } catch {
        publish('RNNoise · falha ao restaurar a entrada nativa',true);
        throw Error('Não consegui restaurar a captura nativa.');
      }
    }
    if (track.readyState!=='ended') publish('RNNoise indisponível · captura nativa · '+reason,true);
  }
}
