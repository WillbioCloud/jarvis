import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {build} from 'rolldown';

// Keep the package's circular buffer and frame processing. Adapt only WASM
// loading: decode once outside the real-time thread, including under file:.
export async function bundleRnnoise() {
  const input=createRequire(import.meta.url).resolve('@timephy/rnnoise-wasm/NoiseSuppressorWorklet');
  let binary='';
  const bundle=await build({input,platform:'browser',write:false,output:{format:'esm'},
    plugins:[{name:'rnnoise-local-bytes',transform(code,id) {
      if(id.endsWith('rnnoise-sync.js')) {
        return code.replace(/data:application\/octet-stream;base64,([A-Za-z0-9+/]+=*)/,(_,data)=>{
          binary=data;
          return 'data:application/octet-stream;base64,';
        });
      }
      if(id.endsWith('NoiseSuppressorWorklet.js')) {
        const adapted=code.replace('createRNNWasmModuleSync()',
          'createRNNWasmModuleSync({wasmBinary:arguments[0].processorOptions.wasmBinary})');
        if (code===adapted) throw Error('Versão de RNNoise incompatível.');
        return adapted;
      }
    }}]});
  const chunk=bundle.output[0];
  if (!binary || chunk.type!=='chunk' || bundle.output.length!==1) throw Error('Worklet RNNoise incompleto');
  const license=await readFile(resolve(dirname(input),'../LICENSE'),'utf8');
  return {source:'/* @timephy/rnnoise-wasm 1.0.0 · adapted WASM loading\n'+license+'\n*/\n'+chunk.code,binary};
}
