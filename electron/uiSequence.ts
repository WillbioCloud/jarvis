import type { UiPlan, UiStep } from './uiPlan';

export class TaskFault extends Error {}
export const stepName=(s:UiStep)=>{
  switch(s.op){
    case 'minimize':return 'Minimizar a janela';
    case 'activate':return 'Ativar a janela';
    case 'close':return 'Fechar a janela';
    case 'key':return 'Teclar '+s.key;
    case 'type':return 'Digitar em “'+s.label+'”';
    case 'scroll':return 'Rolar para '+(s.direction==='down'?'baixo':'cima');
    case 'locate':return 'Localizar “'+s.label+'”';
    case 'click':return 'Acionar “'+s.label+'”';
  }
};
export type Receipt = 'ready'|'dispatching'|'applied'|'verified';
export type Progress = {index:number; completed:number; receipt:Receipt; next?:UiStep; message:string};
export async function sequence(plan:UiPlan,signal:AbortSignal,state:Progress,
  execute:(step:UiStep,report:(phase:Receipt)=>void)=>Promise<boolean>) {
  for(const [index,step] of plan.steps.entries()){
    signal.throwIfAborted();
    state.index=index;
    state.next=plan.steps[index+1];
    state.receipt='ready';
    state.message=stepName(step);
    const ok=await execute(step,phase=>{state.receipt=phase;});
    if(!ok) throw new TaskFault('Não consegui verificar o resultado, senhor.');
    state.receipt='verified';
    state.completed++;
    signal.throwIfAborted();
  }
}
export function outcome(state:Progress,error?:unknown) {
  if (state.receipt==='applied') return 'A ação foi aplicada, mas não confirmei o resultado. Parei sem repetir, senhor.';
  if (state.receipt==='dispatching') return 'A execução pode ter ocorrido. Parei sem repetir, senhor.';
  if (error) return error instanceof TaskFault ? error.message : 'Não consegui concluir o controle dessa janela, senhor.';
  if(!state.completed || state.receipt!=='verified') return 'Não confirmei o resultado, senhor.';
  if(state.message.startsWith('Localizar ')) return 'Localizei '+state.message.slice(10)+', senhor.';
  return 'Concluí e verifiquei '+(state.completed===1?'a ação':'as '+state.completed+' etapas')+', senhor.';
}
