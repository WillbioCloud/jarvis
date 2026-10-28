import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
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
      'process.env.ELEVENLABS_API_KEY': JSON.stringify(env.ELEVENLABS_API_KEY || ''),
      'process.env.ELEVENLABS_VOICE_ID': JSON.stringify(env.ELEVENLABS_VOICE_ID || ''),
      'process.env.FISH_AUDIO_API_KEY': JSON.stringify(env.FISH_AUDIO_API_KEY || ''),
      'process.env.FISH_AUDIO_VOICE_ID': JSON.stringify(env.FISH_AUDIO_VOICE_ID || ''),
      'process.env.HUGGINGFACE_API_KEY': JSON.stringify(env.HUGGINGFACE_API_KEY || ''),
      'process.env.HUGGINGFACE_MODEL': JSON.stringify(env.HUGGINGFACE_MODEL || 'Qwen/Qwen2.5-72B-Instruct'),
      'process.env.OPENAI_API_KEY': JSON.stringify(env.OPENAI_API_KEY || ''),
      'process.env.OPENAI_MODEL': JSON.stringify(env.OPENAI_MODEL || 'gpt-4o-mini'),
      'process.env.CLOUDFLARE_API_TOKEN': JSON.stringify(env.CLOUDFLARE_API_TOKEN || ''),
      'process.env.CLOUDFLARE_ACCOUNT_ID': JSON.stringify(env.CLOUDFLARE_ACCOUNT_ID || ''),
      'process.env.CLOUDFLARE_MODEL': JSON.stringify(env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.1-8b-instruct'),
    },
  };
});
