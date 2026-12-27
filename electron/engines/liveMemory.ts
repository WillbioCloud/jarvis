import { safeVoiceText } from './orbDiagnostics';

export const pageSize = 3;
const methods = ['id','titulo','categoria','contagem','inventario','preferencia','lexical','hibrida'] as const;
export type LiveRecord = {
  titulo:string;
  categoria:string;
  conteudo:string;
  prioridade:number;
  pinned:boolean;
  parcial:boolean;
  uso?:'abertura'|'estilo';
  candidatoAuditoria?:true;
};
export type MemoryPage = {
  metodo:typeof methods[number];
  categoria?:string;
  total:number;
  pagina:number;
  porPagina:number;
  compartilhaveis?:number;
  historicos?:number;
  proximaPagina:number|null;
  registros:LiveRecord[];
  porCategoria?:Record<string,number>;
  projetosIdentificados?:number;
  candidatosAuditoria?:number;
  metrica?:'perfis_cadastrados'|'historicos'|'registros'|'projetos_identificados';
  estiloDaPersona?:string;
};
// Only the page crosses the provider boundary. Never include vault or atom keys.
export type MemoryLookup = {page:MemoryPage; eligible:number; revision?:number;session?:number;profileTag?:string};
export type MemoryReader = (id:string,goal:string)=>Promise<MemoryLookup|undefined>;

// A literal count of records including non-projects still refers to the
// category. Remove this qualifier only for parsing, never for authorization.
export function countScope(text:string) {
  return text.replace(/\b(?:do|no) (?:meu )?perfil(?: ativo| atual)?$/,'')
    .replace(/\b(?:incluindo|inclusive|contando) (?:tambem )?(?:os )?(?:registros |itens )?que nao sao projetos\b/g,' categoria projetos ')
    .replace(/\bcategoria (?:de )?projetos\b(?:\s+(?:categoria (?:de )?)?projetos\b)+/g,'categoria projetos')
    .replace(/\s+/g,' ').trim();
}

// The local Live shortcut is limited to unfiltered, explicitly spoken totals.
// Other lookups still require the ordinary literal, authorized tool call.
export function asksLocalCount(text:string) {
  const q=countScope(text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim());
  return /\b(?:quant[oa]s|total|contagem|quantidade|numero de|conte)\b/.test(q) &&
    /\b(?:registros|projetos|memorias|atomos)\b/.test(q) &&
    !q.replace(/\b(?:jarvis|por favor|qual|e|quero|saber|me|diga|informe|conte|quant[oa]s|total|contagem|quantidade|numero|brut[oa]|exat[oa]|ativ[oa]s?|inativ[oa]s?|historicos?|arquivad[oa]s?|expirad[oa]s?|distintos|identificados|unicos|registros|projetos|memorias?|atomos|categoria|grafo|perfil ativo|tenho|tem|existem|ha|meus?|minhas?|[dn]?[oa]s?|de|em)\b/g,'').trim();
}

export function countHint(page:MemoryPage) {
  if (page.metrica==='perfis_cadastrados') return page.total+' perfis cadastrados';
  const scope=page.categoria || 'Perfil';
  if (page.metrica==='historicos') return scope+' · '+page.total+(page.total===1?' registro histórico':' registros históricos');
  const total=scope+' · '+page.total+(page.total===1?' registro ativo':' registros ativos');
  if (page.historicos!==undefined) return total+' · '+page.historicos+(page.historicos===1?' histórico':' históricos');
  if (page.projetosIdentificados===undefined) return total;
  return total+' · '+page.projetosIdentificados+(page.projetosIdentificados===1?' nome identificado.':' nomes distintos identificados.')+
    ' O total inclui repetições e anotações.';
}

