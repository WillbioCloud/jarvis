import {destination,explorerDestination,shortcut} from '../../electron/uiPlan';
import type { LocalAction } from '../../electron/localTypes';

type Decision = LocalAction | { kind: 'review' | 'cancel' | 'send' } | { kind: 'reply'; message: string };
const ask = (message: string): Decision => ({ kind:'reply', message });
const clean = (s: string) => s.trim().replace(/^[“"']|[”"']$/g,'').trim();
function request(s: string) {
  return s.trim().replace(/^(?:ei[, ]+)?(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:(?:voc[eê] )?(?:pode(?:ria)?|consegue)|quero que (?:voc[eê] )?|preciso que (?:voc[eê] )?)\s*/i,'')
    .replace(/^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:me\s+)?/i,'')
    .replace(/^(?:quero|preciso|queria|gostaria de|d[aá] (?:pra|para)|tem como)\s+(?=abrir|iniciar|encontrar|buscar|achar|localizar|criar|preparar)/i,'')
    .replace(/[.!?]+$/,'').replace(/(?:,?\s+(?:a[ií]|p(?:a)?ra mim|por favor))+$/i,'').trim();
}

export function buildDraft(goal: string) {
  const reviewUI = /\b(interface|ui|ux|layout|tela|visual|design)\b/i.test(goal);
  const scope = reviewUI
    ? 'Percorra os principais fluxos da interface em telas largas e estreitas. Verifique hierarquia visual, legibilidade, contraste, navegação por teclado e feedback nos estados de carregamento, vazio e erro.'
    : 'Examine primeiro o contexto do projeto e as restrições existentes. Identifique os componentes envolvidos e proponha mudanças pequenas que preservem o comportamento atual.';
  return 'Preciso de ajuda para ' + goal + '.\n\n' + scope +
    '\n\nPara cada achado, indique onde ocorre, como reproduzir, impacto e correção sugerida, em ordem de prioridade. Separe evidências de hipóteses. Termine com critérios de validação. Entregue apenas a análise, sem alterar arquivos.';
}

const excluded = /^(?:porta|janela|tela|agenda|(?:meus? |minhas? )?(?:lembretes?|compromissos?|notas?|imagens?|mem[oó]ria)|painel|hud|chat|site|youtube|google$|github$|chatgpt$|https?:|arquivo\b|hist[oó]rico)(?:\b|$)/i;
const compound = /\s+e\s+(?:depois\s+)?(?:abr|mostr|list|pesquis|apert|pression|cliqu|consult|cri|toc|envi|fech)/i;
const createVerb = /^(?:cri[ae]|criar|fa[cç]a|fazer|monte|monta|nova)\s+/i;
const appName = (s:string) => clean(s.replace(/^(?:(?:[oa]s?|uma?|n[oa])\s+)?(?:(?:app|aplicativo|programa)\s+)?/i,''));
const openVerb = /^(?:abr[ae]|abrir|inici[ae]|iniciar|acesse?|acessar|execut[ae]|executar|rod[ae]|rodar|entre|entrar)\s+/i;

export function directDesktop(raw: string): Decision | null {
  const q = request(raw);
  if(destination(q)||shortcut(q))return null;
  if (/^(?:calma|esper[ae]|segura|muda|mude|altera|altere|revis[ae]|revisar|corrij[ae]|ajust[ae])(?:\b|$)/i.test(q) &&
      /^(?:calma|esper[ae]|segura|revis[ae]r?)$|\b(?:isso|rascunho|prompt|texto|antes|antigravity)\b/i.test(q)) return {kind:'review'};
  if (/^(?:cancel[ae]r?|desist[io]|n[aã]o envi[ae]|deixa pra l[aá])(?:\s+(?:o )?(?:envio|prompt|rascunho|isso|do antigravity))?$/i.test(q)) return {kind:'cancel'};
  if (/^(?:sim|ok|confirmo|autorizo|mand[ae]r?|envi[ae]r?|pode enviar|manda bala)(?:\s+(?:o )?(?:prompt|rascunho|isso|agora))?$/i.test(q)) return {kind:'send'};
  if (/^(?:fech[ae]r?|encerr[ae]r?|finaliz[ae]r?)\s+/i.test(q) && !/\b(?:agenda|notas|painel|imagens|hud)\b/i.test(q) ||
      /^(?:(?:fa[cç]a|faz|fazer|d[eê]|dar|crie|criar)\s+(?:(?:um|o)\s+)?)?(?:git\s+)?(?:commit(?:a|ar|e)?|push)\b/i.test(q))
    return ask('Essa ação está bloqueada, senhor. Ainda não há um executor com aprovação segura.');
  if (/^(?:se |caso |n[aã]o |nunca |como |me explique|por que )|[\r\n]/i.test(q)) return null;

  if (/\bantigravity\b/i.test(q) && /\b(?:prompt|rascunho)\b/i.test(q)) {
    if (/^(?:envi|mand|public)/i.test(q)) return ask('Use o botão do Antigravity para enviar, senhor.');
    if (/\bantigravity ide\b/i.test(q)) return ask('A preparação está disponível no Antigravity, senhor. Deseja usar esse aplicativo?');
    if (!/^(?:abr|inici|cri|escrev|prepar|mont|fa[cç]|faz|elabor|ger)/i.test(q)) return null;
    const goal = clean(q.split(/\b(?:prompt|rascunho)\b/i)[1].replace(/\b(?:no|para o|pro)\s+antigravity\b/ig,'')
      .trim().replace(/^(?:pra|para|de|sobre|que)\s+|^:\s*/i,''));
    return goal ? {kind:'prepare_antigravity',draft:buildDraft(goal)} : ask('Qual é o objetivo do prompt, senhor?');
  }
  if (compound.test(q)) return null;
  const target=explorerDestination(q);
  if (target) return {kind:'open_folder',folder:target};
  const list = q.match(/^(?:liste?|listar|mostr[ae]|o que tem)\s+(?:(?:os|as) )?(?:(?:arquivos|pastas)(?: e (?:arquivos|pastas))? )?(?:da|do|no|na|em)\s+(?:pasta )?(.+)$/i);
  if (list && /pastas?|arquivos?|desktop|downloads|documentos|[aá]rea de trabalho|projeto/i.test(q))
    return {kind:'search_files',query:'*',root:clean(list[1]),foldersOnly:/pastas/i.test(q) && !/arquivos/i.test(q),shallow:true};
  const folder = q.match(/^(?:abr[ae]r?|abrir|acesse?|acessar|entre|entrar|mostr[ae]r?|mostrar|ir)\s+(?:n[oa] |[oa] |em )?(?:pasta|diret[oó]rio)\b\s*(?:d[aeo] )?(.*)$/i);
  if (folder) return folder[1] ? {kind:'open_folder',folder:clean(folder[1])} : ask('Qual pasta, senhor?');
  const find = q.match(/^(?:encontr[ae]r?|ach[ae]r?|bus(?:ca|car|que)|procur[ae]r?|localiz[ae]r?|cad[eê]|onde (?:est[aá]|fica|t[aá]))\s+(?:por )?(?:(?:o|a|um|uma|meu|minha|os|as) )?(?:minh[ao] )?(pastas?|diret[oó]rios?|arquivos?|documentos?)\b\s*(?:(?:chamad[ao]|de nome|d[aeo]) )?(.*)$/i);
  const filename = q.match(/^(?:encontr[ae]r?|ach[ae]r?|bus(?:ca|car|que)|procur[ae]r?|localiz[ae]r?|cad[eê])\s+(?:(?:o|a|meu|minha) )?([^\\/:]+\.[a-z0-9]{1,10})$/i);
  if (!find && filename && !/\b(?:site|internet|web)\b|\.(?:com|br|org|net)$/i.test(filename[1]))
    return {kind:'search_files',query:clean(filename[1])};
  if (find) {
    const [name,root] = find[2].split(/\s+(?:n[oa]|em|dentro d[ao])\s+(?:pasta\s+)?(?=desktop$|downloads$|documentos$|projeto$|[aá]rea de trabalho$|[a-z]:[\\/])/i);
    return name ? {kind:'search_files',query:clean(name),foldersOnly:/^(pasta|diret)/i.test(find[1]),root} :
      ask('Qual nome devo procurar, senhor?');
  }
  if (createVerb.test(q) && /^(?:(?:(?:uma?|a|o) )?(?:pasta|diret[oó]rio)\b|(?!(?:um|uma|o|a|arquivo|nota|texto|documento|lembrete|prompt)\s).+?\s+dentro d)/i.test(q.replace(createVerb,''))) {
    const body = q.replace(createVerb,'').replace(/^(?:(?:uma?|a|o) )?(?:pasta|diret[oó]rio)\b\s*(?:chamad[ao] |de nome )?/i,'');
    const parts = body.match(/^(.+?)\s+(?:n[oa]|em|dentro d[aeo])\s+(?:pasta (?:d[aeo] )?)?(.+)$/i);
    if (parts && !/\s(?:ou|e)\s/i.test(parts[1]+' '+parts[2])) return {kind:'create_folder', name:clean(parts[1]),parent:clean(parts[2])};
    const there = body.match(/^(.+?)\s+(?:dentro dela|nessa pasta|nela)$/i);
    if (there) return {kind:'create_folder',name:clean(there[1]),parent:'@painel'};
    if (!body || /^(?:na|no|em|dentro) /i.test(body)) return ask('Qual nome devo dar à pasta, senhor?');
    if (/\s(?:ou|e)\s/i.test(body)) return ask('Qual nome e qual destino devo usar, senhor?');
    if (!/\s(?:em|na|no|dentro)\s/i.test(q)) return ask('Em qual pasta devo criar, senhor?');
    return null;
  }
  if (openVerb.test(q)) {
    if (/^(?:o |um )?arquivo\b/i.test(q.replace(openVerb,'')))
      return ask('Posso localizar o arquivo pelo nome, senhor. A abertura de arquivos está bloqueada.');
    if (/^(?:essa pasta|esta pasta|ela)$/i.test(q.replace(openVerb,'')))
      return {kind:'open_folder',folder:'@painel'};
    const name = appName(q.replace(openVerb,''));
    if (/^(?:desktop|downloads|documentos|[aá]rea de trabalho|[a-z]:[\\/].+)$/i.test(name)) return {kind:'open_folder',folder:name};
    if (excluded.test(name) || /\.(com|org|net|br|io|dev|ai)\b/i.test(name)) return null;
    if (/^(app|programa|aplicativo)$| (?:ou|e) /i.test(name)) return ask('Qual aplicativo, senhor?');
    return {kind:'launch_app',appName:name};
  }
  return null;
}

// For less literal requests, only the current utterance enters the classifier.
// Never send a directory listing, tool outcome, draft edit or catalog to it.
export async function planDesktop(raw: string, classify: (instruction: string) => Promise<string>): Promise<Decision | null> {
  const direct = directDesktop(raw);
  if (direct) return direct;
  if(destination(request(raw))||shortcut(raw))return null;
  const q = request(raw);
  if (!/\b(?:pasta|diret[oó]rio|arquivo|aplicativo|app|programa|antigravity)\b/i.test(q) ||
      !/^(?:quero|preciso|gostaria|d[aá] pra|vamos|localiz|achar|me ajud|mostr|procur|v[eê] |busc|deix|prepar|coloc|tent|cri|abr|tem como)/i.test(q) ||
      /[\n\r]|\b(?:n[aã]o|nunca|se|caso|ou|conte[uú]do|ler|leia|salvar|nota|lembrete)\b/i.test(q) || compound.test(q)) return null;
  const instruction = 'Identifique uma única ação local explicitamente pedida. Retorne JSON puro com kind e somente os campos indicados: launch_app(appName), search_files(query,foldersOnly boolean), open_folder(folder), create_folder(name,parent), prepare_antigravity(goal). Extraia trechos literais sem artigos. Se faltar informação, responda {"kind":"ask"}. Se não for pedido direto de ação local, responda {"kind":"none"}. Pedido: ' + JSON.stringify(q);
  try {
    const a = JSON.parse(await classify(instruction));
    const literal = (s: unknown) => {
      if (typeof s !== 'string' || !s.trim() || s !== s.trim()) return false;
      const index = q.toLowerCase().indexOf(s.toLowerCase());
      return index >= 0 && !/[\p{L}\p{N}]/u.test(q[index-1] || '') && !/[\p{L}\p{N}]/u.test(q[index+s.length] || '');
    };
    switch (a.kind) {
      case 'none': return null;
      case 'search_files': if (literal(a.query)) return {kind:a.kind,query:a.query,foldersOnly:a.foldersOnly===true}; break;
      case 'open_folder': if (literal(a.folder) && /abrir|aces|entrar/i.test(q)) return {kind:a.kind,folder:a.folder}; break;
      case 'launch_app': if (literal(a.appName) && /abrir|iniciar|rodar|executar/i.test(q) && !/\b(?:arquivo|pasta|diret[oó]rio)\b/i.test(q))
        return {kind:a.kind,appName:appName(a.appName)}; break;
      case 'create_folder': if (literal(a.name) && literal(a.parent) && /cri[ae]|nova pasta/i.test(q) && /\s(?:em|na|no|dentro)\s/i.test(q))
        return {kind:a.kind,name:a.name,parent:a.parent}; break;
      case 'prepare_antigravity': if (literal(a.goal) && /\bantigravity\b/i.test(q) && /prompt|rascunho/i.test(q))
        return {kind:a.kind,draft:buildDraft(a.goal)}; break;
    }
  } catch { /* No free-form tool fallback on an invalid plan. */ }
  return ask('Qual é o nome e o destino, senhor?');
}
