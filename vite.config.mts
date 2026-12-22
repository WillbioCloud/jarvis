import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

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
    plugins: [react(), tailwindcss()],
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
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY || ''),
      'process.env.ELEVENLABS_API_KEY': JSON.stringify(''),
      'process.env.ELEVENLABS_VOICE_ID': JSON.stringify(env.ELEVENLABS_VOICE_ID || ''),
      'process.env.FISH_AUDIO_API_KEY': JSON.stringify(''),
      'process.env.FISH_AUDIO_VOICE_ID': JSON.stringify(env.FISH_AUDIO_VOICE_ID || ''),
      'process.env.HUGGINGFACE_API_KEY': JSON.stringify(env.HUGGINGFACE_API_KEY || ''),
      'process.env.HUGGINGFACE_MODEL': JSON.stringify(env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct'),
      'process.env.OPENAI_API_KEY': JSON.stringify(env.OPENAI_API_KEY || ''),
      'process.env.OPENAI_MODEL': JSON.stringify(env.OPENAI_MODEL || 'gpt-4o-mini'),
      'process.env.CLOUDFLARE_API_TOKEN': JSON.stringify(env.CLOUDFLARE_API_TOKEN || ''),
      'process.env.CLOUDFLARE_ACCOUNT_ID': JSON.stringify(env.CLOUDFLARE_ACCOUNT_ID || ''),
      'process.env.CLOUDFLARE_MODEL': JSON.stringify(env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct'),
      'process.env.APINEX_MODEL': JSON.stringify(env.APINEX_MODEL || 'free/gemini-4-hydrogen'),
      'process.env.VITE_FORCE_LOCAL_TTS': JSON.stringify(env.VITE_FORCE_LOCAL_TTS || ''),
    },
  };
});
