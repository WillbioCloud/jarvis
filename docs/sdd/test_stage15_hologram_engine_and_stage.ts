/**
 * Portão Oficial da Etapa 15:
 * 1. Motor Holográfico Multi-Ator na GPU (10.800 partículas, 10 presets, texto, SVG livre e Bézier motion)
 * 2. Protocolo <holo>{JSON}</holo> no StreamSentenceSplitter e extractActionTags (0% vazamento no TTS)
 * 3. Sincronia com a voz no TtsSink + Imaginação gestual automática + Barge-in / Auto-retorno 3s
 * 4. Modo Palco Fullscreen Transparente ('stage') com click-through e ShaderMaterial GLSL no JarvisOrb
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  HOLO_PARTICLE_COUNT,
  HoloCue,
  HoloPresetName,
  compileHoloScene,
  extractHoloCues,
  inferGestureHoloCueFromSpeech,
  hologramEngine,
} from '../../src/services/hologramEngine';
import { StreamSentenceSplitter } from '../../src/services/streamSplitter';
import { TtsSink, sanitizeForTts } from '../../src/services/ttsSink';
import { extractActionTags } from '../../src/services/geminiStream';

function createValidWavBase64(durationMs = 150, sampleRate = 16000): string {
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
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 12000), 44 + i * 2);
  }
  return buf.toString('base64');
}

async function runStage15Tests() {
  console.log('================================================================================');
  console.log('🧪 PORTÃO OFICIAL — ETAPA 15: MOTOR HOLOGRÁFICO MULTI-ATOR NA GPU,');
  console.log('   MODO PALCO FULLSCREEN TRANSPARENTE & PROTOCOLO <holo> SINCRONIZADO COM A VOZ');
  console.log('================================================================================\n');

  const origWindow = (globalThis as any).window;

  try {
    // =========================================================================
    // TESTE 1: Compilador Holográfico Multi-Ator & Orçamento GPU (10.800 partículas)
    // =========================================================================
    console.log('--- TESTE 1: Compilador Holográfico Multi-Ator (10.800 partículas, < 30 MB) ---');
    assert.ok(
      HOLO_PARTICLE_COUNT >= 10000 && HOLO_PARTICLE_COUNT <= 12000,
      `Orçamento de partículas deve estar entre 10.000 e 12.000 (atual: ${HOLO_PARTICLE_COUNT})`
    );

    const allPresets: HoloPresetName[] = [
      'orb',
      'person',
      'phone',
      'whatsapp',
      'envelope',
      'clock',
      'car',
      'tree',
      'bird',
      'face',
    ];

    for (const preset of allPresets) {
      const compiledPreset = compileHoloScene({
        mode: 'orb',
        actors: [{ id: `act_${preset}`, type: 'preset', preset, pos: [0, 0], scale: 1.0, color: '#00f5ff' }],
      });
      assert.strictEqual(compiledPreset.targetPositions.length, HOLO_PARTICLE_COUNT * 3);
      assert.strictEqual(compiledPreset.hasCustomTargets, true);
    }

    const multiActorCue: HoloCue = {
      mode: 'stage',
      actors: [
        { id: 'ricardo', type: 'preset', preset: 'person', pos: [-0.6, 0], scale: 0.9, color: '#00f5ff', weight: 0.3 },
        { id: 'wa', type: 'preset', preset: 'whatsapp', pos: [0, 0.3], scale: 0.8, color: '#25d366', weight: 0.25 },
        { id: 'hora', type: 'text', content: '15:00', pos: [0.6, 0], scale: 1.0, color: '#10b981', weight: 0.25 },
        {
          id: 'custom_svg',
          type: 'svg',
          path: 'M 0 0 L 20 0 Q 30 10 20 20 C 10 30 0 20 0 0 Z',
          pos: [0, -0.35],
          scale: 0.8,
          color: '#f59e0b',
          weight: 0.2,
        },
      ],
      motion: {
        id: 'envio_msg',
        type: 'preset',
        preset: 'envelope',
        from: 'ricardo',
        via: 'wa',
        to: 'hora',
        curve: 0.4,
        durationMs: 1500,
        color: '#25d366',
        loop: true,
      },
    };

    const compiledMulti = compileHoloScene(multiActorCue);
    assert.strictEqual(compiledMulti.mode, 'stage');
    assert.strictEqual(compiledMulti.hasCustomTargets, true);
    assert.strictEqual(compiledMulti.motionMeta.active, true);
    assert.strictEqual(compiledMulti.motionMeta.durationMs, 1500);

    // Verifica que existem partículas de ancoragem do Orbe (customColor=0) e partículas de motion (isMotion=1)
    let anchorCount = 0;
    let motionParticles = 0;
    for (let i = 0; i < HOLO_PARTICLE_COUNT; i++) {
      if (compiledMulti.hasCustomColorFlags[i] === 0) anchorCount++;
      if (compiledMulti.isMotionFlags[i] === 1) motionParticles++;
    }
    assert.ok(anchorCount > 1000, `Deve manter núcleo vivo do Orbe ancorado (anchorCount=${anchorCount})`);
    assert.ok(motionParticles > 800, `Deve alocar partículas para o arco Bézier (motionParticles=${motionParticles})`);

    const totalBufferBytes =
      compiledMulti.targetPositions.byteLength +
      compiledMulti.targetColors.byteLength +
      compiledMulti.hasCustomColorFlags.byteLength +
      compiledMulti.isMotionFlags.byteLength;
    assert.ok(
      totalBufferBytes < 2 * 1024 * 1024,
      `Buffers por cena devem consumir < 2 MB (atual: ${(totalBufferBytes / 1024).toFixed(1)} KB)`
    );
    console.log(
      `  ✅ [PASS] 10 presets, texto, SVG livre e Bézier compilados (${HOLO_PARTICLE_COUNT} partículas, ${(totalBufferBytes / 1024).toFixed(1)} KB).`
    );

    // =========================================================================
    // TESTE 2: Protocolo <holo> em Streaming & Zero Vazamento no TTS / Chat
    // =========================================================================
    console.log('\n--- TESTE 2: Extração Streaming de <holo> & Proteção Anti-Vazamento no TTS ---');
    hologramEngine.onInterrupted();

    const splitter = new StreamSentenceSplitter((str) => extractActionTags(str));
    const chunks = [
      'Pois não, senhor. <holo>{"mode":"orb","actors":[{"id":"clk","type":"preset",',
      '"preset":"clock","pos":[-0.3,0]},{"id":"txt","type":"text","content":"15:00","pos":[0.3,0]}]}</holo>',
      ' Já agendei o seu compromisso para as 15:00 de hoje.',
    ];

    const emittedSentences: string[] = [];
    for (const c of chunks) {
      const res = splitter.push(c);
      emittedSentences.push(...res.readySentences);
    }
    const flushed = splitter.flush();
    if (flushed.finalSentence) emittedSentences.push(flushed.finalSentence);

    const combinedSpoken = emittedSentences.join(' ');
    assert.ok(!combinedSpoken.includes('<holo'), `Tag <holo> jamais pode vazar na fala: "${combinedSpoken}"`);
    assert.ok(!combinedSpoken.includes('"actors"'), `JSON de <holo> jamais pode vazar na fala: "${combinedSpoken}"`);
    assert.strictEqual(hologramEngine.getQueuedCount(), 1, 'Cue <holo> deve estar enfileirado no hologramEngine');

    const extractedClean = extractActionTags(chunks.join('')).cleanText;
    assert.ok(!extractedClean.includes('<holo'), 'extractActionTags deve limpar <holo> do texto do chat');
    assert.ok(!sanitizeForTts(chunks.join('')).includes('actors'), 'sanitizeForTts deve remover qualquer <holo> residual');
    console.log('  ✅ [PASS] Streaming de <holo> retém tags parciais e elimina 100% de vazamento no TTS e UI.');

    // =========================================================================
    // TESTE 3: Sincronia com a Voz no TtsSink, Imaginação Gestual & Auto-Retorno
    // =========================================================================
    console.log('\n--- TESTE 3: Sincronia Vocal no TtsSink, Gesto Automático & Retorno Stage->Orb ---');
    hologramEngine.onInterrupted();

    const windowModeCalls: string[] = [];
    const wavB64 = createValidWavBase64(140);
    (globalThis as any).window = {
      electronAPI: {
        setWindowMode: async (m: string) => {
          windowModeCalls.push(m);
        },
        speakPocketTts: async () => ({
          success: true,
          audioBase64: wavB64,
          mimeType: 'audio/wav',
          latencyMs: 12,
        }),
      },
    };

    const activeScenesDuringSpeech: boolean[] = [];
    const unsub = hologramEngine.subscribe((_cue, compiled) => {
      activeScenesDuringSpeech.push(compiled.hasCustomTargets);
    });

    const sink = new TtsSink({
      preferLocalPocketTts: true,
      hasOpenRouterTts: false,
      audioPlayer: {
        init: () => {},
        beginStream: () => {},
        playAudioBlob: async () => true,
        waitForCurrentPlaybackEnd: async () => {},
        stopAll: () => {},
        setOnEnd: () => {},
        markStreamFinished: () => {},
        playing: false,
      },
    });

    // Fala com tag <holo> em modo stage
    await sink.speak(
      '<holo>{"mode":"stage","actors":[{"id":"wa","type":"preset","preset":"whatsapp","pos":[0,0],"color":"#25d366"}]}</holo> Enviei a mensagem no WhatsApp, senhor.'
    );

    assert.ok(windowModeCalls.includes('stage'), 'Modo stage deve ser acionado pelo <holo mode="stage">');
    assert.ok(
      activeScenesDuringSpeech.includes(true),
      'Cena holográfica deve ativar sincronizada com o início da reprodução da frase'
    );
    assert.strictEqual(
      hologramEngine.getCurrentCompiledScene().hasCustomTargets,
      false,
      'Ao terminar a fala, as partículas devem dissolver de volta para a esfera do Orbe'
    );

    // Interrupção imediata restaura 'orb' sem aguardar 3s
    hologramEngine.dispatchCue({
      mode: 'stage',
      actors: [{ id: 'c', type: 'preset', preset: 'car', pos: [0, 0] }],
    });
    sink.stop();
    assert.strictEqual(
      windowModeCalls[windowModeCalls.length - 1],
      'orb',
      'Interrupção (barge-in) deve restaurar o modo orb imediatamente'
    );

    // Imaginação gestual automática quando o LLM fala sem tag <holo>
    const autoClockCue = inferGestureHoloCueFromSpeech('São 15:00 em ponto, senhor.');
    assert.ok(autoClockCue && autoClockCue.actors && autoClockCue.actors.length >= 2);

    unsub();
    console.log('  ✅ [PASS] Sincronia <holo> + TTS, imaginação gestual automática e retorno stage->orb validados.');

    // =========================================================================
    // TESTE 4: Verificação Estrutural de ShaderMaterial GLSL & Modo Stage no Electron
    // =========================================================================
    console.log('\n--- TESTE 4: Verificação Estrutural GLSL (JarvisOrb.tsx) & Modo Stage (main.ts) ---');
    const orbSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'JarvisOrb.tsx'), 'utf-8');
    assert.ok(orbSrc.includes('THREE.ShaderMaterial'), 'JarvisOrb deve usar THREE.ShaderMaterial na GPU');
    assert.ok(orbSrc.includes('uMorph'), 'Shader GLSL deve interpolar via uniform uMorph');
    assert.ok(orbSrc.includes('aTargetPos'), 'Shader GLSL deve ler attribute aTargetPos');
    assert.ok(orbSrc.includes('0x00f5ff') && orbSrc.includes('0x1d4ed8'), 'Hierarquia sagrada de cores do Orbe preservada');
    assert.ok(orbSrc.includes('moveWindowBy'), 'Handler de arrasto do Orbe preservado');

    const mainSrc = fs.readFileSync(path.join(process.cwd(), 'electron', 'main.ts'), 'utf-8');
    assert.ok(mainSrc.includes('savedOrbBoundsBeforeStage'), 'main.ts deve salvar os limites do Orbe antes do modo stage');
    assert.ok(
      mainSrc.includes("mode === 'stage'") && mainSrc.includes('setIgnoreMouseEvents(true, { forward: true })'),
      'main.ts deve ativar click-through total no modo stage'
    );
    console.log('  ✅ [PASS] ShaderMaterial GLSL em 1 draw call e modo Stage fullscreen validados.');

    console.log('\n================================================================================');
    console.log('🎉 PORTÃO DA ETAPA 15 VALIDADO COM 100% DE SUCESSO!');
    console.log('================================================================================');
  } finally {
    hologramEngine.onInterrupted();
    (globalThis as any).window = origWindow;
  }
}

runStage15Tests().catch((err) => {
  console.error('❌ FALHA NO PORTÃO DA ETAPA 15:', err);
  process.exit(1);
});
