import { pageSize, shareable, type MemoryLookup, type MemoryPage } from '../../electron/engines/liveMemory';
import { behavioralPreference, categories, categoryLabels, memoryInventory, type MemoryInventory } from './memoryCategories';
import type { MemoryAtom } from './memoryCompressor';
import { addressWords, fold, parseMemoryQuery, selectInventory, styleWords, titleKey, titleOf } from './memoryQuery';
import { rank } from './vaults';
import { hybridMemory } from './hybridMemory';

const byPriority=(a:MemoryAtom,b:MemoryAtom)=>Number(!!b.pinned)-Number(!!a.pinned)||b.w-a.w||b.t-a.t||a.k.localeCompare(b.k);

export async function queryLiveAtoms(source:MemoryAtom[]|MemoryInventory,profile:string,query:string,
  greeting:(a:MemoryAtom)=>boolean, preference:(a:MemoryAtom)=>boolean, persona:string):Promise<MemoryLookup> {
  const snapshot=Array.isArray(source) ? memoryInventory(source,profile) : source;
  const {q,pagina,id,title,category,profiles,projects,historical,both,unknown,inventory,count,style}=parseMemoryQuery(query);
  const {version}=snapshot;
  const audit={revision:version.revision,session:version.session,profileTag:version.auditId};
  const exact=title ?? (!count && !inventory && !category && !id && snapshot.atoms.some(a=>titleKey(titleOf(a))===titleKey(q)) ? q : undefined);
  const stats=selectInventory(snapshot,{category:category??'all',projects,
    list:false,profiles,historical,both,title:exact,id});
  const blocked=unknown || !q || snapshot.version.profile!==profile || profile==='guest';
  const eligible=blocked ? 0 : profiles?snapshot.profiles:historical?snapshot.historical:snapshot.total;
  if(inventory||count||historical||both) {
    const page:MemoryPage={metodo:inventory?'inventario':'contagem',total:blocked?0:stats.total,
      metrica:profiles?'perfis_cadastrados':historical?'historicos':'registros',
      compartilhaveis:blocked?0:stats.visible.length,pagina:1,porPagina:pageSize,proximaPagina:null,registros:[]};
    if(!blocked && !profiles) {
      if(both) page.historicos=stats.historical;
      if(category && category!=='biometria') page.categoria=categoryLabels[category];
      if(inventory) page.porCategoria=Object.fromEntries(categories.filter(c=>c!=='biometria' && (!category||category===c))
        .map(c=>[categoryLabels[c],stats.byCategory.get(c)!]));
      if(category==='projetos' && !historical) {
        if(projects) page.metrica='projetos_identificados';
        page.projetosIdentificados=stats.projects.names.length;
        page.candidatosAuditoria=stats.projects.candidates;
      }
    }
    return {page,eligible,...audit};
  }
  let rows=blocked ? [] : stats.visible;
  let metodo:MemoryPage['metodo']='categoria';
  const topical=category && /\b(?:sobre|a respeito de) /.test(q);
  let estiloDaPersona:string|undefined;
  if(exact || id) {
    metodo=id?'id':'titulo';
  } else if(style && !blocked) {
    metodo='preferencia';
    rows=rows.filter(a=>!greeting(a) && a.c!=='perfil' && a.c!=='relacoes' &&
      (addressWords.test(q) ? addressWords.test(fold(titleOf(a)+' '+a.v)) :
        styleWords.test(fold(titleOf(a)+' '+a.v)) || (preference(a)&&behavioralPreference(a.v))));
    if(!category && !rows.length) {
      const line=persona.split(/[\n.]/).find(s=>/^\s*(?:formalidade:|tratamento\b)/i.test(s));
      if(line && shareable(line)) estiloDaPersona=line.trim().slice(0,180);
    }
  } else if(topical) {
    const topic=q.split(/\b(?:sobre|a respeito de) /).pop()!;
    rows=rank(rows,topic,rows.length);
  } else if(!category && !blocked) {
    // Never use fuzzy matches to relax a title or category constraint.
    metodo='lexical';
    const topic=q.replace(/\b(?:consulte|busque|procure|cite|leia|memorias?|atomos?|registros?|contexto|diga|salvo|salva)\b/g,' ').trim();
    if(!/\b(?:mim|meus?|minhas?|eu|moro|nasci|familia)\b/.test(topic))
      rows=rows.filter(a=>a.c!=='perfil' && a.c!=='relacoes');
    const lexical=rank(rows,topic,rows.length);
    const hits=topic && rows.length && shareable(topic) ? await hybridMemory(rows,topic,lexical) : lexical;
    if(hits!==lexical) metodo='hibrida';
    rows=[...new Set([...hits,...lexical])];
  }
  if(metodo!=='lexical' && metodo!=='hibrida') rows.sort(byPriority);
  const porPagina=/\b(?:cite|diga|mostre|leia|fale|apenas|somente) (?:um|uma)\b/.test(q)?1:pageSize;
  const selected=rows.slice((pagina-1)*porPagina,pagina*porPagina);
  // A paginação percorre apenas o conteúdo compartilhável, sem alterar o total local.
  const total=!blocked && (exact || id || (category && metodo==='categoria' && !topical))
    ? stats.total : rows.length;
  const page:MemoryPage={
    metodo,total,compartilhaveis:rows.length,pagina,porPagina,proximaPagina:pagina*porPagina<rows.length ? pagina+1 : null,
    registros:selected.map(a=>({
      titulo:a.title || 'Registro',categoria:categoryLabels[a.c!],conteudo:a.v.trim().slice(0,400),
      prioridade:a.w,pinned:!!a.pinned,parcial:a.v.trim().length>400,
      ...(a.source==='project_auditor'?{candidatoAuditoria:true as const}:{}),
      ...(greeting(a)?{uso:'abertura' as const}:preference(a)&&behavioralPreference(a.v)?{uso:'estilo' as const}:{}),
    })),
  };
  if(category && category!=='biometria') page.categoria=categoryLabels[category];
  if(estiloDaPersona) page.estiloDaPersona=estiloDaPersona;
  return {page,eligible,...audit};
}
