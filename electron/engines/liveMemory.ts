import { safeVoiceText } from './orbDiagnostics';

export const pageSize = 3;
const methods = ['titulo','categoria','contagem','inventario','preferencia','lexical','hibrida'] as const;
export type LiveRecord = {
  titulo:string;
  categoria:string;
  conteudo:string;
  prioridade:number;
  pinned:boolean;
  parcial:boolean;
  uso?:'abertura'|'estilo';
};
export type MemoryPage = {
  metodo:typeof methods[number];
  categoria?:string;
  total:number;
  pagina:number;
  porPagina:number;
  compartilhaveis?:number;
  proximaPagina:number|null;
  registros:LiveRecord[];
  porCategoria?:Record<string,number>;
  projetosIdentificados?:number;
  estiloDaPersona?:string;
};
// Only the page crosses the provider boundary. Never include vault or atom keys.
export type MemoryLookup = {page:MemoryPage; eligible:number; title?:string};
export type MemoryReader = (id:string,goal:string)=>Promise<MemoryLookup|undefined>;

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
  if(!only(value,'page eligible title')) return false;
  const {page:p,eligible,title}=value as MemoryLookup;
  if(!only(p,'metodo categoria total pagina porPagina compartilhaveis proximaPagina registros porCategoria projetosIdentificados estiloDaPersona') ||
      !count(eligible) || !count(p.total) || p.total>eligible || !methods.includes(p.metodo) ||
      !count(p.pagina) || !p.pagina || ![1,pageSize].includes(p.porPagina) ||
      (p.compartilhaveis!==undefined && (!count(p.compartilhaveis)||p.compartilhaveis>p.total)) || !Array.isArray(p.registros) || p.registros.length>pageSize ||
      (title!==undefined && !field(title,120)) || (p.categoria!==undefined && !field(p.categoria,40)) ||
      (p.estiloDaPersona!==undefined && !field(p.estiloDaPersona,180)) ||
      (p.projetosIdentificados!==undefined && (!count(p.projetosIdentificados)||p.projetosIdentificados>p.total))) return false;
  if(p.porCategoria!==undefined && (!p.porCategoria || typeof p.porCategoria!=='object' ||
    Array.isArray(p.porCategoria) || Object.keys(p.porCategoria).length>16 ||
    !Object.entries(p.porCategoria).every(([k,n])=>field(k,40)&&count(n)))) return false;
  const aggregate=p.metodo==='contagem'||p.metodo==='inventario';
  if(aggregate !== (p.compartilhaveis!==undefined) || (aggregate && p.estiloDaPersona!==undefined) ||
     (p.porCategoria && p.metodo!=='inventario')) return false;
  const expected=aggregate ? 0 : Math.max(0,Math.min(p.porPagina,p.total-(p.pagina-1)*p.porPagina));
  return p.registros.length===expected &&
    p.proximaPagina===(!aggregate && p.total>p.pagina*p.porPagina ? p.pagina+1 : null) &&
    p.registros.every(a=>only(a,'titulo categoria conteudo prioridade pinned parcial uso') &&
      field(a.titulo,120) && field(a.categoria,40) && field(a.conteudo,400) &&
      (!p.categoria || p.categoria===a.categoria) && typeof a.pinned==='boolean' && typeof a.parcial==='boolean' &&
      Number.isFinite(a.prioridade) && (a.uso===undefined||a.uso==='abertura'||a.uso==='estilo'));
}
