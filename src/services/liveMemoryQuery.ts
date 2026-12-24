import { pageSize, shareable, type MemoryLookup, type MemoryPage } from '../../electron/engines/liveMemory';
import { behavioralPreference, categories, categoryLabels, memoryInventory } from './memoryCategories';
import type { MemoryAtom, MemoryCategory } from './memoryCompressor';
import { rank } from './vaults';
import { hybridMemory } from './hybridMemory';

const fold=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim();
const titleOf=(a:MemoryAtom)=>a.title || a.k.replace(/_/g,' ');
const titleKey=(s:string)=>fold(s).replace(/\bd[oa]s?\b/g,'de');
const aliases=new Map<string,MemoryCategory>();
for(const c of categories) {
  const word=fold(c);
  aliases.set(word,c);
  if(!word.endsWith('s')) aliases.set(word.endsWith('l') ? word.slice(0,-1)+'is' : word+'s',c);
  aliases.set(word.replace(/oes$/,'ao').replace(/s$/,''),c);
  aliases.set(fold(categoryLabels[c]),c);
}
aliases.set('comportamental','comportamento');
aliases.set('comportamentais','comportamento');
const categoryWords=[...aliases.keys()].sort((a,b)=>b.length-a.length).join('|');
const categoryPattern=new RegExp('\\b('+categoryWords+')\\b');
const explicitCategory=new RegExp('^('+categoryWords+')\\b');
const addressWords=/\b(?:tratamento|me (?:cham|trat)\w*|se dirigir a mim|chamad[oa]|se referir a mim)\b/;
const styleWords=/\b(?:tratamento|formalidade|tom de voz|me (?:cham|trat)\w*|se dirigir a mim|falar comigo|estilo de (?:resposta|conversa)|preferencias? de (?:conversa|comunicacao))\b/;
const byPriority=(a:MemoryAtom,b:MemoryAtom)=>Number(!!b.pinned)-Number(!!a.pinned)||b.w-a.w||b.t-a.t||a.k.localeCompare(b.k);

function parse(query:string) {
  const text=fold(query);
  const page=text.match(/\bpagina (?:numero )?(\d+|um|uma|dois|duas|tres)\b/)?.[1];
  const pagina=page ? Number(page)||({um:1,uma:1,dois:2,duas:2,tres:3} as Record<string,number>)[page]||1 : 1;
  const q=text.replace(/\bpagina (?:numero )?\w+\b/g,'').replace(/ por favor$/,'').trim();
  const named=q.match(/\b(?:titulo(?: exato)?|intitulad[oa]|chamad[oa]) (.+?)(?= (?:e |da |na |em |de |a )*categoria\b|$)/);
  const title=named?.[1];
  const scope=named ? q.replace(named[0],'') : q;
  const explicit=scope.match(/\bcategoria(?: de| do| da)? (.+)/);
  const category=explicit ? aliases.get(explicit[1].match(explicitCategory)?.[1]||'') :
    aliases.get(scope.match(categoryPattern)?.[1]||'');
  const grouped=/\b(?:por categoria|cada categoria|todas as categorias)\b/.test(scope);
  const inventory=grouped||/\binventario\b/.test(scope);
  const count=/\b(?:quant[oa]s?|contagem|quantidade|total|numero de|conte|contar)\b/.test(scope);
  const style=!title && (styleWords.test(q)||addressWords.test(q));
  return {q,pagina,title,category,unknown:!!explicit&&!category&&!grouped,inventory,count,style};
}

function safeAtom(a:MemoryAtom) {
  const metadata=[a.k,...a.tags||[]].join(' ');
  return titleOf(a).length<=120 && shareable(a.v) && shareable(titleOf(a)) &&
    !/(?:^|\s)(?:sk-|gsk_|ghp_|nvapi-|ci_live_|AIza)/i.test(metadata) &&
    shareable(metadata.replace(/[_-]/g,' ').replace(/\d+/g,' '));
}

