/**
 * Benchmark de Teto de API (sem prompt do app, TTS REST, STT com WAV sintético só Groq)
 * (Etapa 4.1.4 / 4.2)
 * 
 * Mede 5 turnos de Modo Texto e 5 turnos de Modo Voz (frio vs conexões quentes):
 * 1) Modo Texto: Envio do prompt -> 1º token LLM -> 1º áudio TTS REST
 * 2) Modo Voz: STT Groq (WAV sintético) -> 1º token LLM -> 1º áudio TTS REST
 * 
 * Calcula Mediana e Pior Caso das APIs externas isoladas, sem o overhead do app.
 */

import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';

interface TurnMeasurement {
  turn: number;
  type: 'frio' | 'quente';
  sttMs?: number | 'não medido' | 'falhou';
  firstTokenMs: number;
  firstAudioMs: number | 'falhou';
  totalFirstSpeechMs: number | 'falhou';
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

async function getFirstTokenLatency(ai: GoogleGenAI, prompt: string): Promise<{ firstTokenMs: number; firstChunkText: string }> {
  const model = 'gemini-3.1-flash-lite-preview';
  const t0 = performance.now();
  let firstTokenMs = 0;
  let firstChunkText = '';

  const stream = await ai.models.generateContentStream({
    model,
    contents: prompt,
    config: { maxOutputTokens: 60 },
  });

  for await (const chunk of stream) {
    if (!firstTokenMs && chunk.text) {
      firstTokenMs = Math.round(performance.now() - t0);
      firstChunkText = chunk.text;
      break;
    }
  }

  return { firstTokenMs, firstChunkText: firstChunkText || 'Sim, senhor.' };
}

async function getFirstAudioLatency(text: string): Promise<number | 'falhou'> {
  const elevenKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'ku5hjY8Ztp1xyAoOSGHL';
  if (!elevenKey) return 'falhou';

  const t0 = performance.now();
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

    if (res.ok && res.body) {
      const reader = res.body.getReader();
      await reader.read();
      return Math.round(performance.now() - t0);
    }
  } catch {}
  return 'falhou';
}

