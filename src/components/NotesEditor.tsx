import React, { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X, Trash2, FileText, Utensils, BookOpen, File } from 'lucide-react';

interface NotesEditorProps {
  mode?: 'panel' | 'fullscreen';
  onClose?: () => void;
}

const KIND_ICON: Record<string, any> = {
  recipe: Utensils,
  document: FileText,
  reference: BookOpen,
  note: File,
};

const KIND_COLOR: Record<string, string> = {
  recipe: 'text-emerald-400',
  document: 'text-sky-400',
  reference: 'text-violet-400',
  note: 'text-cyan-400',
};

export const NotesEditor: React.FC<NotesEditorProps> = ({ mode = 'panel', onClose }) => {
  const [notes, setNotes] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const refresh = async () => {
    const list = await window.electronAPI?.notesList?.();
    if (Array.isArray(list)) {
      setNotes(list);
      if (!selectedId && list.length > 0) setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    refresh();
    const cleanup = window.electronAPI?.onNotesUpdated?.((list) => {
      setNotes(list);
      if (!selectedId && list.length > 0) setSelectedId(list[0].id);
    });
    return () => { cleanup?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDelete = async (id: string) => {
    await window.electronAPI?.notesDelete?.(id);
    const remaining = notes.filter((n) => n.id !== id);
    setNotes(remaining);
    if (selectedId === id) setSelectedId(remaining[0]?.id || null);
  };

  const selected = notes.find((n) => n.id === selectedId) || null;

  const closeHandler = () => {
    if (mode === 'panel') window.electronAPI?.closeNotesPanel?.();
    onClose?.();
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-950/95 font-mono text-xs overflow-hidden">
      {/* Header */}
      <div className="shrink-0 p-3 border-b border-cyan-500/20 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-cyan-400" />
          <span className="font-bold text-cyan-300 uppercase tracking-widest text-[10px]">
            BLOCO DE NOTAS
          </span>
          <span className="text-[10px] text-slate-500">({notes.length})</span>
        </div>
        <button
          onClick={closeHandler}
          className="text-slate-400 hover:text-white p-1 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 flex overflow-hidden min-h-0">
        {/* Lista */}
        <div className="w-[140px] shrink-0 border-r border-slate-800 overflow-y-auto bg-slate-950/60">
          {notes.length === 0 && (
            <div className="p-3 text-center text-slate-500 text-[10px]">
              Nenhuma nota.
            </div>
          )}
          {notes.map((n) => {
            const Icon = KIND_ICON[n.kind] || File;
            const isActive = n.id === selectedId;
            return (
              <div
                key={n.id}
                onClick={() => setSelectedId(n.id)}
                className={`p-2 border-b border-slate-800/60 cursor-pointer transition-colors group ${
                  isActive ? 'bg-cyan-500/10 border-l-2 border-l-cyan-400' : 'hover:bg-slate-900/60'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-0.5">
                  <Icon className={`w-3 h-3 shrink-0 ${KIND_COLOR[n.kind] || 'text-cyan-400'}`} />
                  <span className="truncate font-bold text-slate-200 text-[10px]">
                    {n.title}
                  </span>
                </div>
                <div className="text-[9px] text-slate-500 truncate">
                  {n.content.slice(0, 40).replace(/\n/g, ' ')}
                </div>
              </div>
            );
          })}
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto min-w-0">
          {!selected && (
            <div className="p-6 text-center text-slate-500 text-[10px]">
              Selecione ou crie uma nota.
            </div>
          )}
          {selected && (
            <div className="p-4">
              <div className="flex items-start justify-between gap-2 mb-3 pb-2 border-b border-slate-800">
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-cyan-200 truncate">{selected.title}</h2>
                  <div className="text-[9px] text-slate-500 mt-0.5">
                    {selected.kind} • {new Date(selected.createdAt).toLocaleString('pt-BR')}
                  </div>
                </div>
                <button
                  onClick={() => handleDelete(selected.id)}
                  className="p-1.5 rounded bg-rose-950/40 hover:bg-rose-900 border border-rose-500/30 text-rose-300 shrink-0 cursor-pointer"
                  title="Excluir nota"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-slate-100 text-xs leading-relaxed max-w-none space-y-2">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h1: ({ node, ...props }) => <h1 className="text-base font-bold text-cyan-300 my-2.5 font-mono" {...props} />,
                    h2: ({ node, ...props }) => <h2 className="text-sm font-bold text-emerald-300 my-2 font-mono" {...props} />,
                    h3: ({ node, ...props }) => <h3 className="text-xs font-bold text-cyan-200 my-1.5 font-mono" {...props} />,
                    p: ({ node, ...props }) => <p className="text-xs text-slate-100 leading-relaxed my-1.5 font-sans" {...props} />,
                    ul: ({ node, ...props }) => <ul className="list-disc list-inside space-y-1 my-1.5 text-slate-100 font-sans" {...props} />,
                    ol: ({ node, ...props }) => <ol className="list-decimal list-inside space-y-1 my-1.5 text-slate-100 font-sans" {...props} />,
                    li: ({ node, ...props }) => <li className="text-xs text-slate-100 leading-relaxed" {...props} />,
                    strong: ({ node, ...props }) => <strong className="font-semibold text-cyan-100" {...props} />,
                    em: ({ node, ...props }) => <em className="italic text-slate-200" {...props} />,
                    hr: ({ node, ...props }) => <hr className="border-cyan-500/20 my-3" {...props} />,
                    code: ({ node, className, children, ...props }: any) => {
                      const isInline = !className && typeof children === 'string' && !children.includes('\n');
                      return isInline ? (
                        <code className="text-[11px] bg-slate-900 text-amber-300 px-1 py-0.5 rounded border border-slate-800 font-mono" {...props}>
                          {children}
                        </code>
                      ) : (
                        <pre className="bg-slate-900/90 text-amber-200 p-2.5 rounded border border-cyan-500/20 overflow-x-auto my-2 text-[11px] font-mono">
                          <code className={className} {...props}>
                            {children}
                          </code>
                        </pre>
                      );
                    },
                    a: ({ node, href, children, ...props }) => (
                      <a
                        href={href}
                        onClick={(e) => {
                          e.preventDefault();
                          if (href) window.electronAPI?.openBrowser?.(href);
                        }}
                        className="text-cyan-400 underline underline-offset-2 hover:text-cyan-300 cursor-pointer transition-colors"
                        target="_blank"
                        rel="noopener noreferrer"
                        {...props}
                      >
                        {children}
                      </a>
                    ),
                  }}
                >
                  {selected.content}
                </ReactMarkdown>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
