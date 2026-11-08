# SDD Etapa 5.5 — Biometria Vocal (ECAPA-TDNN) & Motor Sistema 1 Local (LAYA)

> **Contexto Arquitetural:** Extensão inserida entre a **Etapa 5 (ToolRegistry Unificado)** e a **Etapa 6 (Persona Modular)**.  
> **Ambiente Alvo:** 100% Nativo em Electron Main Process (Node.js + TypeScript) via `onnxruntime-node` com fallback matemático determinístico em TS puro. **Zero dependência de Python.**  
> **Status da Etapa 5:** Concluída (40 ferramentas no `toolRegistry.ts`, matriz de risco e confirmação vocal operacionais).

---

## 1. OBJETIVOS DA ETAPA 5.5

1. **Biometria Vocal Local (ECAPA-TDNN em ONNX com Fallback TS Espectral):**
   - Identificar matematicamente o locutor (Speaker Verification / Identification) a partir do buffer WAV 16kHz Mono antes ou em paralelo ao STT.
   - Proteger o Sentinela 24/7 (`wakeWordService.ts`) e a Escuta Ativa contra falsos disparos vindos de TV, vídeos do YouTube ou vozes de terceiros.
   - Bloquear automaticamente ferramentas de risco (`write_destructive`, `privacy`, `system`) se a voz não pertencer ao perfil biométrico do Senhor (`authorized: false`), mesmo que alguém diga "sim, confirmo".
   - Permitir cadastro (enrollment) de múltiplos perfis de voz (ex.: "Senhor", "Visitante") salvos atomicamente em `userData/jarvis_voiceprints.json`.

2. **Motor de Decisão "Sistema 1" Local (LAYA / ModernBERT em ONNX com Fallback Semântico):**
   - Substituir o roteamento frágil por expressões regulares (`detectLocalToolIntent` — diagnóstico **D7** do SDD v2) por um classificador neural discriminativo ultrarrápido (< 35 ms em CPU) inspirado na arquitetura Jev (`/v1/systemone`).
   - Operar com três primitivos determinísticos:
     - `Noul(state, question)` → Probabilidade booleana calibrada (`{ yes: number, no: number }`) para confirmação vocal, intenção de salvamento (`hasSaveIntent`) e filtro de dúvida ambiente.
     - `Choice(state, options)` → Distribuição de probabilidade sobre as ferramentas do `ToolRegistry` + rota `'chat_llm'`.
     - `Score(state, rubric)` → Grau de confiança para decidir entre execução direta (fast-path) vs. delegação ao LLM (Sistema 2).
   - **Zero gasto de cota de API** para triagem de ferramentas, eliminando chamadas desnecessárias ao Gemini/Apinex/Cloudflare quando a intenção é uma ação local direta.

---

## 2. ARQUITETURA TÉCNICA (100% NODE.JS / ELECTRON MAIN)

```
[ Áudio Capturado (WAV 16kHz Mono) ]
│
▼
┌──────────────────────────────────────────────────────────┐
│ 1. electron/speakerAuth.ts (ECAPA-TDNN ONNX / Fallback)   │ ~15-25 ms (CPU)
│ - Extrai Log-Mel Spectrogram (80 bandas) em TypeScript   │
│ - Gera embedding L2-normalizado (192 dimensões)          │
│ - Compara Cosine Similarity com jarvis_voiceprints.json  │
└────────────────────────┬─────────────────────────────────┘
                         │ { verified: true, speaker: "Senhor", score: 0.89 }
                         ▼
┌──────────────────────────────────────────────────────────┐
│ 2. STT (Groq Whisper / Cloudflare Whisper)               │ ~300-450 ms
│ - Transcreve anexando metadados de biometria vocal       │
└────────────────────────┬─────────────────────────────────┘
                         │ Texto: "apaga essa nota antiga" + speakerVerification
                         ▼
┌──────────────────────────────────────────────────────────┐
│ 3. electron/systemOne.ts (LAYA ModernBERT / Fallback)     │ ~25-35 ms (CPU)
│ - Primitivos: Choice(), Noul(), Score()                  │
│ - Distingue conceito estável (chat_llm) vs tempo real   │
│ - Resolve diagnóstico D7 com precisão determinística     │
└────────────────────────┬─────────────────────────────────┘
                         │
         ┌───────────────┴───────────────┐
         ▼ (Confiança >= 0.85)           ▼ (Conversa aberta / Raciocínio)
┌────────────────────────────────┐ ┌────────────────────────────────┐
│ [ ToolRegistry.execute() ]     │ │ [ LLM Stream (Gemini / Apinex) ]│
│ - Verifica risco e biometria   │ │ - Recebe contexto e locutor    │
│ - Bloqueia BIOMETRIC_MISMATCH  │ │ - Gera resposta conversacional │
└────────────────────────────────┘ └────────────────────────────────┘
```

