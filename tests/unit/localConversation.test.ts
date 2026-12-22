import assert from 'node:assert/strict';
import { jarvisStreamService } from '../../src/services/geminiStream';
import { literalPlan, validatePlan } from '../../electron/uiPlan';
import { sequence, outcome, type Progress } from '../../electron/uiSequence';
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
  const q = 'Selecione a aba Detalhes no Chrome';
  const plan = validatePlan(q,literalPlan(q));
  assert(plan && plan.window === 'Chrome');
  assert.deepEqual(plan.steps,[{op:'click',label:'Detalhes',tab:true}]);
  assert(!validatePlan(q,{ ...plan, window:'' }));
  assert(!validatePlan(q,{ ...plan, steps:[{op:'click',label:'Detalhe'}] }));
  const progress: Progress = {index:0,completed:0,receipt:'ready',message:''};
  let actions = 0;
  await assert.rejects(sequence(plan,new AbortController().signal,progress,async (_,report) => {
    report('dispatching');
    actions++;
    report('applied');
    return false;
  }));
  assert.equal(actions,1);
  assert.match(outcome(progress),/sem repetir/);
  console.log('OK · conversa no HUD sem chamadas a provedores ou falso sucesso');
}
if (process.permission?.has('net') === false) run().catch(error=>{console.error(error);process.exitCode=1;});
else console.log('Execute com node --permission --allow-fs-read=* para testar offline.');
