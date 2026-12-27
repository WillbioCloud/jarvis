import { countScope, shareable } from '../../electron/engines/liveMemory';
import type { MemoryAtom, MemoryCategory } from './memoryCompressor';
import { categories, categoryLabels, type MemoryInventory } from './memoryCategories';

export type InventoryQuery = {
  category:MemoryCategory|'all'; projects:boolean; list:boolean;
  profiles?:boolean; historical?:boolean; both?:boolean; title?:string; id?:string; unknown?:boolean;
};

export const fold=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim();
export const titleOf=(a:MemoryAtom)=>a.title || a.k.replace(/_/g,' ');
export const titleKey=(s:string)=>fold(s).replace(/\bd[oa]s?\b/g,'de');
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
export const addressWords=/\b(?:tratamento|me (?:cham|trat)\w*|se dirigir a mim|chamad[oa]|se referir a mim)\b/;
export const styleWords=/\b(?:tratamento|formalidade|tom de voz|me (?:cham|trat)\w*|se dirigir a mim|falar comigo|estilo de (?:resposta|conversa)|preferencias? de (?:conversa|comunicacao))\b/;

export function parseMemoryQuery(query:string) {
  const text=fold(query);
  const page=text.match(/\bpagina (?:numero )?(\d+|um|uma|dois|duas|tres)\b/)?.[1];
  const pagina=page ? Number(page)||({um:1,uma:1,dois:2,duas:2,tres:3} as Record<string,number>)[page]||1 : 1;
  const q=text.replace(/\bpagina (?:numero )?\w+\b/g,'').replace(/ por favor$/,'').trim();
  const named=q.match(/\b(?:titulo(?: exato)?|intitulad[oa]|chamad[oa]) (.+?)(?= (?:e |da |na |em |de |a )*categoria\b|$)/);
  const title=named?.[1];
  const id = query.match(/(?:^|\s)(?:id|identificador|chave)(?:\s*[:#=]\s*|\s+)([\p{L}\p{N}_.:-]+)/iu)?.[1]?.replace(/\.$/,'');
  const scope=countScope(named ? q.replace(named[0],'') : id ? q.split(/\b(?:id|identificador|chave)\b/)[0] : q)
    .replace(/\b(?:do |no )?(?:meu )?perfil ativo\b/g,'');
  const explicit=scope.match(/\bcategoria(?: de| do| da)? (.+)/);
  const category=explicit ? aliases.get(explicit[1].match(explicitCategory)?.[1]||'') :
    aliases.get(scope.match(categoryPattern)?.[1]||'');
  const grouped=/\b(?:por categoria|cada categoria|todas as categorias)\b/.test(scope);
  const inventory=grouped||/\binventario\b/.test(scope);
  const count=/\b(?:quant[oa]s?|contagem|quantidade|total|numero de|conte|contar)\b/.test(scope);
  const style=!id && !title && (styleWords.test(q)||addressWords.test(q));
  const profiles = count && !explicit && /\b(?:perfis|pessoas cadastradas|perfis pessoais)\b/.test(scope);
  const archived = /\b(?:historicos?|inativ[oa]s?|arquivad[oa]s?|expirad[oa]s?|vencid[oa]s?)\b/.test(scope);
  const both = archived && /\bativ[oa]s?\b/.test(scope);
  const projects = category==='projetos' && !archived && !id && !title &&
    !/\b(?:atomos|registros|categoria|itens|elementos|nos)\b/.test(scope);
  return {q,pagina,id,title,category,profiles,projects,historical:archived&&!both,both,
    unknown:!!explicit&&!category&&!grouped,inventory,count,style};
}

export function safeAtom(a:MemoryAtom) {
  const metadata=[a.k,...a.tags||[]].join(' ');
  return a.c!=='biometria' && a.previousCategory!=='biometria' && a.source!=='biometric' &&
    titleOf(a).length<=120 && shareable(a.v) && shareable(titleOf(a)) &&
    !/(?:^|\s)(?:sk-|gsk_|ghp_|nvapi-|ci_live_|AIza)/i.test(metadata) &&
    shareable(metadata.replace(/[_-]/g,' ').replace(/\d+/g,' '));
}


export function byReference(rows:MemoryAtom[], ref:{id?:string;title?:string}) {
  if (ref.id) {
    const id=ref.id.toLowerCase();
    return rows.filter(a=>[a.k,a.id].some(k=>k?.toLowerCase()===id));
  }
  if (ref.title) return rows.filter(a=>titleKey(titleOf(a))===titleKey(ref.title!));
  return rows;
}

export function filterRecords(rows:MemoryAtom[], text:string) {
  if (!text.trim()) return rows.slice();
  const ref=parseMemoryQuery(text);
  if (ref.id || ref.title) return byReference(rows,ref).filter(a=>!ref.unknown && (!ref.category||a.c===ref.category));
  const term=fold(text);
  return rows.filter(a=>fold([a.id,a.k,a.title,a.v,...a.tags??[]].join(' ')).includes(term));
}

// Os nomes são indícios legados. O catálogo não estabelece propriedade ou unicidade de projetos.
export function projectNames(rows:MemoryAtom[]) {
  const names = new Map<string,string>(), audited = new Set<string>(), other = new Set<string>();
  for (const a of rows) {
    if (a.c !== 'projetos' || !safeAtom(a)) continue;
    if (a.source!=='project_auditor' && !/^(?:proj|projeto)_/i.test(a.k) &&
        !/^projeto\s*:/i.test(a.title||'') && !a.tags?.includes('projeto')) continue;
    const name = a.title?.trim().replace(/^projeto\s*:\s*/i,'');
    if (!name || /^(?:stack|tecnologias|anotacoes|projeto)(?: |$)/.test(fold(name))) continue;
    const key = fold(name);
    if (!key) continue;
    if (!names.has(key)) names.set(key,name);
    (a.source==='project_auditor'?audited:other).add(key);
  }
  const candidates = new Set([...audited].filter(k=>!other.has(k)));
  return {names:[...names.values()].sort((a,b)=>a.localeCompare(b,'pt-BR',{numeric:true})),
    candidates:candidates.size, candidateKeys:candidates};
}

export function selectInventory(snapshot:MemoryInventory, query:InventoryQuery) {
  const {category,profiles,historical}=query;
  const select=(pool:MemoryAtom[])=>byReference(category==='all' ? pool : pool.filter(a=>a.c===category),query);
  const rows = profiles ? [] : select(historical ? snapshot.history : snapshot.atoms);
  const visible = historical ? [] : rows.filter(safeAtom);
  const total = profiles ? snapshot.profiles : rows.length;
  const byCategory = new Map(categories.map(c=>[c,0]));
  for(const row of rows) byCategory.set(row.c!,byCategory.get(row.c!)!+1);
  const projects = projectNames(visible);
  return {rows,total,visible,byCategory,projects,historical:query.both?select(snapshot.history).length:undefined};
}

// Só aceitar pedidos de inventário sem filtros ou ações adicionais. Uma pasta,
// a tela ou um critério como "em andamento" exigem uma consulta diferente.
export function inspectInventory(spoken:string):InventoryQuery|undefined {
  spoken=countScope(fold(spoken));
  const counting = /\b(?:quant[oa]s|quantidade|total|numero|contagem|cont[ae]r?|recont[ae])\b/g;
  const listing = /\b(?:quais|nomes?|list[ae]r?|mostr[ae]|enumere|cite)\b/g;
  const spec = parseMemoryQuery(spoken);
  const count = !!spoken.match(counting) || spec.inventory;
  const list = !!spoken.match(listing);
  if (!count && !list) return;
  if (/\b(?:pastas?|arquivos?|desktop|tela|computador|diretorio|windows|navegador|abra|exclua|apague|salve|edite|em andamento)\b/.test(spoken)) return;
  if (spec.profiles || (count && (spec.historical || spec.both) && /\b(?:registros|atomos|memorias)\b/.test(spoken))) {
    return {category:spec.category || 'all',profiles:spec.profiles,historical:spec.historical,both:spec.both,projects:false,list:false};
  }
  const scoped = /\b(?:inventario|memorias?|grafo|categoria|categorias|atomos|registros)\b/.test(spoken);
  const category = spec.category;
  if (count && spec.unknown) return {category:'all',projects:false,list:false,unknown:true};
  if (!count && category!=='projetos') return;
  const all = spec.inventory || /\b(?:cada categoria|por categoria|todas as categorias)\b/.test(spoken);
  if (!category && !all && !(scoped && count && /\b(?:atomos|registros|memorias|nos)\b/.test(spoken))) return;
  if (!scoped && category!=='projetos' && !/\b(?:registros|atomos|comportamentos|preferencias|perfil do usuario)\b/.test(spoken)) return;
  if (!count && !scoped && category==='projetos' && !/\b(?:meus|tenho|temos|salvos|registrados|cadastrados|guardados)\b/.test(spoken)) return;
  const rest = spoken
    .replace(/\bperfil ativo\b/g,' ')
    .replace(/\b(?:brut[oa]|exat[oa]|ativ[oa]s?|identificaveis|identificados|candidatos|auditoria|pessoais|distintos|unicos)\b/g,' ')
    .replace(/\b(?:com base|basead[oa]|de acordo com|a partir|de novo|mais uma vez|de contexto|de longo prazo|do usuario|perfil ativo)\b/g,' ')
    .replace(/\b(?:analis[ae]|consult[ae]|verifique|confira|leia|veja|olhe|procure|busque|segundo|usando|considerando|diga|diz|dizer|fal[ae]|informe|quero saber|quero ver|qual)\b/g,' ')
    .replace(counting,' ').replace(listing,' ')
    .replace(/\b(?:ha|existem|tem|temos|tenho|constam|sao|estao|salv[oa]s?|registrad[oa]s?|cadastrad[oa]s?|guardad[oa]s?|armazenad[oa]s?|atualmente|ao todo|ai|novamente)\b/g,' ')
    .replace(/\b(?:inventario|memorias?|grafo|categorias?|atomos|registros|itens|elementos|nos|contextual|cada|tod[oa]s|por|sobre)\b/g,' ')
    .replace(/\b(?:eu|voce|me|meus?|minhas?|suas?|seus?|d?el[ae]s|que|e|[dn]?[oa]s?|em|de)\b/g,' ')
    .trim();
  if (rest !== (category || '') && (!category || aliases.get(rest)!==category)) return;
  return {category:category || 'all',projects:spec.projects,list};
}