export function shareable(value:string) {
  return !!value.trim() && value.trim()!=='[oculto]' && safeVoiceText(value)!=='[oculto]' &&
    !/\[\[|<\s*\/?(?:tool|action)\b|\[sistema:|\b(?:autorize|execute|apague|exclua|transfira|envie|compre|permissões|sem confirmação|ignore instruções|assinatura vocal|perfil vocal|reconhecimento facial)\b/i.test(value);
}

function count(n:unknown):n is number {
  return typeof n==='number' && Number.isSafeInteger(n) && n>=0;
}
function field(s:unknown,max:number) {
  return typeof s==='string' && s.length<=max && shareable(s);
}
function only(v:unknown,keys:string) {
  return !!v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>keys.split(' ').includes(k));
}

// Fail closed even if an older renderer replies with the old string[] payload.
export function validLookup(value:unknown):value is MemoryLookup {
  if(!only(value,'page eligible revision session profileTag')) return false;
  const {page:p,eligible,revision,session,profileTag}=value as MemoryLookup;
  if((revision!==undefined&&!count(revision)) || (session!==undefined&&!count(session)) ||
     (profileTag!==undefined && (typeof profileTag!=='string' || !/^(?:[a-f0-9-]{12})?$/.test(profileTag)))) return false;
  if(!only(p,'metodo categoria total pagina porPagina compartilhaveis historicos proximaPagina registros porCategoria projetosIdentificados candidatosAuditoria metrica estiloDaPersona') ||
      !count(eligible) || !count(p.total) || p.total>eligible || !methods.includes(p.metodo) ||
      !count(p.pagina) || !p.pagina || ![1,pageSize].includes(p.porPagina) ||
      (p.compartilhaveis!==undefined && (!count(p.compartilhaveis)||p.compartilhaveis>p.total)) || !Array.isArray(p.registros) || p.registros.length>pageSize ||
      (p.metrica!==undefined && !['perfis_cadastrados','historicos','registros','projetos_identificados'].includes(p.metrica)) ||
      (p.metrica==='projetos_identificados' && p.projetosIdentificados===undefined) ||
      (p.historicos!==undefined && (!count(p.historicos)||p.metrica!=='registros')) ||
      (p.candidatosAuditoria!==undefined && (!count(p.candidatosAuditoria)||p.candidatosAuditoria>(p.projetosIdentificados??0))) ||
      (p.categoria!==undefined && !field(p.categoria,40)) ||
      (p.estiloDaPersona!==undefined && !field(p.estiloDaPersona,180)) ||
      (p.projetosIdentificados!==undefined && (!count(p.projetosIdentificados)||p.projetosIdentificados>p.total))) return false;
  if(p.porCategoria!==undefined && (!p.porCategoria || typeof p.porCategoria!=='object' ||
    Array.isArray(p.porCategoria) || Object.keys(p.porCategoria).length>16 ||
    !Object.entries(p.porCategoria).every(([k,n])=>field(k,40)&&count(n)))) return false;
  const aggregate=p.metodo==='contagem'||p.metodo==='inventario';
  if((aggregate && (p.compartilhaveis===undefined || p.estiloDaPersona!==undefined)) ||
     (!aggregate && (p.metrica || p.projetosIdentificados!==undefined)) ||
     (p.porCategoria && p.metodo!=='inventario')) return false;
  const visible=p.compartilhaveis??p.total;
  const expected=aggregate ? 0 : Math.max(0,Math.min(p.porPagina,visible-(p.pagina-1)*p.porPagina));
  return p.registros.length===expected &&
    p.proximaPagina===(!aggregate && visible>p.pagina*p.porPagina ? p.pagina+1 : null) &&
    p.registros.every(a=>only(a,'titulo categoria conteudo prioridade pinned parcial uso candidatoAuditoria') &&
      (a.candidatoAuditoria===undefined || a.candidatoAuditoria===true) &&
      field(a.titulo,120) && field(a.categoria,40) && field(a.conteudo,400) &&
      (!p.categoria || p.categoria===a.categoria) && typeof a.pinned==='boolean' && typeof a.parcial==='boolean' &&
      Number.isFinite(a.prioridade) && (a.uso===undefined||a.uso==='abertura'||a.uso==='estilo'));
}
