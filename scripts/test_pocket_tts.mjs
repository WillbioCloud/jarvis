import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

function sanitizeText(raw) {
  return String(raw || '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`~#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  const endpoint = (process.env.LOCAL_POCKET_TTS_URL || 'http://127.0.0.1:8030/tts').trim();
  const timeoutMs = Number(process.env.LOCAL_POCKET_TTS_TIMEOUT_MS) || 25000;
  const text = sanitizeText(
    process.argv.slice(2).join(' ') ||
      'Pois não, senhor. Diagnóstico de áudio local com Kyutai Pocket TTS operando em português.'
  );

  console.log('=== DIAGNÓSTICO PONTA A PONTA: Kyutai Pocket TTS Local ===\n');
  console.log(`🌐 Endpoint: ${endpoint}`);
  console.log(`⏱️ Timeout: ${timeoutMs}ms`);
  console.log(`📢 Texto UTF-8 limpo: "${text}"\n`);

  const formData = new FormData();
  formData.append('text', Buffer.from(text, 'utf8').toString('utf8'));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = Date.now();

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      body: formData,
    });

    const elapsedMs = Date.now() - t0;
    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const magicAscii = buf.subarray(0, 4).toString('ascii');
    const magicHex = buf.subarray(0, 4).toString('hex');

    console.log('--- RESULTADO ---');
    console.log(`HTTP Status: ${res.status}`);
    console.log('Headers:', Object.fromEntries(res.headers.entries()));
    console.log(`Tamanho em bytes: ${buf.length}`);
    console.log(`Magic header (4 bytes): ascii="${magicAscii}" | hex=0x${magicHex}`);
    console.log(`Latência total: ${elapsedMs}ms`);

    if (!res.ok || buf.length < 1024) {
      console.error('❌ Resposta inválida ou menor que 1024 bytes:', buf.toString('utf8').slice(0, 300));
      process.exitCode = 1;
      return;
    }

    const outPath = path.resolve(process.cwd(), 'temp_pocket_test.wav');
    fs.writeFileSync(outPath, buf);
    console.log(`✅ Áudio salvo com sucesso em: ${outPath} (${buf.length} bytes)`);
  } catch (err) {
    console.error('❌ Erro ao conectar ao Pocket TTS local:', err?.cause?.code || err?.message || err);
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
  }
}

main();
