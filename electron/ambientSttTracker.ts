/**
 * Gerenciador de Estado e Contador de Falhas Consecutivas do STT em Segundo Plano (Ambient)
 */

export interface AmbientSttState {
  timestamp: string;
  ok: boolean;
  provider: 'cloudflare' | 'groq' | 'none';
  consecutiveFailures: number;
  reason?: string;
}

export function createInitialAmbientSttState(): AmbientSttState {
  return {
    timestamp: new Date().toISOString(),
    ok: true,
    provider: 'none',
    consecutiveFailures: 0,
  };
}

export function updateAmbientSttStatus(
  currentState: AmbientSttState,
  sttRes: { ok: boolean; reason?: string },
  provider: 'cloudflare' | 'groq' | 'none' = 'none'
): AmbientSttState {
  if (sttRes.ok) {
    return {
      timestamp: new Date().toISOString(),
      ok: true,
      provider,
      consecutiveFailures: 0,
    };
  }

  return {
    timestamp: new Date().toISOString(),
    ok: false,
    provider: 'none',
    consecutiveFailures: (currentState?.consecutiveFailures || 0) + 1,
    reason: sttRes.reason,
  };
}
