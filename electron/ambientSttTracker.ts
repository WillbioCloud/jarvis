/**
 * Gerenciador de Estado e Roteamento do STT (Whisper.cpp Local Primário + Groq Whisper Fallback)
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
  provider: 'openrouter-stt' | 'cloudflare' | 'groq' | 'whisper-local' | 'none';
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
  provider: 'openrouter-stt' | 'cloudflare' | 'groq' | 'whisper-local' | 'none' = 'none'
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
 * Despacho de compatibilidade para testes unitários (Cloudflare -> Groq).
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

export interface SmartSttRoutingOptions {
  selected?: 'local' | 'groq' | 'cloudflare';
  preferCloud?: boolean;
  mode: 'active' | 'ambient';
  whisperLocalReady?: boolean;
  allowCloudSttFallback?: boolean;
  hasGroqKey?: boolean;
  allowAmbientCloudFallback?: boolean;
  passivePausedByRam?: boolean;
  localOnly?: boolean;
  tryWhisperLocal: (
    ab: ArrayBuffer
  ) => Promise<{ success: boolean; text?: string; durationMs?: number; reason?: string; error?: string }>;
  tryGroq: (ab: ArrayBuffer) => Promise<SttResult>;
  tryCloudflare?: (ab: ArrayBuffer) => Promise<SttResult>;
}

export interface SmartSttRoutingOutcome {
  sttRes: SttResult;
  respondingProvider: 'cloudflare' | 'groq' | 'whisper-local' | 'none';
  pausedByRam?: boolean;
  skippedCloudByPolicy?: boolean;
  localFailureDetail?: string;
}

/**
 * Roteamento STT Oficial (Etapa 14.7):
 * - 1º Primário (active e ambient): Whisper.cpp Local (whisper-server.exe + large-v3-turbo-q5_0, language=pt)
 * - 2º Fallback automático: Groq Whisper API (whisper-large-v3-turbo) sempre que Whisper Local falhar/indisponível/timeout
 */
export async function executeModeAwareStt(
  arrayBuffer: ArrayBuffer,
  opts: SmartSttRoutingOptions
): Promise<SmartSttRoutingOutcome> {
  if (opts.mode === 'ambient' && opts.passivePausedByRam) {
    return {
      sttRes: { ok: true, text: '', reason: 'vazio' },
      respondingProvider: 'none',
      pausedByRam: true,
    };
  }

  const strictLocalSession = opts.localOnly === true || opts.selected === 'local';
  if (!strictLocalSession && opts.mode === 'active' && opts.selected && opts.selected !== 'local') {
    const transcribe = opts.selected === 'groq' ? opts.tryGroq : opts.tryCloudflare;
    if (!transcribe) return {sttRes:{ok:false,text:'',reason:'sem_chave'},respondingProvider:'none'};
    const sttRes = await transcribe(arrayBuffer);
    return {sttRes, respondingProvider: sttRes.ok ? opts.selected : 'none'};
  }
  const cloudAllowed = !strictLocalSession &&
    opts.allowCloudSttFallback !== false &&
    (opts.mode !== 'ambient' || opts.allowAmbientCloudFallback !== false);
  if (opts.preferCloud && cloudAllowed) {
    let failure: SttResult | undefined;
    if (opts.hasGroqKey) {
      const result = await opts.tryGroq(arrayBuffer);
      if (result.ok) return { sttRes: result, respondingProvider: 'groq' };
      failure = result;
    }
    if (opts.tryCloudflare) {
      const result = await opts.tryCloudflare(arrayBuffer);
      if (result.ok) return { sttRes: result, respondingProvider: 'cloudflare' };
      failure = result;
    }
    if (opts.whisperLocalReady !== false) {
      const result = await opts.tryWhisperLocal(arrayBuffer);
      if (result.success) return { sttRes: {ok:true,text:result.text || '',reason:'vazio'}, respondingProvider:'whisper-local' };
    }
    return {sttRes:failure ?? {ok:false,text:'',reason:'sem_chave'}, respondingProvider:'none'};
  }

  let localFailureDetail = 'não configurado ou arquivos ausentes';

  // 1º Primário: Whisper.cpp Local
  if (opts.whisperLocalReady !== false) {
    const localRes = await opts.tryWhisperLocal(arrayBuffer);
    if (localRes.success) {
      return {
        sttRes: { ok: true, text: localRes.text || '', reason: 'vazio' },
        respondingProvider: 'whisper-local',
      };
    }
    localFailureDetail = localRes.error || localRes.reason || 'falha desconhecida';
  }

  // Política opcional para testes/offline estrito ou sessão manual local-only
  if (strictLocalSession || opts.allowCloudSttFallback === false || (opts.mode === 'ambient' && opts.allowAmbientCloudFallback === false)) {
    return {
      sttRes: { ok: false, text: '', reason: 'sem_chave' },
      respondingProvider: 'none',
      skippedCloudByPolicy: true,
      localFailureDetail,
    };
  }

  // 2º Fallback Automático: Groq Whisper API
  console.warn(`[STT] Whisper Local indisponível (${localFailureDetail}), acionando fallback Groq Whisper...`);
  if (opts.hasGroqKey !== false) {
    const groqRes = await opts.tryGroq(arrayBuffer);
    if (groqRes.ok) {
      return { sttRes: groqRes, respondingProvider: 'groq' };
    }
    if (!opts.tryCloudflare) {
      return { sttRes: groqRes, respondingProvider: 'none' };
    }
  }

  if (opts.tryCloudflare) {
    const cfRes = await opts.tryCloudflare(arrayBuffer);
    if (cfRes.ok) {
      return { sttRes: cfRes, respondingProvider: 'cloudflare' };
    }
    return { sttRes: cfRes, respondingProvider: 'none' };
  }

  return { sttRes: { ok: false, text: '', reason: 'sem_chave' }, respondingProvider: 'none' };
}
