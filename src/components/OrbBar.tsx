import React, { useRef, useState } from 'react';
import './orbBar.css';
import { OrbUsageCapsule } from './OrbUsageCapsule';

export type OrbOperationalState = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface OrbBarProps {
  sessionActive: boolean;
  transcript?: string;
  partialId?: string;
  opening?: boolean;
  capturingSpeech?: boolean;
  operationalState: OrbOperationalState;
  statusHint?: string | null;
  onToggleSession: () => void;
  onSubmitText: (text: string) => void | Promise<void>;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

const labels: Record<OrbOperationalState, string> = {
  idle: 'Em espera',
  listening: 'Ouvindo',
  thinking: 'Trabalhando…',
  speaking: 'Falando',
};

export const OrbBar: React.FC<OrbBarProps> = ({
  sessionActive,
  transcript,
  partialId,
  opening,
  capturingSpeech,
  operationalState,
  statusHint,
  onToggleSession,
  onSubmitText,
  inputRef,
}) => {
  const [text, setText] = useState('');
  const submittingRef = useRef(false);
  const output = useRef<HTMLOutputElement>(null);
  const rendered = useRef('');
  React.useLayoutEffect(() => {
    const node = output.current;
    if (!node || !partialId || !transcript) return;
    node.scrollLeft = node.scrollWidth;
    if (rendered.current !== partialId && node.clientWidth && node.textContent === transcript &&
        node.ownerDocument.visibilityState === 'visible') {
      rendered.current = partialId;
      window.electronAPI?.orbTrace?.(partialId,'legenda.renderizada');
    }
  }, [partialId, transcript, sessionActive]);

  // Arraste seguro apenas pela carcaça da barra (fora do input e do botão)
  const dragRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  }>({
    dragging: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });

  const handleShellPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, button')) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    window.electronAPI?.setDragging?.(true);
    dragRef.current = {
      dragging: true,
      startX: e.screenX,
      startY: e.screenY,
      originX: e.screenX,
      originY: e.screenY,
      moved: false,
    };
  };

  const handleShellPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.dragging) return;
    const totalDist = Math.hypot(e.screenX - dragRef.current.originX, e.screenY - dragRef.current.originY);
    if (totalDist > 6) {
      dragRef.current.moved = true;
      const dx = e.screenX - dragRef.current.startX;
      const dy = e.screenY - dragRef.current.startY;
      dragRef.current.startX = e.screenX;
      dragRef.current.startY = e.screenY;
      window.electronAPI?.moveWindowBy(dx, dy);
    }
  };

  const releaseDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.dragging) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    window.electronAPI?.setDragging?.(false);
    dragRef.current.dragging = false;
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    submittingRef.current = true;
    setText('');
    try {
      await onSubmitText(trimmed);
    } finally {
      submittingRef.current = false;
    }
  };

  const visualState: OrbOperationalState =
    operationalState === 'thinking' || operationalState === 'speaking'
      ? operationalState
      : sessionActive && !opening
        ? 'listening'
        : 'idle';

  const signal = capturingSpeech && sessionActive ? 'user' : visualState === 'speaking' ? 'jarvis' : undefined;
  const caption = opening
    ? statusHint || 'Abrindo microfone…'
    : statusHint?.startsWith('STT') || statusHint?.startsWith('Falha na transcrição') ? statusHint
    : partialId && transcript ? transcript
    : visualState === 'thinking' ? labels.thinking
    : transcript || statusHint || (visualState === 'listening' ? 'Cursor pronto' : labels[visualState]);
  const label = sessionActive ? 'Encerrar sessão de voz contínua' : 'Iniciar sessão de voz contínua';
  return (
    <div
      id="jarvis-orb-bar-root"
      onPointerDown={handleShellPointerDown}
      onPointerMove={handleShellPointerMove}
      onPointerUp={releaseDrag}
      onPointerCancel={releaseDrag}
    >
      <form
        onSubmit={handleSubmit}
        className="orb-pill"
        data-orb-state={visualState}
        data-active={sessionActive}
      >
        <span className="orb-dock" aria-hidden="true">
          {!sessionActive && <span className="material-symbols-outlined">graphic_eq</span>}
        </span>
        <input
          ref={inputRef}
          type="text"
          value={text}
          hidden={sessionActive}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={visualState === 'thinking' ? labels.thinking : statusHint || 'Pergunte ao assistente...'}
          aria-label="Pergunte ao Jarvis"
        />
        {sessionActive && (
          <div className="orb-info">
            <strong>{partialId ? 'Transcrição parcial' : 'Controle ativo'}</strong>
            <output ref={output} data-partial={!!partialId} aria-label="Transcrição de voz" title={transcript || caption}>
              {caption}
            </output>
          </div>
        )}
        <button
          type="button"
          data-speaker={signal}
          aria-pressed={sessionActive}
          aria-label={label}
          title={label + ' · ' + labels[visualState]}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSession();
          }}
        >
          <span aria-hidden="true" className="material-symbols-outlined">
            {sessionActive && !signal ? 'close' : 'mic'}
          </span>
        </button>
      </form>
      <OrbUsageCapsule />
    </div>
  );
};
