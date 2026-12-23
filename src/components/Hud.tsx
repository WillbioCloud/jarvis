import { voiceChoice } from '../services/voiceChoice';
import type { HudPanel } from '../services/hudControl';
import { vaults } from '../services/vaults';
import { useSyncExternalStore, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronRight,
  Clock,
  Files,
  FolderOpen,
  Globe,
  ImagePlay,
  Minus,
  Search,
  Sparkles,
  Square,
  Copy,
  X,
} from 'lucide-react';
import { HudStage, type HudMedia } from './HudStage';
import { useHudWindow } from './hudWindow';
import './hud.css';
import './hudTools.css';

const tools = [
  ['agenda', 'calendar_today', 'Agenda', 'Compromissos e lembretes'],
  ['notes', 'edit_note', 'Bloco de notas', 'Anotações e ideias'],
  ['graph', 'hub', 'Grafo da memória', 'Conhecimentos e conexões'],
] as const;
export type { HudPanel } from '../services/hudControl';
type State = 'idle' | 'listening' | 'thinking' | 'speaking';
const labels = {
  idle: 'Pronto para ajudar',
  listening: 'Ouvindo…',
  thinking: 'Processando…',
  speaking: 'Falando…',
};

export function SymbolIcon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <span className="material-symbols-outlined" style={{ fontSize: size }} aria-hidden="true">
      {name}
    </span>
  );
}

