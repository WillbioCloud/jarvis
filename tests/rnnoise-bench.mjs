// Synthetic only. No microphone, audio device, network or credential input.
// Run from repository root with node tests/rnnoise-bench.mjs.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {bundleRnnoise} from '../scripts/rnnoise.mjs';
const {source,binary}=await bundleRnnoise();
let Processor;
const context=vm.createContext({AudioWorkletProcessor:class {},registerProcessor(name,ctor){
  assert.equal(name,'NoiseSuppressorWorklet');
  Processor=ctor;
},console,performance,TextDecoder,TextEncoder});
vm.runInContext(source.replaceAll('import.meta.url',"'blob:synthetic'"),context);
const rate=48000;
let seed=10;
function fixture(kind) {
  return Float32Array.from({length:rate*4},(_,i)=>{
    const t=i/rate;
    const noise=((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32-.5)*.045;
    const wave=f=>Math.sin(2*Math.PI*f*t);
    // Vary the fundamental to avoid whole-period ambiguities in lag.
    const pitch=(kind==='external'?223:133)+7*t+2*wave(.8);
    const envelope=Math.max(0,wave(3.5)+.2);
    const voice=envelope*(wave(pitch)+.55*wave(pitch*2)+.2*wave(pitch*7));
    switch(kind) {
      case 'silence':return 0;
      case 'noise':return noise;
      case 'near':return .18*voice+noise;
      case 'external':return .026*voice+noise;
      case 'playback':return .04*wave(440);
    }
  });
}
function db(samples) {
  const tail=samples.subarray(rate);
  const power=tail.reduce((s,n)=>s+n*n,0)/tail.length;
  return +Math.max(-120,10*Math.log10(power)).toFixed(1);
}
function run(input,processor) {
  const out=new Float32Array(input.length);
  for(let i=0;i<input.length;i+=128){
    const frame=input.subarray(i,i+128);
    const result=out.subarray(i,i+128);
    if(processor) processor.process([[frame]],[[result]]);
    else result.set(frame);
  }
  return out;
}
const rss=process.memoryUsage().rss;
const start=performance.now();
const bytes=atob(binary);
const view=new Uint8Array(bytes.length);
for(let i=0;i<bytes.length;i++) view[i]=bytes.charCodeAt(i);
const wasmBinary=view.buffer;
const processor=new Processor({processorOptions:{wasmBinary}});
const startup=performance.now()-start;
const delta=process.memoryUsage().rss-rss;
for (const kind of ['silence','noise','near','external','playback']) {
  const signal=fixture(kind),original=signal.slice();
  const raw=run(signal),filtered=run(signal,processor);
  assert.deepEqual(signal,original);
  assert(filtered.every(Number.isFinite));
  if(kind==='noise')assert(db(filtered)<db(raw));
  if(kind==='silence')assert.equal(db(filtered),-120);
  if(kind==='near')assert(filtered.some(x=>Math.abs(x)>.001));
  if(kind==='near') {
    // Cross-correlation of a modulated signal, excluding startup.
    let lag=0,best=-Infinity;
    for(let offset=0;offset<2400;offset++){
      let correlation=0;
      for(let i=rate;i<rate*2;i+=4) correlation+=raw[i]*filtered[i+offset];
      if(correlation>best){best=correlation;lag=offset}
    }
    console.log('delay samples/ms',lag,lag*1000/rate);
  }
  console.log(kind,db(raw),db(filtered),'dBFS');
}
const input=fixture('near');
for(const filter of [false,true]){
  const cpu=process.cpuUsage(),wall=performance.now();
  for(let i=0;i<5;i++)run(input,filter?processor:null);
  const cost=process.cpuUsage(cpu);
  console.log({filter,seconds:20,cpuMs:(cost.user+cost.system)/1000,wallMs:Math.round(performance.now()-wall)});
}
console.log({startupMs:Math.round(startup),rssDeltaMiB:+(delta/1048576).toFixed(1)});
