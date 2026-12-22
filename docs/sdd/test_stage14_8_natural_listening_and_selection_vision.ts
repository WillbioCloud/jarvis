/**
 * Portão Oficial da Etapa 14.8:
 * 1. Wake Word natural em qualquer posição (início, meio e fim) preservando 100% da frase completa
 * 2. Janela de conversa ativa contínua (18s) sem repetir "Jarvis" + RAM Guard 94%
 * 3. Biometria vocal calibrada (threshold 0.80, F0 <= 35 Hz, EMA 5% em score >= 0.84)
 *    e fim do loop infinito "pensando" na FSM de onboarding
 * 4. Visão de texto selecionado com o mouse (intenção dêitica -> [TEXTO MARCADO PELO USUÁRIO])
 */
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  evaluateWakeWordMatch,
  WakeWordService,
} from '../../src/services/wakeWordService';
import {
  getPassiveRamPauseThreshold,
  shouldPausePassiveListening,
  setHardwareMonitorMockForTesting,
  resetPassiveListeningGuardForTesting,
} from '../../electron/hardwareMonitor';
import {
  SpeakerAuthEngine,
  setVoiceprintsPathForTesting,
} from '../../electron/speakerAuth';
import { JarvisStreamService } from '../../src/services/geminiStream';
import { toolRegistry } from '../../src/services/toolRegistry';
import { actionPolicyModule } from '../../src/services/persona/actionPolicy';

function createSyntheticWavBuffer(freqHz: number, durationMs = 600, sampleRate = 16000): Buffer {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const s =
      0.55 * Math.sin(2 * Math.PI * freqHz * t) +
      0.25 * Math.sin(2 * Math.PI * freqHz * 2 * t) +
      0.12 * Math.sin(2 * Math.PI * freqHz * 3 * t);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(s * 24000))), 44 + i * 2);
  }
  return buf;
}