export function Reactor() {
  return (
    <span className="hud-reactor">
      <SymbolIcon name="deployed_code" size={18} />
    </span>
  );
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
  const mic = recording
    ? 'Ditando no HUD'
    : props.transcribing
      ? 'Transcrevendo localmente…'
      : props.orbActive
        ? 'Orb ouvindo'
        : '';
  const liveCaption = recording
    ? (!caption.final && caption.text) || 'Ouvindo…'
    : caption.final && caption.text;
  return (
    <div
      className="hud"
      data-state={active}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || recording) return;
        if (menu) setMenu(null);
        else if (panel !== 'chat') open('chat');
        else if (media) setMedia(null);
        else props.close();
        e.stopPropagation();
      }}
    >
      {(voice.lastError || voice.lastUsed?.fallbackUsed || voice.unavailable || voice.allowPreset) && (
        <div role="status" className="hud-voice-warning no-drag">
          {voice.lastError ? (
            <>
              <span>
                Erro de voz{voice.lastError.providerLabel ? ` (${voice.lastError.providerLabel})` : ''}:{' '}
                {voice.lastError.message} — Resposta mantida em texto.
              </span>
              {props.openVoiceSettings && <button onClick={props.openVoiceSettings}>Configurar voz</button>}
              <button onClick={() => voiceChoice.dismissError()}>Fechar</button>
            </>
          ) : voice.lastUsed?.fallbackUsed ? (
            <>
              <span>
                Voz usada (fallback): {voice.lastUsed.profileName} ({voice.lastUsed.voiceLabel})
              </span>
              {props.openVoiceSettings && <button onClick={props.openVoiceSettings}>Voz do Jarvis</button>}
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
        <div className="hud-brand">
          <Reactor />
          <div>
            <strong>Assistente IA</strong>
            <small>Central de controle</small>
          </div>
        </div>
        <div className="hud-status">
          <i data-online={online} />
          <div>
            <b>{online ? 'Online' : 'Offline'}</b>
            <small>
              {mic || (props.background && active === 'idle' ? 'Tarefa em andamento' : labels[active])}
            </small>
          </div>
        </div>
        <div className="hud-actions no-drag">
          <button
            title="Configurações de perfil e memória"
            onClick={() => show('memory')}
            aria-pressed={panel === 'memory'}
          >
            <SymbolIcon name="settings" />
            <span>Configurações</span>
          </button>
          <button title="Testar voz" disabled={props.testing} onClick={props.testVoice}>
            <SymbolIcon name="volume_up" />
            <span>Testar voz</span>
          </button>
          <button title="Abrir Orbe" onClick={props.showOrb}>
            <SymbolIcon name="radio_button_checked" />
            <span>Orbe</span>
          </button>
        </div>
        <div className="hud-window no-drag">
          <button title="Minimizar" onClick={() => window.electronAPI?.hudWindow('minimize')}>
            <Minus />
          </button>
          <button
            title={maximized ? 'Restaurar' : 'Maximizar'}
            onClick={() => window.electronAPI?.hudWindow('toggle-maximize')}
          >
            {maximized ? <Copy /> : <Square />}
          </button>
          <button title="Fechar (Esc)" onClick={props.close}>
            <X />
          </button>
        </div>
      </header>
      <main className="hud-body">
        <nav className="hud-tools hud-frame" aria-label="Ferramentas">
          <h2>
            <SymbolIcon name="widgets" />
            <span>Ferramentas</span>
            <small>{window.electronAPI?.openWindowGuide ? 4 : 3}</small>
          </h2>
          {tools.map(([key, Icon, title, hint]) => (
            <button
              key={key}
              title={title}
              aria-label={title}
              aria-pressed={panel === key}
              onClick={() => show(key)}
            >
              <SymbolIcon name={Icon} size={18} />
              <span>
                {title}
                <small>{hint}</small>
              </span>
              {key === 'agenda' && props.pending > 0 && <b>{props.pending}</b>}
            </button>
          ))}
          {window.electronAPI?.openWindowGuide && (
            <button
              title="Guia visual"
              onClick={() => window.electronAPI?.openWindowGuide?.(vaults.active.vault_id)}
            >
              <SymbolIcon name="ads_click" size={18} />
              <span>
                Guia visual<small>Localizar em uma janela</small>
              </span>
            </button>
          )}
        </nav>
        <section aria-label="Palco" className={'hud-stage hud-frame hud-' + panel}>
          {panel === 'chat' && !media && (
            <div className="hud-empty">
              <SymbolIcon name="view_quilt" size={24} />
              <span>Área do HUD — o conteúdo da ferramenta selecionada aparece aqui</span>
            </div>
          )}
          <HudStage visible={visible && panel === 'chat'} media={media} close={() => setMedia(null)} />
          {props.toolView}
        </section>
        <aside className="hud-conversation hud-frame" aria-label="Conversa">
          <div className="hud-chat-head">
            <h2>
              <SymbolIcon name="chat_bubble_outline" /> Chat
            </h2>
            <div className="hud-disclosure">
              <button
                title="Atalhos do chat"
                aria-expanded={menu === 'quick'}
                onClick={() => toggle('quick')}
              >
                <SymbolIcon name="more_horiz" />
              </button>
              {menu === 'quick' && (
                <div className="hud-pop">
                  {(
                    [
                      [Clock, 'Horas', 'que horas são?'],
                      [Globe, 'Chrome', 'abra o google chrome'],
                      [Search, 'Pesquisa Web', 'pesquise na internet as principais notícias de hoje'],
                    ] as const
                  ).map(([Icon, title, query]) => (
                    <button
                      key={title}
                      onClick={() => {
                        setMenu(null);
                        props.submit(query);
                      }}
                    >
                      <Icon />
                      {title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          {props.children}
          <div className="hud-disclosure hud-extras">
            <button aria-expanded={menu === 'files'} onClick={() => toggle('files')}>
              <SymbolIcon name="folder" size={15} /> Arquivos <i>·</i>{' '}
              <SymbolIcon name="auto_awesome" size={15} /> Geração IA{' '}
              <SymbolIcon name="expand_more" size={14} />
            </button>
            {menu === 'files' && (
              <div className="hud-pop">
                <button
                  onClick={() => {
                    setMenu(null);
                    picker.current?.click();
                  }}
                >
                  <ImagePlay />
                  Abrir imagem ou vídeo no palco
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    props.submit('abra a pasta downloads');
                  }}
                >
                  <FolderOpen />
                  Abrir Downloads
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    props.submit('liste os arquivos da pasta downloads');
                  }}
                >
                  <Files />
                  Listar arquivos de Downloads
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    props.generate();
                  }}
                >
                  <Sparkles />
                  Geração IA · Criar texto
                  <ChevronRight />
                </button>
              </div>
            )}
            <input
              hidden
              type="file"
              ref={picker}
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  open('chat');
                  setMedia({ file });
                }
                e.target.value = '';
              }}
            />
          </div>
        </aside>
      </main>
      <footer className="hud-frame hud-voice">
        <SymbolIcon name="graphic_eq" size={15} />
        <span>{mic || 'Reconhecimento de voz em espera'}</span>
        <output aria-live="polite" title={liveCaption || ''}>
          {liveCaption || ''}
        </output>
        {!liveCaption && voice.lastUsed && (
          <small
            className="truncate text-cyan-200"
            title={`Voz usada: ${voice.lastUsed.profileName} (${voice.lastUsed.voiceLabel})`}
          >
            Voz: {voice.lastUsed.voiceLabel}
          </small>
        )}
        {!liveCaption && <kbd>Ctrl + Shift + V</kbd>}
      </footer>
    </div>
  );
}
