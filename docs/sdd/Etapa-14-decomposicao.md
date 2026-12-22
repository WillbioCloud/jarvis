# Etapa 14 — Decomposição Técnica: Escuta Contínua 24/7, Consciência Social da Casa com Identificação em 2 Perguntas, Pocket TTS Local e Telemetria Limpa por Turno

## 1. Visão Geral

Na Etapa 14, o JARVIS consolida sua arquitetura de **consciência contínua e social 24/7** sem nenhuma dependência de Python (100% Node.js/TypeScript nativo no Electron Main e Renderer), protegendo rigorosamente o hardware **AMD Ryzen 5 5600GT com 8 GB de RAM DDR4** e a vida útil do **SSD** (zero gravação permanente de WAV/PCM em disco e funil anti-bloat com teto absoluto de 150 átomos).

---

## 2. Parte A — Kyutai Pocket TTS v2.0 Local + Telemetria Limpa em 1 Linha

1. **Cascata de Síntese Vocal de Baixa Latência (`electron/localTts.ts` & `src/services/ttsSink.ts`):**
   - **1º Pocket TTS Local (`pocket_tts`):** Conexão ao servidor C++/ONNX local compatível com OpenAI (`LOCAL_POCKET_TTS_URL`, padrão `http://127.0.0.1:8030/v1/audio/speech`) com clipe de referência `LOCAL_POCKET_TTS_VOICE` (`resources/voice/jarvis_prompt.wav`), detecção rápida de disponibilidade em `<= 1500ms` (com cache negativo curto para zero latência quando offline) e timeout de síntese de `5000ms` (ativo quando `PREFER_LOCAL_POCKET_TTS !== 'false'`).
   - **2º OpenRouter Fish Audio S2.1 Pro Free (`openrouter_s2_pro`):** Mantido com disjuntor inteligente (2min em 429/503, 60min em 401/402).
   - **3º Piper TTS Local (`piper_onnx`):** `resources/piper/piper.exe` + `jarvis_v2.onnx` / `jarvis.onnx`.
   - **4º Windows SAPI (`windows_sapi`):** Contingência nativa do Windows.
   - **XTTS-v2 permanece categoricamente bloqueado.**
   - Todos os provedores expõem `{ provider, latencyMs }` de ponta a ponta.

2. **Telemetria Unificada por Turno (`electron/log.ts`, `src/services/turnTelemetry.ts`, `src/services/geminiStream.ts`, `src/App.tsx`):**
   - Estrutura `TurnTelemetry` registrando `turnNumber`, `sttProvider`, `sttMs`, `llmProvider`, `llmModel`, `llmFirstTokenMs`, `ttsProvider`, `ttsMs`, `firstSpeechMs`, `speaker` e `speakerRole`.
   - Impressão de linha única consolidada por turno no `jarvis.log`:
     `[TURN #14] STT: groq-whisper (390ms) → LLM: nvidia/nemotron-3.5-super-vl-120b-a12b (640ms) → TTS: pocket-tts (95ms) | 1ª fala: 1.12s | Locutor: Ricardo (owner)`
   - Evento `jarvis:turn-telemetry` alimentando mini-rodapé discreto no HUD (`src/App.tsx`) via adições cirúrgicas.

---

## 3. Parte B — Escuta Contínua 24/7 com Divisão de STT e Guarda de RAM

1. **Divisão Inteligente do STT (`electron/ambientSttTracker.ts` & `electron/main.ts`):**
   - **Modo `active` (comando direto):** Prioriza **Groq Whisper Large v3** (`STT_ACTIVE_PREFER_GROQ !== 'false'` e `GROQ_API_KEY` presente) para máxima fidelidade em português $\rightarrow$ fallback **Parakeet TDT 0.6B v3 INT8 Local** $\rightarrow$ **Cloudflare Whisper**.
   - **Modo `ambient` (escuta 24/7):** Prioriza **100% Parakeet TDT 0.6B v3 INT8 Local** (custo zero e zero consumo de cotas de API), só acionando nuvem se `AMBIENT_ALLOW_CLOUD_FALLBACK === 'true'`.