function projectCount(rows:MemoryAtom[]) {
  // Match the HUD's distinction between project names and supporting notes.
  return new Set(rows.filter(a=>a.source==='project_auditor'||/^(?:proj|projeto)_/i.test(a.k)||
    /^projeto\s*:/i.test(a.title||'')||a.tags?.includes('projeto'))
    .map(a=>titleOf(a).trim().replace(/^projeto\s*:\s*/i,'').toLowerCase()).filter(Boolean)).size;
}

export async function queryLiveAtoms(source:MemoryAtom[],profile:string,query:string,
  greeting:(a:MemoryAtom)=>boolean, preference:(a:MemoryAtom)=>boolean, persona:string):Promise<MemoryLookup> {
  const {q,pagina,title,category,unknown,inventory,count,style}=parse(query);
  const pool=memoryInventory(source,profile).atoms.filter(a=>a.c!=='biometria' && a.source!=='biometric');
  const scope=unknown ? [] : pool.filter(a=>!category || a.c===category);
  const exact=title ?? (!category && scope.some(a=>titleKey(titleOf(a))===titleKey(q)) ? q : undefined);
  const auditTitle=exact && shareable(exact) ? {title:exact.slice(0,120)} : {};
  const aggregate=inventory||count;
  // Count using the HUD inventory before applying text-sharing restrictions.
  const matches=exact ? scope.filter(a=>titleKey(titleOf(a))===titleKey(exact)) : scope;
  if(aggregate) {
    const page:MemoryPage={metodo:inventory?'inventario':'contagem',total:matches.length,
      compartilhaveis:matches.filter(safeAtom).length,pagina:1,porPagina:pageSize,proximaPagina:null,registros:[]};
    if(category && category!=='biometria') page.categoria=categoryLabels[category];
    if(inventory) page.porCategoria=Object.fromEntries(categories.filter(c=>c!=='biometria' && (!category||category===c))
      .map(c=>[categoryLabels[c],matches.filter(a=>a.c===c).length]));
    if(category==='projetos') page.projetosIdentificados=projectCount(matches);
    return {page,eligible:pool.length,...auditTitle};
  }
  let rows=matches.filter(safeAtom);
  const eligible=rows.length;
  let metodo:MemoryPage['metodo']='categoria';
  let estiloDaPersona:string|undefined;
  if(exact) {
    metodo='titulo';
  } else if(style && !unknown) {
    metodo='preferencia';
    rows=rows.filter(a=>!greeting(a) && a.c!=='perfil' && a.c!=='relacoes' &&
      (addressWords.test(q) ? addressWords.test(fold(titleOf(a)+' '+a.v)) :
        styleWords.test(fold(titleOf(a)+' '+a.v)) || (preference(a)&&behavioralPreference(a.v))));
    if(!category && !rows.length) {
      const line=persona.split(/[\n.]/).find(s=>/^\s*(?:formalidade:|tratamento\b)/i.test(s));
      if(line && shareable(line)) estiloDaPersona=line.trim().slice(0,180);
    }
  } else if(category && /\b(?:sobre|a respeito de) /.test(q)) {
    const topic=q.split(/\b(?:sobre|a respeito de) /).pop()!;
    rows=rank(rows,topic,rows.length);
  } else if(!category && !unknown) {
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
  const page:MemoryPage={
    metodo,total:rows.length,pagina,porPagina,proximaPagina:pagina*porPagina<rows.length ? pagina+1 : null,
    registros:selected.map(a=>({
      titulo:titleOf(a),categoria:categoryLabels[a.c!],conteudo:a.v.trim().slice(0,400),
      prioridade:a.w,pinned:!!a.pinned,parcial:a.v.trim().length>400,
      ...(greeting(a)?{uso:'abertura' as const}:preference(a)&&behavioralPreference(a.v)?{uso:'estilo' as const}:{}),
    })),
  };
  if(category && category!=='biometria') page.categoria=categoryLabels[category];
  if(estiloDaPersona) page.estiloDaPersona=estiloDaPersona;
  return {page,eligible,...auditTitle};
}
