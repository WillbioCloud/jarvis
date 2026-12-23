import {destination,shortcut,keys, literalPlan, navigation, norm, safeRequest, validatePlan, isUiRequest, type UiStep, type UiPlan} from './uiPlan';

export type UiCall = {name:string; args:Record<string,string>};
export type Control = {name:string;role:string;id:string;parent?:string;runtime?:string;focus?:boolean;expanded?:boolean};
export type UiResult = {
  ok:boolean; verified:boolean; message:string; controls?:Control[]; windows?:string[];
  profile?:string; missing?:boolean;
};
export function risky(text:string){
  const words=norm(text.replace(/([a-z])([A-Z])/g,'$1 $2')).replace(/[^a-z0-9]+/g,' ');
  return /\b(?:exclu\w*|apag\w*|delet\w*|remov\w*|lixeira|trash|erase|envi\w*|mandar|send\w*|submit\w*|post|postar|public\w*|publish\w*|push\w*|comprar?|compre|buy|purchase|order|pag[au]\w*|pague|pay\w*|checkout|transfer\w*|confirm\w*|execut\w*|run|iniciar trabalho|start task|fech\w*|clos\w*|sair|exit|quit|salvar|save|download|anex\w*|attach\w*|aceitar|accept|autorizar|allow|permitir|reset|format\w*|cancel\w*|desativ\w*|desinstal\w*|assin\w*|subscribe|finalizar|ok|upload|compartilh\w*|share|instal\w*)\b/.test(words);
}

export const stepLimit = 6;
// Literal clicks stay atomic when a matching control is already present.
export function needsNavigation(raw:string,controls:Control[]){
  if(navigationGoal(raw))return true;
  const step=validatePlan(raw,literalPlan(raw))?.steps[0];
  if(step?.op!=='click' || risky(raw) || /\b(?:aba|guia|perfil|visual|captura|visao)\b/.test(norm(raw)))return false;
  const label=step.label.replace(/^(?:meu|minha|meus|minhas|este|esta|esse|essa)\s+/i,'');
  return controlData(controls).length>0 && !matching(controls,label,c=>c.name).length &&
    !matching(controls,label,c=>c.id||'').length;
}

export function requestedControl(raw:string){
  const step=validatePlan(raw,literalPlan(raw))?.steps[0];
  if(step?.op==='click')return step.label;
  const target=destination(raw);
  if(target)return target.label;
  const text=raw.trim().replace(/\s+na janela .+$/i,'').replace(/[.!?]+$/,'');
  const prefix=norm(text).match(navigation)?.[0];
  return prefix?text.slice(prefix.length).replace(/^(?:(?:para|em|at[eé]) )?(?:n?[oa] |ao )?/i,'').trim():'';
}
export function navigationGoal(raw:string) {
  if(shortcut(raw))return false;
  return !!destination(raw) || navigation.test(norm(raw)) || /^(?:abra|mostre) (?:o |a )?(?:menu|opcao|secao|pagina) .+ na janela\b/.test(norm(raw));
}

// Only a bounded projection is shared. No values, text nodes, window titles or UIA metadata.
export function controlData(controls:Control[]) {
  return controls.filter(c=>{
    const flags=c as Control & {password?:boolean;isPassword?:boolean;IsPassword?:boolean};
    return !flags.password && !flags.isPassword && !flags.IsPassword &&
      /^(Button|Hyperlink|MenuItem|TabItem|TreeItem|ListItem|HeaderItem|Group)$/.test(c.role) &&
      typeof c.name==='string' && c.name.trim() && c.name.length<=90 &&
      typeof c.id==='string' && c.id.length<=120 &&
      !/senha|passw|credential|secret|token|\bpin\b|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/i.test(c.name+' '+c.id);
  }).slice(0,100).map(({name,role,id})=>({name,role,id}));
}

