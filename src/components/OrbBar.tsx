import React, { useRef, useState } from 'react';
import { Mic } from 'lucide-react';

export type OrbOperationalState = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface OrbBarProps {
  sessionActive: boolean;
  transcript?: string;
  opening?: boolean;
  operationalState: OrbOperationalState;
  statusHint?: string | null;
  onToggleSession: () => void;
  onSubmitText: (text: string) => void | Promise<void>;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

const STATE_PALETTE: Record<
  OrbOperationalState,
  { hex: string; glow: string; label: string }
> = {
  idle: {
    hex: '#1d4ed8',
    glow: 'rgba(29, 78, 216, 0.45)',
    label: 'Desligado / repouso',
  },
  listening: {
    hex: '#00f5ff',
    glow: 'rgba(0, 245, 255, 0.90)',
    label: 'Escutando',
  },
  thinking: {
    hex: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.70)',
    label: 'Pensando',
  },
  speaking: {
    hex: '#10b981',
    glow: 'rgba(16, 185, 129, 0.70)',
    label: 'Falando',
  },
};

export const OrbBar: React.FC<OrbBarProps> = ({
  sessionActive,
  transcript,
  opening,
  operationalState,
  statusHint,
  onToggleSession,
  onSubmitText,
  inputRef,
}) => {
  const [text, setText] = useState('');
  const submittingRef = useRef(false);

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
    const totalDist = Math.hypot(
      e.screenX - dragRef.current.originX,
      e.screenY - dragRef.current.originY
    );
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

  const palette = STATE_PALETTE[visualState];
  const accessibleMicLabel = sessionActive
    ? `Encerrar sessão de voz contínua (${palette.label})`
    : 'Iniciar sessão de voz contínua';

  return (
    <div
      id="jarvis-orb-bar-root"
      onPointerDown={handleShellPointerDown}
      onPointerMove={handleShellPointerMove}
      onPointerUp={releaseDrag}
      onPointerCancel={releaseDrag}
      className="w-full h-[56px] px-1.5 py-1 flex items-center justify-center select-none pointer-events-auto"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full h-[46px] flex items-center gap-2 pl-4 pr-1.5 rounded-2xl bg-[#070d19]/95 backdrop-blur-xl transition-colors"
        style={{
          border: `1px solid ${
            sessionActive ? 'rgba(0, 245, 255, 0.45)' : 'rgba(29, 78, 216, 0.42)'
          }`,
          boxShadow: sessionActive
            ? `0 0 14px ${palette.glow}`
            : 'inset 0 0 12px rgba(29, 78, 216, 0.16)',
        }}
      >
        <div className="flex flex-col flex-1 min-w-0">
          {transcript && (
            <output aria-label="Transcrição de voz" className="truncate text-xs leading-4 text-cyan-200">
              {transcript.length > 54 ? '…' + transcript.slice(-53) : transcript}
            </output>
          )}
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={opening ? 'Abrindo microfone…' : statusHint || 'Pergunte ao Jarvis...'}
            aria-label="Pergunte ao Jarvis"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 bg-transparent text-[13.5px] text-slate-100 placeholder:text-slate-400/80 outline-none border-none font-sans tracking-[0.01em]"
          />
        </div>
        <button
          type="button"
          aria-pressed={sessionActive}
          aria-label={accessibleMicLabel}
          title={
            statusHint
              ? `${accessibleMicLabel} — ${statusHint}`
              : accessibleMicLabel
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleSession();
          }}
          className="relative flex items-center justify-center w-[34px] h-[34px] rounded-xl shrink-0 cursor-pointer transition-all focus-visible:outline-2 focus-visible:outline-cyan-300"
          style={{
            backgroundColor: sessionActive
              ? 'rgba(6, 28, 48, 0.92)'
              : 'rgba(15, 27, 52, 0.85)',
            // Contorno persistente ciano (#00f5ff) enquanto a sessão estiver ligada, mesmo em thinking/speaking
            border: sessionActive
              ? '1.5px solid #00f5ff'
              : '1px solid #1d4ed8',
            boxShadow: sessionActive
              ? `0 0 12px rgba(0, 245, 255, 0.55), inset 0 0 8px ${palette.glow}`
              : 'inset 0 0 6px rgba(29, 78, 216, 0.30)',
            color: palette.hex,
          }}
        >
          <Mic
            className="w-[17px] h-[17px] transition-transform"
            strokeWidth={2.15}
          />
          {/* Indicador interno persistente do estado operacional atual */}
          <span
            aria-hidden="true"
            data-orb-state={visualState}
            className="absolute bottom-1 right-1 w-[6px] h-[6px] rounded-full transition-colors"
            style={{
              backgroundColor: palette.hex,
              boxShadow: `0 0 6px ${palette.hex}`,
            }}
          />
        </button>
      </form>
    </div>
  );
};
