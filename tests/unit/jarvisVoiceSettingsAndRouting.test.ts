import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  JarvisTtsService,
  TEST_VOICE_FIXED_PHRASE,
  openRouterSupportsInstructions,
  openRouterSupportsSpeed,
  openRouterSupportsVoiceCloning,
  sanitizeProfileFields,
  type SecretProtector,
} from '../../electron/jarvisTts';
import { LoggerService } from '../../electron/log';
import { TtsSink } from '../../src/services/ttsSink';
import { voiceChoice } from '../../src/services/voiceChoice';
import { jarvisStreamService } from '../../src/services/geminiStream';

function makeValidMp3Buffer(size = 1536): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf.write('ID3', 0, 'ascii');
  return buf;
}

function createSimulatedDpapiProtector(): SecretProtector {
  const xorMask = 0x5a;
  return {
    isAvailable: () => true,
    encrypt: (plainText: string) => {
      const raw = Buffer.from(plainText, 'utf-8');
      const out = Buffer.alloc(raw.length + 6);
      out.write('DPAPI1', 0, 'ascii');
      for (let i = 0; i < raw.length; i++) {
        out[i + 6] = raw[i] ^ xorMask;
      }
      return out;
    },
    decrypt: (cipher: Buffer) => {
      assert.equal(cipher.subarray(0, 6).toString('ascii'), 'DPAPI1', 'Cabeçalho DPAPI inválido');
      const payload = Buffer.alloc(cipher.length - 6);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = cipher[i + 6] ^ xorMask;
      }
      return payload.toString('utf-8');
    },
  };
}

interface CapturedCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, any>;
}

