export type UiStep =
  | { op:'activate'|'minimize'|'close' }
  | { op:'key'; key:string }
  | { op:'scroll'; direction:'up'|'down' }
  | { op:'click'|'locate'; label:string; tab?:boolean }
  | { op:'type'; label:string; text:string };
export type UiPlan = { window:string; steps:UiStep[] };
export const norm = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
const control = /\b(?:minimiz\w*|ativ[ae]\w*|foqu\w*|focaliz\w*|traga|trazer|rol[ae]\w*|des[cç]a|suba|cliqu\w*|clic[ao]\w*|toqu\w*|escolh\w*|aperte|acion\w*|pression\w*|tecl\w*|digit\w*|preench\w*|selecion\w*|fech\w*|localiz\w*|aponte|mostre|escrev\w*)\b/;
const denied = /\b(?:senha|password|token|pin|credencial|cartao|terminal|prompt de comando|powershell|cmd|shell|executar comando)\b/;
export const shortcuts=['Ctrl+T','Ctrl+Shift+T','Ctrl+L','Ctrl+Tab','Alt+Left'];
export function shortcut(raw:string){
  const s=norm(raw).replace(/[.!?]+$/,'').replace(/^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:pode(?:ria)? )?/,'');
  if(/^(?:restaur\w*|reabr\w*|recuper\w*) (?:as? |a ultima |a ultima das )?(?:abas?|guias?) (?:que (?:eu )?fechei|fechadas?|encerradas?)(?: (?:na janela|no|do) .+)?$/.test(s))return 'Ctrl+Shift+T';
  const key=s.replace(/^(?:tecle|pressione|aperte|use) /,'').replace(/ na janela .+$/,'').replace(/\s*\+\s*/g,'+').replace('esquerda','left');
  return shortcuts.find(k=>k.toLowerCase()===key);
}
export const keys = [...shortcuts,'Enter','Tab','Space','Delete','Backspace','Home','End','PageUp','PageDown','Up','Down','Left','Right'];
export const stopRequest = /^(?:jarvis[, ]+)?(?:par[ae]r?|interrompa|cancel[ae]r?)(?: a tarefa)?[.!? ]*$/i;
export const navigation = /^(?:jarvis[, ]+)?(?:pode(?:ria)? )?(?:va|vai|ir|entr[ae]r?|acesse?|naveg\w*|visit\w*)\s+/;
export function safeRequest(raw:string) {
  return typeof raw==='string' && raw.length<=900 && !denied.test(norm(raw)) &&
    !/\b(nao|nunca|talvez|caso|se|ou|exceto|sem)\b/.test(norm(raw)) &&
    !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(raw);
}
const tabVerb = /\b(?:abr[ae]|abrir|ativ[ae]|va para|mude? para|muda para|troque para|troca para)\s+(?:a )?(?:aba|guia)\b/;
export function isUiRequest(raw:string) {
  const s = norm(raw);
  if (/^(como|por que|explique|o que|sera que|se |quando |nao |nunca )/.test(s)) return false;
  if (/^(?:jarvis[, ]+)?(?:liste|mostre|quais sao) (?:as )?janelas\b/.test(s) ||
      /^(?:observe|inspecione) (?:a |os )?(?:janela|controles|tela)\b/.test(s)) return true;
  if (shortcut(raw))return true;
  if (navigation.test(s) && !/\b(?:pasta|diretorio)\b/.test(s)) return true;
  if (!control.test(s) && !tabVerb.test(s)) return false;
  return /\b(?:janela|botao|controle|campo|link|aba|guia|barra de pesquisa|barra de busca|menu|rota visual|modo visual)\b/.test(s) ||
    /^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:(?:voce )?(?:pode(?:ria)?|consegue)|quero que voce|preciso que voce)?\s*(?:minimiz\w*|rol[ae]\w*|desca|suba|cliqu\w*|clic[ao]\w*|selecion\w*|escolh\w*|toque|pression\w*|apert\w*|tecl\w*|digit\w*|aponte|acion\w*)\b/.test(s);
}

