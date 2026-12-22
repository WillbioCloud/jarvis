export type UiStep =
  | { op:'activate'|'minimize'|'close' }
  | { op:'scroll'; direction:'up'|'down' }
  | { op:'click'|'locate'; label:string; tab?:boolean }
  | { op:'type'; label:string; text:string };
export type UiPlan = { window:string; visual:boolean; steps:UiStep[] };
export const interrupted = (s:string) => /^(?:jarvis[, ]+)?(?:calma|par[ae]r?|interrompa|aguarde|cancel[ae]r?|espere|espera)\b/i.test(s.trim());
const norm = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
const visual = /\b(?:pela |usando (?:a )?|com (?:a )?|via |por )?(?:visao|rota visual|modo visual|captura da janela|print da janela)\b/g;
const control = /\b(?:minimiz\w*|ativ[ae]\w*|foqu\w*|focaliz\w*|traga|trazer|rol[ae]\w*|des[cç]a|suba|cliqu\w*|clic[ao]\w*|aperte|acion\w*|pression\w*|digit\w*|preench\w*|selecion\w*|fech\w*|localiz\w*|aponte|mostre|escrev\w*)\b/;
const denied = /\b(?:envi\w*|send|compr\w*|buy|apag\w*|delet\w*|exclu\w*|remov\w*|purchase|pag[au]\w*|transfer\w*|instal\w*|public\w*|commit|push|senha|password|token|pin|credencial|cartao|admin\w*|terminal|prompt de comando|powershell|cmd|shell|executar comando)\b/;
const tabVerb = /\b(?:abr[ae]|abrir|ativ[ae]|va para|mude? para|muda para|troque para|troca para)\s+(?:a )?(?:aba|guia)\b/;
export function isUiRequest(raw:string) {
  const s = norm(raw);
  if ((!control.test(s) && !tabVerb.test(s)) || /^(como|por que|explique|o que|sera que|se |quando |nao |nunca )/.test(s)) return false;
  return /\b(?:janela|botao|controle|campo|aba|guia|barra de pesquisa|barra de busca|menu|rota visual|modo visual)\b/.test(s) ||
    /^(?:jarvis[, ]+)?(?:minimiz\w*|rol[ae]\w* (?:para |pra )?(?:cima|baixo)|cliqu\w*|clic[ao]\w*)\b/.test(s);
}
export const uiInstruction = 'Converta apenas pedidos diretos sobre controles de uma janela em JSON {"window":"trecho literal do título ou vazio para janela atual","steps":[...]}. Ops: {"op":"activate"}, {"op":"minimize"}, {"op":"close"}, {"op":"scroll","direction":"up" ou "down"}, {"op":"click" ou "locate","label":"nome literal"}, {"op":"type","label":"nome literal","text":"trecho literal"}. Uma operação por oração em ordem. Nunca acrescente ações. Se ambíguo ou não solicitado, devolva null. Pedido: ';

