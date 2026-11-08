import { BrowserWindow, ipcMain, app } from 'electron';
import fs from 'fs';
import path from 'path';

export interface Reminder {
  id: string;
  title: string;    // Título curto para o front (ex: "Tomar remédio")
  content: string;  // O que o Jarvis deve falar (ex: "Senhor, está na hora do seu remédio")
  dueAt: number;    // Timestamp
  createdAt: number;
  status: 'pending' | 'triggered' | 'dismissed';
  type: 'reminder' | 'appointment';
}

const getFilePath = () => path.join(app.getPath('userData'), 'jarvis_reminders.json');

export function loadReminders(): Reminder[] {
  try {
    const p = getFilePath();
    if (fs.existsSync(p)) {
      const data: Reminder[] = JSON.parse(fs.readFileSync(p, 'utf-8'));
      return data.map(r => ({
        ...r,
        type: r.type || (r.dueAt - r.createdAt > 4 * 60 * 60 * 1000 ? 'appointment' : 'reminder'),
      }));
    }
  } catch (e) {
    console.warn('[Reminders] Erro ao carregar:', e);
  }
  return [];
}

export function saveReminders(reminders: Reminder[]) {
  try {
    fs.writeFileSync(getFilePath(), JSON.stringify(reminders, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Reminders] Erro ao salvar:', e);
  }
}

export function scheduleReminder(
  title: string,
  content: string,
  delayMs: number,
  mainWindowGetter: () => BrowserWindow | null,
  explicitType?: 'reminder' | 'appointment',
  explicitDueAt?: number
) {
  const numDelay = typeof delayMs === 'number' ? delayMs : Number(delayMs);
  const safeDelay = !isNaN(numDelay) && numDelay > 0 ? numDelay : 60 * 60 * 1000;

  let finalType: 'reminder' | 'appointment';
  if (explicitType) {
    finalType = explicitType;
  } else if (/(?:compromisso|reuni[aã]o|consulta|encontro|evento|m[eé]dico|dentista|aula|prova|viagem)/i.test(`${title} ${content}`)) {
    finalType = 'appointment';
  } else if (safeDelay > 4 * 60 * 60 * 1000) {
    finalType = 'appointment';
  } else {
    finalType = 'reminder';
  }

  const finalDueAt = explicitDueAt && explicitDueAt > Date.now()
    ? explicitDueAt
    : Date.now() + safeDelay;

  const reminders = loadReminders();
  const newReminder: Reminder = {
    id: `rem-${Date.now()}`,
    title: title || content.slice(0, 30),
    content,
    dueAt: finalDueAt,
    createdAt: Date.now(),
    status: 'pending',
    type: finalType,
  };
  reminders.push(newReminder);
  saveReminders(reminders);
  console.log(`[Reminders] ✅ Agendado: "${newReminder.title}" | conteúdo: "${content}" | dueAt: ${new Date(newReminder.dueAt).toLocaleString('pt-BR')} | delay: ${Math.round(safeDelay / 1000)}s | tipo: ${finalType}`);
  // Notifica a UI para atualizar a lista imediatamente
  const win = mainWindowGetter();
  if (win && !win.isDestroyed()) {
    win.webContents.send('reminders:updated', loadReminders());
  }
}

export function startReminderLoop(mainWindowGetter: () => BrowserWindow | null, onTriggerMode?: () => void) {
  setInterval(() => {
    const reminders = loadReminders();
    const now = Date.now();
    let changed = false;

    for (const rem of reminders) {
      if (rem.status === 'pending' && rem.dueAt <= now) {
        rem.status = 'triggered';
        changed = true;
        console.log(`[Reminders] ⏰ DISPARANDO: "${rem.title}" - ${rem.content}`);
        
        try {
          onTriggerMode?.();
        } catch {}

        const win = mainWindowGetter();
        if (win && !win.isDestroyed()) {
          win.restore();
          win.setAlwaysOnTop(true);
          win.show();
          win.focus();
          win.webContents.send('set-mode', 'orb');
          win.webContents.send('jarvis:proactive-reminder', { 
            title: rem.title, 
            message: rem.content 
          });
        }
      }
    }

    if (changed) {
      saveReminders(reminders);
      const win = mainWindowGetter();
      if (win && !win.isDestroyed()) {
        win.webContents.send('reminders:updated', loadReminders());
      }
    }
  }, 4000); // Verifica a cada 4 segundos
}

export function registerRemindersIPC(
  ipc: Electron.IpcMain,
  mainWindow: () => BrowserWindow | null
) {
  ipc.handle('reminders:set', (_event, { title, message, delayMs, type, dueAt }: {
    title?: string; message: string; delayMs: number;
    type?: 'reminder' | 'appointment'; dueAt?: number;
  }) => {
    scheduleReminder(title || '', message, delayMs, mainWindow, type, dueAt);
    return { success: true };
  });

  ipc.handle('reminders:list', () => loadReminders());

  ipc.handle('reminders:dismiss', (_event, id: string) => {
    const reminders = loadReminders();
    const idx = reminders.findIndex(r => r.id === id);
    if (idx > -1) reminders[idx].status = 'dismissed';
    saveReminders(reminders);
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('reminders:updated', loadReminders());
    return { success: true };
  });

  ipc.handle('reminders:update', (_event, { id, title, message, dueAt, type }: {
    id: string; title?: string; message?: string; dueAt?: number; type?: 'reminder' | 'appointment';
  }) => {
    let reminders = loadReminders();
    const idx = reminders.findIndex(r => r.id === id || r.title.toLowerCase() === id.toLowerCase());
    if (idx === -1) {
      return { success: false, error: 'Lembrete não encontrado.' };
    }
    if (title !== undefined) reminders[idx].title = title;
    if (message !== undefined) reminders[idx].content = message;
    if (dueAt !== undefined) reminders[idx].dueAt = dueAt;
    if (type !== undefined) reminders[idx].type = type;
    saveReminders(reminders);
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('reminders:updated', loadReminders());
    return { success: true, data: reminders[idx] };
  });

  ipc.handle('reminders:delete', (_event, id: string) => {
    let reminders = loadReminders();
    reminders = reminders.filter(r => r.id !== id);
    saveReminders(reminders);
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('reminders:updated', loadReminders());
    return { success: true };
  });
}
