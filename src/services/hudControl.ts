import {hybridMemory} from './hybridMemory';
import {memoryCompressor, type MemoryCategory, type MemoryAtom} from './memoryCompressor';
import {memoryInventory, categoryLabels} from './memoryCategories';
import { vaults } from './vaults';
import { voiceChoice } from './voiceChoice';

export const panels = {
  chat: 'Chat', agenda: 'Agenda', notes: 'Notas Rápidas', graph: 'Grafo', memory: 'Configurações',
} as const;
export type HudPanel = keyof typeof panels;
export type HudAppearance = {
  panel?: HudPanel;
  theme?: string;
  background?: string;
  signal?: string;
  hudState?: string;
  orb?: { state: string; color: string };
};
interface HudHost {
  open(panel: HudPanel): boolean | Promise<boolean>;
  read(): HudAppearance;
}
let host: HudHost | undefined;
export function bindHud(adapter: HudHost) {
  host = adapter;
  return () => { if (host === adapter) host = undefined; };
}
export function openHud(panel: HudPanel) {
  return host?.open(panel) ?? false;
}

type Observation = { vaultId: string; value: string };
const observations: Partial<Record<'stt' | 'attachment', Observation>> = {};
export function observeEngine(kind: keyof typeof observations, vaultId: string, value?: string) {
  if (value) observations[kind] = { vaultId, value };
}

export type InventoryQuery = {category:MemoryCategory|'all'; projects:boolean; list:boolean};
export type HudQuery =
  | {kind:'memory'; context:boolean; topic?:string;analyze?:boolean;preferences?:boolean;profile?:boolean;verify?:boolean;inventory?:InventoryQuery}
  | { kind: 'panels' | 'appearance' | 'notes' }
  | { kind: 'note'; title: string }
  | { kind: 'engines'; vision: boolean; stt: boolean; tts: boolean };

function engine(label: string, selected?: string, observed?: string) {
  return label + ' — configuração: ' + (selected || 'indisponível') +
    (observed ? '. Última execução: ' + observed : '. Sem execução observada neste perfil') + '.';
}