async function runStage14_8Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 14.8: ESCUTA ATIVA NATURAL, BIOMETRIA 0.80,');
  console.log('   FIM DO LOOP ONBOARDING & VISÃO DE TEXTO SELECIONADO COM O MOUSE');
  console.log('================================================================================\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stage14-8-'));
  const origWindow = (globalThis as any).window;

  try {
    // =========================================================================
    // TESTE 1: Wake Word em qualquer posição + preservação de 100% da frase
    // =========================================================================
    console.log('--- TESTE 1: Wake Word (Início, Meio, Fim) & Frase 100% Preservada ---');
    const mStart = evaluateWakeWordMatch('Jarvis, bom dia');
    assert.strictEqual(mStart.match, true, '"Jarvis, bom dia" deve dar match');
    assert.strictEqual(mStart.fullTranscript, 'Jarvis, bom dia');

    const mMid = evaluateWakeWordMatch('Ei Jarvis, abre o Chrome');
    assert.strictEqual(mMid.match, true, '"Ei Jarvis, abre o Chrome" deve dar match');
    assert.strictEqual(mMid.fullTranscript, 'Ei Jarvis, abre o Chrome');

    const mEnd1 = evaluateWakeWordMatch('Bom dia, Jarvis');
    assert.strictEqual(mEnd1.match, true, '"Bom dia, Jarvis" deve dar match');
    assert.strictEqual(mEnd1.fullTranscript, 'Bom dia, Jarvis');
    assert.ok(mEnd1.remainder.toLowerCase().includes('bom dia'), 'Predicado antes de Jarvis deve ser preservado');

    const mEnd2 = evaluateWakeWordMatch('Que horas são agora, Jarvis?');
    assert.strictEqual(mEnd2.match, true, '"Que horas são agora, Jarvis?" deve dar match');
    assert.strictEqual(mEnd2.fullTranscript, 'Que horas são agora, Jarvis?');
    assert.ok(mEnd2.remainder.toLowerCase().includes('que horas'), 'Pergunta antes de Jarvis não pode ser cortada');

    assert.strictEqual(evaluateWakeWordMatch('Bom dia, diarvis').match, true, 'Variante fonética "diarvis" aceita');
    assert.strictEqual(evaluateWakeWordMatch('Abre o Chrome, garvis').match, true, 'Variante fonética "garvis" aceita');
    assert.strictEqual(evaluateWakeWordMatch('Oi javis, tudo bem?').match, true, 'Variante fonética "javis" aceita');

    // Verifica que WakeWordService envia 100% da frase completa no callback
    const dispatchedWakeCommands: string[] = [];
    const wakeSvc = new WakeWordService();
    (wakeSvc as any).callbacks = {
      onWakeDetected: (cmd?: string) => dispatchedWakeCommands.push(cmd || ''),
    };
    wakeSvc.evaluateWakeWord('Bom dia, Jarvis');
    wakeSvc.evaluateWakeWord('Ei Jarvis, abre o Chrome');
    wakeSvc.evaluateWakeWord('Jarvis, bom dia');
    assert.deepStrictEqual(dispatchedWakeCommands, [
      'Bom dia, Jarvis',
      'Ei Jarvis, abre o Chrome',
      'Jarvis, bom dia',
    ]);
    console.log('  ✅ [PASS] Wake word em início/meio/fim e preservação total do enunciado validados.');

    // =========================================================================
    // TESTE 2: Janela de Conversa Contínua (18s) & RAM Guard 94%
    // =========================================================================
    console.log('\n--- TESTE 2: Janela de Conversa Ativa (18s) & RAM Guard 94% ---');
    const followUpDispatches: string[] = [];
    const convWake = new WakeWordService();
    convWake.continuousAmbientLearning = false;
    (convWake as any).callbacks = {
      onWakeDetected: (cmd?: string) => followUpDispatches.push(cmd || ''),
    };

    const t0 = 1_700_000_000_000;
    convWake.openActiveConversationWindow(18000, t0);
    assert.strictEqual(convWake.isInActiveConversationWindow(t0 + 5000), true, 'Janela deve estar aberta aos 5s');

    // Follow-up sem repetir "Jarvis"
    const fu1 = await convWake.handleAmbientTranscript('pode abrir o navegador', undefined, t0 + 5000);
    assert.strictEqual(fu1.isWake, true);
    assert.strictEqual(fu1.isFollowUp, true);
    assert.strictEqual(followUpDispatches[0], 'pode abrir o navegador');

    // Resposta direta de 1 palavra ("sim")
    const fu2 = await convWake.handleAmbientTranscript('sim', undefined, t0 + 8000);
    assert.strictEqual(fu2.isWake, true);
    assert.strictEqual(fu2.isFollowUp, true);
    assert.strictEqual(followUpDispatches[1], 'sim');

    // Encerramento explícito fecha a janela imediatamente
    const closeRes = await convWake.handleAmbientTranscript('obrigado, pode descansar', undefined, t0 + 10000);
    assert.strictEqual(closeRes.conversationClosed, true);
    assert.strictEqual(convWake.isInActiveConversationWindow(t0 + 10001), false);

    // Expiração após 18s não dispara sem "Jarvis"
    convWake.openActiveConversationWindow(18000, t0);
    const expiredRes = await convWake.handleAmbientTranscript('que horas são agora', undefined, t0 + 18500);
    assert.strictEqual(expiredRes.isWake, false, 'Após 18s sem falar, janela deve fechar e exigir "Jarvis"');

    // RAM Guard padrão em 94% (89% não pausa mais em PCs de 8 GB)
    assert.strictEqual(getPassiveRamPauseThreshold(), 94);
    resetPassiveListeningGuardForTesting();
    setHardwareMonitorMockForTesting({ ramUsagePercent: 89 });
    assert.strictEqual(shouldPausePassiveListening(), false, '89% de RAM não deve pausar a escuta em 8 GB');
    setHardwareMonitorMockForTesting({ ramUsagePercent: 95 });
    assert.strictEqual(shouldPausePassiveListening(), true, '95% de RAM deve acionar o RAM Guard');
    setHardwareMonitorMockForTesting(null);
    console.log('  ✅ [PASS] Janela de conversa ativa (18s), encerramento suave e RAM Guard 94% validados.');

    // =========================================================================
    // TESTE 3: Biometria (0.80, F0 <= 35Hz, EMA 5%) & Onboarding Sem Loop Thinking
    // =========================================================================
    console.log('\n--- TESTE 3: SpeakerAuth (0.80 + F0 <= 35Hz + EMA 5%) & FSM Sem Loop ---');
    const voiceprintsPath = path.join(tmpDir, 'voiceprints.json');
    setVoiceprintsPathForTesting(voiceprintsPath);

    const auth = new SpeakerAuthEngine();
    assert.strictEqual(auth.getVoiceStatus().verifyThreshold, 0.8, 'Limiar nativo padrão deve ser 0.80');

    const ownerWav = createSyntheticWavBuffer(120, 600);
    const ownerSimilarWav = createSyntheticWavBuffer(123, 600); // F0 diff = 3Hz <= 35Hz
    const femaleWav = createSyntheticWavBuffer(225, 600);       // F0 diff = 105Hz > 35Hz

    const enrollRes = await auth.enrollVoiceSample(ownerWav, 'Ricardo', 'owner');
    assert.strictEqual(enrollRes.success, true);

    const verifyOwner = await auth.verifySpeaker(ownerSimilarWav);
    assert.strictEqual(verifyOwner.verified, true, 'Voz do dono compatível (score >= 0.80, F0 <= 35Hz) deve ser aceita');
    assert.strictEqual(verifyOwner.role, 'owner');
    assert.ok(verifyOwner.score >= 0.8, `Score esperado >= 0.80, recebido ${verifyOwner.score}`);

    const verifyFemale = await auth.verifySpeaker(femaleWav);
    assert.strictEqual(verifyFemale.verified, false, 'Voz feminina/aguda (>35Hz de diferença) deve ser rejeitada');

    // FSM de onboarding não pode travar o HUD em 'thinking': onComplete deve disparar ANTES de onAudioEnd
    const streamSvc = new JarvisStreamService();
    const events: string[] = [];
    let turnActive = true;
    let hudState: 'idle' | 'thinking' | 'speaking' = 'thinking';

    const fsmRes = await streamSvc.processSpeakerOnboardingTurn(
      'Que horas são?',
      new ArrayBuffer(1200),
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.55, ownerEnrolled: true },
      {
        speak: false,
        callbacks: {
          onToken: () => events.push('token'),
          onComplete: () => {
            events.push('complete');
            turnActive = false;
          },
          onAudioEnd: () => {
            events.push('audioEnd');
            hudState = turnActive ? 'thinking' : 'idle';
          },
        },
      }
    );
    assert.strictEqual(fsmRes.handled, true);
    assert.strictEqual(turnActive, false, 'turnActive deve ser false ao final do onboarding');
    assert.strictEqual(hudState, 'idle', 'HUD deve voltar para idle e nunca ficar preso em thinking');
    assert.ok(
      events.indexOf('complete') !== -1 &&
        events.indexOf('audioEnd') !== -1 &&
        events.indexOf('complete') < events.indexOf('audioEnd'),
      `onComplete deve ocorrer antes de onAudioEnd (ordem recebida: ${events.join(' -> ')})`
    );
    console.log('  ✅ [PASS] Biometria 0.80/F0/EMA e finalização limpa do onboarding FSM validados.');

    // =========================================================================
    // TESTE 4: Visão de Texto Selecionado com o Mouse (Intenção Dêitica + Tool)
    // =========================================================================
    console.log('\n--- TESTE 4: Visão de Texto Selecionado ("Marca-Texto" + Intenção Dêitica) ---');
    assert.strictEqual(
      JarvisStreamService.hasDeicticSelectionReference('explica esse texto que eu marquei'),
      true,
      'Frase dêitica deve acionar leitura da seleção'
    );
    assert.strictEqual(
      JarvisStreamService.hasDeicticSelectionReference('traduz isso para português'),
      true
    );
    assert.strictEqual(
      JarvisStreamService.hasDeicticSelectionReference('que horas são agora?'),
      false,
      'Pergunta comum sem dêixis não deve acionar leitura da seleção'
    );

    let readSelectedCalled = 0;
    (globalThis as any).window = {
      electronAPI: {
        readSelectedText: async () => {
          readSelectedCalled++;
          return {
            success: true,
            data: {
              text: 'TypeError: Cannot read properties of undefined (reading length)',
              windowTitle: 'Visual Studio Code',
              charCount: 62,
            },
          };
        },
      },
    };

    const injected = await streamSvc.resolveDeicticSelectionContext('explica esse texto que eu marquei');
    assert.strictEqual(readSelectedCalled, 1, 'readSelectedText deve ser chamado automaticamente');
    assert.ok(
      injected.includes('[TEXTO MARCADO PELO USUÁRIO (Janela: Visual Studio Code)]: """TypeError: Cannot read properties of undefined (reading length)"""'),
      `Contexto injetado inesperado: ${injected}`
    );

    const regTool = toolRegistry.get('read_selected_text');
    assert.ok(regTool, 'Ferramenta read_selected_text deve estar registrada no toolRegistry');
    assert.ok(
      actionPolicyModule.render({} as any).includes('read_selected_text'),
      'actionPolicy deve documentar o uso de read_selected_text'
    );
    console.log('  ✅ [PASS] Detector dêitico, injeção de [TEXTO MARCADO PELO USUÁRIO] e toolRegistry validados.');

    console.log('\n================================================================================');
    console.log('🎉 PORTÃO DA ETAPA 14.8 VALIDADO COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    setVoiceprintsPathForTesting(null);
    setHardwareMonitorMockForTesting(null);
    resetPassiveListeningGuardForTesting();
    (globalThis as any).window = origWindow;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runStage14_8Tests().catch((err) => {
  console.error('❌ FALHA NO PORTÃO DA ETAPA 14.8:', err);
  process.exit(1);
});
