import {hybridMemory} from './hybridMemory';
import {memoryCompressor} from './memoryCompressor';
import {categoryLabels, type MemoryInventory} from './memoryCategories';
import { fold, safeAtom, selectInventory, titleOf, type InventoryQuery } from './memoryQuery';
export type { InventoryQuery } from './memoryQuery';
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

export type HudQuery =
  | {kind:'memory'; context:boolean; topic?:string;analyze?:boolean;preferences?:boolean;profile?:boolean;verify?:boolean;inventory?:InventoryQuery}
  | { kind: 'panels' | 'appearance' | 'notes' }
  | { kind: 'note'; title: string }
  | { kind: 'engines'; vision: boolean; stt: boolean; tts: boolean };

function engine(label: string, selected?: string, observed?: string) {
  return label + ' — configuração: ' + (selected || 'indisponível') +
    (observed ? '. Última execução: ' + observed : '. Sem execução observada neste perfil') + '.';
}

function readable(s:string){
  return !!s.trim() && !/\[\[|<action|\b(?:senha|password|segredo|credencial|api[ _-]?key|chave (?:da |de )?api|bearer|token|pin|biometria)\b|(?:nvapi-|sk-|AIza)[a-z0-9_-]{8}/i.test(s);
}
export function inventoryReport(query:InventoryQuery, snapshot:MemoryInventory) {
  const {category,projects,list}=query;
  if (query.unknown) return 'Não encontrei essa categoria, senhor.';
  const {total,historical,visible,byCategory,projects:identified}=selectInventory(snapshot,query);
  const {auditId,revision}=snapshot.version;
  console.info('[Memória] Inventário',{perfil:auditId,revisao:revision,total,compartilhaveis:visible.length});
  if (query.profiles) return 'Senhor, há '+total+(total===1?' perfil pessoal cadastrado':' perfis pessoais cadastrados')+
    '. Visitante é um modo temporário e fica fora do cadastro.';
  const number=total+(total===1?' registro':' registros');
  if (query.both) return 'Senhor, há '+number+(total===1?' ativo':' ativos')+' e '+historical+(historical===1?' histórico.':' históricos.');
  if (query.historical) return 'Senhor, há '+number+(total===1?' arquivado.':' arquivados.');
  const limited=visible.length<total?' Conteúdo compartilhável em '+visible.length+'.':'';
  if (query.title || query.id) {
    const answer='Senhor, encontrei '+number+'.'+limited;
    return list ? [answer,...visible.slice(0,15).map(a=>'• '+titleOf(a)+' — '+a.v.slice(0,400))].join('\n') : answer;
  }
  if(category==='all') {
    const counts=[...byCategory].map(([c,n])=>categoryLabels[c]+' ('+n+')');
    return 'Senhor, há '+number+' na memória deste perfil.'+limited+'\n'+counts.join(', ')+'.';
  }
  let answer='Senhor, há '+number+' na categoria '+categoryLabels[category]+'.'+limited;
  if (projects || (category==='projetos' && !list)) {
    const n=identified.names.length;
    answer+=' Nos registros compartilháveis, identifiquei '+n+(n===1?' projeto pelo nome.':' projetos pelos nomes.');
    if (identified.candidates) answer+=identified.candidates===1?' Há 1 candidato apenas da auditoria.':
      ' Há '+identified.candidates+' candidatos apenas da auditoria.';
    answer+=' O total bruto inclui repetições e anotações. Os nomes não confirmam quantos projetos pessoais distintos existem.';
  }
  const names=projects ? identified.names.map(name=>name+(identified.candidateKeys.has(fold(name))?' (candidato da auditoria)':'')) : visible.map(titleOf);
  if(!list || !names.length) return answer;
  return [answer,...names.map(name=>'• '+name)].join('\n');
}

async function memoryReport(query:Extract<HudQuery,{kind:'memory'}>,recent:string[]){
  const profile=vaults.active;
  if(profile===vaults.guest)return 'A memória pessoal não está disponível no modo visitante, senhor.';
  await memoryCompressor.ready;
  if(profile!==vaults.active || !memoryCompressor.isLoaded)return 'Não consegui conferir a memória deste perfil, senhor.';
  const snapshot=memoryCompressor.inventory();
  if(query.inventory) return inventoryReport(query.inventory,snapshot);
  const all=snapshot.atoms.filter(a=>
    (!query.profile || a.c==='perfil') &&
    (!query.preferences || (a.c!=='perfil' && a.c!=='relacoes')) &&
    (!query.preferences || a.type === 'behavioral' || a.k === 'lembrar_sempre_importante' ||
      fold(a.c||'')==='preferencias' || /\b(?:prefiro|prefere|gosto de|gosta de|preferencia)\b/.test(fold(a.v))) &&
    safeAtom(a));
  const words=fold(query.topic||'').split(/\s+/).filter(w=>w.length>1&&!['de','da','do','minha','meu'].includes(w));
  const matches=(s:string)=>words.every(w=>fold(s).includes(w));
  const exact=all.filter(a=>matches([a.title,a.k,a.v,a.c,...a.tags||[]].join(' '))).sort((a,b)=>b.t-a.t);
  if (query.verify) {
    const failure = () => {
      window.electronAPI?.memoryReceipt?.('missing');
      return 'Não consegui confirmar esse registro na memória do perfil ativo, senhor.';
    };
    const verified=await memoryCompressor.verify(snapshot.version,exact);
    if (!memoryCompressor.current(snapshot.version)) return '';
    if (!verified.length) return failure();
    window.electronAPI?.memoryReceipt?.('found');
    const heading = query.topic ? 'Registros encontrados no arquivo de memória, senhor.' :
      'Estes são os registros explícitos mais recentes que conferi em disco, senhor.';
    return [heading, ...verified.slice(0,3).map(a => '• ' + a.k + ' — ' + a.v.slice(0,400))].join('\n');
  }
  let facts=exact;
  if(words.length&&query.topic&&!query.preferences){
    const ranked=await hybridMemory(all,query.topic,exact);
    if(!memoryCompressor.current(snapshot.version))return '';
    facts=exact.length?[...ranked.filter(x=>exact.includes(x)),...exact.filter(x=>!ranked.includes(x))]:ranked;
  }
  console.info('[Memória] Consulta',{perfil:snapshot.version.auditId,revisao:snapshot.version.revision,total:snapshot.total,retornados:facts.length});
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
    const counts=selectInventory(snapshot,{category:'all',list:false,projects:false}).byCategory;
    lines.push('Distribuição por categoria — '+[...counts].filter(([,n])=>n).map(([k,n])=>k+' ('+n+')').join(', '));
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
  if(facts.length || (!words.length && snapshot.total)){
    const total=words.length?facts.length:snapshot.total;
    lines.push('Grafo do perfil ativo — '+total+(total===1?' registro':' registros')+
      (facts.length<total?' ('+facts.length+' compartilháveis)':'')+(facts.length>15?' (15 mais recentes)':''));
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
