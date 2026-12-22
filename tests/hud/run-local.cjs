// node tests/hud/run-local.cjs
// Add --explorer or --antigravity only on a Windows desktop for a real launch.
// No provider, microphone, speech or send action is required.
const {spawnSync} = require('node:child_process');
const {resolve,join} = require('node:path');
const root = resolve(__dirname,'../..');
const out = join(root,'node_modules','.cache','jarvis-local-tests');
const main = join(out,'main');
const spec = join(out,'spec');
function run(file,args) {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(file,args,{env,cwd:root,stdio:'inherit',timeout:90000});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
function compile(config,destination,...args) {
  run(process.execPath,['node_modules/typescript/bin/tsc','-p',config,'--outDir',destination,...args]);
}
compile('tsconfig.electron.json',main);
compile('tsconfig.test.json',spec,'--noEmit','false','--rootDir','.','--module','commonjs','--moduleResolution','bundler');
const offline = ['--permission','--allow-fs-read=*'];
run(process.execPath,[...offline,'--allow-fs-write=*',join(spec,'tests/unit/localDesktop.test.js')]);
run(process.execPath,[...offline,join(spec,'tests/unit/localConversation.test.js')]);
if (process.platform === 'win32') {
  const flags = process.argv.slice(2).filter(arg => ['--explorer','--antigravity','--preview'].includes(arg));
  run(require('electron'),['tests/hud/localDesktop.cjs',main,join(spec,'src/services/localIntent.js'),...flags]);
}
