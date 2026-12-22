# Etapa 13 — Decomposição Técnica: Ouvido Local NVIDIA Parakeet TDT 0.6B v3 INT8 + Voz Clonada OpenRouter Fish Audio S2.1 Pro Free

## 1. Visão Geral

Na Etapa 13, o JARVIS evolui simultaneamente sua cadeia de **audição (STT)** e de **síntese vocal (TTS)** sem adicionar qualquer dependência Python e preservando estritamente a política de proteção ao hardware de **8 GB de RAM DDR4 (AMD Ryzen 5 5600GT)** — mantendo o XTTS-v2 categoricamente bloqueado.

1. **Ouvido Local-First (`electron/localStt.ts`):**
   - Motor primário **NVIDIA Parakeet TDT 0.6B v3 INT8** executado localmente na CPU em Node.js via `sherpa-onnx-node` (`modelType: 'nemo_transducer'`), utilizando os modelos quantizados em `resources/stt/parakeet-int8/` (`encoder.int8.onnx`, `decoder.int8.onnx`, `joiner.int8.onnx`, `tokens.txt`).
   - Decodificação em memória de buffers WAV PCM para `Float32Array` (`decodeWavToFloat32`), evitando I/O desnecessário em disco no fluxo primário.
   - **Auto-Unload de RAM (`LOCAL_STT_IDLE_UNLOAD_MS=300000`):** Após 5 minutos de ociosidade, o `OfflineRecognizer` é descarregado da memória para devolver ~650 MB de RAM ao sistema operacional, sendo recarregado sob demanda na próxima fala.
   - Contingência em camadas: `1º Parakeet TDT 0.6B v3 INT8 Local` $\rightarrow$ `2º Nuvem (Groq / Cloudflare)` $\rightarrow$ `3º CLI nemo-speech GGUF Q8_0` $\rightarrow$ `4º whisper.cpp HTTP porta 8081`.

2. **Voz Primária com Clonagem via OpenRouter (`electron/openRouterTts.ts`):**
   - Consumo exclusivo no Processo Principal do endpoint `https://openrouter.ai/api/v1/audio/speech` com o modelo `fish-audio/s2.1-pro-free:free` e provedor fixo `fish-audio`.
   - Carregamento em cache de memória da amostra `resources/voice/jarvis_prompt.wav` (`data:audio/wav;base64,...`) com auto-adaptação de schema: caso o endpoint retorne HTTP `400` ou `422` rejeitando campos de referência, `OpenRouterTtsService` desabilita o envio dos campos de clonagem na sessão e realiza 1 retry imediato com o payload base limpo.
   - **Cache LRU em Memória (25 entradas):** Frases curtas ($\le 80$ caracteres) são atendidas em $< 5\text{ ms}$ sem consumir rate-limit da API gratuita.
   - **Validação Estrita & Telemetria:** Verifica `response.ok`, `content-type` (não JSON) e tamanho mínimo ($> 256$ bytes) antes de liberar o áudio, registrando `X-Generation-Id` nos logs.

3. **Cascata no `TtsSink` & Bypass 0ms (`src/services/ttsSink.ts`, `src/services/geminiStream.ts`):**
   - Cascata unificada: **1º OpenRouter Fish Audio S2.1 Pro Free** $\rightarrow$ **2º ElevenLabs REST** $\rightarrow$ **3º Fish Audio Direto** $\rightarrow$ **4º Piper TTS Local (`jarvis.onnx` / `jarvis_v2.onnx`) / Windows SAPI**.
   - **Circuit Breaker Inteligente (`jarvis_tts_trip_openrouter`):** Cooldown curto de **2 minutos** para erros transitórios (`429`, `503`, `504`, timeout) e **60 minutos** para erros de credencial/saldo (`401`, `402`).
   - Quando `hasOpenRouterTts` está ativo e disponível, `connectElevenLabsWs()` e `ensureSpokenOrFallback()` realizam bypass imediato em **0 ms** sem abrir WebSocket na ElevenLabs.

---

## 2. Segurança e Blindagem de Credenciais

- **`OPENROUTER_API_KEY` isolada no Processo Principal:** O IPC `window:get-config` expõe exclusivamente `hasOpenRouterTts: boolean`, jamais a chave em texto puro.
- **Redação em `electron/log.ts`:** Adicionada `OPENROUTER_API_KEY` à lista de variáveis protegidas e aplicada a regex `/\bsk-or-v1-[A-Za-z0-9_-]+/gi` $\rightarrow$ `sk-or-v1-[REDACTED]` antes da regra genérica `sk-`.

---

## 3. Portões e Verificação

- **Script isolado:** `scripts/test_openrouter_tts.mjs` para teste real ponta-a-ponta do endpoint OpenRouter S2.1 Pro Free com geração de `temp_openrouter_test.mp3`.
- **Suíte SDD automatizada:** `docs/sdd/test_stage13_parakeet_stt_and_openrouter_tts.ts` integrada ao comando oficial `npm test`.