export function observedTarget(controls:Control[],label:string) {
  const matches=controlData(controls).filter(c=>c.name===label);
  const items=matches.filter(c=>['ListItem','TreeItem','TabItem','MenuItem'].includes(c.role));
  const c=matches.length===1?matches[0]:items.length===1 && matches.every(c=>c===items[0] || c.role==='Button')?items[0]:undefined;
  if(!c)return;
  if(!/^(Button|Hyperlink|MenuItem|TabItem|TreeItem|ListItem)$/.test(c.role) ||
     risky(c.name+' '+c.id) || /\[\[|[<>{}]|ignore|instru[cç]|system prompt|assistant|clique|click|http[s]?:/i.test(c.name+' '+c.id))return;
  return c;
}

export function matching<T>(items:T[],label:string,name:(item:T)=>string):T[] {
  const exact=items.filter(item=>name(item)===label);
  if(exact.length)return exact;
  const clean=(s:string)=>norm(s).replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const q=clean(label);
  if(!q)return [];
  const normalized=items.filter(item=>clean(name(item))===q);
  return normalized.length?normalized:items.filter(item=>clean(name(item)).includes(q));
}

type Field={type:'string';enum?:string[]};
const field:Field={type:'string'};
function definition(name:string,description:string,properties:Record<string,Field>,required:string[]=[]) {
  return {name,description,argsSchema:{type:'object' as const,properties,required,additionalProperties:false}};
}
export const uiTools=[
  definition('ui_list_windows','Listar janelas visíveis',{}),
  definition('ui_observe','Observar controles acessíveis da janela',{window:field}),
  definition('ui_click','Clicar ou selecionar pelo nome',{window:field,label:field},['label']),
  definition('ui_locate','Localizar sem acionar',{window:field,label:field},['label']),
  definition('ui_type','Digitar o texto literal em um campo vazio',{window:field,label:field,text:field},['label','text']),
  definition('ui_key','Pressionar uma tecla no controle com foco',{window:field,key:{type:'string',enum:keys}},['key']),
  definition('ui_scroll','Rolar uma página',{window:field,direction:{type:'string',enum:['up','down']}},['direction']),
  definition('ui_window','Controlar uma janela',{window:field,action:{type:'string',enum:['activate','minimize','close']}},['action']),
  definition('chrome_profile','Identificar perfil do Chrome pelo nome',{label:field,mode:{type:'string',enum:['lookup','activate']}},['label']),
  definition('open_browser','Abrir URL HTTP(S) e conferir a barra de endereços',{url:field,profile:field,browser:{type:'string',enum:['chrome']}},['url']),
];
export function parseCall(value:unknown):UiCall|null {
  const c=value as UiCall;
  const tool=uiTools.find(t=>t.name===c?.name);
  if(!tool || Object.keys(c).some(k=>k!=='name'&&k!=='args') || !c.args ||
     typeof c.args!=='object'||Array.isArray(c.args))return null;
  const {required,properties}=tool.argsSchema;
  if(required.some(k=>!Object.hasOwn(c.args,k)))return null;
  for(const [k,v] of Object.entries(c.args)){
    if(!Object.hasOwn(properties,k)||typeof v!=='string'||!v.trim()||v.length>900||
        /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(v)||
        properties[k].enum && !properties[k].enum!.includes(v))return null;
  }
  return c;
}
export function stepCall(step:UiStep,window:string):UiCall {
  const args:Record<string,string>=window?{window}:{};
  if('label' in step)args.label=step.label;
  switch(step.op){
    case 'activate': case 'minimize': case 'close':return {name:'ui_window',args:{...args,action:step.op}};
    case 'key':args.key=step.key;break;
    case 'type':args.text=step.text;break;
    case 'scroll':args.direction=step.direction;break;
  }
  return {name:'ui_'+step.op,args};
}
export function callPlan(raw:string,call:UiCall):UiPlan|null {
  const {window='',action,...args}=call.args;
  const op=call.name==='ui_window'?action:call.name.slice(3);
  const shortcut=validatePlan(raw,{window,steps:[{op,...args}]});
  if(shortcut)return shortcut;
  const q=norm(raw);
  if(!safeRequest(raw)||!desktopRequest(raw)||!actionIntent.test(q)||op!=='click'||
    args.label.length>90||window.length>100||!q.includes(norm(window))||
    !q.includes(norm(args.label))||/\b(?:aba|guia|janela)\b/.test(q))return null;
  return {window,steps:[{op:'click',label:args.label}]};
}
export function webUrl(value:string):URL|null {
  try {
    const url=new URL(value);
    if(!/^https?:\/\//i.test(value)||url.username||url.password||/[\s\\]/.test(value))return null;
    return url;
  }catch{return null;}
}
export function requestedSite(raw:string){
  if(!safeRequest(raw))return;
  const q=norm(raw).replace(/[.!?]+$/,'');
  const account=q.match(/\b(?:meu perfil|minha conta|minha pagina) (?:n[oa]|d[oa]|em) ([a-z0-9.-]+)$/);
  if(account && /^(?:jarvis[, ]+)?(?:pode )?(?:abr\w+|vai|va|ir|entr\w+|acess\w+|naveg\w+|visit\w+)\b/.test(q)){
    const site=account[1];
    const host=site.includes('.')?site:site+'.com';
    if(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host))return {site,host};
  }
}
// Names are aliases for known public home pages. Never turn arbitrary app names,
// labels or dictated text into a guessed domain.
const homePages=new Map(Object.entries({
  instagram:'instagram.com',youtube:'youtube.com',google:'google.com',github:'github.com',
  chatgpt:'chatgpt.com',facebook:'facebook.com',linkedin:'linkedin.com',reddit:'reddit.com',
  gmail:'mail.google.com',whatsapp:'web.whatsapp.com',outlook:'outlook.live.com',
  wikipedia:'wikipedia.org',tiktok:'tiktok.com',twitch:'twitch.tv',spotify:'open.spotify.com',
}));
export function browserDestination(raw:string) {
  if(!safeRequest(raw))return;
  const clean=raw.trim().replace(/,?\s+(?:por favor|para mim|pra mim)[.!?]*$/i,'');
  const text=/https?:\/\/\S+$/i.test(clean)?clean:clean.replace(/[.!]+$/,'');
  const verb=text.match(/^(?:(?:jarvis|por favor|voce|você|pode|poderia|consegue|me|quero que você)[, ]+)*(abr[ae]|abrir|acess[ae]|acessar|visite|visitar|entr[ae]r?|ir|vai|v[aá]|navegue|cri[ae]r?)\s+(.+)$/i);
  if(!verb)return;
  let body=verb[2];
  let chrome=false, tab=false;
  // Keep the original spelling of URL paths, query strings and fragments.
  const strip=(re:RegExp)=>{
    const next=body.replace(re,'').trim();
    if(next===body)return false;
    body=next;
    return true;
  };
  const browser=/^(?:(?:n[oa]|pel[oa]|d[oa]|usando|com|o)\s+)?(?:navegador\s+)?(?:google\s+)?chrome(?:\s+|,\s*|$)/i;
  const newTab=/^(?:(?:em|n[ao]|numa?|uma?|a|outra|nova)\s+)*(?:aba|guia)\b\s*(?:nova\b\s*)?/i;
  const join=/^(?:(?:para|com|em|no|na|ao|o|a|do|da|de|site|p[aá]gina)\s+)*/i;
  chrome=strip(/\s+(?:no|pelo|do|usando o|com o)\s+(?:navegador\s+)?(?:google\s+)?chrome$/i);
  tab=strip(/\s+(?:em|numa?|na)\s+(?:uma\s+)?(?:nova\s+)?(?:aba|guia)(?:\s+nova)?$/i);
  if(strip(browser))chrome=true;
  if(strip(newTab))tab=true;
  if(strip(browser))chrome=true;
  if(tab||chrome) strip(/^(?:,?\s*e\s+)?(?:depois\s+)?(?:abr[ae]|abrir|acesse?|entre|visite|v[aá]|ir|navegue)\s+/i);
  strip(join);
  if(!body||(/^cri/i.test(verb[1])&&!tab))return;
  // A named existing tab is selected through UIA. Never turn that into a fresh navigation.
  if(tab && !/\b(?:uma|nova|outra|com|em|numa)\b/i.test(text))return;
  const home=homePages.get(norm(body));
  const url=home?'https://'+home+'/':literalUrl('Abra '+body);
  if(!url)return;
  return {url,chrome,tab};
}
export function directUrl(raw:string){
  return browserDestination(raw)?.url ?? literalUrl(raw);
}
function literalUrl(raw:string){
  const absolute=raw.trim().match(/^(?:jarvis[, ]+)?(?:pode )?(?:abr\w+|vai|v[áa]|ir|entr\w+|acess\w+|naveg\w+|visit\w+)\s+(?:(?:o|no|em|para|site)\s+)*(https?:\/\/\S+)$/i);
  if(absolute)return webUrl(absolute[1])?.href;
  const match=raw.trim().match(/^(?:jarvis[, ]+)?(?:pode )?(?:abr\w+|vai|v[áa]|ir|entr\w+|acess\w+|naveg\w+|visit\w+)\s+(?:(?:o|no|em|para|site)\s+)*((?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:[\/?#]\S*)?)$/i);
  if(!match)return;
  return webUrl(/^https?:/i.test(match[1])?match[1]:'https://'+match[1])?.href;
}

// A direct request may use phrasing the literal shortcut does not recognize.
// For the router, bind every proposed value to this one user clause, never
// to prior model output or to labels supplied by a page.
const actionIntent=/^(?:(?:jarvis|por favor|voce|pode|poderia|consegue|quero que|preciso que|me)[, ]+)*(?:marqu\w*|desmarqu\w*|escolh\w*|acion\w*|toqu\w*|d[e] um clique|mude|troque|avance|volte|navegu\w*|pression\w*|selec\w*|cliqu\w*|clic\w*)\b/;
export function desktopRequest(raw:string){
  return (navigationGoal(raw) && !/\b(?:pasta|diretorio)\b/.test(norm(raw))) || isUiRequest(raw) || !!requestedChromeProfile(raw,false) || !!requestedSite(raw) || !!directUrl(raw) ||
    actionIntent.test(norm(raw)) && /\b(?:link|botao|opcao|item|controle|aba|guia|menu|caixa|janela|perfil)\b/.test(norm(raw));
}

export function requestedChromeProfile(raw:string,chrome:boolean){
  const match=raw.trim().match(/^(?:jarvis[, ]+)?(?:pode )?(?:selecion[ae]r?|escolha|ative|abra)\s+(?:o )?perfil\s+(.+?)(\s+(?:no|do) (?:Google )?Chrome)?[.!?]*$/i);
  if(match && (chrome || match[2]))return match[1].trim();
}