const fold=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
function readable(s:string){
  return !!s.trim() && !/\[\[|<action|\b(?:senha|password|segredo|credencial|api[ _-]?key|chave (?:da |de )?api|bearer|token|pin|biometria)\b|(?:nvapi-|sk-|AIza)[a-z0-9_-]{8}/i.test(s);
}
function readableAtom(a:MemoryAtom) {
  return a.c!=='biometria' && a.source!=='biometric' &&
    readable([a.k,a.title,a.v,...a.tags||[]].join(' ').replace(/_/g,' '));
}

function inventoryReport(query:InventoryQuery, vaultId:string) {
  const {atoms,groups}=memoryInventory(memoryCompressor.getAllAtoms(),vaultId);
  const {category,projects,list}=query;
  console.info('[Memória] Contagem local · '+category+' · '+(category==='all'?atoms.length:groups.get(category)!.length));
  if(category==='all') {
    const counts=[...groups].map(([c,rows])=>categoryLabels[c]+' ('+rows.length+')');
    return 'Senhor, há '+atoms.length+(atoms.length===1?' registro':' registros')+' na memória deste perfil.\n'+counts.join(', ')+'.';
  }
  const rows=groups.get(category)!;
  const total=rows.length+(rows.length===1?' registro':' registros');
  let answer='Senhor, há '+total+' na categoria '+categoryLabels[category]+'.';
  if(!projects && !list) return answer;

  // Uma anotação técnica pode estar em Projetos sem representar outro projeto.
  const names=new Map<string,string>();
  for(const a of rows.filter(readableAtom)) {
    if(projects && a.source!=='project_auditor' && !/^(?:proj|projeto)_/i.test(a.k) &&
        !/^projeto\s*:/i.test(a.title||'') && !a.tags?.includes('projeto')) continue;
    const name=(a.title?.trim() || a.k).replace(/^projeto\s*:\s*/i,'');
    if(name) names.set(projects ? name.toLowerCase() : a.k,name);
  }
  if(projects && rows.length) {
    const identified=names.size ? 'Identifiquei '+names.size+(names.size===1?' projeto':' projetos')+' pelo nome.' :
      'Não encontrei nomes de projetos que pudesse confirmar.';
    answer='Senhor, a categoria Projetos contém '+total+'. '+identified;
  }
  if(!list || !names.size) return answer;
  return [answer,...[...names.values()].sort((a,b)=>a.localeCompare(b,'pt-BR',{numeric:true})).map(name=>'• '+name)].join('\n');
}

async function memoryReport(query:Extract<HudQuery,{kind:'memory'}>,recent:string[]){
  const profile=vaults.active;
  if(profile===vaults.guest)return 'A memória pessoal não está disponível no modo visitante, senhor.';
  await memoryCompressor.ready;
  if(profile!==vaults.active || !memoryCompressor.isLoaded)return 'Não consegui conferir a memória deste perfil, senhor.';
  if(query.inventory) return inventoryReport(query.inventory,profile.vault_id);
  const all=memoryCompressor.getAllAtoms().filter(a=>
    (!a.vault_id||a.vault_id===profile.vault_id)&&(!a.expiresAt||a.expiresAt>Date.now())&&
    (!query.profile || a.c==='perfil') &&
    (!query.preferences || (a.c!=='perfil' && a.c!=='relacoes')) &&
    (!query.preferences || a.type === 'behavioral' || a.k === 'lembrar_sempre_importante' ||
      fold(a.c||'')==='preferencias' || /\b(?:prefiro|prefere|gosto de|gosta de|preferencia)\b/.test(fold(a.v))) &&
    readableAtom(a));
  const words=fold(query.topic||'').split(/\s+/).filter(w=>w.length>1&&!['de','da','do','minha','meu'].includes(w));
  const matches=(s:string)=>words.every(w=>fold(s).includes(w));
  const exact=all.filter(a=>matches([a.title,a.k,a.v,a.c,...a.tags||[]].join(' '))).sort((a,b)=>b.t-a.t);
  if (query.verify) {
    const failure = () => {
      window.electronAPI?.memoryReceipt?.('missing');
      return 'Não consegui confirmar esse registro na memória do perfil ativo, senhor.';
    };
    if (profile.vault_id !== 'owner') return failure();
    const disk = await window.electronAPI?.memoryLoad?.().catch(() => undefined);
    if (profile !== vaults.active || !disk?.success || !Array.isArray(disk.data?.atoms)) return failure();
    const verified = exact.filter(a => a.source === 'explicit' && disk.data.atoms.some(
      (row: typeof a) => row.vault_id === profile.vault_id && row.k === a.k && row.v === a.v &&
        (!row.expiresAt || row.expiresAt > Date.now())));
    if (!verified.length) return failure();
    window.electronAPI?.memoryReceipt?.('found');
    const heading = query.topic ? 'Registros encontrados no arquivo de memória, senhor.' :
      'Estes são os registros explícitos mais recentes que conferi em disco, senhor.';
    return [heading, ...verified.slice(0,3).map(a => '• ' + a.k + ' — ' + a.v.slice(0,400))].join('\n');
  }
  let facts=exact;
  if(words.length&&query.topic&&!query.preferences){
    const ranked=await hybridMemory(all,query.topic,exact);
    if(profile!==vaults.active)return '';
    facts=exact.length?[...ranked.filter(x=>exact.includes(x)),...exact.filter(x=>!ranked.includes(x))]:ranked;
  }
  console.info('[Memória] Consulta local · '+facts.length+' registros encontrados');
  if(query.profile){
    const details = [...new Set(facts.map(a=>a.v.trim()))];
    return ['Perfil de '+profile.name,readable(profile.description)?profile.description:'',
      ...details.map(value=>'• '+value)].filter(Boolean).join('\n');
  }
  if(query.preferences){
    if(!facts.length)return 'Não encontrei preferências salvas para essa consulta, senhor.';
    const values=[...new Set(facts.map(a=>a.v.trim()))];
    const heading=values.length===1?'Encontrei uma preferência salva, senhor.':'Encontrei '+values.length+' preferências salvas, senhor.';
    return [heading,...values.map(value=>'• '+value)].join('\n');
  }
  const lines:string[]=[];
  if(query.analyze&&facts.length){
    const counts=new Map<string,number>();
    for(const a of facts){const group=a.c||'outros';counts.set(group,(counts.get(group)||0)+1);}
    lines.push('Distribuição por categoria — '+[...counts].sort((a,b)=>b[1]-a[1]).map(([k,n])=>k+' ('+n+')').join(', '));
    const related=[...new Set(facts.flatMap(a=>a.tags||[]))].filter(tag=>facts.filter(a=>a.tags?.includes(tag)).length>1);
    if(related.length)lines.push('Temas compartilhados — '+related.slice(0,8).join(', '));
  }
  if(!exact.length&&facts.length)lines.push('Encontrei registros semelhantes, sem correspondência literal.');
  if(readable(profile.description)&&matches(profile.description))lines.push('Contexto pessoal — '+profile.description);
  if(query.context){
    const turns=recent.filter(s=>readable(s)&&matches(s)).slice(-3);
    if(turns.length)lines.push('Nesta conversa — '+turns.map(t=>t.slice(0,180)).join(' · '));
    const notes=(profile.orbDecisions||[]).filter(n=>readable(n.text)&&matches(n.text)).slice(-3);
    if(notes.length)lines.push('Decisões recentes — '+notes.map(n=>n.text.slice(0,180)).join(' · '));
  }
  if(facts.length){
    lines.push('Grafo do perfil ativo — '+facts.length+(facts.length===1?' registro':' registros')+(facts.length>15?' (15 mais recentes)':''));
    const labels=new Map(all.map(a=>[a.k,a.title||a.k.replace(/_/g,' ')]));
    for(const a of facts.slice(0,15)){
      const parent=a.parentKey&&labels.get(a.parentKey);
      const tags=a.tags?.slice(0,3).join(', ');
      lines.push('• '+[parent,labels.get(a.k)].filter(Boolean).join(' › ')+' — '+a.v.slice(0,400)+(a.v.length>400?'…':'')+(tags?' ('+tags+')':''));
    }
  }
  if(!lines.length)return 'Não encontrei registros disponíveis para essa consulta no perfil ativo, senhor.';
  return lines.join('\n');
}

export async function readHud(query: HudQuery, vaultId: string, recent:string[]=[]): Promise<string> {
  const current = () => vaultId === vaults.active.vault_id;
  if (!current()) return '';
  const api = typeof window === 'undefined' ? undefined : window.electronAPI;
  if(query.kind==='memory')return memoryReport(query,recent);
  if (query.kind === 'panels' || query.kind === 'appearance') {
    const ui = host?.read();
    if (query.kind === 'panels') {
      const available = Object.entries(panels).filter(([key]) => key !== 'notes' || vaultId === 'owner');
      return 'Painéis: ' + available.map(([, label]) => label).join(', ') +
        '. Posso abrir painéis e colocar conteúdo no chat ativo' +
        (vaultId === 'owner' && api?.noteTitles ? ', consultar e salvar notas' : '') +
        (api?.openWindowGuide ? ' e mostrar o Guia Visual' : '') +
        '. ' + (ui?.panel ? 'Painel aberto: ' + panels[ui.panel] + '.' : 'Não há painel visível.');
    }
    return [
      ui?.panel ? 'Tema do HUD: ' + ui.theme + '. Fundo: ' + ui.background +
        '. Indicador do HUD (' + ui.hudState + '): ' + ui.signal + '.' : 'HUD fora de exibição.',
      ui?.orb ? 'Indicador do Orb (' + ui.orb.state + '): ' + ui.orb.color + '.' : 'Indicador do Orb indisponível.',
    ].join(' ');
  }
  if (query.kind === 'engines') {
    const [runtime, guide, tts] = await Promise.all([
      query.stt || query.vision ? api?.hudRuntime?.() : undefined,
      query.vision ? api?.getWindowGuideModel?.(vaultId) : undefined,
      query.tts ? api?.ttsGetState?.() : undefined,
    ]);
    if (!current()) return '';
    const last = (key: keyof typeof observations) => observations[key]?.vaultId === vaultId ? observations[key]?.value : undefined;
    const lines: string[] = [];
    if (query.vision) {
      const seen = guide?.observed;
      lines.push(engine('Guia Visual', guide ? guide.provider + ' / ' + guide.model : undefined,
        seen?.vaultId === vaultId ? seen.provider + ' / ' + seen.model : undefined));
      lines.push(engine('Anexos do chat', runtime && 'CheaperInference / ' + runtime.vision +
        (runtime.fallback ? ', alternativa OpenRouter / ' + runtime.fallback : ''), last('attachment')));
    }
    if (query.stt) lines.push(engine('Transcrição (STT)', runtime?.stt, last('stt')));
    if (query.tts) {
      const profile = tts?.profiles.find(p => p.id === tts.primaryProfileId);
      const used = voiceChoice.snapshot().lastUsed;
      lines.push(engine('Fala (TTS)', runtime?.tts || (profile && [profile.provider, profile.model, profile.name].join(' / ')),
        used?.vaultId === vaultId ? [used.provider, used.model, used.profileName].join(' / ') : undefined));
    }
    return lines.join('\n');
  }
  // O arquivo legado de notas não tem partição por vault. Ele pertence ao proprietário.
  if (vaultId !== 'owner') return 'As notas estão disponíveis apenas no perfil do proprietário, senhor.';
  const titles = await api?.noteTitles?.();
  if (!current()) return '';
  if (!titles) return 'Não consegui consultar as notas, senhor.';
  if (!titles.length) return 'Não encontrei notas neste perfil, senhor.';
  if (query.kind !== 'note' || !query.title) return 'Notas Rápidas:\n' + titles.map(n => '• ' + n.title).join('\n');
  const matches = titles.filter(n => n.title.localeCompare(query.title, 'pt-BR', { sensitivity: 'base' }) === 0);
  if (matches.length !== 1) return matches.length ? 'Há títulos repetidos, senhor. Qual nota deseja?' : 'Não encontrei essa nota, senhor.';
  const note = await api?.notesGet?.(matches[0].id);
  return current() && note?.id === matches[0].id ? note.title + '\n' + note.content : 'Não consegui ler a nota, senhor.';
}
