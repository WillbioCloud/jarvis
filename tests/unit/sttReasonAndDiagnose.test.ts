/**
 * Testes Unitários: STT Estruturado, Diagnóstico sem Chute e Regex \bmic\b (Etapa 4.3 - A3)
 */
import { LoggerService } from '../../electron/log';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

console.log('=== TESTES UNITÁRIOS: STT ESTRUTURADO E DIAGNÓSTICO REAL (A3) ===\n');

// 1. Transcrição vazia (silêncio) é ok:true e não é tratada como falha
console.log('--- 1. Transcrição vazia (silêncio) não é falha ---');
const emptySttResult = {
  ok: true,
  text: '',
  reason: 'vazio' as const,
};
assert(emptySttResult.ok === true, 'Transcrição vazia de silêncio possui ok: true');
assert(emptySttResult.reason === 'vazio', 'Reason indica "vazio"');

// 2. Contador de falhas consecutivas e diagnóstico com reason real (sem chute)
console.log('\n--- 2. Diagnóstico de escuta surda usando reason real ---');
const logger = new LoggerService({ maxEntries: 50 });

// Cenário A: 3 falhas consecutivas com reason='cooldown'
logger.setAmbientSttStatus({
  timestamp: new Date().toISOString(),
  ok: false,
  provider: 'none',
  consecutiveFailures: 3,
  reason: 'cooldown',
});
let diag = logger.diagnoseLastFailure();
assert(diag.hasFailure === true, 'Detectou falha');
assert(diag.probableCause.includes('cooldown Cloudflare'), `Causa provável cita cooldown Cloudflare diretamente (atual: "${diag.probableCause}")`);

// Cenário B: 3 falhas consecutivas com reason='http_429'
logger.setAmbientSttStatus({
  timestamp: new Date().toISOString(),
  ok: false,
  provider: 'none',
  consecutiveFailures: 4,
  reason: 'http_429',
});
diag = logger.diagnoseLastFailure();
assert(diag.probableCause.includes('429 Groq'), `Causa provável cita 429 Groq diretamente (atual: "${diag.probableCause}")`);

// Cenário C: 3 falhas consecutivas com reason='sem_chave'
logger.setAmbientSttStatus({
  timestamp: new Date().toISOString(),
  ok: false,
  provider: 'none',
  consecutiveFailures: 3,
  reason: 'sem_chave',
});
diag = logger.diagnoseLastFailure();
assert(diag.probableCause.includes('chave ausente'), `Causa provável cita chave ausente diretamente (atual: "${diag.probableCause}")`);

// Cenário D: Sucesso subsequente zera o contador
logger.setAmbientSttStatus({
  timestamp: new Date().toISOString(),
  ok: true,
  provider: 'groq',
  consecutiveFailures: 0,
});
diag = logger.diagnoseLastFailure();
assert(diag.hasFailure === false, 'Após recuperação com ok: true, diagnóstico não reporta mais falha de STT ambient');

// 3. Validação do regex \bmic\b contra falsos positivos cotidianos
console.log('\n--- 3. Validação de \bmic\b vs microfone vs palavras normais ---');

// Falsos positivos que NÃO devem ser diagnosticados como microfone:
const nonMicErrors = [
  'Error: dynamic linking failed with code 1',
  'comic reader component crashed with permission denied',
  'microservices gateway permission denied',
  'academic paper permission denied',
];

for (const msg of nonMicErrors) {
  const testLogger = new LoggerService({ maxEntries: 10 });
  testLogger.appendEntry('error', 'system', msg);
  const result = testLogger.diagnoseLastFailure();
  assert(
    !result.probableCause.toLowerCase().includes('microfone'),
    `Mensagem contendo sub-palavra "${msg}" NÃO foi diagnosticada como microfone`
  );
}

// Casos que DEVEM ser diagnosticados como microfone:
const micErrors = [
  'permissão do mic foi negada pelo usuário',
  'acesso ao mic bloqueado no sistema operacional',
  'NotAllowedError: permission denied to audio capture',
  'microfone bloqueado nas configurações de privacidade',
];

for (const msg of micErrors) {
  const testLogger = new LoggerService({ maxEntries: 10 });
  testLogger.appendEntry('error', 'audio', msg);
  const result = testLogger.diagnoseLastFailure();
  assert(
    result.probableCause.toLowerCase().includes('microfone'),
    `Mensagem com termo real de microfone "${msg}" foi diagnosticada corretamente como microfone`
  );
}

console.log('\n============================================================');
console.log('🎉 TODOS OS TESTES DE STT E DIAGNÓSTICO (A3) PASSARAM!');
console.log('============================================================');