const ops:Record<UiStep['op'],RegExp> = {
  minimize:/\bminimiz\w*/, activate:/\b(?:ativ\w*|foqu\w*|focaliz\w*|traga|trazer)\b/,
  close:/\bfech\w*/, click:/\b(?:cliqu\w*|clic[ao]\w*|aperte|acion\w*|pression\w*|selecion\w*)\b/,
  type:/\b(?:digit\w*|preench\w*|escrev\w*)\b/, scroll:/\b(?:rol[ae]\w*|desca|suba)\b/,
  locate:/\b(?:localiz\w*|aponte|mostre)\b/,
};
function parts(raw:string) {
  return raw.trim().replace(/[.!?]+$/,'').split(/\s*(?:,?\s+e\s+|,\s*|;\s*)(?:depois\s+|em seguida\s+)?(?=(?:minimiz|ativ|foqu|traga|rol|desça|suba|cliq|clic|aperte|acion|pression|digit|preench|selecion|fech|localiz|aponte|mostre|escrev))/i);
}
function windowName(raw:string) {
  const chrome = /\b(?:aba|guia)\b/i.test(raw) && /(?:\b(?:no|do) (?:Google )?Chrome$|^(?:no )?(?:Google )?Chrome,)/i.test(raw);
  if (chrome && !/\bjanela\b/i.test(raw)) return 'Chrome';
  const title = raw.match(/\bjanela\s+(?:(?:do|da|de)\s+)?(.+?)(?=,|$)/i)?.[1] || '';
  return /^(?:atual|ativa|selecionada|em foco|da frente|em primeiro plano)$/i.test(title.trim())?'':title.trim();
}
function simple(raw:string):UiStep|null {
  const s = norm(raw);
  const tab = raw.match(/\b(?:aba|guia)\s+(?:chamada\s+)?["“]?([^"”]+?)["”]?(?:\s+na janela.*|\s+(?:no|do) (?:Google )?Chrome)?$/i);
  if (tab && (ops.click.test(s) || tabVerb.test(s))) return {op:'click',label:tab[1],tab:true};
  const edit = raw.match(/digit\w*\s+["“]?(.+?)["”]?\s+no campo\s+(.+?)(?:\s+na janela.*)?$/i);
  if (edit) return {op:'type',text:edit[1],label:edit[2]};
  if (ops.minimize.test(s) && !/botao/.test(s)) return {op:'minimize'};
  if (ops.close.test(s) && /\bjanela\b/.test(s) && !/aba|botao/.test(s)) return {op:'close'};
  if (ops.activate.test(s) && /janela/.test(s)) return {op:'activate'};
  if (ops.scroll.test(s) && /cima|baixo|suba|desca/.test(s)) return {op:'scroll',direction:/cima|suba/.test(s)?'up':'down'};
  const m = raw.match(/(?:bot[aã]o|controle|aba|menu)\s+(?:de\s+)?["“]?([^"”]+?)["”]?(?:\s+na janela.*)?$/i);
  if (m && (ops.click.test(s)||ops.locate.test(s))) return {op:ops.click.test(s)?'click':'locate',label:m[1]};
  return null;
}
function clean(raw:string) {
  // Do not remove words such as "visão" or "revisão" from dictated text.
  if (ops.type.test(norm(raw))) return raw.trim();
  return raw.replace(/(?:pela |usando (?:a )?|com (?:a )?|via |por )?(?:vis[aã]o|rota visual|modo visual|captura da janela|print da janela)/ig,'').replace(/[, ]+$/,'').trim();
}
export function literalPlan(raw:string) {
  const clauses = parts(raw).map(clean);
  const steps = clauses.map(simple);
  if (steps.some(s=>!s)) return null;
  return {window:clauses.map(windowName).find(Boolean)||'',steps};
}

// Both the renderer and the executor validate the proposal against the final utterance.
export function validatePlan(raw:string, proposal:unknown):UiPlan|null {
  if (typeof raw!=='string' || raw.length>900 || !isUiRequest(raw) ||
    denied.test(norm(raw)) || /\b(nao|nunca|talvez|caso|se|ou|exceto|sem)\b|[\r\n]/.test(norm(raw))) return null;
  const p = proposal as UiPlan;
  const clauses = parts(raw).map(clean);
  if (!p || typeof p.window!=='string'|| p.window.length>100 || !norm(raw).includes(norm(p.window)) ||
      !Array.isArray(p.steps) || p.steps.length!==clauses.length || clauses.length>5) return null;
  const steps:UiStep[]=[];
  for(const [i,phrase] of clauses.entries()){
    const step=p.steps[i], s=norm(phrase);
    if (!step || !Object.hasOwn(ops,step.op) || (!ops[step.op].test(s) && !(step.op==='click' && tabVerb.test(s)))) return null;
    const title=windowName(phrase);
    if(title && norm(title)!==norm(p.window)) return null;
    if (step.op==='close'||step.op==='minimize') {
      if(i!==clauses.length-1 || /\b(?:aba|guia|menu|painel)\b/.test(s) || step.op==='close' && !/\bjanela\b/.test(s)) return null;
      steps.push({op:step.op});
    } else if(step.op==='activate'){
      if(i!==0) return null;
      steps.push({op:'activate'});
    } else if(step.op==='scroll'){
      if (step.direction!=='up' && step.direction!=='down') return null;
      if(!(step.direction==='up'?/cima|suba/:/baixo|desca/).test(s)) return null;
      steps.push({op:'scroll',direction:step.direction});
    } else if ('label' in step) {
      if(typeof step.label!=='string'||!step.label.trim()||step.label.length>90||!s.includes(norm(step.label))) return null;
      if(step.op==='type'){
        if(typeof step.text!=='string'||!step.text.trim()||step.text.length>300||!phrase.includes(step.text)||/[\x00-\x1f]/.test(step.text)) return null;
        steps.push({op:'type',label:step.label,text:step.text});
      } else if (step.op==='click' && /\b(?:aba|guia)\b/.test(s)) {
        const literal = simple(phrase);
        if (literal?.op !== 'click' || !literal.tab || norm(literal.label)!==norm(step.label)) return null;
        steps.push(literal);
      } else steps.push({op:step.op,label:step.label});
    } else return null;
  }
  return {window:p.window.trim(),visual:!!norm(raw).match(visual),steps};
}
