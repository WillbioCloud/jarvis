/**
 * Testes Unitários: Máquina de Estados VAD do Sentinela de Wake Word (Etapa 4.3 - A1)
 */
import {
  AMBIENT_LISTENING_CONFIG,
  getAmbientTranscriptionWindowMs,
  SentinelVADStateMachine,
} from '../../src/services/wakeWordService';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: SENTINEL VAD STATE MACHINE (A1) ===\n');

  // TESTE 1: Envelope de "Jarvis" (~600ms com 2 quedas curtas entre sílabas)
  console.log('--- TESTE 1: Envelope de "Jarvis" (~600ms com 2 quedas curtas) ---');
  let validDuration: number | null = null;
  let discardedReason: string | null = null;

  const vad = new SentinelVADStateMachine(
    {
      onSpeechValid: (dur) => {
        validDuration = dur;
      },
      onDiscard: (dur, motivo) => {
        discardedReason = motivo;
      },
    },
    {
      threshold: 18,
      hysteresisMs: 300,
      minSpeechMs: 250,
      maxSpeechMs: 5500,
      debounceMs: 50, // debounce curto para teste síncrono rápido
    }
  );

  let currentTime = 1000;
  // 1. Ticks de silêncio inicial
  vad.processFrame(2, currentTime);
  currentTime += 100;
  vad.processFrame(3, currentTime);
  assert(vad.hasSpokenInSentinel === false, 'Silêncio inicial não ativa fala');

  // 2. Primeira sílaba "Jar" (~150ms)
  currentTime += 50;
  vad.processFrame(40, currentTime); // t=1150
  assert(vad.hasSpokenInSentinel === true, 'Sílaba "Jar" ativa hasSpokenInSentinel');
  currentTime += 100;
  vad.processFrame(42, currentTime); // t=1250

  // 3. Queda curta 1 (vale entre sílabas de ~60ms, volume cai para 8)
  currentTime += 60;
  vad.processFrame(8, currentTime); // t=1310
  assert(vad.hasSpokenInSentinel === true, 'NUNCA zera hasSpokenInSentinel no primeiro tick baixo (histerese ativa)');

  // 4. Segunda sílaba "vis" (~200ms)
  currentTime += 50;
  vad.processFrame(45, currentTime); // t=1360
  currentTime += 150;
  vad.processFrame(38, currentTime); // t=1510

  // 5. Queda curta 2 (pequena oscilação acústica de 50ms)
  currentTime += 50;
  vad.processFrame(10, currentTime); // t=1560
  assert(vad.hasSpokenInSentinel === true, 'Continua ativo durante segunda oscilação curta');

  // 6. Final da palavra (~150ms)
  currentTime += 40;
  vad.processFrame(35, currentTime); // t=1600
  currentTime += 150;
  vad.processFrame(30, currentTime); // t=1750 (total da fala: 1750 - 1150 = 600ms)

  // 7. Silêncio contínuo após a fala (>300ms de histerese)
  currentTime += 100;
  vad.processFrame(4, currentTime); // t=1850 (100ms abaixo)
  assert(vad.hasSpokenInSentinel === true, 'Permanece retido durante os primeiros 100ms de silêncio');

  currentTime += 100;
  vad.processFrame(3, currentTime); // t=1950 (200ms abaixo)
  assert(vad.hasSpokenInSentinel === true, 'Permanece retido aos 200ms de silêncio');

  currentTime += 150;
  vad.processFrame(2, currentTime); // t=2100 (350ms abaixo -> atinge hysteresisMs)

  // Aguarda o debounce configurado (50ms)
  await new Promise((r) => setTimeout(r, 100));

  assert(validDuration !== null, 'onSpeechValid foi disparado com sucesso');
  assert(validDuration === 600, `Duração estimada da fala foi de ${validDuration}ms (esperado 600ms)`);
  assert(discardedReason === null, 'Nenhum descarte indevido ocorreu');
  assert(vad.hasSpokenInSentinel === false, 'Estado resetado para repouso após confirmação de envio');

  // TESTE 2: Ruído muito curto (< 250ms, ex: clique de mouse de 80ms)
  console.log('\n--- TESTE 2: Ruído transitório muito curto (<250ms) ---');
  validDuration = null;
  discardedReason = null;
  vad.reset();

  currentTime = 5000;
  vad.processFrame(55, currentTime); // t=5000 (início do clique)
  currentTime += 80;
  vad.processFrame(60, currentTime); // t=5080 (fim do clique, 80ms)

  currentTime += 350; // Passou a histerese de 300ms
  vad.processFrame(2, currentTime); // t=5430
  await new Promise((r) => setTimeout(r, 80));

  assert(validDuration === null, 'Ruído curto NÃO dispara envio para API');
  assert(discardedReason === 'curto', 'Ruído curto é descartado localmente com motivo="curto"');

  // TESTE 3: Ruído excessivamente longo (> 5500ms)
  console.log('\n--- TESTE 3: Som excessivamente longo (>5500ms) ---');
  validDuration = null;
  discardedReason = null;
  vad.reset();

  currentTime = 10000;
  vad.processFrame(40, currentTime); // t=10000
  currentTime += 5600;
  vad.processFrame(45, currentTime); // t=15600 (duração 5600ms > 5500ms)

  currentTime += 350; // Silêncio após o som
  vad.processFrame(2, currentTime);
  await new Promise((r) => setTimeout(r, 80));

  assert(validDuration === null, 'Som muito longo NÃO dispara envio para API');
  assert(discardedReason === 'longo', 'Som longo é descartado localmente com motivo="longo"');

  // TESTE 4: Configuração ambiente aceita fala longa e não corta pausas naturais
  console.log('\n--- TESTE 4: Escuta ambiente preserva fala longa e pausa natural ---');
  validDuration = null;
  discardedReason = null;

  const ambientVad = new SentinelVADStateMachine(
    {
      onSpeechValid: (dur) => {
        validDuration = dur;
      },
      onDiscard: (dur, motivo) => {
        discardedReason = motivo;
      },
    },
    {
      maxSpeechMs: AMBIENT_LISTENING_CONFIG.maxSpeechMs,
      hysteresisMs: AMBIENT_LISTENING_CONFIG.hysteresisMs,
      debounceMs: AMBIENT_LISTENING_CONFIG.debounceMs,
    }
  );

  currentTime = 30000;
  ambientVad.processFrame(40, currentTime); // início da fala
  currentTime += 1000;
  ambientVad.processFrame(40, currentTime);
  currentTime += 500;
  ambientVad.processFrame(4, currentTime); // pausa de 500ms < histerese de 700ms
  assert(ambientVad.hasSpokenInSentinel === true, 'Pausa natural de 500ms não encerra o enunciado');
  assert(validDuration === null, 'Pausa natural ainda não dispara transcrição');

  currentTime += 500;
  ambientVad.processFrame(40, currentTime); // fala retomada
  currentTime += 11000;
  ambientVad.processFrame(40, currentTime); // 13s desde o início, incluindo a pausa
  currentTime += 700;
  ambientVad.processFrame(2, currentTime);
  await new Promise((r) => setTimeout(r, 250));

  assert(validDuration === 13000, 'Enunciado ambiente de 13s é aceito sem descarte por duração');
  assert(discardedReason === null, 'Fala longa válida não gera descarte');
  assert(
    getAmbientTranscriptionWindowMs(13000) === 14600,
    'Janela de 13s inclui 1600ms de margem para pre-roll e silêncio final'
  );
  assert(
    getAmbientTranscriptionWindowMs(60000) === 20000,
    'Janela nunca excede os 20s disponíveis no ring buffer'
  );

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DA MÁQUINA DE ESTADOS VAD (A1) PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
