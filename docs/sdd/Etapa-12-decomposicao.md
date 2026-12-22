# Etapa 12 — Decomposição Técnica: Migração do Cérebro Principal para NVIDIA NIM Free Endpoints MoE + Roteamento Dinâmico via Sistema 1

## 1. Visão Geral

Na Etapa 12, o cérebro principal do JARVIS passa a operar em cima dos endpoints **NVIDIA NIM Free Endpoints MoE (`https://integrate.api.nvidia.com/v1`)**, com roteamento semântico ultrarrápido (< 5ms) executado localmente pelo **Sistema 1 (`electron/systemOne.ts`)** e blindagem total de credenciais no Processo Principal (`electron/main.ts`).

Apinex, Google Gemini SDK, Cloudflare Workers AI, OpenAI e Hugging Face permanecem preservados como **fallbacks secundários**, enquanto o **Ollama local (`gemma4:e2b`)** e o **Piper TTS (`jarvis_v2.onnx` / `jarvis.onnx`)** garantem a camada soberana de sobrevivência offline na máquina de 8 GB de RAM.

---

## 2. Catálogo MoE e Matriz de Roteamento (Sistema 1)

| Perfil (`taskProfile`) | Modelo Primário NVIDIA NIM | Fallbacks MoE | Parâmetros | Uso Principal |
| :--- | :--- | :--- | :--- | :--- |
| **`fast_voice_chat`** / **`quick_classification`** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `120B Super VL` $\rightarrow$ `Mistral Large 4` | `1024` tokens, temp `0.5` | Interações rápidas, saudações, confirmações e comandos no Orbe |
| **`code_architecture`** | `moonshotai/kimi-k3.1-pro` | `Mistral Large 4` $\rightarrow$ `120B Super VL` $\rightarrow$ `30B Lightning` | `4096` tokens, temp `0.3` | Programação pesada, auditoria, SQL, modelagem 3D e finanças |
| **`cognitive_reflection`** / **`creative_writing`** | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `Mistral Large 4` $\rightarrow$ `30B Lightning` $\rightarrow$ `Kimi K3.1 Pro` | `2560` tokens, temp `0.5` | Planejamento, síntese estruturada, notas/receitas e raciocínio geral |
| **Visão Multimodal (`selectVisionModel`)** | `nvidia/nemotron-3.5-super-vl-120b-a12b` | `mistralai/mistral-large-4` | `2560` tokens, temp `0.4` | Análise direta de capturas de tela (`capture_screen`) via `image_url` |

---

## 3. Segurança e Blindagem de Credenciais

1. **Zero Exposição ao Renderer:** `window:get-config` devolve exclusivamente `hasNvidia: boolean` e os nomes configurados (`nvidiaDefaultModel`, `nvidiaFastModel`, `nvidiaHeavyModel`, `nvidiaStructuredModel`). A chave `NVIDIA_API_KEY` nunca sai do Processo Principal.
2. **Redação Estrita em `electron/log.ts`:** `LoggerService.refreshSecretPatterns()` inclui `NVIDIA_API_KEY`, e `LoggerService.redact()` aplica a regex `/\bnvapi-[A-Za-z0-9_-]+/g` substituindo por `nvapi-[REDACTED]`, além de `Bearer [REDACTED_TOKEN]`.
3. **Observabilidade em `runtime:status`:** `subsystems.llm.providers` reporta `nvidia: Boolean(process.env.NVIDIA_API_KEY?.trim())`.

---

## 4. Resiliência do Pipeline SSE (`nvidia:stream-start` & `streamFromNvidia`)

- **Quarentena de 10 minutos (`nvidiaModelQuarantine`):** Modelos com HTTP `404`, `429`, `5xx` ou timeout de inatividade entram em quarentena temporária e o loop rota automaticamente para o próximo candidato.
- **Fallback Automático sem Prefixo em HTTP 404:** Se um slug com prefixo (`nvidia/`, `moonshotai/`, `mistralai/`) retornar HTTP 404, o Main Process tenta automaticamente o mesmo slug sem prefixo antes de passar para o próximo modelo da lista.
- **Suporte MoE Reasoning + Supressão de `<think>`:** Chunks SSE contendo `delta.reasoning_content` renovam o timer de inatividade (15s) permitindo raciocínios profundos do `kimi-k3.1-pro` e `nemotron-3.5-super-vl-120b-a12b` sem abortar o stream, sendo emitidos apenas como `{ reasoning }` para telemetria. Todo bloco `<think>...</think>` é filtrado antes do `StreamSentenceSplitter` e do `TtsSink`.
- **Visão Multimodal Nativa:** Partes `{ inlineData }` de `capture_screen` são convertidas diretamente em `{ type: 'image_url', image_url: { url: 'data:...' } }` para os modelos multimodais NVIDIA NIM sem recorrer primeiro a provedores legados.