2. **Guarda Automático de RAM com Histerese (`electron/hardwareMonitor.ts` & `src/services/wakeWordService.ts`):**
   - `shouldPausePassiveListening()` monitora o uso físico de RAM sem processos externos (`< 0.01ms`):
     - Ao atingir `>= 88%` de RAM (ex.: jogos ou compilação pesada nos 8 GB), pausa automaticamente a transcrição passiva de ambiente, preservando apenas o VAD leve / wake word.
     - Retoma automaticamente somente quando o uso de RAM cair abaixo de `80%`.

---

## 4. Parte C — Descoberta Acústica de Vozes & Sala de Espera Anti-TV em RAM

1. **Estimativa Acústica Sem LLM (`estimateVoiceCharacteristics` em `electron/speakerAuth.ts`):**
   - Extrai $F_0$ via autocorrelação normalizada (primeiro pico proeminente $\ge 85\%$ do máximo global, eliminando erros de sub-harmônico) + centroide espectral:
     - $F_0 \sim 85\text{–}165\text{ Hz} \rightarrow$ `'adulta_masculina'`
     - $F_0 \sim 165\text{–}255\text{ Hz} \rightarrow$ `'adulta_feminina'`
     - $F_0 > 255\text{ Hz} \rightarrow$ `'aguda_infantil_ou_jovem'`

2. **Sala de Espera em RAM com Filtro Anti-TV (`unknownVoiceClusters`):**
   - Vozes não cadastradas (`score < verifyThreshold`) permanecem exclusivamente em RAM (máx. `10` clusters, TTL `24h`, similaridade de fusão `cosine >= 0.78`), **jamais gravadas no SSD**.
   - **Regra Anti-TV/YouTube:** Um cluster só é promovido a `isRecurringHouseholdVoice = true` após acumular `>= 5` ocorrências espaçadas por mais de `30 minutos` (configurável em testes), emitindo resumo estruturado consolidado no nó único `bio_hipotese_vozes_casa`.

---

## 5. Parte D — Diálogo Social em 2 Perguntas & Hierarquia de Permissões

1. **Máquina de Estados `PendingSpeakerOnboarding` (`src/services/geminiStream.ts` & `electron/speakerAuth.ts`):**
   - Dispara exclusivamente quando `ownerEnrolled === true && verified === false && speaker === 'Desconhecido'` interpela diretamente o Jarvis:
     - **Pergunta 1 (`AWAITING_NAME`):** Guarda `originalQuery` + amostra #1 $\rightarrow$ *"Ainda não reconheço a sua voz. Com quem estou falando?"*
     - **Pergunta 2 (`AWAITING_RELATION`):** Extrai nome limpo + amostra #2 $\rightarrow$ *"Prazer, [Nome]. E [Nome] seria o quê do Ricardo?"*
     - **Conclusão:** Extrai relação, classifica `'family'` ou `'guest'`, funde as **3 amostras** via `speakerAuth.enrollMultipleSamples()`, registra nó fixado em `['Senhor', 'Relações', 'Família' | 'Visitantes', 'Nome (Relação)']`, confirma o cadastro e atende o `originalQuery` se permitido para o perfil.
   - **Travas de Escape:** Timeout de `25 segundos` ou intervenção vocal do próprio `owner` cancelam imediatamente o onboarding e limpam os buffers temporários em RAM.

2. **Hierarquia de Permissões (`electron/speakerPermissions.ts`, `electron/toolPolicy.ts`, `src/services/toolRegistry.ts`):**
   - `owner` (Ricardo): acesso irrestrito.
   - `family`: permitido conversa, horas, clima/pesquisa web, Spotify e recados/lembretes; bloqueado em Tato/arquivos, auditoria de projetos e exclusões.
   - `guest`: restrito a conversa geral, horas e recados/lembretes.

---

## 6. Parte E — Funil Anti-Bloat do SSD (`AmbientObservationBuffer`)

- Implementado em `src/services/memoryCompressor.ts` e reforçado em `electron/memory.ts`:
  - Retém no máximo `30` observações ambientes em RAM (TTL `1 hora`), rejeitando falas cotidianas banais via `SystemOneEngine`.
  - Consolida em lote a cada `10 minutos` ou `8` observações relevantes, mesclando com átomos existentes sem duplicar.
  - Teto rígido absoluto de **`150` átomos** em `jarvis_memory.json` (`< 2 MB`).