async function measureSttLatency(): Promise<number | 'não medido' | 'falhou'> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!groqKey) return 'não medido';

  // Gera um buffer WAV PCM de 0.5s para teste de roundtrip de STT sintético
  const sampleRate = 16000;
  const numSamples = sampleRate / 2;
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

  const t0 = performance.now();
  try {
    const formData = new FormData();
    formData.append('file', new Blob([buffer], { type: 'audio/wav' }), 'audio.wav');
    formData.append('model', 'whisper-large-v3-turbo');
    formData.append('language', 'pt');

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${groqKey}` },
      body: formData,
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      return Math.round(performance.now() - t0);
    }
  } catch {}

  return 'falhou';
}

async function runBenchmark() {
  console.log('=================================================================');
  console.log('🧪 BENCHMARK: TETO DE API (SEM PROMPT DO APP, TTS REST, STT COM WAV SINTÉTICO SÓ GROQ)');
  console.log('=================================================================\n');

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('ERRO: GEMINI_API_KEY ausente.');
    process.exit(1);
  }
  const ai = new GoogleGenAI({ apiKey });

  const prompts = [
    'Qual o status do reator arc, Jarvis?',
    'Verifique os sistemas de segurança da oficina.',
    'Jarvis, que horas são no sistema?',
    'Me dê um relatório rápido de integridade.',
    'Confirmar prontidão para novos comandos.',
  ];

  // 1. MODO TEXTO (5 TURNOS)
  console.log('--- 1. MODO TEXTO (Ponta a Ponta: Prompt -> 1º Token -> 1º Áudio Tocando) ---');
  const textResults: TurnMeasurement[] = [];

  for (let i = 0; i < 5; i++) {
    const isCold = i === 0;
    const prompt = prompts[i];
    const tStart = performance.now();

    const { firstTokenMs, firstChunkText } = await getFirstTokenLatency(ai, prompt);
    const audioLatency = await getFirstAudioLatency(firstChunkText);
    const totalFirstSpeechMs = audioLatency === 'falhou' ? 'falhou' : Math.round(performance.now() - tStart);

    const m: TurnMeasurement = {
      turn: i + 1,
      type: isCold ? 'frio' : 'quente',
      firstTokenMs,
      firstAudioMs: audioLatency,
      totalFirstSpeechMs,
    };
    textResults.push(m);
    console.log(`[Turno ${m.turn} (${m.type})] 1º Token: ${m.firstTokenMs}ms | TTS Buffer: ${m.firstAudioMs}ms | 1ª Fala Total: ${m.totalFirstSpeechMs}ms`);
  }

  // 2. MODO VOZ (5 TURNOS)
  console.log('\n--- 2. MODO VOZ (Ponta a Ponta: Início STT -> 1º Token -> 1º Áudio Tocando) ---');
  const voiceResults: TurnMeasurement[] = [];

  for (let i = 0; i < 5; i++) {
    const isCold = i === 0;
    const prompt = prompts[i];
    const tStart = performance.now();

    const sttResult = await measureSttLatency();
    const { firstTokenMs, firstChunkText } = await getFirstTokenLatency(ai, prompt);
    const audioLatency = await getFirstAudioLatency(firstChunkText);
    // tStart já engloba o tempo do STT + LLM + TTS, sem dupla soma
    const totalFirstSpeechMs = audioLatency === 'falhou' ? 'falhou' : Math.round(performance.now() - tStart);

    const m: TurnMeasurement = {
      turn: i + 1,
      type: isCold ? 'frio' : 'quente',
      sttMs: sttResult,
      firstTokenMs,
      firstAudioMs: audioLatency,
      totalFirstSpeechMs,
    };
    voiceResults.push(m);
    console.log(`[Turno ${m.turn} (${m.type})] STT: ${m.sttMs}ms | 1º Token: ${m.firstTokenMs}ms | TTS Buffer: ${m.firstAudioMs}ms | 1ª Fala Total: ${m.totalFirstSpeechMs}ms`);
  }

  // 3. ESTATÍSTICAS CONSOLIDADAS (MEDIANA E PIOR CASO)
  const textTotals = textResults.map(r => r.totalFirstSpeechMs).filter((v): v is number => typeof v === 'number');
  const textFirstTokens = textResults.map(r => r.firstTokenMs);
  const voiceTotals = voiceResults.map(r => r.totalFirstSpeechMs).filter((v): v is number => typeof v === 'number');
  const voiceFirstTokens = voiceResults.map(r => r.firstTokenMs);
  const validStt = voiceResults.map(r => r.sttMs).filter((s): s is number => typeof s === 'number');

  const stats = {
    modoTexto: {
      primeiroTokenMediana: calculateMedian(textFirstTokens),
      primeiroTokenPiorCaso: calculateMax(textFirstTokens),
      primeiraFalaMediana: calculateMedian(textTotals),
      primeiraFalaPiorCaso: calculateMax(textTotals),
      turnos: textResults,
    },
    modoVoz: {
      sttMediana: validStt.length > 0 ? calculateMedian(validStt) : 'não medido',
      sttPiorCaso: validStt.length > 0 ? calculateMax(validStt) : 'não medido',
      primeiroTokenMediana: calculateMedian(voiceFirstTokens),
      primeiroTokenPiorCaso: calculateMax(voiceFirstTokens),
      primeiraFalaMediana: calculateMedian(voiceTotals),
      primeiraFalaPiorCaso: calculateMax(voiceTotals),
      turnos: voiceResults,
    },
  };

  console.log('\n=================================================================');
  console.log('📊 CONSOLIDAÇÃO DE TETO DE API (MEDIANA E PIOR CASO)');
  console.log('=================================================================');
  console.log(`Modo Texto — 1º Token LLM: Mediana ${stats.modoTexto.primeiroTokenMediana}ms | Pior Caso ${stats.modoTexto.primeiroTokenPiorCaso}ms`);
  console.log(`Modo Texto — 1ª Fala Ponta a Ponta: Mediana ${stats.modoTexto.primeiraFalaMediana}ms | Pior Caso ${stats.modoTexto.primeiraFalaPiorCaso}ms`);
  console.log(`Modo Voz   — STT (WAV sintético): Mediana ${stats.modoVoz.sttMediana}ms | Pior Caso ${stats.modoVoz.sttPiorCaso}ms`);
  console.log(`Modo Voz   — 1º Token LLM: Mediana ${stats.modoVoz.primeiroTokenMediana}ms | Pior Caso ${stats.modoVoz.primeiroTokenPiorCaso}ms`);
  console.log(`Modo Voz   — 1ª Fala Ponta a Ponta: Mediana ${stats.modoVoz.primeiraFalaMediana}ms | Pior Caso ${stats.modoVoz.primeiraFalaPiorCaso}ms`);
  console.log('=================================================================\n');

  return stats;
}

if (process.argv[1] && process.argv[1].includes('measure_latency')) {
  runBenchmark().catch(console.error);
}

export { runBenchmark };
