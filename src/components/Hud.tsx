import { voiceChoice } from '../services/voiceChoice';
import type { HudPanel } from '../services/hudControl';
import { vaults } from '../services/vaults';
import { useSyncExternalStore, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AudioLines, CalendarDays, ChevronDown, ChevronRight, CircleDot, Clock, Files,
  FolderOpen, Globe, ImagePlay, MessageSquareMore, Minus, Network, NotepadText,
  Search, Settings, Sparkles, Square, Copy, Volume2, Wrench, X, Ellipsis, MousePointer2,
} from 'lucide-react';
import { HudStage, type HudMedia } from './HudStage';
import { useHudWindow } from './hudWindow';
import './hud.css';

const tools = [
  ['agenda', CalendarDays, 'Agenda', 'Compromissos e lembretes'],
  ['notes', NotepadText, 'Bloco de notas', 'Anotações e ideias'],
  ['graph', Network, 'Grafo da memória', 'Conhecimentos e conexões'],
] as const;
export type { HudPanel } from '../services/hudControl';
type State = 'idle' | 'listening' | 'thinking' | 'speaking';
const labels = { idle: 'Pronto para ajudar', listening: 'Ouvindo…', thinking: 'Processando…', speaking: 'Falando…' };

export function Reactor() {
  return <svg className="hud-reactor" viewBox="0 0 100 100" fill="none" aria-hidden="true">
    <circle cx="50" cy="50" r="48" stroke="#00ceff" strokeWidth="1.8" />
    <circle cx="50" cy="50" r="39" stroke="#008bff" strokeWidth="11" strokeDasharray="14 6.42" />
    <circle cx="50" cy="50" r="39" stroke="#00efff" strokeWidth="7" strokeDasharray="13 7.42" />
    <circle cx="50" cy="50" r="29" stroke="#00bbff" strokeWidth="2" />
    <path d="M23 34H77L50 81Z" fill="var(--signal, #007bff)" stroke="#48faff" strokeWidth="3" strokeLinejoin="round" />
    <path d="M35 41H65L50 66Z" fill="white" stroke="#75fbff" strokeWidth="3" />
    <path d="M50 21V31M25 65L35 60M75 65L65 60" stroke="#01edff" strokeWidth="5" />
  </svg>;
}

interface HudProps {
  state: State;
  recording: boolean;
  transcribing: boolean;
  orbActive: boolean;
  caption: { text: string; final: boolean };
  background: boolean;
  testing: boolean;
  testVoice: () => void;
  showOrb: () => void;
  close: () => void;
  panel: HudPanel;
  open: (panel: HudPanel) => void;
  openVoiceSettings?: () => void;
  toolView: ReactNode;
  children: ReactNode;
  media: HudMedia | null;
  setMedia: (media: HudMedia | null) => void;
  submit: (query: string) => void;
  generate: () => void;
  pending: number;
}

