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
              <div className="prose prose-invert prose-sm max-w-none
                              prose-headings:text-cyan-200 prose-headings:font-mono
                              prose-strong:text-cyan-100 prose-em:text-slate-300
                              prose-code:text-amber-300 prose-code:bg-slate-900 prose-code:px-1 prose-code:rounded
                              prose-li:text-slate-200 prose-p:text-slate-200
                              prose-a:text-cyan-400 prose-hr:border-slate-700">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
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