---

## 3. ESPECIFICAÇÃO DOS MÓDULOS

### 3.1 Módulo 1: `electron/speakerAuth.ts` (Biometria ECAPA-TDNN)

- **Modelo ONNX:** `electron/assets/models/ecapa_tdnn_int8.onnx` (~18 MB).
- **Pré-processamento e Fallback Acústico em TS (`extractMelFeatures`):**
  - Recebe o buffer WAV 16kHz Mono.
  - Aplica janela de Hamming (25ms = 400 amostras, salto de 10ms = 160 amostras) e banco de filtros Mel para extrair 80 coeficientes espectrais.
  - Gera embedding de 192 dimensões L2-normalizado (norma Euclidiana = 1.0).
- **Persistência (`userData/jarvis_voiceprints.json`):**
  - Escrita atômica com `.tmp` + `renameSync` e quarentena de arquivos corrompidos (`jarvis_voiceprints.corrupt-<timestamp>.json`).
  - Estrutura:
    ```typescript
    export interface VoiceprintProfile {
      id: string;              // ex: 'owner', 'guest_1'
      name: string;            // ex: 'Senhor', 'Visitante'
      role: 'owner' | 'guest';
      centroid: number[];      // Vetor médio L2-normalizado de 192 floats
      samplesCount: number;    // Quantidade de amostras fundidas no centroide
      updatedAt: number;
    }
    ```
- **Regras de Segurança Biométrica:**
  - **Threshold de Verificação (`SPEAKER_VERIFY_THRESHOLD`):** `0.78`.
  - **Modo Bootstrap:** Se não houver perfil `'owner'`, `ownerEnrolled === false`.
  - **Proteção de Ferramentas Críticas:** Ferramentas com `risk: 'write_destructive'` exigem `verified === true` se `ownerEnrolled === true`. Violação resulta em erro `BIOMETRIC_MISMATCH`.

### 3.2 Módulo 2: `electron/systemOne.ts` (Motor Sistema 1 — LAYA)

- **Operadores Jev:**
  - `Noul(state, question, threshold?)`: Retorna `{ yes, no, verdict, latencyMs }`.
  - `Choice(state, choices)`: Retorna `{ topChoice, confidence, probabilities, latencyMs }`.
  - `Score(state, rubric)`: Retorna `{ score, latencyMs }`.
- **Resolução do Diagnóstico D7:**
  - `decideToolRoute(query, context)`:
    - Perguntas técnicas/conceituais ("o que é um closure em JS?", "como funciona recursão?") retornam `route: 'chat_llm'` e `needsWebSearch: false`.
    - Consultas factuais em tempo real ("cotação do dólar hoje", "notícias de agora") retornam `route: 'search_web'` e `needsWebSearch: true`.

### 3.3 Novas Ferramentas no ToolRegistry (`src/services/toolRegistry.ts`)
1. `enroll_voice`: Cadastra ou atualiza o perfil biométrico do Senhor com o último áudio recebido.
2. `verify_voice_status`: Retorna o status biométrico, perfil ativo e score do último comando.
3. `reset_voiceprint`: Remove os perfis cadastrados (exige confirmação vocal, risco `write_destructive`).

### 3.4 Observabilidade e Runtime Status
`runtime:status` expandido com seções dedicadas para `biometrics` e `systemOne`, e diagnósticos refinados em `electron/log.ts`.

---

## 4. CRITÉRIOS DE ACEITE DO PORTÃO (ETAPA 5.5)
- [ ] `npm run typecheck` passa com 0 erros nos 3 configs (`tsconfig.json`, `tsconfig.electron.json`, `tsconfig.test.json`).
- [ ] `electron/speakerAuth.ts` extrai embeddings consistentes: amostras do mesmo locutor com cosine similarity >= 0.80; locutores distintos com similaridade < 0.60.
- [ ] Quarentena de `jarvis_voiceprints.json` corrompido funciona sem crash e com escrita atômica.
- [ ] Ferramenta destrutiva (`purge_memory` / `write_file`) invocada por voz com `speakerVerified: false` (quando `owner` está cadastrado) é bloqueada imediatamente com `errorCode: 'BIOMETRIC_MISMATCH'`.
- [ ] `electron/systemOne.ts` resolve os operadores `Noul`, `Choice` e `Score` em < 50 ms na CPU.
- [ ] Diagnóstico D7 corrigido: "o que é um closure em JS?" não dispara `search_web` no roteador local; "qual a cotação do dólar agora?" dispara `search_web`.
- [ ] Todas as suítes passam 100% no `npm test` sem requisições externas obrigatórias.