async function runTests() {
  console.log('=== TESTES VOZ DO JARVIS: PERFIS, CREDENCIAIS DPAPI, TESTE ISOLADO E ROTEAMENTO ===\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-settings-test-'));
  const userDataDir = path.join(tmpDir, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });

  // Arquivo sintético mínimo em tmpdir apenas para validar schema de referência sem jamais tocar arquivos reais
  const syntheticRefPath = path.join(tmpDir, 'synthetic_stub_ref.mp3');
  fs.writeFileSync(syntheticRefPath, makeValidMp3Buffer(1024));

  const realEnvPath = path.resolve(process.cwd(), '.env');
  const realEnvBefore = fs.existsSync(realEnvPath) ? fs.readFileSync(realEnvPath, 'utf-8') : null;

  const origWindow = (globalThis as any).window;
  const origCustomEvent = (globalThis as any).CustomEvent;

  // Ambiente sintético isolado (NUNCA usa chaves reais nem áudio de referência real do usuário)
  const syntheticEnv: Record<string, string | undefined> = {
    OPENROUTER_API_KEY: 'sk-or-v1-synthetic_env_key_openrouter_123456',
    OPENROUTER_TTS_URL: 'https://openrouter.ai/api/v1/audio/speech',
    OPENROUTER_TTS_MODEL: 'fish-audio/s3-pro:free',
    OPENROUTER_TTS_FORMAT: 'pcm',
    OPENROUTER_TTS_PCM_SAMPLE_RATE: '44100',
    OPENROUTER_TTS_INSTRUCTIONS: 'Tom calmo e preciso de mordomo.',
    OPENROUTER_VOICE_REF_PATH: syntheticRefPath,
    OPENROUTER_TTS_REF_TEXT: 'Frase sintética de bancada.',
    OPENROUTER_TTS_TIMEOUT_MS: '12000',
    FISH_AUDIO_API_KEY: 'fish_synthetic_env_secret_987654321',
    FISH_AUDIO_VOICE_ID: '97dd4be65e7f4a918c1019eef43b041f',
    ELEVENLABS_API_KEY: 'xi_synthetic_env_secret_1122334455',
    ELEVENLABS_VOICE_ID: 'ku5hjY8Ztp1xyAoOSGHL',
    CHEAPER_INFERENCE_API_KEY: 'ci_synthetic_env_secret_6677889900',
    CHEAPER_TTS_ENABLED: 'true', // Mesmo presente no .env, fallback DEVE iniciar desligado por padrão!
    CHEAPER_TTS_VOICE: 'onyx',
  };

  const outboundCalls: CapturedCall[] = [];
  let behaviorByHost: Record<string, 'ok' | '429' | 'timeout' | '503'> = {};

  const simulatedFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const headersObj: Record<string, string> = {};
    const rawHeaders = init?.headers || {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headersObj[k.toLowerCase()] = String(v);
    }
    const body = JSON.parse(String(init?.body || '{}'));
    outboundCalls.push({ url, headers: headersObj, body });

    // Garante que nenhum áudio real do projeto foi lido/enviado
    if (Array.isArray(body.input_references)) {
      const sentB64 = body.input_references[0]?.input_audio?.data || '';
      const expectedSyntheticB64 = makeValidMp3Buffer(1024).toString('base64');
      assert.equal(
        sentB64,
        expectedSyntheticB64,
        'Apenas o buffer sintético de teste pode trafegar em input_references'
      );
    }

    const signal: AbortSignal | undefined = init?.signal;
    const hostKey = url.includes('openrouter.ai')
      ? 'openrouter'
      : url.includes('api.fish.audio')
      ? 'fish_audio'
      : url.includes('api.elevenlabs.io')
      ? 'elevenlabs'
      : url.includes('api.cheaperinference.com')
      ? 'cheaperinference'
      : 'unknown';

    const mode = behaviorByHost[hostKey] || 'ok';
    if (mode === '429') {
      return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded', code: 429 } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (mode === '503') {
      return new Response('Service Unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain' },
      });
    }
    if (mode === 'timeout') {
      return await new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        const timer = setTimeout(() => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        }, 10);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }

    if (hostKey === 'openrouter' && body.response_format === 'pcm') {
      return new Response(new Uint8Array(2048), {
        status: 200,
        headers: { 'content-type': 'audio/pcm; rate=44100; channels=1' },
      });
    }
    return new Response(new Uint8Array(makeValidMp3Buffer(2048)), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  }) as any;

  try {
    const logger = new LoggerService({ maxEntries: 50 });
    const protector = createSimulatedDpapiProtector();

    const svc = new JarvisTtsService({
      userDataDir,
      env: syntheticEnv,
      protector,
      fetchImpl: simulatedFetch,
      registerSecretForRedaction: (s) => logger.registerSecret(s),
      allowWorkspaceVoiceRefFallback: false,
    });

    // -----------------------------------------------------------------------
    // 1. Estado inicial, isolamento de chaves, reaproveitamento do .env e campos por provedor
    // -----------------------------------------------------------------------
    const initState = svc.getPublicState();
    assert.equal(initState.fallbackEnabled, false, 'Fallback opcional DEVE vir desligado por padrão');
    assert.equal(initState.fallbackProfileId, null, 'Nenhum perfil alternativo implícito deve vir ativo');
    assert.equal(initState.primaryProfileId, 'openrouter-default');

    // Nenhuma chave pode vazar no estado devolvido ao HUD
    const serializedState = JSON.stringify(initState);
    for (const secretVal of [
      syntheticEnv.OPENROUTER_API_KEY!,
      syntheticEnv.FISH_AUDIO_API_KEY!,
      syntheticEnv.ELEVENLABS_API_KEY!,
      syntheticEnv.CHEAPER_INFERENCE_API_KEY!,
    ]) {
      assert.equal(serializedState.includes(secretVal), false, 'Estado público nunca pode conter chaves');
    }

    // Verifica Fish Audio semeado com s3-pro-free e Voice ID reaproveitado
    const fishDefault = initState.profiles.find((p) => p.provider === 'fish_audio');
    assert.ok(fishDefault, 'Deve disponibilizar perfil Fish Audio a partir do .env');
    assert.equal(fishDefault.model, 's3-pro-free');
    assert.equal(fishDefault.voice, '97dd4be65e7f4a918c1019eef43b041f');
    assert.equal(fishDefault.credentialSource, 'env');
    assert.equal('openRouter' in fishDefault, false, 'Fish Audio não deve carregar campos de OpenRouter');

    // Verifica sanitização CheaperInference (somente vozes suportadas, sem clonagem)
    const sanitizedCheaper = sanitizeProfileFields({
      id: 'ci-test',
      name: 'Cheaper Invalid Clone',
      provider: 'cheaperinference',
      model: 's3-pro',
      voice: 'clone:unconfirmed_voice',
      openRouter: { endpoint: 'https://should-be-stripped.local' },
    });
    assert.equal(sanitizedCheaper.voice, '', 'CheaperInference deve rejeitar clonagem não confirmada');
    assert.equal(sanitizedCheaper.openRouter, undefined);
    const invalidCheaperSave = svc.saveProfile({ profile: sanitizedCheaper });
    assert.equal(invalidCheaperSave.success, false, 'Salvar CheaperInference sem voz suportada deve falhar');

    // Verifica regras "onde aplicável" do OpenRouter Avançado
    assert.equal(openRouterSupportsVoiceCloning('fish-audio/s3-pro:free'), true);
    assert.equal(openRouterSupportsVoiceCloning('openai/tts-1'), false);
    assert.equal(openRouterSupportsSpeed('fish-audio/s3-pro:free'), false);
    assert.equal(openRouterSupportsSpeed('openai/gpt-4o-mini-tts'), true);
    assert.equal(openRouterSupportsInstructions('fish-audio/s3-pro:free'), true);
    assert.equal(openRouterSupportsInstructions('openai/tts-1'), false);

    const orMp3Sanitized = sanitizeProfileFields({
      id: 'or-mp3',
      name: 'OpenRouter MP3',
      provider: 'openrouter',
      model: 'openai/tts-1',
      voice: 'clone', // deve ajustar para preset pois openai/tts-1 não faz clonagem
      openRouter: {
        format: 'mp3',
        sampleRate: 44100, // deve ser omitido em mp3
        speed: 1.15,
        instructions: 'Deve ser omitida em tts-1',
        voiceRefPath: syntheticRefPath, // deve ser omitido fora de clone
      },
    });
    assert.equal(orMp3Sanitized.voice, 'onyx');
    assert.equal(orMp3Sanitized.openRouter?.sampleRate, undefined, 'Taxa de amostragem só se aplica a PCM');
    assert.equal(orMp3Sanitized.openRouter?.instructions, undefined, 'tts-1 não aceita instructions');
    assert.equal(orMp3Sanitized.openRouter?.voiceRefPath, undefined, 'Sem referência fora de clonagem');
    assert.equal(orMp3Sanitized.openRouter?.speed, 1.15, 'tts-1 suporta velocidade');
    console.log('  ✅ [PASS] Inicialização segura, fallback desligado por padrão, .env reaproveitado e sanitização por provedor');

    // Prepara mock de window/TtsSink para exercitar o fluxo completo renderer <-> main
    (globalThis as any).CustomEvent = class {
      public type: string;
      public detail: any;
      constructor(type: string, init?: { detail?: any }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    const mockPlayer = {
      init: () => {},
      beginStream: () => {},
      playAudioBlob: async () => true,
      waitForCurrentPlaybackEnd: async () => {},
      stopAll: () => {},
      setOnEnd: () => {},
      markStreamFinished: () => {},
      playing: false,
    };
    (globalThis as any).window = {
      electronAPI: {
        ttsGetState: async () => svc.getPublicState(),
        ttsSaveProfile: async (p: any) => svc.saveProfile(p),
        ttsDeleteProfile: async (id: string) => svc.deleteProfile(id),
        ttsClearProfileKey: async (id: string) => svc.clearSavedKey(id),
        ttsSaveRouting: async (r: any) => svc.saveRouting(r),
        ttsSpeak: async (text: string, opts?: any) => svc.speak(text, opts),
        ttsTestProfile: async (p: any) => svc.testProfile(p),
        getConfig: async () => ({ hasOpenRouterTts: true }),
      },
      dispatchEvent: () => true,
    };

    const sink = new TtsSink({ hasOpenRouterTts: true, audioPlayer: mockPlayer });
    voiceChoice.reset();

    // -----------------------------------------------------------------------
    // 2. Principal funcionando = exatamente 1 chamada e indicação da voz usada
    // -----------------------------------------------------------------------
    outboundCalls.length = 0;
    behaviorByHost = { openrouter: 'ok' };
    const okPrimary = await sink.speak('Sistemas prontos para operação, senhor.');
    assert.equal(okPrimary.success, true);
    assert.equal(outboundCalls.length, 1, 'Principal funcionando deve fazer exatamente 1 chamada');
    assert.match(outboundCalls[0].url, /openrouter\.ai\/api\/v1\/audio\/speech/);
    assert.equal(okPrimary.fallbackUsed, false);
    assert.equal(okPrimary.provider, 'openrouter');
    assert.equal(okPrimary.voiceUsed, 'clone:synthetic_stub_ref.mp3');
    assert.equal(voiceChoice.snapshot().lastError, null);
    assert.equal(voiceChoice.snapshot().lastUsed?.voiceUsed, 'clone:synthetic_stub_ref.mp3');
    assert.equal(voiceChoice.snapshot().lastUsed?.fallbackUsed, false);
    console.log('  ✅ [PASS] Principal funcionando = 1 chamada e voz usada registrada');

    // -----------------------------------------------------------------------
    // 3. HTTP 429 e Timeout com fallback DESLIGADO = 1 chamada, aviso de voz e texto preservado
    // -----------------------------------------------------------------------
    for (const failMode of ['429', 'timeout'] as const) {
      outboundCalls.length = 0;
      voiceChoice.reset();
      behaviorByHost = { openrouter: failMode };

      const failRes = await sink.speak(`Frase sob falha ${failMode} sem fallback.`);
      assert.equal(failRes.success, false);
      assert.equal(outboundCalls.length, 1, `Falha (${failMode}) com fallback desligado deve fazer exatamente 1 chamada`);
      assert.equal(failRes.fallbackUsed, false);
      assert.doesNotMatch(String(failRes.voiceUsed || ''), /alloy/i, 'Nunca deve trocar silenciosamente para Alloy');
      assert.equal(voiceChoice.snapshot().unavailable, true);
      assert.ok(voiceChoice.snapshot().lastError?.message, 'Deve registrar o aviso de erro de voz');

      // Verifica que speakTextFallback no JarvisStreamService NÃO aciona callbacks.onError do turno de texto
      let turnErrorTriggered = false;
      let turnCompletedText = '';
      const streamSink = new TtsSink({ hasOpenRouterTts: true, audioPlayer: mockPlayer });
      const origStreamSink = (jarvisStreamService as any).ttsSink;
      const origAudioPlayer = (jarvisStreamService as any).audioPlayer;
      (jarvisStreamService as any).ttsSink = streamSink;
      (jarvisStreamService as any).audioPlayer = mockPlayer;
      try {
        const spoke = await jarvisStreamService.speakTextFallback('Resposta textual intacta, senhor.', {
          onError: () => {
            turnErrorTriggered = true;
          },
          onComplete: (txt) => {
            turnCompletedText = txt;
          },
        });
        assert.equal(spoke, false);
        assert.equal(turnErrorTriggered, false, 'Erro de voz NÃO pode abortar ou substituir a resposta em texto');
        assert.equal(turnCompletedText, '');
        assert.equal(outboundCalls.length, 2);
      } finally {
        (jarvisStreamService as any).ttsSink = origStreamSink;
        (jarvisStreamService as any).audioPlayer = origAudioPlayer;
      }
    }
    console.log('  ✅ [PASS] HTTP 429 e Timeout com fallback desligado = 1 chamada por fala, aviso emitido e resposta em texto preservada');

    // -----------------------------------------------------------------------
    // 4. Botão "Testar voz" usa só o perfil em edição (frase fixa) SEM alterar o perfil ativo
    // -----------------------------------------------------------------------
    outboundCalls.length = 0;
    behaviorByHost = { openrouter: 'ok', elevenlabs: 'ok' };
    const beforeTestState = svc.getPublicState();
    assert.equal(beforeTestState.primaryProfileId, 'openrouter-default');

    const transientKey = 'xi_transient_editor_secret_key_777888999';
    const draftElevenProfile = {
      id: 'unsaved-eleven-draft',
      name: 'Rascunho ElevenLabs Turbo',
      provider: 'elevenlabs' as const,
      model: 'eleven_turbo_v2_5',
      voice: 'ku5hjY8Ztp1xyAoOSGHL',
    };

    const testRes = await svc.testProfile({
      profile: draftElevenProfile,
      apiKey: transientKey,
    });
    assert.equal(testRes.success, true);
    assert.equal(testRes.isTest, true);
    assert.equal(outboundCalls.length, 1, 'Teste de voz deve fazer exatamente 1 chamada ao perfil em edição');
    assert.match(outboundCalls[0].url, /api\.elevenlabs\.io\/v1\/text-to-speech\/ku5hjY8Ztp1xyAoOSGHL/);
    assert.equal(outboundCalls[0].headers['xi-api-key'], transientKey);
    assert.equal(outboundCalls[0].body.text, TEST_VOICE_FIXED_PHRASE);
    assert.equal(outboundCalls[0].body.model_id, 'eleven_turbo_v2_5');

    // Garante que a chave temporária foi registrada no redator de logs e NÃO persistiu nem alterou o perfil ativo
    assert.equal(logger.redact(`Header=${transientKey}`).includes(transientKey), false);
    const afterTestState = svc.getPublicState();
    assert.equal(afterTestState.primaryProfileId, 'openrouter-default', 'Testar voz NÃO pode alterar o perfil principal ativo');
    assert.equal(
      afterTestState.profiles.some((p) => p.id === 'unsaved-eleven-draft'),
      false,
      'Testar voz NÃO pode salvar nem ativar rascunho não salvo'
    );

    // Próxima fala normal continua usando o perfil principal OpenRouter
    outboundCalls.length = 0;
    const normalAfterTest = await sink.speak('Confirmando que o perfil principal segue ativo.');
    assert.equal(normalAfterTest.success, true);
    assert.equal(outboundCalls.length, 1);
    assert.match(outboundCalls[0].url, /openrouter\.ai/);

    // Valida também o método da UI jarvisStreamService.testDraftVoiceProfile (toca frase fixa sem ativar o perfil)
    outboundCalls.length = 0;
    let testAudioPlayedCount = 0;
    const origPlayPlayer = (jarvisStreamService as any).audioPlayer;
    (jarvisStreamService as any).audioPlayer = {
      ...mockPlayer,
      playAudioBlob: async () => {
        testAudioPlayedCount++;
        return true;
      },
    };
    try {
      const uiTestRes = await jarvisStreamService.testDraftVoiceProfile({
        profile: {
          id: 'draft-fish-ui-test',
          name: 'Rascunho Fish S3 Pro Free',
          provider: 'fish_audio',
          model: 's3-pro-free',
          voice: '97dd4be65e7f4a918c1019eef43b041f',
        },
      });
      assert.equal(uiTestRes.success, true);
      assert.equal(testAudioPlayedCount, 1, 'Deve reproduzir o áudio da frase fixa de teste');
      assert.equal(outboundCalls.length, 1);
      assert.match(outboundCalls[0].url, /api\.fish\.audio\/v1\/tts/);
      assert.equal(outboundCalls[0].headers['model'], 's3-pro-free');
      assert.equal(outboundCalls[0].body.text, TEST_VOICE_FIXED_PHRASE);
      assert.equal(svc.getPublicState().primaryProfileId, 'openrouter-default', 'Perfil ativo permanece inalterado');
    } finally {
      (jarvisStreamService as any).audioPlayer = origPlayPlayer;
    }
    console.log('  ✅ [PASS] Botão "Testar voz" toca frase fixa só no perfil em edição sem alterar o perfil ativo');

    // -----------------------------------------------------------------------
    // 5. Fallback LIGADO = 1 chamada por perfil (máximo 1 tentativa no alternativo) + indica voz usada
    // -----------------------------------------------------------------------
    const routingRes = svc.saveRouting({
      primaryProfileId: 'openrouter-default',
      fallbackEnabled: true,
      fallbackProfileId: 'fish-audio-default',
    });
    assert.equal(routingRes.success, true);
    assert.equal(routingRes.state.fallbackEnabled, true);
    assert.equal(routingRes.state.fallbackProfileId, 'fish-audio-default');

    // 5a. 429 na principal -> 1 tentativa na Fish Audio (s3-pro-free + Voice ID reaproveitado)
    outboundCalls.length = 0;
    behaviorByHost = { openrouter: '429', fish_audio: 'ok' };
    const fb429 = await sink.speak('Testando contingência explícita em HTTP 429.');
    assert.equal(fb429.success, true);
    assert.equal(outboundCalls.length, 2, 'Com fallback ligado deve fazer exatamente 1 chamada por perfil (2 no total)');
    assert.match(outboundCalls[0].url, /openrouter\.ai/);
    assert.match(outboundCalls[1].url, /api\.fish\.audio\/v1\/tts/);
    assert.equal(outboundCalls[1].headers['model'], 's3-pro-free');
    assert.equal(outboundCalls[1].body.reference_id, '97dd4be65e7f4a918c1019eef43b041f');
    assert.equal(fb429.fallbackUsed, true);
    assert.equal(fb429.provider, 'fish_audio');
    assert.equal(fb429.model, 's3-pro-free');
    assert.equal(fb429.voiceUsed, '97dd4be65e7f4a918c1019eef43b041f');
    assert.equal(voiceChoice.snapshot().lastUsed?.fallbackUsed, true);
    assert.equal(voiceChoice.snapshot().lastUsed?.provider, 'fish_audio');

    // 5b. Timeout na principal + falha no fallback -> encerra em 2 chamadas (sem 3ª tentativa nem Alloy)
    outboundCalls.length = 0;
    behaviorByHost = { openrouter: 'timeout', fish_audio: '503' };
    const fbBothFail = await sink.speak('Quando ambos falham não há terceira tentativa.');
    assert.equal(fbBothFail.success, false);
    assert.equal(outboundCalls.length, 2, 'Mesmo se o fallback falhar, faz no máximo 1 tentativa nele');
    assert.equal(voiceChoice.snapshot().lastError?.fallbackAttempted, true);
    console.log('  ✅ [PASS] Fallback ligado = 1 chamada por perfil (429/timeout), s3-pro-free + Voice ID reaproveitado e indicação explícita');

    // -----------------------------------------------------------------------
    // 6. Persistência ao reiniciar + chaves protegidas pelo Windows (DPAPI) + preservação do .env
    // -----------------------------------------------------------------------
    const newWindowsProtectedKey = 'fish_win_dpapi_saved_secret_key_ABCDEF123456';
    const saveFishCustom = svc.saveProfile({
      profile: {
        id: 'fish-custom-persisted',
        name: 'Fish Audio S3 Pro Free Persisted',
        provider: 'fish_audio',
        model: 's3-pro-free',
        voice: '97dd4be65e7f4a918c1019eef43b041f',
      },
      apiKey: newWindowsProtectedKey,
    });
    assert.equal(saveFishCustom.success, true);

    const saveCheaperOnyx = svc.saveProfile({
      profile: {
        id: 'cheaper-onyx-persisted',
        name: 'Cheaper Onyx',
        provider: 'cheaperinference',
        model: 's3-pro',
        voice: 'onyx',
      },
    });
    assert.equal(saveCheaperOnyx.success, true);

    const routePersisted = svc.saveRouting({
      primaryProfileId: 'fish-custom-persisted',
      fallbackEnabled: true,
      fallbackProfileId: 'cheaper-onyx-persisted',
    });
    assert.equal(routePersisted.success, true);

    // Inspeciona arquivos gravados em disco: NENHUMA chave em texto puro
    const rawSettingsDisk = fs.readFileSync(path.join(userDataDir, 'jarvis_tts_settings.json'), 'utf-8');
    const rawSecretsDisk = fs.readFileSync(path.join(userDataDir, 'jarvis_tts_secrets.json'), 'utf-8');
    assert.equal(rawSettingsDisk.includes(newWindowsProtectedKey), false, 'jarvis_tts_settings.json não pode conter chaves');
    assert.equal(rawSecretsDisk.includes(newWindowsProtectedKey), false, 'jarvis_tts_secrets.json deve conter apenas cifra DPAPI');
    assert.equal(logger.redact(`Token vazado: ${newWindowsProtectedKey}`).includes(newWindowsProtectedKey), false);

    // Simula reinicialização completa criando uma nova instância apontando para o mesmo userDataDir
    const restartedSvc = new JarvisTtsService({
      userDataDir,
      env: syntheticEnv,
      protector,
      fetchImpl: simulatedFetch,
      registerSecretForRedaction: (s) => logger.registerSecret(s),
      allowWorkspaceVoiceRefFallback: false,
    });

    const restartedState = restartedSvc.getPublicState();
    assert.equal(restartedState.primaryProfileId, 'fish-custom-persisted');
    assert.equal(restartedState.fallbackEnabled, true);
    assert.equal(restartedState.fallbackProfileId, 'cheaper-onyx-persisted');
    assert.equal(JSON.stringify(restartedState).includes(newWindowsProtectedKey), false);

    const persistedProf = restartedState.profiles.find((p) => p.id === 'fish-custom-persisted');
    assert.ok(persistedProf);
    assert.equal(persistedProf.hasSavedKey, true);
    assert.equal(persistedProf.credentialSource, 'saved');

    outboundCalls.length = 0;
    behaviorByHost = { fish_audio: 'ok', cheaperinference: 'ok' };
    const speakAfterRestart = await restartedSvc.speak('Fala após reiniciar o aplicativo.');
    assert.equal(speakAfterRestart.success, true);
    assert.equal(outboundCalls.length, 1);
    assert.equal(outboundCalls[0].headers['authorization'], `Bearer ${newWindowsProtectedKey}`);
    assert.equal(speakAfterRestart.voiceUsed, '97dd4be65e7f4a918c1019eef43b041f');

    // Confirma que o arquivo .env real permaneceu 100% intacto byte a byte
    if (realEnvBefore !== null) {
      const realEnvAfter = fs.readFileSync(realEnvPath, 'utf-8');
      assert.equal(realEnvAfter, realEnvBefore, 'O arquivo .env atual deve permanecer estritamente preservado');
    }
    console.log('  ✅ [PASS] Persistência ao reiniciar, proteção DPAPI em disco, redação em logs e .env intacto');

    console.log('\n🎉 TODOS OS TESTES DE VOZ DO JARVIS PASSARAM COM 100% DE SUCESSO!');
  } finally {
    (globalThis as any).window = origWindow;
    (globalThis as any).CustomEvent = origCustomEvent;
    voiceChoice.reset();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ FALHA NOS TESTES DE VOZ DO JARVIS:', err);
  process.exit(1);
});
