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

export interface ToolResult<T = unknown> {
  success: boolean;
  message?: string;
  data?: T;
  error?: string;
}

export interface ElectronAPI {
  openBrowser: (url: string) => Promise<ToolResult>;
  fetchUrl?: (url: string) => Promise<ToolResult<{ url: string; length: number; text: string }>>;
  readFile: (filePath: string) => Promise<ToolResult<string>>;
  writeFile: (filePath: string, content: string) => Promise<ToolResult>;
  launchApp: (appName: string, origin?: 'model' | 'user') => Promise<ToolResult>;
  findAppByAlias?: (alias: string) => Promise<{ found: boolean; appName?: string; displayName?: string; target?: string } | null>;
  openFolder: (folderPath: string) => Promise<ToolResult>;
  listDirectory: (dirPath: string) => Promise<ToolResult>;
  searchWeb: (query: string) => Promise<ToolResult>;
  searchImages: (query: string, num?: number) => Promise<ToolResult<{ images: string[]; query: string }>>;
  webSearchSearxng?: (query: string, numResults?: number, includeImages?: boolean) => Promise<ToolResult<{ results: string; images?: string[] }>>;
  webSearchTavily?: (query: string) => Promise<ToolResult>;
  webSearchSerper?: (query: string) => Promise<ToolResult>;
  getSystemTime: () => Promise<ToolResult>;
  captureScreen: () => Promise<ToolResult<{ base64Image: string; width: number; height: number }>>;
  getActiveWindow?: () => Promise<ToolResult<{ title: string }>>;
  executeTool: (toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
  hideWindow: () => Promise<void>;
  showWindow: () => Promise<void>;
  setWindowMode: (mode: 'hud' | 'orb') => Promise<void>;
  setIgnoreMouseEvents: (ignore: boolean, forward?: boolean) => Promise<void>;
  getConfig: () => Promise<ElectronAPIConfig>;
  onWindowStateChange: (callback: (visible: boolean) => void) => () => void;
  onStartListening: (callback: () => void) => () => void;
  onSetMode: (callback: (mode: 'hud' | 'orb') => void) => () => void;
  streamCloudflare: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; done?: boolean; error?: string }) => void
  ) => () => void;
  streamApinex: (
    payload: { messages: any[]; model?: string; maxTokens?: number },
    onChunk: (chunk: { text?: string; done?: boolean; error?: string }) => void
  ) => () => void;
  transcribeAudio: (
    buffer: ArrayBuffer,
    mode?: 'active' | 'ambient'
  ) => Promise<{
    success: boolean;
    text?: string;
    error?: string;
    speakerVerification?: { verified: boolean; speaker: string; score: number; ownerEnrolled: boolean };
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
  memoryLoad?: () => Promise<{ success: boolean; data?: any; needMigration?: boolean; corrupted?: boolean; error?: string }>;
  memorySave?: (data: any) => Promise<{ success: boolean; error?: string }>;
  voiceEnroll?: (wavBuffer: ArrayBuffer, profileName?: string, role?: 'owner' | 'guest') => Promise<{ success: boolean; profile?: any; error?: string }>;
  voiceVerify?: (wavBuffer: ArrayBuffer) => Promise<{ verified: boolean; speaker: string; score: number; ownerEnrolled: boolean; latencyMs: number; reason?: string }>;
  voiceStatus?: () => Promise<{ engine: string; modelLoaded: boolean; ownerEnrolled: boolean; profilesCount: number; profiles: any[]; lastSpeaker?: string; lastScore?: number; verifyThreshold: number }>;
  voiceReset?: (profileId?: string) => Promise<{ success: boolean; deletedCount: number }>;
  systemOneDecide?: (query: string, context?: any) => Promise<{ route: string; needsWebSearch: boolean; confidence: number; suggestedTool?: string; reason: string; latencyMs: number }>;
  systemOneNoul?: (state: string, question: string, threshold?: number) => Promise<{ yes: number; no: number; verdict: boolean; latencyMs: number }>;
  systemOneChoice?: (state: string, choices: string[]) => Promise<{ topChoice: string; confidence: number; probabilities: Record<string, number>; latencyMs: number }>;
  systemOneScore?: (state: string, rubric: string) => Promise<{ score: number; latencyMs: number }>;
  systemOneStatus?: () => Promise<{ engine: string; modelLoaded: boolean; avgLatencyMs: number; totalCalls: number }>;
  selectOptimalModel?: (query: string, contextHint?: string) => Promise<any>;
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
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
    webkitSpeechRecognition?: any;
    SpeechRecognition?: any;
  }
}
