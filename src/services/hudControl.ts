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
  | { kind: 'panels' | 'appearance' | 'notes' }
  | { kind: 'note'; title: string }
  | { kind: 'engines'; vision: boolean; stt: boolean; tts: boolean };

function engine(label: string, selected?: string, observed?: string) {
  return label + ' — configuração: ' + (selected || 'indisponível') +
    (observed ? '. Última execução: ' + observed : '. Sem execução observada neste perfil') + '.';
}

export async function readHud(query: HudQuery, vaultId: string): Promise<string> {
  const current = () => vaultId === vaults.active.vault_id;
  if (!current()) return '';
  const api = typeof window === 'undefined' ? undefined : window.electronAPI;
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
