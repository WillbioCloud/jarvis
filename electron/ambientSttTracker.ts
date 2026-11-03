/**
 * Gerenciador de Estado e Contador de Falhas Consecutivas do STT em Segundo Plano (Ambient)
 */

export type SttReason = 'sem_chave' | 'cooldown' | 'http_429' | 'http_xxx' | 'rede' | 'vazio';

export interface SttResult {
  ok: boolean;
  text: string;
  reason: SttReason;
  httpStatus?: number;
}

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

/**
 * Despacho inteligente para STT em modo ambient (sentinela / 2º plano).
 * Se o Cloudflare responder com sucesso mas texto vazio, NÃO encerra como silêncio definitivo:
 * tenta o Groq como segunda chance antes de concluir silêncio.
 */
export async function dispatchAmbientStt(
  arrayBuffer: ArrayBuffer,
  tryCloudflare: (ab: ArrayBuffer) => Promise<SttResult>,
  tryGroq: (ab: ArrayBuffer) => Promise<SttResult>
): Promise<{ sttRes: SttResult; respondingProvider: 'cloudflare' | 'groq' | 'none' }> {
  const cfRes = await tryCloudflare(arrayBuffer);
  if (cfRes.ok && cfRes.text && cfRes.text.trim()) {
    console.log('[STT Ambient] Provedor Cloudflare respondeu com sucesso.');
    return { sttRes: cfRes, respondingProvider: 'cloudflare' };
  }

  if (cfRes.ok) {
    console.log('[STT Ambient] Cloudflare vazio, tentando Groq');
  } else {
    console.warn(`[STT Ambient] Provedor Cloudflare falhou (${cfRes.reason}).`);
  }

  const groqRes = await tryGroq(arrayBuffer);
  if (groqRes.ok) {
    console.log('[STT Ambient] Provedor Groq respondeu com sucesso.');
    return { sttRes: groqRes, respondingProvider: 'groq' };
  }

  console.warn(`[STT Ambient] Provedor Groq falhou (${groqRes.reason}).`);
  if (cfRes.ok) {
    // Se a Cloudflare respondeu com sucesso (silêncio) e o Groq falhou,
    // o resultado legítimo é o silêncio da Cloudflare (ok: true), nunca o erro do Groq.
    return {
      sttRes: {
        ...cfRes,
        reason: cfRes.reason || 'vazio',
      },
      respondingProvider: 'cloudflare',
    };
  }

  const finalRes = groqRes.reason !== 'sem_chave' ? groqRes : cfRes;
  return { sttRes: finalRes, respondingProvider: 'none' };
}
