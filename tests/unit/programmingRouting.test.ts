/**
 * Testes Unitários: Roteamento de Dúvidas de Programação para Apinex e TTS Limpo (Etapa 4.3 - B2)
 */
import { isProgrammingIntent, JarvisStreamService } from '../../src/services/geminiStream';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FALHA: ${message}`);
    process.exit(1);
  }
  console.log(`  ✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: DÚVIDAS DE PROGRAMAÇÃO E APINEX (B2) ===\n');

  // 1. Validação de isProgrammingIntent (positivos e negativos)
  console.log('--- 1. Detecção de Intenção de Programação ---');

  const positiveCases = [
    'como fazer uma função recursiva em typescript?',
    'escreva um script python para ordenar uma lista',
    'qual o erro neste código: ```const a = 1;```?',
    'como criar uma query sql com inner join?',
    'me ajuda a resolver um bug no react',
    'como implementar um endpoint no node express?',
    'por que dá erro neste algoritmo de ordenação?',
    'refatore esta classe em c#',
  ];

  for (const query of positiveCases) {
    assert(isProgrammingIntent(query) === true, `Detectou programação em: "${query}"`);
  }

  const negativeCases = [
    'qual a previsão do tempo para amanhã?',
    'que horas são?',
    'salve um texto de teste',
    'abra o google chrome',
    'adicione um lembrete para beber água às 15 horas',
    'pesquise receita de bolo de fubá',
  ];

  for (const query of negativeCases) {
    assert(isProgrammingIntent(query) === false, `NÃO detectou falso positivo em: "${query}"`);
  }

  // 2. Sanitização de código para TTS (não fala código inteiro, resume no painel)
  console.log('\n--- 2. Sanitização de Código Markdown para TTS ---');
  const jarvis = new JarvisStreamService();

  const codeSample = `Aqui está a função para calcular o fatorial:\n\`\`\`python\ndef fat(n):\n    return 1 if n <= 1 else n * fat(n - 1)\n\`\`\`\nBasta chamar fat(5) no seu interpretador.`;

  const sanitized = (jarvis as any).sanitizeForTts(codeSample);
  assert(!sanitized.includes('def fat(n):'), 'TTS NÃO contém linha de definição de função em python');
  assert(!sanitized.includes('return 1 if n'), 'TTS NÃO contém corpo de código');
  assert(sanitized.includes('código correspondente foi exibido no painel'), 'TTS contém frase elegante informando que o código foi exibido no painel');
  assert(sanitized.includes('Basta chamar fat(5)'), 'TTS preserva explicação textual complementar');

  // 3. Verificação de envio de APINEX_CODE_MODEL e maxTokens >= 1500
  console.log('\n--- 3. Verificação de Parâmetros de Chamada ao Apinex ---');
  let capturedModel: string | undefined;
  let capturedMaxTokens: number | undefined;

  (globalThis as any).AudioContext = class {
    destination = {};
    createAnalyser() { return { connect: () => {}, fftSize: 128, smoothingTimeConstant: 0.8 }; }
    createGain() { return { gain: { value: 1 }, connect: () => {} }; }
    createBufferSource() { return { connect: () => {}, start: () => {}, stop: () => {} }; }
    resume() { return Promise.resolve(); }
  };
  (globalThis as any).window = {
    AudioContext: (globalThis as any).AudioContext,
    dispatchEvent: () => {},
    electronAPI: {
      getConfig: async () => ({
        apinexApiKey: 'test-key',
        apinexCodeModel: 'free/qwen-3.8-max',
      }),
      setWindowMode: async () => {},
      streamApinex: (payload: any, onChunk: any) => {
        capturedModel = payload.model;
        capturedMaxTokens = payload.maxTokens;
        setTimeout(() => {
          onChunk({ text: 'Explicação breve da solução:\n```python\nprint("hello")\n```' });
          onChunk({ done: true });
        }, 10);
        return () => {};
      },
    },
  };

  await jarvis.loadKeys();

  // Executa streamQuery com dúvida de código
  let receivedFullText = '';
  await jarvis.streamQuery(
    'como fazer uma função em typescript para inverter uma string?',
    {
      onToken: (_tok, full) => {
        receivedFullText = full;
      },
    }
  );

  assert(capturedModel === 'free/qwen-3.8-max', `Modelo de código enviado ao Apinex é free/qwen-3.8-max (atual: ${capturedModel})`);
  assert(typeof capturedMaxTokens === 'number' && capturedMaxTokens >= 1500, `maxTokens >= 1500 (atual: ${capturedMaxTokens})`);
  assert(receivedFullText.includes('```python'), 'Código completo recebido e preservado no fullText para renderização no HUD');

  console.log('\n============================================================');
  console.log('🎉 TODOS OS TESTES DE PROGRAMAÇÃO E APINEX (B2) PASSARAM!');
  console.log('============================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
