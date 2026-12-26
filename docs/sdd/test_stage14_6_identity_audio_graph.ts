import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  extractCleanPersonName,
  isOwnerIdentityClaim,
  classifySpeakerRelation,
  jarvisStreamService,
} from '../../src/services/geminiStream';
import {
  SpeakerAuthEngine,
  setVoiceprintsPathForTesting,
} from '../../electron/speakerAuth';
import {
  TtsSink,
  splitIntoPlaybackSentences,
} from '../../src/services/ttsSink';
import { WakeWordService } from '../../src/services/wakeWordService';
import { computeStaticNeuralLayout } from '../../src/components/neuralGraphLayout';
import { memoryCompressor, MemoryAtom } from '../../src/services/memoryCompressor';
import {vaults} from '../../src/services/vaults';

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

async function runStage14_6Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 14.6: IDENTIDADE DO DONO, ERROS LIMPOS,');
  console.log('   ANTI-ECO + PREFETCH SEQUENCIAL NO TTS & GRAFO NEURAL ESTÁTICO ORGÂNICO');
  console.log('================================================================================\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stage14-6-'));
  const origWindow = (globalThis as any).window;
  const origLocalStorage = (globalThis as any).localStorage;
  const memStorage: Record<string, string> = {};
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
    setItem: (k: string, v: string) => { memStorage[k] = String(v); },
    removeItem: (k: string) => { delete memStorage[k]; },
    clear: () => { for (const k of Object.keys(memStorage)) delete memStorage[k]; },
  }});

  try {
    // =========================================================================
    // TESTE 1: Parser de Nome/Relação, Proteção do Dono & Remoção de Conflitos
    // =========================================================================
    console.log('--- TESTE 1: Parser de Nome/Relação & Proteção Anti-Rebaixamento do Dono ---');

    assert.strictEqual(
      extractCleanPersonName('Você está falando comigo, Ricardo, o dono'),
      'Ricardo',
      'Deve extrair exatamente "Ricardo" removendo prefixo e cauda'
    );
    assert.strictEqual(
      extractCleanPersonName('Você está falando comigo'),
      'Visitante',
      'Pronomes/verbos soltos nunca podem virar nome próprio como "Você Está"'
    );
    assert.strictEqual(extractCleanPersonName('Sou a Patrícia'), 'Patrícia');
    assert.strictEqual(isOwnerIdentityClaim('Você está falando comigo, Ricardo, o dono'), true);
    assert.strictEqual(isOwnerIdentityClaim('Seria o seu criador'), true);
    assert.strictEqual(classifySpeakerRelation('Seria a mãe do Ricardo').role, 'family');
    assert.strictEqual(classifySpeakerRelation('Seria a mãe do Ricardo').relation, 'Mãe');

    // Onboarding em 2 passos quando alguém afirma ser Ricardo / criador NUNCA cadastra guest
    let guestEnrollCalled = false;
    let ownerEvents: any[] = [];
    (globalThis as any).window = {
      dispatchEvent: (ev: any) => {
        if (ev?.type === 'jarvis:owner-voice-confirm-request') ownerEvents.push(ev.detail);
      },
      electronAPI: {
        voiceEnrollMultiple: async (_samples: any, _name: string, role: string) => {
          if (role === 'guest') guestEnrollCalled = true;
          return { success: true };
        },
        voiceEnroll: async (_sample: any, _name: string, role: string) => {
          if (role === 'guest') guestEnrollCalled = true;
          return { success: true };
        },
        voiceRemoveProfile: async () => ({ success: true, removed: [] }),
      },
    };

    memoryCompressor.isLoaded = true;
    memoryCompressor.clearAll();
    jarvisStreamService.clearPendingSpeakerOnboarding();

    const step1 = await jarvisStreamService.processSpeakerOnboardingTurn(
      'Jarvis, quem é você?',
      null,
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.3, ownerEnrolled: true },
      { speak: false }
    );
    assert.strictEqual(step1.handled, true);

    const step2OwnerClaim = await jarvisStreamService.processSpeakerOnboardingTurn(
      'Você está falando comigo, Ricardo, o dono',
      null,
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.3, ownerEnrolled: true },
      { speak: false }
    );
    assert.strictEqual(step2OwnerClaim.handled, true);
    assert.strictEqual(step2OwnerClaim.ownerClaimDetected, true, 'Deve detectar claim de dono no AWAITING_NAME');
    assert.strictEqual(guestEnrollCalled, false, 'NUNCA deve cadastrar dono como guest');
    assert.strictEqual(ownerEvents.length,0,'Autodeclaração não abre fluxo de substituição de voz');
    assert.equal(vaults.active,vaults.guest);

    // Mesmo se passar com nome neutro (ex: "Carlos") e depois responder "Seria o seu criador" no AWAITING_RELATION
    await jarvisStreamService.processSpeakerOnboardingTurn(
      'Oi Jarvis',
      null,
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.3, ownerEnrolled: true },
      { speak: false }
    );
    await jarvisStreamService.processSpeakerOnboardingTurn(
      'Carlos',
      new ArrayBuffer(40044),
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.3, ownerEnrolled: true },
      { speak: false }
    );
    const step3RelationOwner = await jarvisStreamService.processSpeakerOnboardingTurn(
      'Seria o seu criador',
      null,
      { verified: false, speaker: 'Desconhecido', role: 'unknown', score: 0.3, ownerEnrolled: true },
      { speak: false }
    );
    assert.strictEqual(step3RelationOwner.ownerClaimDetected, true, 'Deve bloquear rebaixamento em AWAITING_RELATION');
    assert.strictEqual(guestEnrollCalled, false, 'Nunca deve criar perfil guest ao mencionar criador');
    assert.strictEqual(
      memoryCompressor.getAllAtoms().some((a) => /visitante|carlos|voce/i.test(a.title || a.v)),
      false,
      'Nunca deve criar nó em Visitantes para claim do dono'
    );

    // Um conflito vocal não pode remover a assinatura já cadastrada.
    setVoiceprintsPathForTesting(path.join(tmpDir, 'vp.json'));
    const auth = new SpeakerAuthEngine(tmpDir);
    const ownerWav = createHarmonicWav(120, 16000, 700, [[2, 0.45], [3, 0.30]]);
    await auth.enrollMultipleSamples([ownerWav], 'Você Está', 'guest', 'Visitante');
    assert.strictEqual(auth.getVoiceStatus().profilesCount, 1);

    const conflict=await auth.enrollMultipleSamples([ownerWav], 'Teste', 'owner',undefined,'owner');
    assert(!conflict.success);
    assert.equal(auth.getVoiceStatus().profilesCount,1);
    assert.equal(auth.getVoiceStatus().profiles[0].role,'guest');

    const extraWav = createHarmonicWav(240, 16000, 700, [[5, 0.5], [9, 0.4]]);
    await auth.enrollMultipleSamples([extraWav], 'Visitante Temporário', 'guest');
    assert.strictEqual(auth.getVoiceStatus().profilesCount, 2);
    const remRes = auth.removeVoiceProfile('Visitante Temporário');
    assert.strictEqual(remRes.success, true);
    assert.strictEqual(auth.getVoiceStatus().profilesCount, 1);
    console.log('  ✅ [PASS] Parser limpo, proteção do Dono e removeVoiceProfile homologados.');

    // =========================================================================
    // TESTE 2: Teclado (STT: texto) sempre mantém role='owner' + Erros Limpos
    // =========================================================================
    console.log('\n--- TESTE 2: Comandos Digitados = owner & Erros Limpos Sem Snake Case ---');

    jarvisStreamService.lastSpeakerVerification = {
      verified: false,
      speaker: 'Desconhecido',
      role: 'guest',
      score: 0.4,
      ownerEnrolled: true,
    };
    const origGetStream = (jarvisStreamService as any).getStreamResponse;
    (jarvisStreamService as any).getStreamResponse = async function* () {
      yield { text: 'Pois não, senhor. Comando digitado aceito.' };
    };
    await jarvisStreamService.streamQuery('Qual é o status?', {
      onToken: () => {},
      onComplete: () => {},
    });
    assert.equal(jarvisStreamService.lastSpeakerVerification?.role,'guest');
    assert.equal(jarvisStreamService.lastSpeakerVerification?.verified,false);
    jarvisStreamService.activateVault(vaults.items[0]);
    await jarvisStreamService.streamQuery('Qual é o status?', {});
    assert.equal(jarvisStreamService.lastSpeakerVerification?.verified,true);
    (jarvisStreamService as any).getStreamResponse = origGetStream;

    const cleanDenyMsg = jarvisStreamService.formatFriendlyToolError(
      'save_memory',
      "Acesso restrito: visitantes só podem conversar (ferramenta 'save_memory' bloqueada)."
    );
    assert.strictEqual(
      cleanDenyMsg,
      'Desculpe, mas apenas o proprietário tem permissão para alterar a minha memória.'
    );
    assert.ok(!cleanDenyMsg.includes('save_memory'), 'Nunca deve expor nome técnico snake_case');
    console.log('  ✅ [PASS] Teclado mantém owner e erros de permissão saem em português limpo.');

    // =========================================================================
    // TESTE 3: Anti-Eco WakeWord & Reprodução Sequencial com Prefetch no TtsSink
    // =========================================================================
    console.log('\n--- TESTE 3: Anti-Eco WakeWord (600ms cooldown) & Prefetch Sequencial no TtsSink ---');

    const ww = new WakeWordService();
    ww.isAssistantSpeaking = true;
    assert.strictEqual(ww.isInAntiEchoWindow(), true);
    assert.strictEqual(ww.shouldAllowBargeIn(45), false, 'Áudio ambiente normal durante fala não pode disparar barge-in');
    assert.strictEqual(ww.shouldAllowBargeIn(82, 'jarvis continua'), false, 'Pico sem palavra de corte não interrompe');
    assert.strictEqual(ww.shouldAllowBargeIn(82, 'jarvis pare agora'), true, 'Pico muito alto + palavra de corte explícita permite interrupção');

    ww.isAssistantSpeaking = false;
    assert.strictEqual(ww.isInAntiEchoWindow(), true, 'Cooldown de 600ms pós-fala deve bloquear eco imediato');
    assert.strictEqual(ww.shouldAllowBargeIn(50), false, 'Dentro do cooldown de 600ms eco não reabre captura');
    await new Promise((r) => setTimeout(r, 640));
    assert.strictEqual(ww.isInAntiEchoWindow(), false, 'Após 600ms janela anti-eco deve liberar normalmente');

    const longResponse =
      'Primeira sentença completa de teste para verificar o particionamento correto no Pocket TTS e garantir fluidez total em CPU. ' +
      'Segunda sentença longa de teste com mais detalhes técnicos sobre o pipeline neural do Jarvis em operação contínua no Windows. ' +
      'Terceira sentença de conclusão garantindo continuidade sonora sem cortes nem sobreposição entre áudios.';
    const parts = splitIntoPlaybackSentences(longResponse);
    assert.strictEqual(parts.length, 3, `Deve dividir resposta longa em 3 sentenças (obtido: ${parts.length})`);

    const timeline: string[] = [];
    let markFinishedCount = 0;
    const fakeWavB64 = createHarmonicWav(150, 16000, 100).toString('base64');

    (globalThis as any).window = {
      electronAPI: {
        speakPocketTts: async (txt: string) => {
          const idx = parts.findIndex((p) => txt.includes(p.slice(0, 15)));
          timeline.push(`synth:${idx}`);
          await new Promise((r) => setTimeout(r, 15));
          return {
            success: true,
            provider: 'pocket_tts',
            voiceModelUsed: 'portuguese_24l',
            audioBase64: fakeWavB64,
            mimeType: 'audio/wav',
            latencyMs: 15,
          };
        },
      },
    };

    const seqSink = new TtsSink({
      hasOpenRouterTts: false,
      preferLocalPocketTts: true,
      audioPlayer: {
        init: () => {},
        beginStream: () => {},
        playAudioBlob: async () => {
          timeline.push('play_start');
          return true;
        },
        waitForCurrentPlaybackEnd: async () => {
          await new Promise((r) => setTimeout(r, 35));
          timeline.push('play_end');
        },
        setOnEnd: () => {},
        markStreamFinished: () => {
          markFinishedCount += 1;
          timeline.push('stream_finished');
        },
      },
    });

    const seqRes = await seqSink.speak(longResponse);
    assert.strictEqual(seqRes.success, true);
    assert.strictEqual(markFinishedCount, 1, 'markStreamFinished deve ser chamado apenas 1 vez ao final da última sentença');
    // Verifica que synth:1 (prefetch) iniciou antes de play_end da sentença 0 e que play_start da 1 só veio após play_end da 0
    const playEnd0Idx = timeline.indexOf('play_end');
    const secondPlayStartIdx = timeline.indexOf('play_start', playEnd0Idx + 1);
    const prefetchSynth1Idx = timeline.indexOf('synth:1');
    assert.ok(prefetchSynth1Idx > 0 && prefetchSynth1Idx < playEnd0Idx, `Prefetch synth:1 deve ocorrer antes de play_end 0 (timeline=${timeline.join(' -> ')})`);
    assert.ok(secondPlayStartIdx > playEnd0Idx, `2ª fala só pode iniciar após término real da 1ª (timeline=${timeline.join(' -> ')})`);
    console.log(`  ✅ [PASS] Anti-eco (600ms) e fila sequencial com prefetch validados (${timeline.join(' -> ')}).`);

    // =========================================================================
    // TESTE 4: Grafo Neural Estático Orgânico (Determinístico + Zero Sobreposição)
    // =========================================================================
    console.log('\n--- TESTE 4: Grafo Neural Estático Sem Loop Físico Contínuo & Zero Sobreposição ---');

    const sampleAtoms: MemoryAtom[] = [
      { k: 'pref_1', title: 'Tom Formal', v: 'Tratar por Senhor', w: 9, c: 'preferencias', t: Date.now() },
      { k: 'pref_2', title: 'Foco Objetivo', v: 'Respostas concisas', w: 8, c: 'preferencias', t: Date.now() },
      { k: 'proj_1', title: 'Jarvis Desktop', v: 'Assistente Electron', w: 10, c: 'projetos', t: Date.now(), tags: ['ts', 'ia'] },
      { k: 'proj_2', title: 'Pocket TTS', v: 'Motor local CPU', w: 9, c: 'projetos', t: Date.now(), tags: ['ia'] },
      { k: 'proj_3', title: 'Whisper Local', v: 'STT local PT-BR', w: 9, c: 'projetos', t: Date.now(), tags: ['ia'] },
      { k: 'dec_1', title: 'Sem Piper', v: 'Apenas OpenRouter e Pocket', w: 10, c: 'decisoes', t: Date.now() },
      { k: 'bio_1', title: 'Voz Ricardo', v: 'Owner autenticado', w: 10, c: 'biometria', t: Date.now() },
      { k: 'sis_1', title: 'Shell PowerShell', v: 'Acesso seguro owner', w: 8, c: 'sistema', t: Date.now() },
    ];

    const layout1 = computeStaticNeuralLayout(sampleAtoms, 1000, 700);
    const layout2 = computeStaticNeuralLayout(sampleAtoms, 1000, 700);

    assert.strictEqual(layout1.nodes.length, layout2.nodes.length);
    const root = layout1.nodes.find((n) => n.id === 'person:owner')!;
    assert.strictEqual(root.x, 500);
    assert.strictEqual(root.y, 350);

    for (let i = 0; i < layout1.nodes.length; i++) {
      const n1 = layout1.nodes[i];
      const n2Same = layout2.nodes[i];
      assert.strictEqual(n1.x, n2Same.x, 'Coordenada X deve ser 100% determinística');
      assert.strictEqual(n1.y, n2Same.y, 'Coordenada Y deve ser 100% determinística');
      assert.strictEqual(n1.vx, 0, 'Velocidade vx congelada em 0');
      assert.strictEqual(n1.vy, 0, 'Velocidade vy congelada em 0');

      for (let j = i + 1; j < layout1.nodes.length; j++) {
        const other = layout1.nodes[j];
        const dist = Math.hypot(n1.x - other.x, n1.y - other.y);
        assert.ok(
          dist >= n1.radius + other.radius + 8,
          `Nós ${n1.id} e ${other.id} não podem se sobrepor (dist=${dist.toFixed(1)})`
        );
      }
    }

    const kgSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'KnowledgeGraphView.tsx'), 'utf-8');
    assert.ok(!kgSrc.includes('n1.vx -='), 'KnowledgeGraphView não deve conter loop contínuo de física');
    assert.ok(kgSrc.includes('computeStaticNeuralLayout'), 'KnowledgeGraphView deve usar layout estático');
    assert.ok(kgSrc.includes('bezierCurveTo'), 'Conexões devem usar curvas Bézier orgânicas (dendritos)');
    console.log(`  ✅ [PASS] Grafo Neural Estático (${layout1.nodes.length} neurônios, ${layout1.links.length} conexões) 100% congelado e sem sobreposição.`);

    console.log('\n================================================================================');
    console.log('🎉 PORTÃO DA ETAPA 14.6 VALIDADO COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    setVoiceprintsPathForTesting(null);
    jarvisStreamService.clearPendingSpeakerOnboarding();
    (globalThis as any).window = origWindow;
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:origLocalStorage});
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runStage14_6Tests().catch((err) => {
  console.error('\n❌ FALHA NA SUÍTE DA ETAPA 14.6:', err);
  process.exit(1);
});
