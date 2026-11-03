import assert from 'assert';
import { jarvisStreamService } from '../../src/services/geminiStream';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: Normalização de Entrada e Roteamento de Intenções (Etapa 4.5 - E1) ===\n');

  console.log('--- 1. Normalização de Strings com Pontuação e Vocativo ---');
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('  Abra o League of Legends.  '),
    'abra o league of legends'
  );
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('Salve isso.'),
    'salve isso'
  );
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('Jarvis, salve um texto de teste.'),
    'jarvis salve um texto de teste'
  );
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('Jarvis: anote isso!'),
    'jarvis anote isso'
  );
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('...Salve isso?!;'),
    'salve isso'
  );
  assert.strictEqual(
    jarvisStreamService.normalizeIntentPrompt('Anote   nas    notas:   comprar   leite.  '),
    'anote nas notas: comprar leite'
  );
  console.log('  ✅ [PASS] normalizeIntentPrompt normaliza pontuação, múltiplos espaços e vocativo jarvis\n');

  console.log('--- 2. Casos Obrigatórios de Roteamento de detectLocalToolIntent (E1) ---');

  // Caso 1: "Abra o League of Legends." -> launch_app
  const t1 = await jarvisStreamService.detectLocalToolIntent('Abra o League of Legends.');
  assert(t1 !== null, '"Abra o League of Legends." deve ser detectado');
  assert.strictEqual(t1?.toolName, 'launch_app', '"Abra o League of Legends." -> toolName deve ser launch_app');
  assert.strictEqual(t1?.args.appName, 'league of legends', 'appName deve ser "league of legends"');
  console.log('  ✅ [PASS] "Abra o League of Legends." -> launch_app');

  // Caso 2: "Salve isso." -> save_note
  const t2 = await jarvisStreamService.detectLocalToolIntent('Salve isso.');
  assert(t2 !== null, '"Salve isso." deve ser detectado');
  assert.strictEqual(t2?.toolName, 'save_note', '"Salve isso." -> toolName deve ser save_note');
  assert.strictEqual(t2?.args.useLastContent, 'true', 'useLastContent deve ser "true"');
  console.log('  ✅ [PASS] "Salve isso." -> save_note');

  // Caso 3: "Jarvis, salve um texto de teste." -> save_note
  const t3 = await jarvisStreamService.detectLocalToolIntent('Jarvis, salve um texto de teste.');
  assert(t3 !== null, '"Jarvis, salve um texto de teste." deve ser detectado');
  assert.strictEqual(t3?.toolName, 'save_note', '"Jarvis, salve um texto de teste." -> toolName deve ser save_note');
  assert.strictEqual(t3?.args.title, 'Texto de teste');
  assert.strictEqual(t3?.args.topic, 'Texto de teste');
  console.log('  ✅ [PASS] "Jarvis, salve um texto de teste." -> save_note');

  // Caso 4: "Anote nas notas: comprar leite." -> save_note explícito
  const t4 = await jarvisStreamService.detectLocalToolIntent('Anote nas notas: comprar leite.');
  assert(t4 !== null, '"Anote nas notas: comprar leite." deve ser detectado');
  assert.strictEqual(t4?.toolName, 'save_note', '"Anote nas notas: comprar leite." -> toolName deve ser save_note');
  assert.strictEqual(t4?.args.title, 'Comprar leite');
  assert.strictEqual(t4?.args.content, 'comprar leite');
  console.log('  ✅ [PASS] "Anote nas notas: comprar leite." -> save_note');

  // Caso 5: "Abra o bloco de notas." -> show_notes
  const t5 = await jarvisStreamService.detectLocalToolIntent('Abra o bloco de notas.');
  assert(t5 !== null, '"Abra o bloco de notas." deve ser detectado');
  assert.strictEqual(t5?.toolName, 'show_notes', '"Abra o bloco de notas." -> toolName deve ser show_notes');
  console.log('  ✅ [PASS] "Abra o bloco de notas." -> show_notes');

  console.log('\nTODOS OS TESTES DE NORMALIZAÇÃO E ROTEAMENTO (E1) PASSARAM COM SUCESSO!');
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE E1:', err);
  process.exit(1);
});
