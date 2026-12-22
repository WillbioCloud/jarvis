import assert from 'node:assert/strict';
import { jarvisStreamService } from '../../src/services/geminiStream';
import type { LocalAction } from '../../electron/localTypes';

async function run() {
  // Run exclusively using node --permission --allow-fs-read=* (no network,
  // child processes, writes or real Electron bridge).
  assert.equal(process.permission?.has('net'),false);
  const calls: LocalAction[] = [];
  const replies: string[] = [];
  let provider = 0;
  Object.assign(globalThis, {window:{electronAPI:{
    localAction: async (action: LocalAction) => {
      calls.push(action);
      return {ok:false,message:'Falha confirmada, senhor.'};
    },
    completeModel: async () => { provider++; throw Error('proibido'); },
  }}});
  for (const input of ['Abre o Epic pra mim','Encontra a pasta do projeto',
    'Abra a pasta Teste','Crie a pasta Rascunhos dentro da pasta Teste',
    'Abre o Antigravity e cria um prompt pra revisar a interface']) {
    await jarvisStreamService.streamQuery(input,{onComplete: text => replies.push(text)},undefined,'hud');
  }
  assert.deepEqual(calls.map(a=>a.kind),['launch_app','search_files','open_folder','create_folder','prepare_antigravity']);
  assert.deepEqual(replies,Array(5).fill('Falha confirmada, senhor.'));
  assert.equal(provider,0);
  console.log('OK · conversa no HUD sem chamadas a provedores ou falso sucesso');
}
if (process.permission?.has('net') === false) run().catch(error=>{console.error(error);process.exitCode=1;});
else console.log('Execute com node --permission --allow-fs-read=* para testar offline.');
