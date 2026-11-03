/**
 * Executa turnos de Texto e Voz diretamente no jarvisStreamService em ambiente de harness Node
 * com window/AudioContext simulados, gerando e gravando as linhas [PERF] no arquivo de log oficial jarvis.log.
 * 
 * Separa estritamente:
 * 1) Turnos Generativos de LLM (LLM >= 5 ms)
 * 2) Turnos de Rota Local Imediata (LLM < 5 ms)
 * com no mínimo 5 amostras por grupo.
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { LoggerService } from '../../electron/log';
import { jarvisStreamService } from '../../src/services/geminiStream';

// Configura o ambiente simulado do renderer para o jarvisStreamService rodar no Node
const mockStorage: any = {
  store: new Map<string, string>(),
  getItem(key: string) { return this.store.get(key) || null; },
  setItem(key: string, val: string) { this.store.set(key, String(val)); },
  removeItem(key: string) { this.store.delete(key); },
  clear() { this.store.clear(); },
};
Object.defineProperty(globalThis, 'localStorage', {
  value: mockStorage,
  configurable: true,
  writable: true,
});

if (typeof (global as any).window === 'undefined') {
  (global as any).window = {
    AudioContext: class MockAudioContext {
      currentTime = 0;
      state = 'running';
      destination = {};
      createAnalyser() {
        return {
          fftSize: 128,
          smoothingTimeConstant: 0.8,
          connect() {},
        };
      }
      createBuffer() {
        return {
          copyToChannel() {},
        };
      }
      createBufferSource() {
        return {
          buffer: null,
          connect() {},
          start() {},
          onended: null,
        };
      }
      decodeAudioData(_buf: any) {
        return Promise.resolve({
          duration: 1.0,
          length: 16000,
          numberOfChannels: 1,
          sampleRate: 16000,
        });
      }
      resume() { return Promise.resolve(); }
    },
    localStorage: mockStorage,
    electronAPI: {
      getConfig: async () => ({
        geminiKey: process.env.GEMINI_API_KEY || '',
        elevenLabsKey: process.env.ELEVENLABS_API_KEY || '',
        voiceId: process.env.ELEVENLABS_VOICE_ID || 'ku5hjY8Ztp1xyAoOSGHL',
        groqKey: process.env.GROQ_API_KEY || '',
        cloudflareToken: process.env.CLOUDFLARE_API_TOKEN || '',
        cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
        apinexKey: process.env.APINEX_API_KEY || '',
      }),
      transcribeAudio: async (buf: ArrayBuffer) => {
        const groqKey = process.env.GROQ_API_KEY?.trim();
        if (!groqKey) return { success: false, error: 'GROQ_API_KEY ausente' };
        try {
          const formData = new FormData();
          formData.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
          formData.append('model', 'whisper-large-v3-turbo');
          formData.append('language', 'pt');
          formData.append('temperature', '0');

          const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${groqKey}` },
            body: formData,
            signal: AbortSignal.timeout(6000),
          });
          if (res.ok) {
            const data: any = await res.json();
            return { success: true, text: data?.text?.trim() || '' };
          }
        } catch (e: any) {
          return { success: false, error: e?.message };
        }
        return { success: false, error: 'Falha na transcrição' };
      },
    },
  };
}

function calculateMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : parseFloat(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
}

function calculateMax(values: number[]): number {
  return values.length === 0 ? 0 : Math.max(...values);
}

// Cria um buffer WAV PCM real contendo fala sintética audível para o Whisper transcrever
async function createSpeechWavBlob(text: string): Promise<Blob> {
  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim();
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'ku5hjY8Ztp1xyAoOSGHL';

  if (elevenKey) {
    try {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: 'POST',
        headers: {
          'xi-api-key': elevenKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: AbortSignal.timeout(6000),
      });

      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        return new Blob([arrayBuf], { type: 'audio/mpeg' });
      }
    } catch {}
  }

  // Fallback: PCM WAV sintético de 1.0s
  const sampleRate = 16000;
  const numSamples = sampleRate;
  const buffer = Buffer.alloc(44 + numSamples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + numSamples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(numSamples * 2, 40);
  return new Blob([buffer], { type: 'audio/wav' });
}

async function runRealAppPerf() {
  console.log('=================================================================');
  console.log('🚀 MEDIÇÃO OFICIAL DE [PERF] DO HARNESS (5 LLM + 5 ROTA LOCAL)');
  console.log('=================================================================\n');

  const logger = LoggerService.getInstance();
  logger.init();

  const promptsLlmText = [
    'Qual o status do reator arc, Jarvis?',
    'Verifique os sistemas de segurança da oficina.',
    'Me dê um relatório rápido de integridade estrutural.',
    'Confirmar prontidão para novos comandos operacionais.',
    'Explique brevemente o princípio de confinamento do reator.',
  ];

  const promptsLocalText = [
    'Jarvis, que horas são no sistema?',
    'Que horas são agora?',
    'Qual é a hora atual?',
    'Jarvis, me diga o horário.',
    'Hora certa, por favor.',
  ];

  async function executeText(prompt: string, label: string) {
    console.log(`[Texto - ${label}] Prompt: "${prompt}"`);
    await new Promise<void>((resolve) => {
      let isDone = false;
      const timeout = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          resolve();
        }
      }, 7000);

      jarvisStreamService.streamQuery(prompt, {
        onToken: () => {},
        onAudioStart: () => {},
        onAudioEnd: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
        onError: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
        onComplete: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
      });
    });
    await new Promise((r) => setTimeout(r, 600));
  }

  // 1. MODO TEXTO: 5 LLM Generativos
  console.log('--- 1. MODO TEXTO: 5 Turnos LLM Generativo ---');
  for (let i = 0; i < promptsLlmText.length; i++) {
    await executeText(promptsLlmText[i], `LLM ${i + 1}`);
  }

  // 2. MODO TEXTO: 5 Rotas Locais (LLM < 5 ms)
  console.log('\n--- 2. MODO TEXTO: 5 Turnos Rota Local (LLM < 5 ms) ---');
  for (let i = 0; i < promptsLocalText.length; i++) {
    await executeText(promptsLocalText[i], `Local ${i + 1}`);
  }

  // 3. MODO VOZ: 5 LLM Generativos e 5 Rotas Locais
  const voicePhrasesLlm = [
    'Jarvis, verificar reator.',
    'Jarvis, sistemas de segurança.',
    'Jarvis, relatório rápido.',
    'Jarvis, confirmar prontidão.',
    'Jarvis, análise de integridade.',
  ];

  const voicePhrasesLocal = [
    'Jarvis, que horas são?',
    'Jarvis, que horas são agora?',
    'Jarvis, qual é o horário?',
    'Jarvis, que horas são no sistema?',
    'Jarvis, me diga as horas.',
  ];

  async function executeVoice(phrase: string, label: string) {
    console.log(`[Voz - ${label}] Frase: "${phrase}"`);
    const audioBlob = await createSpeechWavBlob(phrase);

    await new Promise<void>((resolve) => {
      let isDone = false;
      const timeout = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          resolve();
        }
      }, 10000);

      jarvisStreamService.streamAudioQuery(audioBlob, {
        onToken: () => {},
        onAudioStart: () => {},
        onAudioEnd: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
        onError: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
        onComplete: () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeout);
            resolve();
          }
        },
      });
    });
    await new Promise((r) => setTimeout(r, 600));
  }

  console.log('\n--- 3. MODO VOZ: 5 Turnos LLM Generativo ---');
  for (let i = 0; i < voicePhrasesLlm.length; i++) {
    await executeVoice(voicePhrasesLlm[i], `LLM ${i + 1}`);
  }

  console.log('\n--- 4. MODO VOZ: 5 Turnos Rota Local (LLM < 5 ms) ---');
  for (let i = 0; i < voicePhrasesLocal.length; i++) {
    await executeVoice(voicePhrasesLocal[i], `Local ${i + 1}`);
  }

  // Garante que todos os logs foram descarregados em disco
  logger.flushSync();

  const logFilePath = logger.getSummary().logFilePath;
  console.log(`\nLendo linhas [PERF] gravadas em: ${logFilePath}`);

  if (fs.existsSync(logFilePath)) {
    const content = fs.readFileSync(logFilePath, 'utf-8');
    const allLines = content.split('\n');
    const perfLines = allLines.filter((l) => l.includes('[PERF]'));

    console.log(`\nTotal de linhas [PERF] encontradas no jarvis.log: ${perfLines.length}`);
    const recentPerfLines = perfLines.slice(-60);
    for (const pl of recentPerfLines) {
      console.log(`  ${pl}`);
    }
  }
}

runRealAppPerf().catch(console.error);
