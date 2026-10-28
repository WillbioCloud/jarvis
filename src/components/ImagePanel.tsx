import React, { useState, useEffect } from 'react';
import { X, ZoomIn, ExternalLink, Search } from 'lucide-react';

export interface FoundImage {
  url: string;
  title?: string;
}

export interface ImagePanelProps {
  mode?: 'panel' | 'inline';
  initialImages?: FoundImage[];
  query?: string;
  onClose?: () => void;
}

export const ImagePanel: React.FC<ImagePanelProps> = ({
  mode = 'panel',
  initialImages = [],
  query = '',
  onClose,
}) => {
  const [images, setImages] = useState<FoundImage[]>(initialImages);
  const [activeIndex, setActiveIndex] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [broken, setBroken] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setImages(initialImages);
    setActiveIndex(0);
    setBroken({});
  }, [initialImages]);

  const closeHandler = () => {
    if (mode === 'panel') window.electronAPI?.closeImagePanel?.();
    onClose?.();
  };

  const active = images[activeIndex];

  return (
    <div className="flex flex-col h-full bg-slate-950/95 border-r border-violet-500/30">
      <div className="shrink-0 p-3 border-b border-violet-500/20 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <Search className="w-3.5 h-3.5 text-violet-400 shrink-0" />
          <span className="text-[10px] font-mono font-bold text-violet-300 uppercase tracking-widest shrink-0">
            IMAGENS
          </span>
          {query && (
            <span className="text-[9px] text-slate-500 font-mono truncate">/ {query}</span>
          )}
          <span className="text-[9px] text-slate-500 font-mono shrink-0">({images.length})</span>
        </div>
        <button onClick={closeHandler} className="text-slate-400 hover:text-white p-1 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      {images.length === 0 && (
        <div className="flex-1 flex items-center justify-center text-slate-500 text-xs">
          Nenhuma imagem encontrada.
        </div>
      )}

      {images.length > 0 && active && (
        <div className="flex-1 min-h-0 p-3 flex flex-col gap-2 overflow-hidden">
          {/* Imagem principal */}
          <div
            className="relative flex-1 min-h-0 rounded-lg overflow-hidden border border-violet-500/30 bg-slate-900/60 cursor-zoom-in group"
            onClick={() => setFullscreen(true)}
          >
            {broken[activeIndex] ? (
              <div className="w-full h-full flex items-center justify-center text-slate-500 text-xs">
                Imagem indisponível
              </div>
            ) : (
              <img
                src={active.url}
                alt={active.title || query}
                className="w-full h-full object-contain transition-transform duration-300 group-hover:scale-105"
                onError={() => setBroken((p) => ({ ...p, [activeIndex]: true }))}
              />
            )}
            <div className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity flex gap-1.5">
              <button
                onClick={(e) => { e.stopPropagation(); window.electronAPI?.openBrowser?.(active.url); }}
                className="p-1.5 rounded bg-black/70 hover:bg-black/90 text-white cursor-pointer"
                title="Abrir no navegador"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setFullscreen(true); }}
                className="p-1.5 rounded bg-black/70 hover:bg-black/90 text-white cursor-pointer"
                title="Expandir"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Tira de miniaturas */}
          {images.length > 1 && (
            <div className="shrink-0 grid grid-cols-5 gap-1.5 max-h-20 overflow-y-auto">
              {images.map((img, idx) => (
                <button
                  key={idx}
                  onClick={() => setActiveIndex(idx)}
                  className={`relative aspect-square rounded overflow-hidden border transition-all cursor-pointer ${
                    idx === activeIndex
                      ? 'border-violet-400 shadow-[0_0_10px_rgba(168,85,247,0.5)]'
                      : 'border-slate-700/50 hover:border-violet-500/50 opacity-70 hover:opacity-100'
                  }`}
                >
                  {broken[idx] ? (
                    <div className="w-full h-full bg-slate-800 flex items-center justify-center text-[9px] text-slate-500">
                      ×
                    </div>
                  ) : (
                    <img
                      src={img.url}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                      onError={() => setBroken((p) => ({ ...p, [idx]: true }))}
                    />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Lightbox fullscreen */}
      {fullscreen && active && (
        <div
          className="fixed inset-0 z-[9999] bg-black/95 flex items-center justify-center cursor-zoom-out"
          onClick={() => setFullscreen(false)}
        >
          <img
            src={active.url}
            alt={active.title || query}
            className="max-w-[95vw] max-h-[95vh] object-contain shadow-2xl"
          />
          <button
            onClick={() => setFullscreen(false)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}
    </div>
  );
};
