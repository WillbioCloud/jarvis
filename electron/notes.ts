import { BrowserWindow, ipcMain, app } from 'electron';
import fs from 'fs';
import path from 'path';

export type NoteKind = 'note' | 'recipe' | 'document' | 'reference';

export interface Note {
  id: string;
  title: string;
  content: string;        // markdown
  kind: NoteKind;
  createdAt: number;
  updatedAt: number;
}

const getFilePath = () => path.join(app.getPath('userData'), 'jarvis_notes.json');

export function loadNotes(): Note[] {
  try {
    const p = getFilePath();
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (Array.isArray(data)) return data;
    }
  } catch (e) {
    console.warn('[Notes] Erro ao carregar:', e);
  }
  return [];
}

export function saveNotes(notes: Note[]) {
  try {
    fs.writeFileSync(getFilePath(), JSON.stringify(notes, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Notes] Erro ao salvar:', e);
  }
}

export function createNote(
  input: { title: string; content: string; kind?: NoteKind },
  mainWindowGetter: () => BrowserWindow | null
): Note {
  const now = Date.now();
  const title = (input.title || '').trim().slice(0, 200) || 'Sem título';
  const note: Note = {
    id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    content: input.content || '',
    kind: input.kind || 'note',
    createdAt: now,
    updatedAt: now,
  };
  const notes = loadNotes();
  notes.unshift(note); // mais recentes primeiro
  saveNotes(notes);
  // Releitura do disco para assegurar que a nota foi persistida em jarvis_notes.json (Etapa 4.4 - D5)
  const verified = loadNotes();
  const exists = verified.some((n) => n.id === note.id);
  if (!exists) {
    console.error(`[Notes] ❌ Erro de persistência: nota "${title}" não encontrada em jarvis_notes.json após gravação!`);
    throw new Error('Falha de integridade: a nota não pôde ser gravada no disco');
  }

  console.log(`[Notes] ✅ Criada e confirmada em disco: "${title}" (${note.kind}, ${note.content.length} chars)`);
  const win = mainWindowGetter();
  if (win && !win.isDestroyed()) {
    win.webContents.send('notes:updated', loadNotes());
  }
  return note;
}

export function updateNote(
  id: string,
  patch: Partial<Pick<Note, 'title' | 'content' | 'kind'>>,
  mainWindowGetter: () => BrowserWindow | null
): Note | null {
  const notes = loadNotes();
  const idx = notes.findIndex((n) => n.id === id);
  if (idx < 0) return null;
  notes[idx] = { ...notes[idx], ...patch, updatedAt: Date.now() };
  saveNotes(notes);
  const win = mainWindowGetter();
  if (win && !win.isDestroyed()) {
    win.webContents.send('notes:updated', loadNotes());
  }
  return notes[idx];
}

export function deleteNote(id: string, mainWindowGetter: () => BrowserWindow | null): boolean {
  const notes = loadNotes();
  const next = notes.filter((n) => n.id !== id);
  const removed = next.length !== notes.length;
  if (removed) {
    saveNotes(next);
    const win = mainWindowGetter();
    if (win && !win.isDestroyed()) {
      win.webContents.send('notes:updated', next);
    }
  }
  return removed;
}

export function registerNotesIPC(
  ipc: Electron.IpcMain,
  mainWindow: () => BrowserWindow | null
) {
  ipc.handle('notes:list', () => loadNotes());
  ipc.handle('notes:get', (_e, id: string) => loadNotes().find((n) => n.id === id) || null);

  ipc.handle('notes:create', (_e, input: { title: string; content: string; kind?: NoteKind }) => {
    try {
      const note = createNote(input, mainWindow);
      return { success: true, note };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Falha ao gravar nota no disco' };
    }
  });

  ipc.handle('notes:update', (_e, id: string, patch: Partial<Note>) => {
    const note = updateNote(id, patch, mainWindow);
    return note ? { success: true, note } : { success: false, error: 'Nota não encontrada' };
  });

  ipc.handle('notes:delete', (_e, id: string) => {
    const ok = deleteNote(id, mainWindow);
    return { success: ok };
  });
}