export function Hud(props: HudProps) {
  const { state, recording, caption, panel, open, media, setMedia } = props;
  const { visible, maximized } = useHudWindow();
  const [menu, setMenu] = useState<'quick' | 'files' | null>(null);
  const voice = useSyncExternalStore(voiceChoice.subscribe, voiceChoice.snapshot);
  const [online, setOnline] = useState(navigator.onLine);
  const picker = useRef<HTMLInputElement>(null);
  const toggle = (key: typeof menu) => setMenu(menu === key ? null : key);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.hud-disclosure')) setMenu(null);
    };
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    const view = picker.current?.ownerDocument.defaultView ?? window;
    view.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      view.removeEventListener('pointerdown', outside);
    };
  }, []);
  const show = (key: HudPanel) => open(key === panel ? 'chat' : key);
  const active = recording ? 'listening' : props.transcribing ? 'thinking' : state;
  const mic = recording ? 'Ditando no HUD' : props.transcribing ? 'Transcrevendo localmente…' : props.orbActive ? 'Orb ouvindo' : '';
  const liveCaption = recording ? (!caption.final && caption.text) || 'Ouvindo…' : caption.final && caption.text;
  return <div className="hud" data-state={active} onKeyDown={e => {
    if (e.key !== 'Escape' || recording) return;
    if (menu) setMenu(null);
    else if (panel !== 'chat') open('chat');
    else if (media) setMedia(null);
    else props.close();
    e.stopPropagation();
  }}>
    {(voice.lastError || voice.lastUsed?.fallbackUsed || voice.unavailable || voice.allowPreset) && (
      <div role="status" className="hud-voice-warning no-drag">
        {voice.lastError ? (
          <>
            <span>
              Erro de voz{voice.lastError.providerLabel ? ` (${voice.lastError.providerLabel})` : ''}:{' '}
              {voice.lastError.message} — Resposta mantida em texto.
            </span>
            {props.openVoiceSettings && (
              <button onClick={props.openVoiceSettings}>Configurar voz</button>
            )}
            <button onClick={() => voiceChoice.dismissError()}>Fechar</button>
          </>
        ) : voice.lastUsed?.fallbackUsed ? (
          <>
            <span>
              Voz usada (fallback): {voice.lastUsed.profileName} ({voice.lastUsed.voiceLabel})
            </span>
            {props.openVoiceSettings && (
              <button onClick={props.openVoiceSettings}>Voz do Jarvis</button>
            )}
          </>
        ) : (
          <>
            {voice.unavailable ? 'Voz do Jarvis indisponível, senhor.' : 'Voz do Jarvis disponível.'}
            {(voice.availablePreset || voice.allowPreset) && (
              <button onClick={() => voiceChoice.update({ allowPreset: !voice.allowPreset })}>
                {voice.allowPreset ? 'Desativar voz alternativa' : 'Permitir voz alternativa nesta sessão'}
              </button>
            )}
          </>
        )}
      </div>
    )}
    <header className="hud-head hud-frame drag-region">
      <div className="hud-brand"><Reactor /><div><strong>J.A.R.V.I.S.</strong><small>Assistente Inteligente</small></div></div>
      <div className="hud-status">
        <i data-online={online} /><div><b>{online ? 'Online' : 'Offline'}</b>
        <small>{mic || (props.background && active === 'idle' ? 'Tarefa em andamento' : labels[active])}</small></div>
      </div>
      <div className="hud-actions no-drag">
        <button title="Configurações de perfil e memória" onClick={() => show('memory')} aria-pressed={panel === 'memory'}><Settings /><span>Configurações</span></button>
        <button title="Testar voz" disabled={props.testing} onClick={props.testVoice}><Volume2 /><span>Testar voz</span></button>
        <button title="Abrir Orbe 3D" onClick={props.showOrb}><CircleDot /><span>Orbe 3D</span></button>
      </div>
      <div className="hud-window no-drag">
        <button title="Minimizar" onClick={() => window.electronAPI?.hudWindow('minimize')}><Minus /></button>
        <button title={maximized ? 'Restaurar' : 'Maximizar'} onClick={() => window.electronAPI?.hudWindow('toggle-maximize')}>{maximized ? <Copy /> : <Square />}</button>
        <button title="Fechar (Esc)" onClick={props.close}><X /></button>
      </div>
    </header>
    <main className="hud-body">
      <nav className="hud-tools hud-frame" aria-label="Ferramentas">
        <h2><Wrench /><span>Ferramentas</span></h2>
        {tools.map(([key, Icon, title, hint]) => <button key={key} title={title} aria-label={title}
          aria-pressed={panel === key} onClick={() => show(key)}>
          <Icon /><span>{title}<small>{hint}</small></span>
          {key === 'agenda' && props.pending > 0 && <b>{props.pending}</b>}
        </button>)}
        {window.electronAPI?.openWindowGuide && <button title="Guia visual" onClick={() => window.electronAPI?.openWindowGuide?.(vaults.active.vault_id)}>
          <MousePointer2 /><span>Guia visual<small>Localizar em uma janela</small></span>
        </button>}
      </nav>
      <section aria-label="Palco" className={'hud-stage hud-frame hud-' + panel}>
        <HudStage visible={visible && panel === 'chat'} media={media} close={() => setMedia(null)} />
        {props.toolView}
      </section>
      <aside className="hud-conversation hud-frame" aria-label="Conversa">
        <div className="hud-chat-head">
          <h2><MessageSquareMore /> Chat</h2>
          <div className="hud-disclosure">
            <button title="Atalhos do chat" aria-expanded={menu === 'quick'} onClick={() => toggle('quick')}><Ellipsis /></button>
            {menu === 'quick' && <div className="hud-pop">
              {([
                [Clock, 'Horas', 'que horas são?'],
                [Globe, 'Chrome', 'abra o google chrome'],
                [Search, 'Pesquisa Web', 'pesquise na internet as principais notícias de hoje'],
              ] as const).map(([Icon, title, query]) => <button key={title} onClick={() => { setMenu(null); props.submit(query); }}><Icon />{title}</button>)}
            </div>}
          </div>
        </div>
        {props.children}
        <div className="hud-disclosure hud-extras">
          <button aria-expanded={menu === 'files'} onClick={() => toggle('files')}>
            <Files /> Arquivos <span /> <Sparkles /> Geração IA <ChevronDown />
          </button>
          {menu === 'files' && <div className="hud-pop">
            <button onClick={() => { setMenu(null); picker.current?.click(); }}><ImagePlay />Abrir imagem ou vídeo no palco</button>
            <button onClick={() => { setMenu(null); props.submit('abra a pasta downloads'); }}><FolderOpen />Abrir Downloads</button>
            <button onClick={() => { setMenu(null); props.submit('liste os arquivos da pasta downloads'); }}><Files />Listar arquivos de Downloads</button>
            <button onClick={() => { setMenu(null); props.generate(); }}><Sparkles />Geração IA · Criar texto<ChevronRight /></button>
          </div>}
          <input hidden type="file" ref={picker} accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
            onChange={e => {
              const file = e.target.files?.[0];
              if (file) { open('chat'); setMedia({ file }); }
              e.target.value = '';
            }} />
        </div>
      </aside>
    </main>
    <footer className="hud-frame hud-voice">
      <AudioLines />
      <span>{mic || 'Reconhecimento de voz em espera'}</span>
      <output aria-live="polite" title={liveCaption || ''}>{liveCaption || ''}</output>
      {!liveCaption && voice.lastUsed && (
        <small className="truncate text-cyan-200" title={`Voz usada: ${voice.lastUsed.profileName} (${voice.lastUsed.voiceLabel})`}>
          Voz: {voice.lastUsed.voiceLabel}
        </small>
      )}
      {!liveCaption && <kbd>Ctrl + Shift + V</kbd>}
    </footer>
  </div>;
}
