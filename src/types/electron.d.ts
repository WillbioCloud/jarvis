import type {
  SaveTtsProfilePayload,
  SaveTtsRoutingPayload,
  TestTtsProfilePayload,
  TtsPublicState,
  TtsSpeakResponse,
} from '../../electron/jarvisTts';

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

export interface ToolResult<T = unknown> {
  success: boolean;
  message?: string;
  data?: T;
  error?: string;
}

import type {AnswerRole,Catalog,EngineCommand,EngineResult,MemoryRequest,LiveResult} from '../../electron/engines/schema';
export interface ElectronAPI {
  engineDefaults?:()=>Promise<Record<string,string> & {available:Record<string,boolean>}>;
  onOrbReopened?:(cb:()=>void)=>()=>void;
  orbUsage?:()=>Promise<import('../../electron/engines/orbUsage').Reading|null>;
  onOrbUsage?:(callback:(value:import('../../electron/engines/orbUsage').Reading|null)=>void)=>()=>void;
  engineCommand?: (command:EngineCommand)=>Promise<EngineResult>;
  searchSelected?: (id:string, profile:string, query:string)=>Promise<import('../../electron/engines/webSearch').SearchResponse>;
  cancelSearch?: (id:string)=>void;
  engineSearch?: (data:MemoryRequest)=>Promise<{id:string;score:number}[]>;
  onEnginesChanged?: (cb:(catalog:Catalog, scope?:'search')=>void)=>()=>void;
  cancelEngineLive?: ()=>void;
  engineLive?: (audio:ArrayBuffer,onPcm:(data:string)=>void)=>Promise<LiveResult>;
  openBrowser: (url: string) => Promise<ToolResult>;
  fetchUrl?: (url: string) => Promise<ToolResult<{ url: string; length: number; text: string }>>;
  readFile: (filePath: string) => Promise<ToolResult<string>>;
  writeFile: (filePath: string, content: string) => Promise<ToolResult>;
  createFolder?: (folderPath: string) => Promise<ToolResult<{ path: string }>>;
  moveOrRenameItem?: (sourcePath: string, destinationPath: string) => Promise<ToolResult<{ source: string; destination: string }>>;
  copyItem?: (sourcePath: string, destinationPath: string) => Promise<ToolResult<{ source: string; destination: string }>>;
  editFile?: (filePath: string, options: { mode: 'replace' | 'append' | 'prepend'; search?: string; content: string }) => Promise<ToolResult<{ filePath: string; mode: string }>>;
  deleteFileOrFolder?: (targetPath: string) => Promise<ToolResult<{ path: string; trashed: boolean }>>;
  launchApp: (appName: string, origin?: 'model' | 'user') => Promise<ToolResult>;
  findAppByAlias?: (alias: string) => Promise<{ found: boolean; appName?: string; displayName?: string; target?: string } | null>;
  openFolder: (folderPath: string) => Promise<ToolResult>;
  listDirectory: (dirPath: string) => Promise<ToolResult>;
  searchFiles?: (rootPath: string, pattern: string, maxResults?: number) => Promise<ToolResult>;
  runShellCommand?: (options: {
    command: string;
    cwd?: string;
    shell?: 'powershell' | 'cmd' | 'bash';
    timeoutMs?: number;
    role?: 'owner' | 'family' | 'guest' | 'unknown';
    confirmed?: boolean;
  }) => Promise<ToolResult>;
  searchWeb: (query: string) => Promise<ToolResult>;
  searchImages: (query: string, num?: number) => Promise<ToolResult<{ images: string[]; query: string }>>;
  webSearchSearxng?: (
    query: string,
    numResults?: number,
    includeImages?: boolean
  ) => Promise<ToolResult<{ status?: 'results' | 'empty' | 'error'; count?: number; results: string; images?: string[] }>>;
  webSearchTavily?: (query: string) => Promise<ToolResult>;
  webSearchSerper?: (query: string) => Promise<ToolResult>;
  getSystemTime: () => Promise<ToolResult>;
  captureScreen: () => Promise<ToolResult<{ base64Image: string; width: number; height: number }>>;
  getActiveWindow?: () => Promise<ToolResult<{ title: string }>>;
  readSelectedText?: () => Promise<ToolResult<{ text: string; windowTitle: string; processName?: string; charCount: number; note?: string }>>;
  onSelectionCaptured?: (
    callback: (data: { text: string; windowTitle: string; processName?: string; charCount: number; note?: string }) => void
  ) => () => void;
  executeTool: (toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
  hideWindow: () => Promise<void>;
  onDesktopApproval?:(cb:(id:number,ready:boolean,voice:boolean)=>void)=>()=>void;
  desktopApprovalAudio?:(id:number,wav:ArrayBuffer,started:number,localOnly:boolean)=>Promise<void>;
  clearDesktopContext?:()=>void;
  desktopAgent?:(goal:string,voice?:boolean,classify?:boolean,traceId?:string)=>Promise<{message?:string;unavailable?:boolean;answerRole?:AnswerRole}|null>;
  desktopCaptureSetting?:(enabled?:boolean)=>Promise<boolean>;
  hudPrintSetting?:(visible?:boolean)=>Promise<boolean>;
  uiDecision?:(id:string,decision:string)=>void;
  endUiTask?:(id:string,reason:string)=>void;
  beginUiTask?: (query:string,cycle?:boolean) => Promise<string|null>;
  executeUiTask?: (id:string,call:import('../../electron/uiTools').UiCall) => Promise<import('../../electron/uiTools').UiResult>;
  stopUiTask?: () => void;
  openWindowGuide?: (vaultId: string) => void;
  hudRuntime?: () => Promise<{ stt: string; tts?: string; vision: string; fallback?: string }>;
  noteTitles?: () => Promise<{ id: string; title: string }[]>;
  getWindowGuideModel?: (vaultId?: string) => Promise<{ provider: string; model: string; observed?: {vaultId: string; provider: string; model: string} } | null>;
  onWindowGuideModelChange?: (callback: (info: { provider: string; model: string }) => void) => () => void;
  hudWindow: (action: 'status' | 'show' | 'minimize' | 'toggle-maximize') => Promise<boolean>;
  onHudWindowChange: (callback: (state: { visible: boolean; maximized: boolean }) => void) => () => void;
  showWindow: () => Promise<void>;
  setWindowMode: (mode: 'hud' | 'orb' | 'stage') => Promise<void>;
  setIgnoreMouseEvents: (ignore: boolean, forward?: boolean) => Promise<void>;
  getConfig: () => Promise<ElectronAPIConfig>;
  onWindowStateChange: (callback: (visible: boolean) => void) => () => void;
  onStartListening: (callback: () => void) => () => void;
  onSetMode: (callback: (mode: 'hud' | 'orb' | 'stage') => void) => () => void;
  streamCloudflare: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; done?: boolean; error?: string }) => void
  ) => () => void;
  streamApinex: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; reasoning?: string; done?: boolean; error?: string }) => void
  ) => () => void;
  streamNvidia?: (
    payload: { messages: any[]; model?: string; maxTokens?: number; temperature?: number },
    onChunk: (chunk: { text?: string; reasoning?: string; done?: boolean; error?: string }) => void
  ) => () => void;
  previewOrbSpeech?: (buffer: ArrayBuffer) => Promise<string>;
  cancelOrbStt?: () => void;
  liveTranscript?:(enabled?:boolean)=>Promise<boolean>;
  onLiveMemory?:(cb:import('../../electron/engines/liveMemory').MemoryReader)=>()=>void;
  orbDiagnostics?: (enabled?:boolean)=>Promise<boolean>;
  streamOrbTts?: (id:string,text:string,onChunk:(pcm:string)=>void,traceId?:string)=>
    Promise<{model?:string;voice?:string;error?:string}|null>;
  cancelOrbTts?: (id:string)=>void;
  orbTrace?: (id:string,stage:string,value?:string)=>void;
  orbSttPcm?: (id:string, profile:string, pcm:ArrayBuffer, first:boolean)=>void;
  openGeminiConversation?:(id:string,profile:string,hasMemory:boolean,activeName:string)=>Promise<boolean>;
  geminiInput?:(id:string,op:'begin'|'pcm'|'end'|'stop',buffer?:ArrayBuffer)=>void;
  onGeminiEvent?:(cb:(id:string,event:import('../../electron/engines/geminiConversation').LiveNotice)=>void)=>()=>void;
  onOrbSttPreview?: (cb:(id:string,text:string)=>void)=>()=>void;
  transcribeAudio: (
    buffer: ArrayBuffer,
    mode?: 'active' | 'ambient',
    hints?: { id: string; words: string[]; localOnly?: boolean; skipSpeakerAuth?: boolean; passiveSpeakerCheck?: boolean; streamId?:string; filteredStt?:ArrayBuffer }
  ) => Promise<{
    success: boolean;
    text?: string;
    provider?: string;
    latencyMs?: number;
    pausedByRam?: boolean;
    skippedCloudByPolicy?: boolean;
    localWhisperUnavailable?: boolean;
    error?: string;
    speakerVerification?: {
      issue?: import('../../electron/engines/liveIdentity').SignalIssue;
      vault_id?: string;
      verified: boolean;
      speaker: string;
      role?: 'owner' | 'family' | 'guest' | 'unknown';
      relation?: string;
      voiceHint?: string;
      score: number;
      threshold?: number;
      ownerEnrolled: boolean;
      isRecurringHouseholdVoice?: boolean;
      householdVoiceSummary?: string | null;
    };
  }>;
  moveWindowBy: (dx: number, dy: number) => void;
  setDragging?: (dragging: boolean) => void;
  getMemoryStatus: () => Promise<{ epoch: number; daysElapsed: number; daysRemaining: number; isNearExpiration: boolean }>;
  extendMemory30Days: () => Promise<{ success: boolean; epoch: number; daysRemaining: number }>;
  purgeMemoryHistory: () => Promise<{ success: boolean; epoch: number; daysRemaining: number }>;
  onMemoryExpirationWarning: (callback: (data: { daysElapsed: number; daysRemaining: number }) => void) => () => void;
  spotifyStatus?: () => Promise<any>;
  spotifyAuthStart?: () => Promise<any>;
  spotifySearch?: (q: string) => Promise<any>;
  spotifyPlayTrack?: (q: string) => Promise<any>;
  spotifyListPlaylists?: () => Promise<any>;
  spotifyPlayPlaylist?: (nameOrId: string, pos?: number) => Promise<any>;
  spotifyControl?: (a: 'pause'|'resume'|'next'|'previous') => Promise<any>;
  setReminder?: (a: any, b?: any, c?: any, d?: 'reminder' | 'appointment', e?: number) => Promise<any>;
  listReminders?: () => Promise<any[]>;
  dismissReminder?: (id: string) => Promise<any>;
  deleteReminder?: (id: string) => Promise<any>;
  updateReminder?: (id: string, patch: any) => Promise<any>;
  onProactiveReminder?: (callback: (data: { title?: string; message: string }) => void) => () => void;
  onRemindersUpdated?: (callback: (reminders: any[]) => void) => () => void;
  openRemindersPanel?: () => Promise<any>;
  closeRemindersPanel?: () => Promise<any>;
  onRemindersPanelOpen?: (cb: (open: boolean) => void) => () => void;
  notesList?: () => Promise<any[]>;
  notesGet?: (id: string) => Promise<any>;
  notesCreate?: (input: { title: string; content: string; kind?: string }) => Promise<any>;
  notesUpdate?: (id: string, patch: any) => Promise<any>;
  notesDelete?: (id: string) => Promise<any>;
  onNotesUpdated?: (cb: (notes: any[]) => void) => () => void;
  openNotesPanel?: () => Promise<any>;
  closeNotesPanel?: () => Promise<any>;
  onNotesPanelOpen?: (cb: (open: boolean) => void) => () => void;
  onApinexQuotaExhausted?: (callback: (data: any) => void) => () => void;
  openImagePanel?: () => Promise<any>;
  closeImagePanel?: () => Promise<any>;
  onImagePanelOpen?: (cb: (open: boolean) => void) => () => void;
  getLogsTail?: (filter?: { minutes?: number; level?: string; module?: string; limit?: number }) => Promise<any[]>;
  getLogsSummary?: () => Promise<any>;
  diagnoseFailure?: () => Promise<{ hasFailure: boolean; error?: string; probableCause: string; suggestion: string }>;
  getRuntimeStatus?: () => Promise<any>;
  memoryLoad?: () => Promise<{ success: boolean; data?: any; needMigration?: boolean; corrupted?: boolean; diskRevision?: string; error?: string }>;
  memorySave?: (data: any, expectedRevision?: string) => Promise<{ success: boolean; error?: string }>;
  memoryReceipt?: (status: 'verified' | 'failed' | 'missing' | 'found' | 'clarify' | 'too-long' | 'restricted' | 'denied') => void;
  voiceEnroll?: (
    wavBuffer: ArrayBuffer,
    profileName?: string,
    role?: 'owner' | 'family' | 'guest',
    relation?: string
  ) => Promise<{ success: boolean; profile?: any; error?: string }>;
  voiceEnrollMultiple?: (
    wavBuffers: ArrayBuffer[],
    profileName: string,
    role?: 'owner' | 'family' | 'guest',
    relation?: string
  ) => Promise<{ success: boolean; profile?: any; error?: string }>;
  getHouseholdVoiceSummary?: () => Promise<{
    recurringCount: number;
    byHint: Record<string, number>;
    summaryText: string | null;
    clusters: any[];
  }>;
  approveVoiceLocal?: (request: string) => Promise<boolean>;
  voicePreferences?: () => Promise<import('../../electron/voicePreferences').VoiceSettings & {engineStt?:boolean;live?:boolean;geminiLive?:boolean;streamingTts?:boolean;streamingStt?:boolean}>;
  saveVoicePreferences?: (patch: Partial<import('../../electron/voicePreferences').VoicePreferences>) =>
    Promise<import('../../electron/voicePreferences').VoiceSettings>;
  voiceVerify?: (wavBuffer: ArrayBuffer) => Promise<{ verified: boolean; issue?:import('../../electron/engines/liveIdentity').SignalIssue; vault_id?:string; role?:'owner'|'guest'|'family'|'unknown'; speaker: string; score: number; ownerEnrolled: boolean; latencyMs: number; reason?: string }>;
  localAction?: (action: import('../../electron/localTypes').LocalAction | {kind:'review'|'cancel'|'send'}) =>
    Promise<Pick<import('../../electron/localTypes').LocalResult, 'ok'|'message'|'verified'|'notFound'> | null>;
  dismissLocal?: () => void;
  checkWhisper?: () => Promise<string>;
  enrollVault?: (id: string, name: string, buffers: ArrayBuffer[],approval?:ArrayBuffer) => Promise<{success:boolean;vault_id?:string;error?:string;samplesCount?:number;engine?:string}>;
  cancelVoiceRegistration?:(id:string)=>Promise<boolean>;
  voiceStatus?: () => Promise<{ engine: string; modelLoaded: boolean; ownerEnrolled: boolean; profilesCount: number; profiles: any[]; lastSpeaker?: string; lastScore?: number; verifyThreshold: number }>;
  voiceReset?: (profileId?: string) => Promise<{ success: boolean; deletedCount: number }>;
  voiceRemoveProfile?: (nameOrId: string) => Promise<{ success: boolean; removed: string[] }>;
  systemOneDecide?: (query: string, context?: any) => Promise<{ route: string; needsWebSearch: boolean; confidence: number; suggestedTool?: string; reason: string; latencyMs: number }>;
  systemOneNoul?: (state: string, question: string, threshold?: number) => Promise<{ yes: number; no: number; verdict: boolean; latencyMs: number }>;
  systemOneChoice?: (state: string, choices: string[]) => Promise<{ topChoice: string; confidence: number; probabilities: Record<string, number>; latencyMs: number }>;
  systemOneScore?: (state: string, rubric: string) => Promise<{ score: number; latencyMs: number }>;
  systemOneStatus?: () => Promise<{ engine: string; modelLoaded: boolean; avgLatencyMs: number; totalCalls: number }>;
  selectOptimalModel?: (query: string, contextHint?: string) => Promise<any>;
  selectVisionModel?: () => Promise<{
    primaryModel: string;
    fallbackModels: string[];
    recommendedMaxTokens: number;
    recommendedTemperature: number;
  }>;
  evaluateAmbientIntervention?: (transcript: string) => Promise<{
    shouldIntervene: boolean;
    shouldMemorizeSilently: boolean;
    category: 'doubt' | 'project_thought' | 'art_technique' | 'commercial_thought' | 'none';
    confidence: number;
    reason: string;
  }>;
  scanProjects?: (overridePaths?: string[]) => Promise<{
    scannedPaths: string[];
    projectsFound: any[];
    totalProjects: number;
    activeProjectsCount: number;
    readyUnreleasedCount: number;
    scanDurationMs: number;
  }>;
  listProjects?: () => Promise<any[]>;
  updateProjectStatus?: (idOrName: string, status: string, details?: any) => Promise<any>;
  getNextProjectIntervention?: () => Promise<{ project: any; message: string } | null>;

  // Monitor de Hardware & Sobrevivência Offline (Etapa 10)
  getHardwareStatus?: () => Promise<{
    totalRamGb: number;
    usedRamGb: number;
    freeRamGb: number;
    ramUsagePercent: number;
    cpuModel: string;
    cpuCores: number;
    cpuLoadPercent: number;
    diskTotalGb: number;
    diskFreeGb: number;
    diskUsagePercent: number;
    topHeavyProcesses: Array<{ name: string; workingSetMb: number; formatted: string }>;
    offlineSurvivalImpact: {
      isConstrained: boolean;
      reason: string;
      recommendation: string;
    };
    timestamp: number;
  }>;
  shouldPausePassiveListening?: () => Promise<{
    paused: boolean;
    ramUsagePercent: number;
    pauseThreshold: number;
    resumeThreshold: number;
  }>;
  notifyOfflineMode?: () => Promise<{ notified: boolean; hardwareStatus: any }>;
  reportTurnTelemetry?: (telemetry: any) => Promise<{ success: boolean; line: string }>;
  onTurnTelemetry?: (callback: (telemetry: any) => void) => () => void;
  speakPocketTts?: (text: string, options?: any) => Promise<{
    success: boolean;
    provider: 'pocket-tts' | 'pocket_tts';
    voiceModelUsed?: string;
    audioBase64?: string;
    mimeType: string;
    latencyMs?: number;
    durationMs?: number;
    error?: string;
  }>;
  speakLocalTts?: (text: string, options?: any) => Promise<{
    success: boolean;
    provider: 'pocket-tts' | 'pocket_tts' | 'mock';
    voiceModelUsed?: string;
    audioBase64?: string;
    mimeType: string;
    latencyMs?: number;
    durationMs?: number;
    error?: string;
  }>;
  cancelVoiceModel?: (id: string) => void;
  completeModel?: (request: {
    verify?: boolean;
    desktopTools?: boolean;
    voiceId?: string;
    route: 'vision' | 'chat' | 'vision-fallback';
    model?: string; role?: 'router' | AnswerRole | 'consolidator';
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string | Array<
      { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
    > }>;
    maxTokens: number;
  }, onToken?: (token: string) => void) => Promise<{ managed?:boolean; toolCall?:unknown; text?: string; truncated?: boolean; model?: string; provider?: string; fallback?: boolean; error?: string; interrupted?: boolean }>;
  cancelLocalTts?: () => void;
  speakOpenRouterTts?: (text: string, options?: any) => Promise<{
    presetAvailable?: boolean;
    success: boolean;
    provider: 'openrouter_s2_pro' | 'cheaper_s3_pro';
    model?: string;
    status: number;
    audioBase64?: string;
    mimeType: string;
    generationId?: string;
    voiceCloneUsed?: boolean;
    voiceMode?: 'cloned' | 'preset';
    voiceId?: string;
    refTextUsed?: boolean;
    fallbackFrom?: {
      provider: 'openrouter_s2_pro';
      status: number;
      reason: string;
    };
    cached?: boolean;
    durationMs?: number;
    error?: string;
  }>;
  ttsGetState?: () => Promise<TtsPublicState>;
  ttsSaveProfile?: (payload: SaveTtsProfilePayload) => Promise<{
    success: boolean;
    state: TtsPublicState;
    savedProfileId?: string;
    error?: string;
  }>;
  ttsDeleteProfile?: (profileId: string) => Promise<{
    success: boolean;
    state: TtsPublicState;
    error?: string;
  }>;
  ttsClearProfileKey?: (profileId: string) => Promise<{
    success: boolean;
    state: TtsPublicState;
  }>;
  ttsSaveRouting?: (payload: SaveTtsRoutingPayload) => Promise<{
    success: boolean;
    state: TtsPublicState;
    error?: string;
  }>;
  ttsSpeak?: (text: string, options?: { personaStyle?: string }) => Promise<TtsSpeakResponse>;
  ttsTestProfile?: (payload: TestTtsProfilePayload) => Promise<TtsSpeakResponse>;
  generateOllama?: (prompt: string, options?: any) => Promise<{
    success: boolean;
    text?: string;
    model?: string;
    error?: string;
  }>;
  streamOllama?: (prompt: string, options?: any, onChunk?: (chunk: string) => void) => Promise<{
    success: boolean;
    text?: string;
    error?: string;
  }>;
  onOfflineSurvivalMode?: (callback: (data: any) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
    webkitSpeechRecognition?: any;
    SpeechRecognition?: any;
  }
}
