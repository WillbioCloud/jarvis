/**
 * Tipos e interfaces da Persona Modular do JARVIS (Etapa 6 - SDD T2 / T10)
 */

export interface PromptModule {
  id: string;
  name: string;
  priority: 1 | 2 | 3; // 1 = Inviolável (0% corte), 2 = Essencial, 3 = Dinâmico / Truncável
  maxBudgetChars: number;
  render: (options?: PersonaOptions) => string;
}

export interface PersonaOptions {
  textOnly?: boolean;
  continuing?: boolean;
  userText?: string;
  isSessionStart?: boolean;
  currentTimeStr?: string;
  currentDateStr?: string;
  periodDescription?: string;
  greeting?: string;
  rule?: string;
  toolContext?: string;
  sessionScratchpad?: string[];
  remindersContext?: string;
  interruptionBlock?: string;
  customCapabilities?: string;
  memoryBlock?: string;
  knowledgeContext?: string;
  checkpointBlock?: string;
}

export interface PromptBudgetReport {
  totalChars: number;
  staticChars: number;
  dynamicChars: number;
  toolsChars: number;
  truncated: boolean;
  moduleBreakdown: Record<string, { chars: number; budget: number; priority: number }>;
}

export interface SelfKnowledgeData {
  agentName: string;
  role: string;
  loyalty: string;
  tone: string;
  environment: string;
  totalTools: number;
  categories: string[];
  sensitiveTools: string[];
  safeTools: string[];
  limits: string[];
  operationalStatus: {
    online: boolean;
    activeProvider: string;
    degraded: boolean;
    audioVerified: boolean;
  };
}

export interface SelfKnowledgeAnswer {
  speechResponse: string;
  data: SelfKnowledgeData;
}
