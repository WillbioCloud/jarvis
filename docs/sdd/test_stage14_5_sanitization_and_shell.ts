import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { TtsSink } from '../../src/services/ttsSink';
import {
  speakPocketTts,
  setPocketTtsMockForTesting,
  resetPocketTtsCacheForTesting,
} from '../../electron/localTts';
import {
  LocalSttService,
  decodeWavToFloat32,
  resampleTo16kMono,
  setLocalSttMockForTesting,
} from '../../electron/localStt';
import { executeModeAwareStt } from '../../electron/ambientSttTracker';
import {
  SpeakerAuthEngine,
  setVoiceprintsPathForTesting,
} from '../../electron/speakerAuth';
import {
  list_directory,
  search_files,
  run_shell_command,
} from '../../electron/tools';
import { evaluateShellCommandPolicy } from '../../electron/speakerPermissions';
import { toolRegistry } from '../../src/services/toolRegistry';
import { promptComposer } from '../../src/services/persona/promptComposer';
import { actionPolicyModule } from '../../src/services/persona/actionPolicy';

function createHarmonicWav(
  f0Hz: number,
  sampleRate = 16000,
  durationMs = 600,
  harmonics: Array<[number, number]> = [[2, 0.45], [3, 0.30]]
): Buffer {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const buffer = Buffer.alloc(44 + numSamples * 2);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + numSamples * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(numSamples * 2, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sig = 0.55 * Math.sin(2 * Math.PI * f0Hz * t);
    for (const [mult, amp] of harmonics) {
      sig += amp * Math.sin(2 * Math.PI * f0Hz * mult * t);
    }
    const clamped = Math.max(-0.98, Math.min(0.98, sig * 0.5));
    buffer.writeInt16LE(Math.floor(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

async function runStage14_5Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 14.5: SANEAMENTO DE ÁUDIO, PARAKEET STT,');
  console.log('   BIOMETRIA VOCAL RIGOROSA, ACESSO REAL A PASTAS & EXECUÇÃO SHELL');
  console.log('================================================================================\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stage14-5-'));
  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;
  const origPreferPocket = process.env.PREFER_LOCAL_POCKET_TTS;
  const origPocketUrl = process.env.LOCAL_POCKET_TTS_URL;

  const memStorage: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
    setItem: (k: string, v: string) => { memStorage[k] = String(v); },
    removeItem: (k: string) => { delete memStorage[k]; },
    clear: () => { for (const k of Object.keys(memStorage)) delete memStorage[k]; },
  };

  try {
    // =========================================================================
    // PILAR 1: SANEAMENTO DE TTS — ZERO PIPER/SAPI, SÓ OPENROUTER + POCKET TTS
    // =========================================================================
    console.log('--- PILAR 1: TtsSink Estrito (OpenRouter + Pocket TTS /tts FormData) & Erro Crítico ---');
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();

    let receivedMultipartText = '';
    const wavSample = createHarmonicWav(170, 16000, 150);

    const pocketServer = await new Promise<{ server: http.Server; port: number }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/tts') {
          const chunks: Buffer[] = [];
          req.on('data', (c) => chunks.push(Buffer.from(c)));
          req.on('end', () => {
            receivedMultipartText = Buffer.concat(chunks).toString('utf8');
            res.writeHead(200, { 'Content-Type': 'audio/wav' });
            res.end(wavSample);
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as { port: number };
        resolve({ server: srv, port: addr.port });
      });
    });

    process.env.LOCAL_POCKET_TTS_URL = `http://127.0.0.1:${pocketServer.port}/tts`;
    const directPocketRes = await speakPocketTts('Teste FormData Pocket TTS, senhor.');
    assert.strictEqual(directPocketRes.success, true, 'speakPocketTts deve funcionar com /tts FormData');
    assert.strictEqual(directPocketRes.provider, 'pocket_tts');
    assert.ok(receivedMultipartText.includes('Teste FormData Pocket TTS, senhor.'), 'Payload /tts FormData deve conter o texto UTF-8');

    await new Promise<void>((r) => pocketServer.server.close(() => r()));
    resetPocketTtsCacheForTesting();

    let criticalEvents: any[] = [];
    let piperLegacyCalled = false;
    (globalThis as any).window = {
      dispatchEvent: (ev: any) => { criticalEvents.push(ev?.detail ?? ev); },
      electronAPI: {
        speakOpenRouterTts: async () => ({
          success: false,
          provider: 'openrouter_s2_pro',
          status: 503,
          error: 'OpenRouter HTTP 503 Service Unavailable',
        }),
        speakPocketTts: async () => ({
          success: false,
          provider: 'pocket-tts',
          error: 'ECONNREFUSED 127.0.0.1:8030',
        }),
        speakLocalTts: async () => {
          piperLegacyCalled = true;
          return { success: false, provider: 'pocket-tts', error: 'unexpected' };
        },
      },
    };

    const sink = new TtsSink({
      hasOpenRouterTts: true,
      preferLocalPocketTts: false,
      audioPlayer: {
        init: () => {},
        playAudioBlob: async () => true,
        setOnEnd: () => {},
        markStreamFinished: () => {},
      },
    });
    sink.resetCircuitBreakers();

    const failRes = await sink.speak('Frase com ambos offline.');
    assert.strictEqual(failRes.success, false, 'Deve falhar explicitamente quando OpenRouter e Pocket falham');
    assert.strictEqual(piperLegacyCalled, false, 'NUNCA deve acionar speakLocalTts/Piper como fallback oculto');
    assert.ok(
      String(failRes.error || '').includes('Nenhum fallback oculto acionado'),
      `Erro deve indicar ausência de fallback oculto (obtido: ${failRes.error})`
    );
    assert.strictEqual(criticalEvents.length, 1, 'Deve despachar evento crítico de TTS para o HUD');
    console.log('  ✅ [PASS] Pocket TTS FormData (/tts), zero fallback oculto e erro explícito validados.');

    // =========================================================================
    // PILAR 2: WHISPER LOCAL-FIRST & RESAMPLE SEGURO PARA 16kHz MONO
    // =========================================================================
    console.log('\n--- PILAR 2: STT Whisper Local Prioritário & Resample 48kHz -> 16kHz ---');

    const wav48k = createHarmonicWav(140, 48000, 500);
    const wav48kAb = wav48k.buffer.slice(wav48k.byteOffset, wav48k.byteOffset + wav48k.byteLength) as ArrayBuffer;
    const decoded48 = decodeWavToFloat32(wav48kAb);
    assert.strictEqual(decoded48.originalSampleRate, 48000, 'Sample rate original detectado deve ser 48000Hz');
    assert.strictEqual(decoded48.sampleRate, 16000, 'WAV 48kHz deve ser reamostrado automaticamente para 16000Hz');
    assert.ok(
      Math.abs(decoded48.samples.length - 8000) <= 5,
      `500ms a 16kHz deve resultar em ~8000 amostras (obtido: ${decoded48.samples.length})`
    );

    const resampled = resampleTo16kMono(new Float32Array(4410), 44100);
    assert.ok(Math.abs(resampled.length - 1600) <= 2, '100ms em 44.1kHz -> ~1600 amostras em 16kHz');

    let sttGroqCalled = 0;
    let sttWhisperLocalCalled = 0;
    const activeRoute = await executeModeAwareStt(wav48kAb, {
      mode: 'active',
      allowCloudSttFallback: false,
      hasGroqKey: true,
      whisperLocalReady: true,
      tryWhisperLocal: async () => {
        sttWhisperLocalCalled++;
        return { success: true, text: 'Abrir pasta do projeto' };
      },
      tryGroq: async () => {
        sttGroqCalled++;
        return { ok: true, text: 'Groq', reason: 'vazio' };
      },
      tryCloudflare: async () => ({ ok: false, text: '', reason: 'vazio' }),
    });
    assert.strictEqual(activeRoute.respondingProvider, 'whisper-local');
    assert.strictEqual(sttWhisperLocalCalled, 1);
    assert.strictEqual(sttGroqCalled, 0, 'Groq não deve ser chamado quando Whisper local transcreve');

    // Testa verificação booleana de prontidão do Whisper local
    const sttSvc = new LocalSttService();
    (sttSvc as any).minFreeRamMb = 180;
    assert.strictEqual(typeof sttSvc.isWhisperLocalReady(), 'boolean');
    console.log('  ✅ [PASS] Reamostragem 48kHz->16kHz e prioridade absoluta do Whisper local validadas.');

    // =========================================================================
    // PILAR 3: BIOMETRIA VOCAL RIGOROSA (DISTINGUINDO DUAS VOZES E SEM FALLBACK)
    // =========================================================================
    console.log('\n--- PILAR 3: SpeakerAuthEngine Distinção Rigorosa Sem Fallback para Ricardo ---');
    const vpPath = path.join(tmpDir, 'voiceprints.json');
    setVoiceprintsPathForTesting(vpPath);

    const auth = new SpeakerAuthEngine(tmpDir);
    const ricardoWav1 = createHarmonicWav(118, 16000, 700, [[2, 0.45], [3, 0.32], [5, 0.18]]);
    const ricardoWav2 = createHarmonicWav(120, 48000, 700, [[2, 0.44], [3, 0.31], [5, 0.19]]); // mesma voz em 48kHz!
    const impostorWav = createHarmonicWav(218, 16000, 700, [[6, 0.52], [13, 0.44], [20, 0.30]]);
    const impostorMaleWav = createHarmonicWav(146, 16000, 700, [[11, 0.58], [19, 0.42], [25, 0.30]]);

    const enrollRes = await auth.enrollMultipleSamples([ricardoWav1], 'Ricardo', 'owner');
    assert.strictEqual(enrollRes.success, true, 'Cadastro de voz do Ricardo deve suceder');

    const verifyOwner = await auth.verifySpeaker(ricardoWav2);
    assert.strictEqual(verifyOwner.verified, true, `Voz legítima do Ricardo (48kHz) deve ser aceita (score=${verifyOwner.score})`);
    assert.strictEqual(verifyOwner.speaker, 'Ricardo');
    assert.strictEqual(verifyOwner.role, 'owner');

    const rejectVoice2 = await auth.verifySpeaker(impostorWav);
    assert.strictEqual(rejectVoice2.verified, false, `2ª voz distinta (218Hz) deve ser rejeitada (score=${rejectVoice2.score})`);
    assert.strictEqual(rejectVoice2.speaker, 'Desconhecido', 'NUNCA deve fazer fallback para Ricardo');
    assert.strictEqual(rejectVoice2.role, 'unknown');

    const rejectVoice3 = await auth.verifySpeaker(impostorMaleWav);
    assert.strictEqual(rejectVoice3.verified, false, `Outra voz masculina (146Hz timbre distinto) deve ser rejeitada (score=${rejectVoice3.score})`);
    assert.strictEqual(rejectVoice3.speaker, 'Desconhecido');
    console.log(
      `  ✅ [PASS] Ricardo aprovado (score=${verifyOwner.score}) | Vozes desconhecidas rejeitadas (scores=${rejectVoice2.score}, ${rejectVoice3.score}) sem fallback.`
    );

    // =========================================================================
    // PILAR 4: LEITURA REAL DE PASTAS + SHELL REAL + GUARDRAILS + PERSONA
    // =========================================================================
    console.log('\n--- PILAR 4: list_directory, search_files, run_shell_command & Guardrails ---');

    const listProj = await list_directory('projeto');
    assert.strictEqual(listProj.success, true, 'list_directory("projeto") deve listar a raiz real');
    assert.ok(Array.isArray(listProj.data?.items) && listProj.data!.items!.length > 0, 'Deve retornar items com size e modifiedAt');
    assert.ok(listProj.data?.files.includes('package.json'), 'Deve enxergar package.json na raiz');

    const listHome = await list_directory('~');
    assert.strictEqual(listHome.success, true, 'list_directory("~") deve listar os.homedir()');

    const searchRes = await search_files('projeto', '*openrouter*');
    assert.strictEqual(searchRes.success, true, 'search_files deve encontrar arquivos no projeto');
    assert.ok(
      searchRes.data?.matches.some((m) => m.name === 'test_openrouter_tts.mjs'),
      'search_files deve localizar scripts/test_openrouter_tts.mjs'
    );

    const shellNode = await run_shell_command({ command: 'node -v', role: 'owner' });
    assert.strictEqual(shellNode.success, true, `run_shell_command("node -v") falhou: ${shellNode.error}`);
    assert.strictEqual(shellNode.data?.exitCode, 0);
    assert.match(shellNode.data?.stdout || '', /^v\d+\./, 'stdout deve conter versão real do Node.js');

    const shellEcho = await run_shell_command({ command: 'Write-Output "JARVIS_SHELL_OK"', shell: 'powershell', role: 'owner' });
    assert.strictEqual(shellEcho.success, true);
    assert.ok((shellEcho.data?.stdout || '').includes('JARVIS_SHELL_OK'));

    // Bloqueio catastrófico
    const rmBlocked = await run_shell_command({ command: 'rm -rf /', role: 'owner' });
    assert.strictEqual(rmBlocked.success, false, 'rm -rf / DEVE ser bloqueado categoricamente');
    assert.match(rmBlocked.error || '', /bloqueado/i);

    const formatBlocked = await run_shell_command({ command: 'format C:', role: 'owner' });
    assert.strictEqual(formatBlocked.success, false, 'format C: DEVE ser bloqueado');

    // Bloqueio para family e guest
    const guestShell = await run_shell_command({ command: 'node -v', role: 'guest' });
    assert.strictEqual(guestShell.success, false, 'guest deve ser bloqueado no run_shell_command');
    const familyShell = await run_shell_command({ command: 'node -v', role: 'family' });
    assert.strictEqual(familyShell.success, false, 'family deve ser bloqueado no run_shell_command');

    assert.strictEqual(evaluateShellCommandPolicy('rm -rf /', 'owner').allowed, false);
    assert.strictEqual(evaluateShellCommandPolicy('del arquivo.txt', 'owner').requiresConfirmation, true);
    assert.strictEqual(evaluateShellCommandPolicy('git status', 'owner').requiresConfirmation, false);

    // Verifica bloqueio via ToolRegistry para guest
    const guestRegistryShell = await toolRegistry.execute(
      'run_shell_command',
      { command: 'node -v' },
      { origin: 'user', confirmed: true, speakerVerification: { verified: false, speaker: 'Visitante', role: 'guest', ownerEnrolled: true, score: 0.4 } }
    );
    assert.strictEqual(guestRegistryShell.ok, false);
    assert.strictEqual(guestRegistryShell.errorCode, 'SPEAKER_PERMISSION_DENIED');

    // Verifica visibilidade no Prompt da Persona
    const { prompt, report } = promptComposer.compose({ userText: 'Liste os arquivos do projeto' });
    assert.ok(actionPolicyModule.render().includes('run_shell_command'), 'actionPolicy deve citar run_shell_command');
    assert.ok(prompt.includes('list_directory') && prompt.includes('search_files') && prompt.includes('run_shell_command'));
    assert.ok(report.staticChars >= 2500 && report.staticChars <= 4500, `staticChars=${report.staticChars} fora do orçamento`);
    console.log('  ✅ [PASS] list_directory, search_files, run_shell_command, guardrails e Prompt Composer validados.');

    console.log('\n================================================================================');
    console.log('🎉 PORTÃO DA ETAPA 14.5 VALIDADO COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    setVoiceprintsPathForTesting(null);
    setPocketTtsMockForTesting(null);
    resetPocketTtsCacheForTesting();
    setLocalSttMockForTesting(null);
    (globalThis as any).window = origWindow;
    (globalThis as any).localStorage = origLocalStorage;
    if (origPreferPocket === undefined) delete process.env.PREFER_LOCAL_POCKET_TTS;
    else process.env.PREFER_LOCAL_POCKET_TTS = origPreferPocket;
    if (origPocketUrl === undefined) delete process.env.LOCAL_POCKET_TTS_URL;
    else process.env.LOCAL_POCKET_TTS_URL = origPocketUrl;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runStage14_5Tests().catch((err) => {
  console.error('\n❌ FALHA NA SUÍTE DA ETAPA 14.5:', err);
  process.exit(1);
});
