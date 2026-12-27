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
  hasNvidia?: boolean;
  nvidiaDefaultModel?: string;
  nvidiaFastModel?: string;
  nvidiaHeavyModel?: string;
  nvidiaStructuredModel?: string;
  localLlmEnabled?: boolean;
  hasOpenRouterChat?: boolean;
  hasOpenRouterTts?: boolean;
  preferLocalPocketTts?: boolean;
  forceLocalTts?: boolean;
  deepinfraApiKey?: string;
  tavilyApiKey?: string;
  serperApiKey?: string;
  groqApiKey?: string;
}

let orbDiagnostics = false;
const electronAPI = {
  liveTranscript:(enabled?:boolean)=>ipcRenderer.invoke('orb:live-transcript',enabled),
  onLiveMemory:(cb:import('./engines/liveMemory').MemoryReader)=>{
    const listener=async(_:Electron.IpcRendererEvent,id:string,token:string,goal:string)=>{
      let facts:import('./engines/liveMemory').MemoryLookup|undefined;
      try { facts=await cb(id,goal); } catch { /* unavailable */ }
      ipcRenderer.send('gemini:memory-result',token,facts);
    };
    ipcRenderer.on('gemini:memory',listener);
    return ()=>{ipcRenderer.removeListener('gemini:memory',listener)};
  },
  orbDiagnostics: async (enabled?:boolean) => {
    if (enabled === false) orbDiagnostics = false;
    orbDiagnostics = await ipcRenderer.invoke('orb:diagnostics',enabled);
    return orbDiagnostics;
  },
  async streamOrbTts(id:string,text:string,onChunk:(pcm:string)=>void,traceId?:string) {
    const receive=(_:Electron.IpcRendererEvent,key:string,pcm:string)=>{if(key===id) onChunk(pcm)};
    ipcRenderer.on('orb:tts-pcm',receive);
    try { return await ipcRenderer.invoke('orb:tts',id,text,traceId); }
    finally { ipcRenderer.off('orb:tts-pcm',receive); }
  },
  cancelOrbTts:(id:string)=>ipcRenderer.send('orb:cancel-tts',id),
  orbTrace: (id:string, stage:string, value?:string) => {
    // Live may run in a different renderer than the diagnostics checkbox.
    if (stage==='captura.qualidade') ipcRenderer.send('orb:diagnostic-event',id,stage,value);
    else if (!value && ['legenda.atualizada','áudio.agendado','áudio.fim','áudio.falha','microfone.falha','perfil.alterado','fala.descartada'].includes(stage))
      ipcRenderer.send('orb:diagnostic-event',id,stage);
    else if (orbDiagnostics) ipcRenderer.send('orb:diagnostic-event',id,stage,value);
  },
  onOrbReopened: (callback:()=>void) => {
    const receive=()=>callback();
    ipcRenderer.on('orb:reopened',receive);
    return () => { ipcRenderer.off('orb:reopened',receive); };
  },
  orbUsage: () => ipcRenderer.invoke('orb:usage'),
  onOrbUsage: (callback:(value:import('./engines/orbUsage').Reading|null)=>void) => {
    const receive=(_:Electron.IpcRendererEvent,value:import('./engines/orbUsage').Reading|null)=>callback(value);
    ipcRenderer.on('orb:usage',receive);
    return () => { ipcRenderer.off('orb:usage',receive); };
  },
  engineDefaults: () => ipcRenderer.invoke('engines:defaults'),
  engineCommand: (command: import('./engines/schema').EngineCommand) => ipcRenderer.invoke('engines:command', command),
  searchSelected: (id:string, profile:string, query:string) => ipcRenderer.invoke('engines:web', id, profile, query),
  cancelSearch: (id:string) => ipcRenderer.send('engines:cancel-web', id),
  engineSearch: (data: import('./engines/schema').MemoryRequest) => ipcRenderer.invoke('engines:search', data),
  onEnginesChanged: (callback: (catalog:import('./engines/schema').Catalog, scope?:'search')=>void) => {
    const listener = (_event:unknown, catalog:import('./engines/schema').Catalog, scope?:'search') => callback(catalog, scope);
    ipcRenderer.on('engines:changed',listener);
    return () => {ipcRenderer.removeListener('engines:changed',listener);};
  },
  openGeminiConversation:(id:string,profile:string,hasMemory:boolean,activeName:string)=>ipcRenderer.invoke('gemini:open',id,profile,hasMemory,activeName),
  geminiInput:(id:string,op:string,buffer?:ArrayBuffer)=>ipcRenderer.send('gemini:input',id,op,buffer),
  onGeminiEvent:(cb:(id:string,event:import('./engines/geminiConversation').LiveNotice)=>void)=>{
    const listener=(_:Electron.IpcRendererEvent,id:string,event:import('./engines/geminiConversation').LiveNotice)=>cb(id,event);
    ipcRenderer.on('gemini:event',listener);
    return ()=>{ipcRenderer.removeListener('gemini:event',listener)};
  },
  cancelEngineLive: () => ipcRenderer.send('engines:cancel'),
  engineLive: async (audio:ArrayBuffer,onPcm:(data:string)=>void) => {
    const id=crypto.randomUUID();
    const listener=(_event:unknown,turn:string,chunk:string)=>{if(turn===id)onPcm(chunk);};
    ipcRenderer.on('engines:pcm',listener);
    try{return await ipcRenderer.invoke('engines:live',id,audio);}
    finally{ipcRenderer.removeListener('engines:pcm',listener);}
  },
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

  createFolder: (folderPath: string): Promise<ToolResult<{ path: string }>> => {
    return ipcRenderer.invoke('tools:create_folder', folderPath);
  },

  moveOrRenameItem: (sourcePath: string, destinationPath: string): Promise<ToolResult<{ source: string; destination: string }>> => {
    return ipcRenderer.invoke('tools:move_or_rename_item', sourcePath, destinationPath);
  },

  copyItem: (sourcePath: string, destinationPath: string): Promise<ToolResult<{ source: string; destination: string }>> => {
    return ipcRenderer.invoke('tools:copy_item', sourcePath, destinationPath);
  },

  editFile: (filePath: string, options: { mode: 'replace' | 'append' | 'prepend'; search?: string; content: string }): Promise<ToolResult<{ filePath: string; mode: string }>> => {
    return ipcRenderer.invoke('tools:edit_file', filePath, options);
  },

  deleteFileOrFolder: (targetPath: string): Promise<ToolResult<{ path: string; trashed: boolean }>> => {
    return ipcRenderer.invoke('tools:delete_file_or_folder', targetPath);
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

  searchFiles: (rootPath: string, pattern: string, maxResults?: number): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:search_files', rootPath, pattern, maxResults);
  },

  runShellCommand: (options: {
    command: string;
    cwd?: string;
    shell?: 'powershell' | 'cmd' | 'bash';
    timeoutMs?: number;
    role?: 'owner' | 'family' | 'guest' | 'unknown';
    confirmed?: boolean;
  }): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:run-shell', options);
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

  completeModel: async (request: { voiceId?: string }, onToken?: (token: string) => void) => {
    if (!request.voiceId || !onToken) return ipcRenderer.invoke('llm:complete', request);
    const channel = 'orb:token:' + request.voiceId;
    const listener = (_: Electron.IpcRendererEvent, token: string) => onToken(token);
    ipcRenderer.on(channel, listener);
    try {
      return await ipcRenderer.invoke('llm:complete', request);
    } finally {
      ipcRenderer.removeListener(channel, listener);
    }
  },
  cancelVoiceModel: (id: string) => ipcRenderer.send('orb:cancel-llm', id),
  cancelLocalTts: () => ipcRenderer.send('tts:cancel-local'),
  captureScreen: (): Promise<ToolResult<{ base64Image: string; width: number; height: number }>> => {
    return ipcRenderer.invoke('tools:capture_screen');
  },

  getActiveWindow: (): Promise<ToolResult<{ title: string }>> => {
    return ipcRenderer.invoke('tools:get_active_window');
  },

  readSelectedText: (): Promise<ToolResult<{ text: string; windowTitle: string; processName?: string; charCount: number; note?: string }>> => {
    return ipcRenderer.invoke('tools:read-selected-text');
  },

  onSelectionCaptured: (
    callback: (data: { text: string; windowTitle: string; processName?: string; charCount: number; note?: string }) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('selection:captured', handler);
    return () => {
      ipcRenderer.removeListener('selection:captured', handler);
    };
  },

  executeTool: (toolName: string, args: Record<string, unknown>): Promise<ToolResult> => {
    return ipcRenderer.invoke('tools:execute', toolName, args);
  },

  desktopAgent:(goal:string,voice=false,classify=false,traceId?:string)=>ipcRenderer.invoke('desktop:agent',goal,voice,classify,traceId),
  clearDesktopContext:()=>ipcRenderer.send('desktop:clear-context'),
  desktopApprovalAudio:(id:number,wav:ArrayBuffer,started:number,localOnly:boolean)=>ipcRenderer.invoke('desktop:approval-audio',id,wav,started,localOnly),
  onDesktopApproval:(cb:(id:number,ready:boolean,voice:boolean)=>void)=>{
    const listener=(_:unknown,id:number,ready:boolean,voice:boolean)=>cb(id,ready,voice);
    ipcRenderer.on('desktop:approval',listener);
    return ()=>ipcRenderer.removeListener('desktop:approval',listener);
  },
  desktopCaptureSetting: (enabled?:boolean)=>ipcRenderer.invoke('ui:capture-setting',enabled),
  hudPrintSetting: (visible?:boolean)=>ipcRenderer.invoke('hud:prints',visible),
  uiDecision:(id:string,decision:string)=>ipcRenderer.send('ui:decision',id,decision),
  endUiTask:(id:string,reason:string)=>ipcRenderer.send('ui:end',id,reason),
  beginUiTask: (query:string,cycle?:boolean) => ipcRenderer.invoke('ui:begin',query,cycle),
  executeUiTask: (id:string,plan:unknown) => ipcRenderer.invoke('ui:execute',id,plan),
  stopUiTask: () => ipcRenderer.send('ui:stop'),
  openWindowGuide: (vaultId: string) => ipcRenderer.send('guide:open', vaultId),
  hudRuntime: () => ipcRenderer.invoke('hud:runtime'),
  getWindowGuideModel: (vaultId?: string) => ipcRenderer.invoke('guide:get-model', vaultId),
  onWindowGuideModelChange: (callback: (info: { provider: string; model: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: { provider: string; model: string }) =>
      callback(info);
    ipcRenderer.on('guide:model-changed', handler);
    return () => {
      ipcRenderer.removeListener('guide:model-changed', handler);
    };
  },
  hudWindow: (action: 'status' | 'show' | 'minimize' | 'toggle-maximize'): Promise<boolean> =>
    ipcRenderer.invoke('hud:window', action),

  onHudWindowChange: (callback: (state: { visible: boolean; maximized: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
    ipcRenderer.on('hud:window-state', handler);
    return () => { ipcRenderer.removeListener('hud:window-state', handler); };
  },

  hideWindow: (): Promise<void> => {
    return ipcRenderer.invoke('window:hide');
  },

  showWindow: (): Promise<void> => {
    return ipcRenderer.invoke('window:show');
  },

  setWindowMode: (mode: 'hud' | 'orb' | 'stage'): Promise<void> => {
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

  onSetMode: (callback: (mode: 'hud' | 'orb' | 'stage') => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, mode: 'hud' | 'orb' | 'stage') => callback(mode);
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
    onChunk: (chunk: { text?: string; reasoning?: string; done?: boolean; error?: string }) => void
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

  streamNvidia: (
    payload: { messages: any[]; model?: string; maxTokens?: number; temperature?: number },
    onChunk: (chunk: { text?: string; reasoning?: string; done?: boolean; error?: string }) => void
  ): (() => void) => {
    const streamId = `nv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const channel = `nvidia:stream-chunk:${streamId}`;

    const listener = (_event: any, chunk: any) => {
      onChunk(chunk);
    };

    ipcRenderer.on(channel, listener);
    ipcRenderer.send('nvidia:stream-start', { streamId, ...payload });

    return () => {
      ipcRenderer.removeListener(channel, listener);
      ipcRenderer.send('nvidia:stream-abort', { streamId });
    };
  },

  previewOrbSpeech: (buffer: ArrayBuffer) => ipcRenderer.invoke('orb:preview', buffer),
  cancelOrbStt: () => ipcRenderer.send('orb:cancel-stt'),
  orbSttPcm: (id:string, profile:string, pcm:ArrayBuffer, first:boolean) =>
    ipcRenderer.send('orb:stt-pcm',id,profile,pcm,first),
  onOrbSttPreview: (cb:(id:string,text:string)=>void) => {
    const handle = (_event:unknown,id:string,text:string) => cb(id,text);
    ipcRenderer.on('orb:stt-preview',handle);
    return () => { ipcRenderer.removeListener('orb:stt-preview',handle); };
  },
  transcribeAudio: (
    buffer: ArrayBuffer,
    mode: 'active' | 'ambient' = 'active',
    hints?: { id: string; words: string[]; localOnly?: boolean; skipSpeakerAuth?: boolean; passiveSpeakerCheck?: boolean; streamId?:string; filteredStt?:ArrayBuffer }
  ): Promise<{
    success: boolean;
    text?: string;
    provider?: string;
    latencyMs?: number;
    pausedByRam?: boolean;
    skippedCloudByPolicy?: boolean;
    localWhisperUnavailable?: boolean;
    error?: string;
    speakerVerification?: any;
  }> => {
    return ipcRenderer.invoke('cloudflare:transcribe', buffer, mode, hints);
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
    explicitDueAt?: unknown
  ): Promise<any> => {
    let title: string;
    let message: string;
    let delayMs: number;
    let finalType: 'reminder' | 'appointment' | undefined = explicitType;
    let finalDueAt: unknown = explicitDueAt;

    if (typeof titleOrObj === 'object' && titleOrObj !== null) {
      title = titleOrObj.title || titleOrObj.message || 'Lembrete';
      message = titleOrObj.message || titleOrObj.content || title;
      delayMs = Number(titleOrObj.delayMs);
      if (titleOrObj.type === 'reminder' || titleOrObj.type === 'appointment') {
        finalType = titleOrObj.type;
      }
      if (titleOrObj.dueAt !== undefined) {
        finalDueAt = titleOrObj.dueAt;
      }
    } else {
      // Formatos possíveis: (title, message, delayMs), (message, delayMs, title) ou (message, delayMs)
      if (typeof delayOrTitle === 'number') {
        // (title, message, delayMs) — 3 args numéricos
        title = String(titleOrObj || 'Lembrete');
        message = String(delayOrMsg || title);
        delayMs = Number(delayOrTitle);
      } else if (typeof delayOrMsg === 'number') {
        // (message, delayMs) ou (message, delayMs, title?)
        message = String(titleOrObj || 'Lembrete');
        delayMs = Number(delayOrMsg);
        title = typeof delayOrTitle === 'string' ? delayOrTitle : message;
      } else {
        // fallback
        message = String(titleOrObj || 'Lembrete');
        delayMs = Number(delayOrMsg);
        title = message;
      }
    }

    return ipcRenderer.invoke('reminders:set', {
      title,
      message,
      delayMs,
      type: finalType,
      dueAt: finalDueAt,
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
  noteTitles: () => ipcRenderer.invoke('notes:titles'),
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
  memoryReceipt: (status: string) => ipcRenderer.send('memory:receipt', status),
  memorySave: (data: any, expectedRevision?: string): Promise<any> => ipcRenderer.invoke('memory:save', data, expectedRevision),

  // Biometria Vocal (Etapa 5.5 / Etapa 14)
  voiceEnroll: (
    wavBuffer: ArrayBuffer,
    profileName?: string,
    role?: 'owner' | 'family' | 'guest',
    relation?: string
  ): Promise<any> =>
    ipcRenderer.invoke('voice:enroll', wavBuffer, profileName, role, relation),
  voiceEnrollMultiple: (
    wavBuffers: ArrayBuffer[],
    profileName: string,
    role?: 'owner' | 'family' | 'guest',
    relation?: string
  ): Promise<any> =>
    ipcRenderer.invoke('voice:enroll-multiple', wavBuffers, profileName, role, relation),
  getHouseholdVoiceSummary: (): Promise<any> =>
    ipcRenderer.invoke('voice:household-summary'),
  approveVoiceLocal: (request: string) => ipcRenderer.invoke('voice:approve-local', request),
  voicePreferences: () => ipcRenderer.invoke('voice:preferences'),
  saveVoicePreferences: (patch: Partial<import('./voicePreferences').VoicePreferences>) =>
    ipcRenderer.invoke('voice:save-preferences', patch),
  voiceVerify: (wavBuffer: ArrayBuffer): Promise<any> =>
    ipcRenderer.invoke('voice:verify', wavBuffer),
  localAction: (action: unknown) => ipcRenderer.invoke('local:action',action),
  dismissLocal: () => ipcRenderer.send('local:dismiss'),
  checkWhisper: () => ipcRenderer.invoke('voice:check-whisper'),
  enrollVault: (id:string,name:string,buffers:ArrayBuffer[],approval?:ArrayBuffer)=>ipcRenderer.invoke('voice:vault',id,name,buffers,approval),
  cancelVoiceRegistration:(id:string)=>ipcRenderer.invoke('voice:cancel-registration',id),
  voiceStatus: (): Promise<any> =>
    ipcRenderer.invoke('voice:status'),
  voiceReset: (profileId?: string): Promise<any> =>
    ipcRenderer.invoke('voice:reset', profileId),
  voiceRemoveProfile: (nameOrId: string): Promise<{ success: boolean; removed: string[] }> =>
    ipcRenderer.invoke('voice:remove-profile', nameOrId),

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
  selectVisionModel: (): Promise<any> =>
    ipcRenderer.invoke('systemone:select-vision-model'),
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

  // Monitor de Hardware & Sobrevivência Offline (Etapa 10 / Etapa 14)
  getHardwareStatus: (): Promise<any> =>
    ipcRenderer.invoke('hardware:get-status'),
  shouldPausePassiveListening: (): Promise<any> =>
    ipcRenderer.invoke('hardware:should-pause-passive'),
  notifyOfflineMode: (): Promise<any> =>
    ipcRenderer.invoke('hardware:notify-offline'),
  reportTurnTelemetry: (telemetry: any): Promise<any> =>
    ipcRenderer.invoke('logs:turn-telemetry', telemetry),
  onTurnTelemetry: (callback: (telemetry: any) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('jarvis:turn-telemetry', handler);
    return () => {
      ipcRenderer.removeListener('jarvis:turn-telemetry', handler);
    };
  },
  speakPocketTts: (text: string, options?: any): Promise<any> =>
    ipcRenderer.invoke('tts:speak-pocket', text, options),
  speakLocalTts: (text: string, options?: any): Promise<any> =>
    ipcRenderer.invoke('tts:speak-local', text, options),
  speakOpenRouterTts: (text: string, options?: any): Promise<any> =>
    ipcRenderer.invoke('tts:speak-openrouter', text, options),
  ttsGetState: (): Promise<any> =>
    ipcRenderer.invoke('tts:get-state'),
  ttsSaveProfile: (payload: any): Promise<any> =>
    ipcRenderer.invoke('tts:save-profile', payload),
  ttsDeleteProfile: (profileId: string): Promise<any> =>
    ipcRenderer.invoke('tts:delete-profile', profileId),
  ttsClearProfileKey: (profileId: string): Promise<any> =>
    ipcRenderer.invoke('tts:clear-profile-key', profileId),
  ttsSaveRouting: (payload: any): Promise<any> =>
    ipcRenderer.invoke('tts:save-routing', payload),
  ttsSpeak: (text: string, options?: any): Promise<any> =>
    ipcRenderer.invoke('tts:speak', text, options),
  ttsTestProfile: (payload: any): Promise<any> =>
    ipcRenderer.invoke('tts:test-profile', payload),
  generateOllama: (prompt: string, options?: any): Promise<any> =>
    ipcRenderer.invoke('ollama:generate', prompt, options),
  streamOllama: async (prompt: string, options?: any, onChunk?: (chunk: string) => void): Promise<any> => {
    const streamId = `ollama_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let fullText = '';
    return new Promise((resolve) => {
      const chunkHandler = (_event: Electron.IpcRendererEvent, chunk: string) => {
        fullText += chunk;
        if (onChunk) onChunk(chunk);
      };
      const doneHandler = (_event: Electron.IpcRendererEvent) => {
        cleanup();
        resolve({ success: true, text: fullText });
      };
      const errorHandler = (_event: Electron.IpcRendererEvent, err: string) => {
        cleanup();
        resolve({ success: false, error: err, text: fullText });
      };
      const cleanup = () => {
        ipcRenderer.removeListener(`ollama:stream-chunk:${streamId}`, chunkHandler);
        ipcRenderer.removeListener(`ollama:stream-done:${streamId}`, doneHandler);
        ipcRenderer.removeListener(`ollama:stream-error:${streamId}`, errorHandler);
      };

      ipcRenderer.on(`ollama:stream-chunk:${streamId}`, chunkHandler);
      ipcRenderer.on(`ollama:stream-done:${streamId}`, doneHandler);
      ipcRenderer.on(`ollama:stream-error:${streamId}`, errorHandler);

      ipcRenderer.invoke('ollama:stream-start', streamId, prompt, options).catch((invokeErr) => {
        cleanup();
        resolve({ success: false, error: invokeErr?.message || String(invokeErr) });
      });
    });
  },
  onOfflineSurvivalMode: (callback: (data: any) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('network:offline-survival-mode', handler);
    return () => {
      ipcRenderer.removeListener('network:offline-survival-mode', handler);
    };
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
