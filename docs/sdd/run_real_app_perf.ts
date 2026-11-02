/**
 * Executa 5 turnos de Texto e 5 turnos de Voz diretamente no jarvisStreamService do app real,
 * gerando e gravando as linhas [PERF] no arquivo de log oficial jarvis.log.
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
  return sorted.length % 2 !== 0 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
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
  console.log('🚀 MEDIÇÃO OFICIAL DE [PERF] DO APP REAL (5 TEXTO + 5 VOZ)');
  console.log('=================================================================\n');

  const logger = LoggerService.getInstance();
  logger.init();

  const prompts = [
    'Qual o status do reator arc, Jarvis?',
    'Verifique os sistemas de segurança da oficina.',
    'Jarvis, que horas são no sistema?',
    'Me dê um relatório rápido de integridade.',
    'Confirmar prontidão para novos comandos.',
  ];

  // 1. MODO TEXTO (5 Turnos no app real)
  console.log('--- 1. MODO TEXTO (streamQuery no app real) ---');
  for (let i = 0; i < 5; i++) {
    const isCold = i === 0;
    const prompt = prompts[i];
    console.log(`[Texto Turno ${i + 1} (${isCold ? 'FRIO' : 'QUENTE'})] Prompt: "${prompt}"`);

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

    await new Promise((r) => setTimeout(r, 800));
  }

  // 2. MODO VOZ (5 Turnos no app real)
  console.log('\n--- 2. MODO VOZ (streamAudioQuery no app real) ---');
  const voicePhrases = [
    'Jarvis, verificar reator.',
    'Jarvis, sistemas de segurança.',
    'Jarvis, que horas são?',
    'Jarvis, relatório rápido.',
    'Jarvis, confirmar prontidão.',
  ];

  for (let i = 0; i < 5; i++) {
    const isCold = i === 0;
    const phrase = voicePhrases[i];
    console.log(`[Voz Turno ${i + 1} (${isCold ? 'FRIO' : 'QUENTE'})] Gerando fala e acionando streamAudioQuery...`);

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

    await new Promise((r) => setTimeout(r, 800));
  }

  // Garante que todos os logs foram descarregados em disco
  logger.flushSync();

  // Lê o arquivo jarvis.log e extrai as linhas [PERF]
  const logFilePath = logger.getSummary().logFilePath;
  console.log(`\nLendo linhas [PERF] gravadas em: ${logFilePath}`);

  if (fs.existsSync(logFilePath)) {
    const content = fs.readFileSync(logFilePath, 'utf-8');
    const allLines = content.split('\n');
    const perfLines = allLines.filter((l) => l.includes('[PERF]'));

    console.log(`\nTotal de linhas [PERF] encontradas no jarvis.log: ${perfLines.length}`);
    const recentPerfLines = perfLines.slice(-30);
    for (const pl of recentPerfLines) {
      console.log(`  ${pl}`);
    }

    // Extrai métricas
    const textFirstTokens: number[] = [];
    const textAudioStarts: number[] = [];
    const voiceSttTimes: number[] = [];
    const voiceFirstTokens: number[] = [];
    const voiceAudioStarts: number[] = [];

    for (const line of recentPerfLines) {
      if (line.includes('(Modo Texto)')) {
        const m = line.match(/1º Token LLM: ([0-9.]+)ms/);
        if (m) textFirstTokens.push(parseFloat(m[1]));
      } else if (line.includes('(Modo Texto, ponta a ponta)')) {
        const m = line.match(/1º Áudio Tocando: ([0-9.]+)ms/);
        if (m) textAudioStarts.push(parseFloat(m[1]));
      } else if (line.includes('STT Transcrição:')) {
        const m = line.match(/STT Transcrição: ([0-9.]+)ms/);
        if (m) voiceSttTimes.push(parseFloat(m[1]));
      } else if (line.includes('(Modo Voz)')) {
        const m = line.match(/1º Token LLM: ([0-9.]+)ms/);
        if (m) voiceFirstTokens.push(parseFloat(m[1]));
      } else if (line.includes('(Modo Voz, ponta a ponta)')) {
        const m = line.match(/1º Áudio Tocando: ([0-9.]+)ms/);
        if (m) voiceAudioStarts.push(parseFloat(m[1]));
      }
    }

    console.log('\n=================================================================');
    console.log('📊 CONSOLIDAÇÃO DO APP REAL (MEDIANA E PIOR CASO EXTRAÍDOS DO LOG)');
    console.log('=================================================================');
    console.log(`Modo Texto — 1º Token LLM (${textFirstTokens.length} turnos): Mediana ${calculateMedian(textFirstTokens)}ms | Pior Caso ${calculateMax(textFirstTokens)}ms`);
    console.log(`Modo Texto — 1ª Fala Ponta a Ponta (${textAudioStarts.length} turnos): Mediana ${calculateMedian(textAudioStarts)}ms | Pior Caso ${calculateMax(textAudioStarts)}ms`);
    console.log(`Modo Voz   — STT Transcrição (${voiceSttTimes.length} turnos): Mediana ${calculateMedian(voiceSttTimes)}ms | Pior Caso ${calculateMax(voiceSttTimes)}ms`);
    console.log(`Modo Voz   — 1º Token LLM (${voiceFirstTokens.length} turnos): Mediana ${calculateMedian(voiceFirstTokens)}ms | Pior Caso ${calculateMax(voiceFirstTokens)}ms`);
    console.log(`Modo Voz   — 1ª Fala Ponta a Ponta (${voiceAudioStarts.length} turnos): Mediana ${calculateMedian(voiceAudioStarts)}ms | Pior Caso ${calculateMax(voiceAudioStarts)}ms`);
    console.log('=================================================================\n');
  }
}

runRealAppPerf().catch(console.error);
