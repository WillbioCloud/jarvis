import assert from 'assert';
import { WakeWordService } from '../../src/services/wakeWordService';

async function runTests() {
  console.log('=== TESTES UNITÁRIOS: Prevenção de Memory Leak em Web Audio (Etapa 4.4 - D8) ===\n');

  let sourceDisconnectCount = 0;
  let analyserDisconnectCount = 0;
  let scriptDisconnectCount = 0;

  class MockAudioNode {
    public connectedTo: any[] = [];
    public disconnected = false;

    connect(dest: any) {
      this.connectedTo.push(dest);
    }

    disconnect() {
      this.disconnected = true;
    }
  }

  class MockSourceNode extends MockAudioNode {
    disconnect() {
      super.disconnect();
      sourceDisconnectCount++;
    }
  }

  class MockAnalyserNode extends MockAudioNode {
    public fftSize = 128;
    public smoothingTimeConstant = 0.8;
    disconnect() {
      super.disconnect();
      analyserDisconnectCount++;
    }
  }

  class MockScriptNode extends MockAudioNode {
    public onaudioprocess: any = null;
    disconnect() {
      super.disconnect();
      scriptDisconnectCount++;
    }
  }

  class MockGainNode extends MockAudioNode {
    public gain = { value: 1 };
  }

  class MockAudioContext {
    public state = 'running';
    public sampleRate = 44100;
    public destination = new MockAudioNode();

    createMediaStreamSource(_stream: any) {
      return new MockSourceNode();
    }

    createAnalyser() {
      return new MockAnalyserNode();
    }

    createScriptProcessor(_b: number, _i: number, _o: number) {
      return new MockScriptNode();
    }

    createGain() {
      return new MockGainNode();
    }

    resume() {
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  // Setup globals for test
  (global as any).window = {
    AudioContext: MockAudioContext,
    webkitAudioContext: MockAudioContext,
    setTimeout: (fn: any, ms: any) => setTimeout(fn, ms),
    clearTimeout: (id: any) => clearTimeout(id),
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      mediaDevices: {
        getUserMedia: () =>
          Promise.resolve({
            getTracks: () => [{ stop: () => {}, readyState: 'live' }],
          }),
      },
    },
    configurable: true,
  });

  const service = new WakeWordService();
  // Force native sentinel mode
  (service as any).useNativeSentinel = true;

  console.log('--- 1. Inicialização e criação de nós de áudio ---');
  service.init({
    onWakeDetected: () => {},
  });

  // Aguarda resolução assíncrona do getUserMedia no startNativeSentinel
  await new Promise((r) => setTimeout(r, 50));

  const initialSource = service.getSourceNode();
  const initialAnalyser = service.getAnalyserNode();

  assert(initialSource !== null, 'sourceNode deve ter sido instanciado');
  assert(initialAnalyser !== null, 'analyserNode deve ter sido instanciado');
  assert.strictEqual(sourceDisconnectCount, 0, 'source não deve estar desconectado no início');
  assert.strictEqual(analyserDisconnectCount, 0, 'analyser não deve estar desconectado no início');

  console.log('--- 2. Chamada de pause() desconecta source e analyser ---');
  service.pause();

  assert.strictEqual(sourceDisconnectCount, 1, 'source.disconnect() DEVE ter sido chamado no pause()');
  assert.strictEqual(analyserDisconnectCount, 1, 'analyser.disconnect() DEVE ter sido chamado no pause()');
  assert.strictEqual(scriptDisconnectCount, 1, 'scriptNode.disconnect() DEVE ter sido chamado no pause()');
  assert.strictEqual(service.getSourceNode(), null, 'sourceNode deve ser limpo para null');
  assert.strictEqual(service.getAnalyserNode(), null, 'analyserNode deve ser limpo para null');

  console.log('--- 3. Chamada de resume() recria nós sem reutilizar os antigos descartados ---');
  service.resume();
  await new Promise((r) => setTimeout(r, 50));

  const resumedSource = service.getSourceNode();
  const resumedAnalyser = service.getAnalyserNode();

  assert(resumedSource !== null, 'Novo sourceNode criado no resume()');
  assert(resumedAnalyser !== null, 'Novo analyserNode criado no resume()');
  assert(resumedSource !== initialSource, 'Não pode reutilizar a referência anterior do source');
  assert(resumedAnalyser !== initialAnalyser, 'Não pode reutilizar a referência anterior do analyser');

  console.log('--- 4. Chamada subsequente de pause() desconecta os novos nós sem vazamento ---');
  service.pause();

  assert.strictEqual(sourceDisconnectCount, 2, 'Segundo source.disconnect() chamado no pause()');
  assert.strictEqual(analyserDisconnectCount, 2, 'Segundo analyser.disconnect() chamado no pause()');
  assert.strictEqual(service.getSourceNode(), null, 'sourceNode novamente null');
  assert.strictEqual(service.getAnalyserNode(), null, 'analyserNode novamente null');

  console.log('--- 5. Chamada de stop() garante desconexão e encerramento ---');
  service.resume();
  await new Promise((r) => setTimeout(r, 50));
  service.stop();

  assert.strictEqual(sourceDisconnectCount, 3, 'Terceiro source.disconnect() chamado no stop()');
  assert.strictEqual(analyserDisconnectCount, 3, 'Terceiro analyser.disconnect() chamado no stop()');
  assert.strictEqual(service.getSourceNode(), null, 'sourceNode final null');
  assert.strictEqual(service.getAnalyserNode(), null, 'analyserNode final null');

  service.resume();
  await new Promise(r=>setTimeout(r,50));
  service.beginEnrollment();
  service.healthCheck();
  service.resume();
  service.startListening();
  await new Promise(r=>setTimeout(r,50));
  assert.strictEqual(service.getSourceNode(), null, 'Cadastro mantém o microfone exclusivo mesmo após watchdog e resume');
  service.endEnrollment();
  await new Promise(r=>setTimeout(r,50));
  assert(service.getSourceNode() !== null, 'Escuta retorna após cadastro');
  service.stop();

  console.log('\nTODOS OS TESTES DE PREVENÇÃO DE LEAK WEB AUDIO (D8) PASSARAM COM SUCESSO!');
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES DE MEMORY LEAK:', err);
  process.exit(1);
});
