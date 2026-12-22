import { BrowserWindow, ipcMain, app } from 'electron';
import fs from 'fs';
import path from 'path';
import { checkDestructiveToolPermission } from './toolPolicy';

export interface Reminder {
  id: string;
  title: string;    // Título curto para o front (ex: "Tomar remédio")
  content: string;  // O que o Jarvis deve falar (ex: "Senhor, está na hora do seu remédio")
  dueAt: number;    // Timestamp
  createdAt: number;
  status: 'pending' | 'triggered' | 'dismissed';
  type: 'reminder' | 'appointment';
}

let customRemindersPath: string | null = null;
let saveFailureOverride: string | null = null;

export function setRemindersPathForTesting(p: string | null) {
  customRemindersPath = p;
}

export function setSaveFailureForTesting(message: string | null) {
  saveFailureOverride = message;
}

export function validateReminderDueAt(
  dueAt: unknown,
  now = Date.now()
): { ok: true; dueAt: number } | { ok: false; error: string } {
  if (typeof dueAt !== 'number' || !Number.isFinite(dueAt)) {
    return { ok: false, error: 'dueAt deve ser numérico.' };
  }
  const rounded = Math.round(dueAt);
  if (rounded <= now - 2000) {
    return { ok: false, error: 'O horário do lembrete deve estar no futuro.' };
  }
  return { ok: true, dueAt: rounded };
}

export function getFilePath(): string {
  if (customRemindersPath) return customRemindersPath;
  try {
    return path.join(app.getPath('userData'), 'jarvis_reminders.json');
  } catch {
    return path.join(process.cwd(), 'jarvis_reminders.json');
  }
}

export function loadReminders(): Reminder[] {
  const p = getFilePath();
  try {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, 'utf-8');
      const data: Reminder[] = JSON.parse(raw);
      if (!Array.isArray(data)) {
        throw new Error('Conteúdo de jarvis_reminders.json não é um array válido.');
      }
      return data.map((r) => ({
        ...r,
        type: r.type || (r.dueAt - r.createdAt > 4 * 60 * 60 * 1000 ? 'appointment' : 'reminder'),
      }));
    }
  } catch (e) {
    console.error('[Reminders] Erro ao carregar jarvis_reminders.json (arquivo corrompido):', e);
    try {
      if (fs.existsSync(p)) {
        const dir = path.dirname(p);
        const corruptPath = path.join(dir, `jarvis_reminders.corrupt-${Date.now()}.json`);
        fs.renameSync(p, corruptPath);
        console.warn(`[Reminders] Arquivo corrompido movido para quarentena: ${corruptPath}`);
      }
    } catch (renameErr) {
      console.error('[Reminders] Falha ao colocar arquivo corrompido em quarentena:', renameErr);
    }
  }
  return [];
}

export function saveReminders(reminders: Reminder[]): { success: boolean; error?: string } {
  if (saveFailureOverride) {
    return { success: false, error: saveFailureOverride };
  }
  try {
    const p = getFilePath();
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${p}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(reminders, null, 2), 'utf-8');
    fs.renameSync(tmpPath, p);
    return { success: true };
  } catch (e: any) {
    console.warn('[Reminders] Erro ao salvar em disco.');
    return { success: false, error: e?.message || 'Falha ao gravar arquivo de lembretes.' };
  }
}

export function scheduleReminder(
  title: string,
  content: string,
  delayMs: number,
  mainWindowGetter: () => BrowserWindow | null,
  explicitType?: 'reminder' | 'appointment',
  explicitDueAt?: unknown
): { success: boolean; data?: Reminder; error?: string } {
  let finalDueAt: number;
  if (explicitDueAt !== undefined && explicitDueAt !== null) {
    const checked = validateReminderDueAt(explicitDueAt);
    if (!checked.ok) {
      return { success: false, error: checked.error };
    }
    finalDueAt = checked.dueAt;
  } else {
    const numDelay = typeof delayMs === 'number' ? delayMs : Number(delayMs);
    if (!Number.isFinite(numDelay) || numDelay <= 0) {
      return { success: false, error: 'dueAt deve ser numérico.' };
    }
    finalDueAt = Date.now() + Math.round(numDelay);
  }

  const effectiveDelay = Math.max(0, finalDueAt - Date.now());
  let finalType: 'reminder' | 'appointment';
  if (explicitType) {
    finalType = explicitType;
  } else if (/(?:compromisso|reuni[aã]o|consulta|encontro|evento|m[eé]dico|dentista|aula|prova|viagem)/i.test(`${title} ${content}`)) {
    finalType = 'appointment';
  } else if (effectiveDelay > 4 * 60 * 60 * 1000) {
    finalType = 'appointment';
  } else {
    finalType = 'reminder';
  }

  const reminders = loadReminders();
  const newReminder: Reminder = {
    id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: (title || content.slice(0, 30)).slice(0, 200),
    content: content.slice(0, 1000),
    dueAt: finalDueAt,
    createdAt: Date.now(),
    status: 'pending',
    type: finalType,
  };
  reminders.push(newReminder);
  const saveRes = saveReminders(reminders);
  if (!saveRes.success) {
    return { success: false, error: saveRes.error || 'Falha ao salvar lembrete em disco.' };
  }

  // Confirma persistência real relendo o arquivo antes de confirmar ao usuário
  const reloaded = loadReminders();
  const confirmed = reloaded.find((r) => r.id === newReminder.id);
  if (!confirmed) {
    return { success: false, error: 'Não foi possível confirmar a gravação do lembrete em disco.' };
  }

  console.log(`[Reminders] Agendado id=${newReminder.id} tipo=${finalType} dueAt=${new Date(newReminder.dueAt).toLocaleString('pt-BR')}`);
  // Notifica a UI para atualizar a lista imediatamente
  const win = mainWindowGetter();
  if (win && !win.isDestroyed()) {
    win.webContents.send('reminders:updated', reloaded);
  }
  return { success: true, data: confirmed };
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
    type?: 'reminder' | 'appointment'; dueAt?: unknown;
  }) => {
    return scheduleReminder(title || '', message, delayMs, mainWindow, type, dueAt);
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
    if (dueAt !== undefined) {
      if (typeof dueAt !== 'number' || !Number.isFinite(dueAt) || dueAt <= Date.now()) {
        return { success: false, error: 'Horário do lembrete deve ser uma data/hora futura válida.' };
      }
      reminders[idx].dueAt = dueAt;
      // CRÍTICO: Sempre que dueAt for alterado para um horário futuro válido, reseta status para pending
      reminders[idx].status = 'pending';
    }
    if (type !== undefined) {
      if (type !== 'reminder' && type !== 'appointment') {
        return { success: false, error: 'Tipo inválido. Esperado "reminder" ou "appointment".' };
      }
      reminders[idx].type = type;
    }
    if (title !== undefined) reminders[idx].title = title.slice(0, 200);
    if (message !== undefined) reminders[idx].content = message.slice(0, 1000);
    saveReminders(reminders);
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('reminders:updated', loadReminders());
    return { success: true, data: reminders[idx] };
  });

  ipc.handle('reminders:delete', async (_event, id: string) => {
    const perm = await checkDestructiveToolPermission('delete_reminder', { target: id }, mainWindow);
    if (!perm.allowed) {
      return { success: false, error: perm.reason || 'Exclusão de lembrete bloqueada.' };
    }
    let reminders = loadReminders();
    reminders = reminders.filter(r => r.id !== id);
    saveReminders(reminders);
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('reminders:updated', loadReminders());
    return { success: true };
  });
}
