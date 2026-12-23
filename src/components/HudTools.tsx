import { useState, type FormEvent } from 'react';
import { BellRing, CheckCircle2, Clock3, Plus, Trash2, X } from 'lucide-react';

export function ToolForm({
  kind,
  close,
  saved,
}: {
  kind: 'note' | 'reminder';
  close: () => void;
  saved: (id: string) => void;
}) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const note = kind === 'note';
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const data = new FormData(e.currentTarget);
    const title = String(data.get('title') || '').trim();
    const content = String(data.get('content') || '').trim();
    if (!title || (note && !content)) return setError('Preencha os campos obrigatórios.');
    const dueAt = new Date(String(data.get('date'))).getTime();
    if (!note && !(dueAt > Date.now())) return setError('Escolha uma data e hora futuras.');
    setSaving(true);
    try {
      const api = window.electronAPI;
      const result = note
        ? await api?.notesCreate?.({ title, content, kind: 'note' })
        : await api?.setReminder?.({
            title,
            message: content || title,
            dueAt,
            delayMs: dueAt - Date.now(),
            type: data.get('type'),
          });
      if (!result?.success) return setError(result?.error || 'Não foi possível salvar.');
      saved(note ? result.note.id : result.data.id);
      close();
    } catch {
      setError('Não foi possível confirmar a gravação.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className="tool-form"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (!saving) close();
        }
      }}
    >
      <input name="title" placeholder="Título" aria-label="Título" maxLength={200} required autoFocus />
      <textarea
        name="content"
        placeholder={note ? 'Escreva sua nota…' : 'Descrição opcional'}
        aria-label="Conteúdo"
        required={note}
        maxLength={note ? undefined : 1000}
        rows={note ? 5 : 2}
      />
      {!note && (
        <div>
          <select name="type" aria-label="Tipo">
            <option value="reminder">Lembrete</option>
            <option value="appointment">Compromisso</option>
          </select>
          <input name="date" aria-label="Data e hora" type="datetime-local" required />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div>
        <button type="button" disabled={saving} onClick={close}>
          Cancelar
        </button>
        <button type="submit" className="tool-primary" disabled={saving}>
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </form>
  );
}

type Entry = { id: string; title: string; content: string; dueAt: number; status: string };
export function Agenda({ items, close }: { items: Entry[]; close: () => void }) {
  const [filter, setFilter] = useState('Todos');
  const [creating, setCreating] = useState(false);
  const pending = items.filter((r) => r.status === 'pending');
  const groups: Record<string, Entry[]> = {
    Todos: items,
    Pendentes: pending,
    Disparados: items.filter((r) => r.status === 'triggered'),
  };
  if (items.some((r) => r.status === 'dismissed'))
    groups['Concluídos'] = items.filter((r) => r.status === 'dismissed');
  const selected = groups[filter] || items;
  return (
    <div className="agenda-view">
      <div className="tool-heading">
        <span className="material-symbols-outlined" aria-hidden="true">
          calendar_today
        </span>
        <h1>Agenda</h1>
        <span className="count-chip">
          {pending.length} {pending.length === 1 ? 'pendente' : 'pendentes'}
        </span>
        <button className="tool-primary" onClick={() => setCreating(true)}>
          <Plus size={16} />
          Novo lembrete
        </button>
        <button title="Fechar agenda" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {creating && (
        <ToolForm kind="reminder" close={() => setCreating(false)} saved={() => setFilter('Todos')} />
      )}
      <div className="agenda-filters">
        {Object.entries(groups).map(([name, list]) => (
          <button key={name} aria-pressed={list === selected} onClick={() => setFilter(name)}>
            {name} ({list.length})
          </button>
        ))}
      </div>
      {selected.length === 0 && <p>Nenhum lembrete nesta lista.</p>}
      {selected.map((r) => (
        <article key={r.id}>
          <BellRing size={18} />
          <div>
            <header>
              <strong>{r.title}</strong>
              <span className="count-chip">
                {r.status === 'pending' ? 'Pendente' : r.status === 'triggered' ? 'Disparado' : 'Concluído'}
              </span>
            </header>
            {r.content !== r.title && <p>{r.content}</p>}
            <time>
              <Clock3 size={14} />
              {new Date(r.dueAt).toLocaleString('pt-BR').replace(',', ' ·')}
            </time>
          </div>
          {r.status === 'pending' && (
            <button title="Marcar como feito" onClick={() => window.electronAPI?.dismissReminder?.(r.id)}>
              <CheckCircle2 size={16} />
            </button>
          )}
          <button title="Excluir lembrete" onClick={() => window.electronAPI?.deleteReminder?.(r.id)}>
            <Trash2 size={16} />
          </button>
        </article>
      ))}
    </div>
  );
}
