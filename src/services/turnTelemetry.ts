/**
 * Telemetria Limpa Unificada por Turno — Módulo Puro Compartilhado (Etapa 14 — Parte A.2)
 * Zero dependências de Node/Electron para uso seguro no Renderer (Vite/React) e em testes.
 */

export interface TurnTelemetry {
  turnNumber: number;
  sttProvider: string;
  sttMs: number;
  llmProvider: string;
  llmModel: string;
  llmFirstTokenMs: number;
  ttsProvider: string;
  ttsMs: number;
  firstSpeechMs: number;
  speaker: string;
  speakerRole: string;
}

export function normalizeSttTelemetryLabel(provider?: string): string {
  const raw = (provider || 'none').trim();
  const map: Record<string, string> = {
    groq: 'groq-whisper',
    'groq-whisper': 'groq-whisper',
    cloudflare: 'cloudflare-whisper',
    'whisper-local': 'whisper-local',
    local_whisper_cpp: 'whisper-local',
    'whisper-cpp-http': 'whisper-local',
    'whisper-cpp': 'whisper-local',
  };
  return map[raw] || raw;
}

export function normalizeTtsTelemetryLabel(provider?: string): string {
  const raw = (provider || 'none').trim();
  const map: Record<string, string> = {
    pocket_tts: 'pocket-tts',
    'pocket-tts': 'pocket-tts',
    openrouter_s2_pro: 'openrouter',
    cheaper_s3_pro: 'cheaper-s3-preset',
  };
  return map[raw] || raw;
}

export function formatTurnTelemetryLine(t: TurnTelemetry): string {
  const sttLabel = normalizeSttTelemetryLabel(t.sttProvider);
  const sttMs = Math.max(0, Math.round(t.sttMs || 0));
  const llmLabel = (t.llmModel || t.llmProvider || 'local-intent').trim();
  const llmMs = Math.max(0, Math.round(t.llmFirstTokenMs || 0));
  const ttsLabel = normalizeTtsTelemetryLabel(t.ttsProvider);
  const ttsMs = Math.max(0, Math.round(t.ttsMs || 0));
  const firstSpeechSec = (Math.max(0, t.firstSpeechMs || 0) / 1000).toFixed(2);
  const speaker = (t.speaker || 'Senhor').trim();
  const role = (t.speakerRole || 'owner').trim();

  return `[TURN #${t.turnNumber}] STT: ${sttLabel} (${sttMs}ms) → LLM: ${llmLabel} (${llmMs}ms) → TTS: ${ttsLabel} (${ttsMs}ms) | 1ª fala: ${firstSpeechSec}s | Locutor: ${speaker} (${role})`;
}
