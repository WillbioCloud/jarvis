import { contextBridge, ipcRenderer } from 'electron';

export interface ToolResult<T = unknown> {
  success: boolean;
  message?: string;
  data?: T;
  error?: string;
}

export interface ElectronAPIConfig {
  geminiApiKey: string;
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  fishAudioApiKey?: string;
  fishAudioVoiceId?: string;
  huggingFaceApiKey?: string;
  huggingFaceModel?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  cloudflareApiToken?: string;
  cloudflareAccountId?: string;
  cloudflareModel?: string;
  hasCloudflare?: boolean;
  apinexApiKey?: string;
  apinexBaseUrl?: string;
  apinexCodeModel?: string;
  apinexClaimUrl?: string;
  hasApinex?: boolean;
  deepinfraApiKey?: string;
  tavilyApiKey?: string;
  serperApiKey?: string;
  groqApiKey?: string;
}

const electronAPI = {
  openBrowser: (url: string): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:open_browser', url);
  },

  fetchUrl: (url: string): Promise<ToolResult<{ url: string; length: number; text: string }>> => {
    return ipcRenderer.invoke('tools:fetch_url', url);
  },

  readFile: (filePath: string): Promise<ToolResult<string>> => {
    return ipcRenderer.invoke('tools:read_file', filePath);
  },

  writeFile: (filePath: string, content: string): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:write_file', filePath, content);
  },

  launchApp: (appName: string, origin: 'model' | 'user' = 'model'): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:launch_app', appName, origin);
  },

  findAppByAlias: (alias: string): Promise<{ found: boolean; appName?: string; displayName?: string; target?: string } | null> => {
    return ipcRenderer.invoke('apps:find', alias);
  },

  openFolder: (folderPath: string): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:open_folder', folderPath);
  },

  listDirectory: (dirPath: string): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:list_directory', dirPath);
  },

  searchWeb: (query: string): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:search_web', query);
  },

  searchImages: (query: string, num?: number): Promise<ToolResult<{ images: string[]; query: string }>> =>
    ipcRenderer.invoke('tools:search_images', query, num),

  webSearchSearxng: (query: string, numResults?: number, includeImages?: boolean): Promise<ToolResult<{ results: string; images?: string[] }>> =>
    ipcRenderer.invoke('tools:web_search_searxng', query, numResults, includeImages),

  webSearchTavily: (query: string): Promise<ToolResult> =>
    ipcRenderer.invoke('tools:web_search_tavily', query),

  webSearchSerper: (query: string): Promise<ToolResult> =>
    ipcRenderer.invoke('tools:web_search_serper', query),

  getSystemTime: (): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:get_system_time');
  },

  captureScreen: (): Promise<ToolResult<{ base64Image: string; width: number; height: number }>> => {
    return ipcRenderer.invoke('tools:capture_screen');
  },

  getActiveWindow: (): Promise<ToolResult<{ title: string }>> => {
    return ipcRenderer.invoke('tools:get_active_window');
  },

  executeTool: (toolName: string, args: Record<string, unknown>): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:execute', toolName, args);
  },

  hideWindow: (): Promise<void> => {
    return ipcRenderer.invoke('window:hide');
  },

  showWindow: (): Promise<void> => {
    return ipcRenderer.invoke('window:show');
  },

  setWindowMode: (mode: 'hud' | 'orb'): Promise<void> => {
    return ipcRenderer.invoke('window:set-mode', mode);
  },

  setIgnoreMouseEvents: (ignore: boolean, forward?: boolean): Promise<void> => {
    return ipcRenderer.invoke('window:set-ignore-mouse-events', ignore, forward);
  },

  getConfig: (): Promise<ElectronAPIConfig> => {
    return ipcRenderer.invoke('window:get-config');
  },

  onWindowStateChange: (callback: (visible: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
    ipcRenderer.on('window:visibility-change', handler);
    return () => {
      ipcRenderer.removeListener('window:visibility-change', handler);
    };
  },

  onStartListening: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on('start-listening', handler);
    return () => {
      ipcRenderer.removeListener('start-listening', handler);
    };
  },

  onSetMode: (callback: (mode: 'hud' | 'orb') => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, mode: 'hud' | 'orb') => callback(mode);
    ipcRenderer.on('set-mode', handler);
    return () => {
      ipcRenderer.removeListener('set-mode', handler);
    };
  },

  streamCloudflare: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; done?: boolean; error?: string }) => void
  ): (() => void) => {
    const streamId = `cf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const channel = `cloudflare:stream-chunk:${streamId}`;

    const listener = (_event: any, chunk: any) => {
      onChunk(chunk);
    };

    ipcRenderer.on(channel, listener);
    ipcRenderer.send('cloudflare:stream-start', { streamId, ...payload });

    return () => {
      ipcRenderer.removeListener(channel, listener);
      ipcRenderer.send('cloudflare:stream-abort', { streamId });
    };
  },

  streamApinex: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; done?: boolean; error?: string }) => void
  ): (() => void) => {
    const streamId = `apx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const channel = `apinex:stream-chunk:${streamId}`;

    const listener = (_event: any, chunk: any) => {
      onChunk(chunk);
    };

    ipcRenderer.on(channel, listener);
    ipcRenderer.send('apinex:stream-start', { streamId, ...payload });

    return () => {
      ipcRenderer.removeListener(channel, listener);
      ipcRenderer.send('apinex:stream-abort', { streamId });
    };
  },

  transcribeAudio: (buffer: ArrayBuffer, mode: 'active' | 'ambient' = 'active'): Promise<{ success: boolean; text?: string; error?: string }> => {
    return ipcRenderer.invoke('cloudflare:transcribe', buffer, mode);
  },

  moveWindowBy: (dx: number, dy: number): void => {
    ipcRenderer.send('window:move-by', { dx, dy });
  },

  setDragging: (dragging: boolean): void => {
    ipcRenderer.send('window:set-dragging', dragging);
  },

  getMemoryStatus: (): Promise<{ epoch: number; daysElapsed: number; daysRemaining: number; isNearExpiration: boolean }> => {
    return ipcRenderer.invoke('memory:get-status');
  },

  extendMemory30Days: (): Promise<{ success: boolean; epoch: number; daysRemaining: number }> => {
    return ipcRenderer.invoke('memory:extend-30-days');
  },

  purgeMemoryHistory: (): Promise<{ success: boolean; epoch: number; daysRemaining: number }> => {
    return ipcRenderer.invoke('memory:purge-history');
  },

  onMemoryExpirationWarning: (callback: (data: { daysElapsed: number; daysRemaining: number }) => void): (() => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('memory:expiration-warning', handler);
    return () => {
      ipcRenderer.removeListener('memory:expiration-warning', handler);
    };
  },

  spotifyStatus: (): Promise<any> => ipcRenderer.invoke('spotify:status'),
  spotifyAuthStart: (): Promise<any> => ipcRenderer.invoke('spotify:auth-start'),
  spotifySearch: (q: string): Promise<any> => ipcRenderer.invoke('spotify:search', q),
  spotifyPlayTrack: (q: string): Promise<any> => ipcRenderer.invoke('spotify:play-track', q),
  spotifyListPlaylists: (): Promise<any> => ipcRenderer.invoke('spotify:list-playlists'),
  spotifyPlayPlaylist: (nameOrId: string, pos?: number): Promise<any> => ipcRenderer.invoke('spotify:play-playlist', nameOrId, pos),
  spotifyControl: (a: 'pause'|'resume'|'next'|'previous'): Promise<any> => ipcRenderer.invoke('spotify:control', a),
  setReminder: (
    titleOrObj: any,
    delayOrMsg?: any,
    delayOrTitle?: any,
    explicitType?: 'reminder' | 'appointment',
    explicitDueAt?: number
  ): Promise<any> => {
    let title: string;
    let message: string;
    let delayMs: number;

    if (typeof titleOrObj === 'object' && titleOrObj !== null) {
      title = titleOrObj.title || titleOrObj.message || 'Lembrete';
      message = titleOrObj.message || titleOrObj.content || title;
      delayMs = Number(titleOrObj.delayMs) || 60000;
    } else {
      // Formatos possíveis: (title, message, delayMs), (message, delayMs, title) ou (message, delayMs)
      if (typeof delayOrTitle === 'number') {
        // (title, message, delayMs) — 3 args numéricos
        title = String(titleOrObj || 'Lembrete');
        message = String(delayOrMsg || title);
        delayMs = Number(delayOrTitle) || 60000;
      } else if (typeof delayOrMsg === 'number') {
        // (message, delayMs) ou (message, delayMs, title?)
        message = String(titleOrObj || 'Lembrete');
        delayMs = Number(delayOrMsg) || 60000;
        title = typeof delayOrTitle === 'string' ? delayOrTitle : message;
      } else {
        // fallback
        message = String(titleOrObj || 'Lembrete');
        delayMs = Number(delayOrMsg) || 60000;
        title = message;
      }
    }

    console.log(`[Preload] setReminder: title="${title}", message="${message}", delayMs=${delayMs}, type=${explicitType}, dueAt=${explicitDueAt}`);
    return ipcRenderer.invoke('reminders:set', {
      title,
      message,
      delayMs,
      type: explicitType,
      dueAt: explicitDueAt,
    });
  },
  listReminders: (): Promise<any[]> => ipcRenderer.invoke('reminders:list'),
  dismissReminder: (id: string): Promise<any> => ipcRenderer.invoke('reminders:dismiss', id),
  deleteReminder: (id: string): Promise<any> => ipcRenderer.invoke('reminders:delete', id),
  updateReminder: (id: string, patch: any): Promise<any> => ipcRenderer.invoke('reminders:update', { id, ...patch }),
  onProactiveReminder: (callback: (data: { title?: string; message: string }) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('jarvis:proactive-reminder', handler);
    return () => ipcRenderer.removeListener('jarvis:proactive-reminder', handler);
  },
  onRemindersUpdated: (callback: (reminders: any[]) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('reminders:updated', handler);
    return () => ipcRenderer.removeListener('reminders:updated', handler);
  },
  openRemindersPanel: (): Promise<any> => ipcRenderer.invoke('window:open-reminders-panel'),
  closeRemindersPanel: (): Promise<any> => ipcRenderer.invoke('window:close-reminders-panel'),
  onRemindersPanelOpen: (cb: (open: boolean) => void) => {
    const handler = (_e: any, open: boolean) => cb(open);
    ipcRenderer.on('reminders:panel-open', handler);
    return () => ipcRenderer.removeListener('reminders:panel-open', handler);
  },
  notesList: (): Promise<any[]> => ipcRenderer.invoke('notes:list'),
  notesGet: (id: string): Promise<any> => ipcRenderer.invoke('notes:get', id),
  notesCreate: (input: { title: string; content: string; kind?: string }): Promise<any> =>
    ipcRenderer.invoke('notes:create', input),
  notesUpdate: (id: string, patch: any): Promise<any> =>
    ipcRenderer.invoke('notes:update', id, patch),
  notesDelete: (id: string): Promise<any> => ipcRenderer.invoke('notes:delete', id),

  onNotesUpdated: (cb: (notes: any[]) => void) => {
    const handler = (_e: any, notes: any[]) => cb(notes);
    ipcRenderer.on('notes:updated', handler);
    return () => ipcRenderer.removeListener('notes:updated', handler);
  },

  openNotesPanel: (): Promise<any> => ipcRenderer.invoke('window:open-notes-panel'),
  closeNotesPanel: (): Promise<any> => ipcRenderer.invoke('window:close-notes-panel'),
  onNotesPanelOpen: (cb: (open: boolean) => void) => {
    const handler = (_e: any, open: boolean) => cb(open);
    ipcRenderer.on('notes:panel-open', handler);
    return () => ipcRenderer.removeListener('notes:panel-open', handler);
  },

  onApinexQuotaExhausted: (callback: (data: any) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('apinex:quota-exhausted', handler);
    return () => ipcRenderer.removeListener('apinex:quota-exhausted', handler);
  },

  openImagePanel: (): Promise<any> => ipcRenderer.invoke('window:open-image-panel'),
  closeImagePanel: (): Promise<any> => ipcRenderer.invoke('window:close-image-panel'),
  onImagePanelOpen: (cb: (open: boolean) => void) => {
    const handler = (_e: any, open: boolean) => cb(open);
    ipcRenderer.on('images:panel-open', handler);
    return () => ipcRenderer.removeListener('images:panel-open', handler);
  },

  // Observabilidade e Diagnóstico (Etapa 4 - T7)
  getLogsTail: (filter?: any): Promise<any[]> => ipcRenderer.invoke('logs:tail', filter),
  getLogsSummary: (): Promise<any> => ipcRenderer.invoke('logs:summary'),
  diagnoseFailure: (): Promise<any> => ipcRenderer.invoke('logs:diagnose'),
  getRuntimeStatus: (): Promise<any> => ipcRenderer.invoke('runtime:status'),

  // Persistência Centralizada de Memória (Etapa 4.4 - D6)
  memoryLoad: (): Promise<any> => ipcRenderer.invoke('memory:load'),
  memorySave: (data: any): Promise<any> => ipcRenderer.invoke('memory:save', data),

  // Biometria Vocal (Etapa 5.5 - Sub-tarefa 5.5.1)
  voiceEnroll: (wavBuffer: ArrayBuffer, profileName?: string, role?: 'owner' | 'guest'): Promise<any> =>
    ipcRenderer.invoke('voice:enroll', wavBuffer, profileName, role),
  voiceVerify: (wavBuffer: ArrayBuffer): Promise<any> =>
    ipcRenderer.invoke('voice:verify', wavBuffer),
  voiceStatus: (): Promise<any> =>
    ipcRenderer.invoke('voice:status'),
  voiceReset: (profileId?: string): Promise<any> =>
    ipcRenderer.invoke('voice:reset', profileId),

  // Motor Sistema 1 (Etapa 5.5 - Sub-tarefa 5.5.2)
  systemOneDecide: (query: string, context?: any): Promise<any> =>
    ipcRenderer.invoke('systemone:decide', query, context),
  systemOneNoul: (state: string, question: string, threshold?: number): Promise<any> =>
    ipcRenderer.invoke('systemone:noul', state, question, threshold),
  systemOneChoice: (state: string, choices: string[]): Promise<any> =>
    ipcRenderer.invoke('systemone:choice', state, choices),
  systemOneScore: (state: string, rubric: string): Promise<any> =>
    ipcRenderer.invoke('systemone:score', state, rubric),
  systemOneStatus: (): Promise<any> =>
    ipcRenderer.invoke('systemone:status'),
  selectOptimalModel: (query: string, contextHint?: string): Promise<any> =>
    ipcRenderer.invoke('systemone:select-model', query, contextHint),
  evaluateAmbientIntervention: (transcript: string): Promise<any> =>
    ipcRenderer.invoke('systemone:evaluate-ambient-intervention', transcript),

  // Auditor Autônomo de Projetos (Etapa 5.6 - Sub-tarefa 5.6.4)
  scanProjects: (overridePaths?: string[]): Promise<any> =>
    ipcRenderer.invoke('projects:scan', overridePaths),
  listProjects: (): Promise<any> =>
    ipcRenderer.invoke('projects:list'),
  updateProjectStatus: (idOrName: string, status: any, details?: any): Promise<any> =>
    ipcRenderer.invoke('projects:update-status', idOrName, status, details),
  getNextProjectIntervention: (): Promise<any> =>
    ipcRenderer.invoke('projects:next-intervention'),
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