const ops:Record<UiStep['op'],RegExp> = {
  minimize:/\bminimiz\w*/, activate:/\b(?:ativ\w*|foqu\w*|focaliz\w*|traga|trazer)\b/,
  close:/\bfech\w*/, click:/\b(?:cliqu\w*|clic[ao]\w*|toqu\w*|escolh\w*|aperte|acion\w*|pression\w*|tecl\w*|selecion\w*|va|vai|entre|acesse)\b/,
  key:/\b(?:tecl\w*|pression\w*|apert\w*)\b/,
  type:/\b(?:digit\w*|preench\w*|escrev\w*)\b/, scroll:/\b(?:rol[ae]\w*|desca|suba)\b/,
  locate:/\b(?:localiz\w*|aponte|mostre)\b/,
};
function parts(raw:string) {
  return raw.trim().replace(/[.!?]+$/,'').split(/\s*(?:,?\s+e\s+|,\s*|;\s*)(?:depois\s+|em seguida\s+)?(?=(?:minimiz|ativ|foqu|traga|rol|desça|suba|cliq|clic|aperte|acion|pression|digit|preench|selecion|fech|localiz|aponte|mostre|escrev))/i);
}
// Only a single, literal Explorer destination. No shell expression, search
// result, model argument or text from the screen can supply the target.
export function explorerDestination(raw:string) {
  const target=raw.trim().replace(/[.!?]+$/,'').replace(/,?\s+por favor$/i,'')
    .match(/^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:pode(?:ria)? )?(?:abr[ae]|abrir|acesse|acessar)\s+(?:[ao] )?(.+)$/i)?.[1];
  if (!target || /(?:[,;]|\s+e\s+(?:depois|abr\w*|exclu\w*|apag\w*|execut\w*|esvazi\w*)\b)/i.test(target)) return;
  if (/^(?:lixeira(?: do windows)?|recycle bin)$/i.test(target)) return '@lixeira';
  const folder=target.replace(/^(?:pasta|diret[oó]rio) (?:chamad[ao] |de nome |d[ao] )?/i,'');
  const specific=folder.match(/^(.+?) (?:n[ao]|d[ao]|em) (?:minha |meu )?(?:[aá]rea de trabalho|desktop)$/i);
  if (specific && folder!==target) {
    const name=specific[1].replace(/^[“"']|[”"']$/g,'').trim();
    if (name && !/[\\/:]/.test(name)) return 'desktop/'+name;
  }
  if (/^(?:desktop|downloads|documentos|[aá]rea de trabalho|[a-z]:[\\/].+)$/i.test(folder)) return folder;
}
export function destination(raw:string){
  const body=raw.trim().replace(/[.!?]+$/,'').replace(/,?\s+(?:para mim|pra mim|por favor)$/i,'');
  const m=body.match(/^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:pode(?:ria)? )?(?:abr[ae]|abrir|entre|entrar|acesse?|visite|ir|v[aá]|navegue|mostre|selecione|mude)\s+(?:(?:para|em)\s+)?(?:(?:n?[oa]s?|uma?)\s+)?(configura[cç][oõ]es|ajustes|prefer[eê]ncias|aba|guia|perfil|p[aá]gina|site|se[cç][aã]o|menu)\b(.*)$/i);
  if(!m)return;
  const kind=norm(m[1]);
  const settings=/^(configuracoes|preferencias|ajustes)$/.test(kind);
  const tail=m[2].trim();
  if(settings && (!tail || /^(?:do|da) (?:windows|microsoft)$/i.test(tail)))return;
  const parts=tail.match(/^(?:(.+?)\s+)?(?:n[oa]|d[oa]|na janela|da janela)\s+(?:(?:janela|aplicativo|app) (?:d[oa] )?)?(.+)$/i);
  const app=parts && (settings || parts[1]) ? parts[2] : undefined;
  const label=settings?m[1]:parts?.[1]||tail.replace(/^(?:d[oa]|de) /i,'');
  return {kind,label,app,settings};
}

export function windowName(raw:string) {
  if(shortcut(raw)){
    const app=raw.match(/\b(?:no|do) (.+?)[.!?]*$/i);
    if(app && !/\bjanela\b/i.test(raw))return app[1];
  }
  const target=destination(raw);
  if(target?.app)return target.app;
  const title = raw.match(/\bjanela\s+(?:(?:do|da|de)\s+)?(.+?)(?=,|$)/i)?.[1] || '';
  return /^(?:atual|ativa|selecionada|em foco|da frente|em primeiro plano)$/i.test(title.trim())?'':title.trim();
}
function simple(raw:string):UiStep|null {
  const s = norm(raw);
  const combo=shortcut(raw);
  if(combo)return {op:'key',key:combo};
  const key = keys.find(k=>s.replace(/ na janela .+$/,'').endsWith(' '+k.toLowerCase()));
  if (key && ops.key.test(s) && !/botao/.test(s)) return {op:'key',key};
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
  const locate=raw.match(/\b(?:localiz\w*|aponte)\s+(?:(?:o|a|no|na)\s+)?(?:(?:link|item|opção)\s+)?(.+?)(?:\s+na janela.*)?$/i);
  if(locate)return {op:'locate',label:locate[1]};
  const direct = raw.match(/\b(?:click|cliqu\w*|clic[ao]\w*|toque|escolh\w*|selecion\w*|acion\w*|apert\w*|pression\w*|vai|v[áa]|entre|acesse)\s+(?:(?:no|na|em|o|a|ao|para o|para a|para)\s+)?(?:(?:link|perfil|item|opção)\s+)?["“]?(.+?)["”]?(?:\s+na janela.*)?$/i);
  if (direct) return {op:'click',label:direct[1]};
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
  if (!safeRequest(raw) || !isUiRequest(raw)) return null;
  const p = proposal as UiPlan;
  const clauses = parts(raw).map(clean);
  if (!p || typeof p.window!=='string'|| p.window.length>100 || !norm(raw).includes(norm(p.window)) ||
      !Array.isArray(p.steps) || p.steps.length!==clauses.length || clauses.length>5) return null;
  const steps:UiStep[]=[];
  for(const [i,phrase] of clauses.entries()){
    const step=p.steps[i], s=norm(phrase);
    const combo=shortcut(phrase);
    if(combo){
      if(step?.op!=='key'||step.key!==combo)return null;
      steps.push({op:'key',key:combo});
      continue;
    }
    if (!step || !Object.hasOwn(ops,step.op) || (!ops[step.op].test(s) && !(step.op==='click' && tabVerb.test(s)))) return null;
    const title=windowName(phrase);
    if(title && norm(title)!==norm(p.window)) return null;
    if (step.op==='close'||step.op==='minimize') {
      if(i!==clauses.length-1 || /\b(?:aba|guia|menu|painel)\b/.test(s) || step.op==='close' && !/\b(?:feche|fecha|fechar|fechasse)\s+(?:(?:a|essa|esta|minha)\s+)?janela\b/.test(s)) return null;
      steps.push({op:step.op});
    } else if(step.op==='activate'){
      if(i!==0) return null;
      steps.push({op:'activate'});
    } else if(step.op==='key'){
      if (shortcuts.includes(step.key) || !keys.includes(step.key) || !s.split(/\s+/).includes(step.key.toLowerCase())) return null;
      steps.push({op:'key',key:step.key});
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
  return {window:p.window.trim(),steps};
}
