import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { bundleRnnoise } from './scripts/rnnoise.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_ENV_PATH = path.resolve(__dirname, '.env');

function loadRootEnvOnly(): Record<string, string> {
  if (!fs.existsSync(ROOT_ENV_PATH)) return {};
  return dotenv.parse(fs.readFileSync(ROOT_ENV_PATH, 'utf8'));
}

export default defineConfig(() => {
  const env = loadRootEnvOnly();

  return {
    envDir: false,
    plugins: [react(), tailwindcss(), {
      // Bundle the stock worklet and its embedded WASM as a lazy local module.
      // A blob URL also works when packaged Electron loads the UI via file:.
      name: 'jarvis-rnnoise',
      resolveId(id) { if (id==='virtual:jarvis-rnnoise') return '\0'+id; },
      async load(id) {
        if (id!=='\0virtual:jarvis-rnnoise') return;
        const {source,binary}=await bundleRnnoise();
        return 'export const source='+JSON.stringify(source)+';export const binary='+JSON.stringify(binary)+';';
      },
    }],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    base: './',
    server: {
      port: 5173,
      strictPort: true,
      headers: { 'X-Jarvis-Instance': process.env.JARVIS_DEV_INSTANCE || 'standalone' },
      watch: {
        ignored: [
          '**/resources/**',
          '**/docs/**',
          '**/dist-electron/**',
          '**/native/window-guide/target/**',
          '**/tests/**',
          '**/*.onnx',
          '**/*.gguf',
          '**/*.wav',
          '**/*.mp3',
        ],
      },
      proxy: {
        '/api/cloudflare': {
          target: 'https://api.cloudflare.com/client/v4',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/cloudflare/, ''),
        },
      },
    },
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(''),
      'process.env.ELEVENLABS_API_KEY': JSON.stringify(''),
      'process.env.ELEVENLABS_VOICE_ID': JSON.stringify(env.ELEVENLABS_VOICE_ID || ''),
      'process.env.FISH_AUDIO_API_KEY': JSON.stringify(''),
      'process.env.FISH_AUDIO_VOICE_ID': JSON.stringify(env.FISH_AUDIO_VOICE_ID || ''),
      'process.env.HUGGINGFACE_API_KEY': JSON.stringify(''),
      'process.env.HUGGINGFACE_MODEL': JSON.stringify(env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct'),
      'process.env.OPENAI_API_KEY': JSON.stringify(''),
      'process.env.OPENAI_MODEL': JSON.stringify(env.OPENAI_MODEL || 'gpt-4o-mini'),
      'process.env.CLOUDFLARE_API_TOKEN': JSON.stringify(''),
      'process.env.CLOUDFLARE_ACCOUNT_ID': JSON.stringify(env.CLOUDFLARE_ACCOUNT_ID || ''),
      'process.env.CLOUDFLARE_MODEL': JSON.stringify(env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct'),
      'process.env.APINEX_MODEL': JSON.stringify(env.APINEX_MODEL || 'free/gemini-4-hydrogen'),
      'process.env.VITE_FORCE_LOCAL_TTS': JSON.stringify(env.VITE_FORCE_LOCAL_TTS || ''),
    },
  };
});
