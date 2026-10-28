import React, { useState } from 'react';
import { FileText, Calendar, ChevronRight, ArrowLeft } from 'lucide-react';
import { NotesEditor } from './NotesEditor';

interface AppsViewProps {
  remindersView: React.ReactNode;
  onClose?: () => void;
}

export const AppsView: React.FC<AppsViewProps> = ({ remindersView, onClose }) => {
  const [activeApp, setActiveApp] = useState<'grid' | 'agenda' | 'notes'>('grid');

  if (activeApp === 'agenda') {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className="shrink-0 px-3 py-2 border-b border-slate-800 flex items-center gap-2 bg-slate-950/80">
          <button
            onClick={() => setActiveApp('grid')}
            className="flex items-center gap-1 text-[10px] font-mono text-cyan-400 hover:text-cyan-200 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Apps
          </button>
          <span className="text-[10px] font-mono text-slate-500">/ Agenda</span>
        </div>
        <div className="flex-1 min-h-0 overflow-hidden">{remindersView}</div>
      </div>
    );
  }

  if (activeApp === 'notes') {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className="shrink-0 px-3 py-2 border-b border-slate-800 flex items-center gap-2 bg-slate-950/80">
          <button
            onClick={() => setActiveApp('grid')}
            className="flex items-center gap-1 text-[10px] font-mono text-cyan-400 hover:text-cyan-200 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Apps
          </button>
          <span className="text-[10px] font-mono text-slate-500">/ Bloco de Notas</span>
        </div>
        <div className="flex-1 min-h-0 overflow-hidden">
          <NotesEditor mode="fullscreen" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col p-6 gap-4 overflow-y-auto bg-slate-950/70">
      <div className="flex items-center gap-2">
        <span className="text-[10px] font-mono font-bold text-cyan-300 uppercase tracking-widest">
          APPS DO JARVIS
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={() => setActiveApp('agenda')}
          className="p-4 rounded-xl bg-slate-900/80 border border-cyan-500/30 hover:border-cyan-400 hover:bg-slate-900 transition-all flex flex-col items-start gap-2 cursor-pointer group text-left"
        >
          <div className="p-2 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-400">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-cyan-200">Agenda</div>
            <div className="text-[10px] font-mono text-slate-400 mt-0.5">Lembretes e compromissos</div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-cyan-400 mt-auto self-end transition-colors" />
        </button>

        <button
          onClick={() => setActiveApp('notes')}
          className="p-4 rounded-xl bg-slate-900/80 border border-emerald-500/30 hover:border-emerald-400 hover:bg-slate-900 transition-all flex flex-col items-start gap-2 cursor-pointer group text-left"
        >
          <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-emerald-200">Bloco de Notas</div>
            <div className="text-[10px] font-mono text-slate-400 mt-0.5">Receitas, docs, referências</div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-emerald-400 mt-auto self-end transition-colors" />
        </button>
      </div>
    </div>
  );
};
