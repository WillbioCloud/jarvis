# Etapa 10 — Decomposição Técnica e Arquitetura do Refactor do Pipeline & Protocolo de Sobrevivência Offline

## 1. Contexto e Motivação

O JARVIS foi concebido para entregar altíssima fidelidade e ultra-baixa latência no Windows. A máquina do Senhor é equipada com um processador **AMD Ryzen 5 5600GT (12 threads) e 8 GB de memória RAM DDR4** compartilhada com o vídeo integrado Radeon. 

Com cerca de ~7,4 GB de memória física utilizável pelo sistema operacional e um consumo médio de 5 a 6 GB entre navegador, IDE e processos essenciais, a máquina opera rotineiramente com margem livre de 1 a 2,5 GB. Modelos pesados como o **XTTS-v2** exigem mais de 4 GB de memória contígua em CPU/RAM, o que congelaria o computador instantaneamente.

A Etapa 10 resolve este desafio implementando uma **Arquitetura Híbrida Estrita (Nuvem Primária + Sobrevivência Local Leve)** unificada ao **Refatoramento T11 do Pipeline de Turno (`StreamSentenceSplitter` e `TtsSink`)**.

---

## 2. Matriz da Arquitetura Híbrida (Nuvem vs Local)

Os motores locais **NUNCA** substituem a nuvem em operação regular. Eles atuam exclusivamente como camada de contingência em caso de queda de internet, indisponibilidade ou esgotamento de cota:

| Sentido | Camada Primária (Nuvem) | Camada Secundária | Contingência Local Offline (8GB RAM Safe) |
| :--- | :--- | :--- | :--- |
| **Voz (TTS)** | 1º ElevenLabs WebSocket PCM 24kHz | 2º ElevenLabs REST / Fish Audio | **3º Piper TTS Nativo (`resources/piper/piper.exe`) com `jarvis_v2.onnx` (primário) e `jarvis.onnx` (backup)** -> 4º Windows SAPI |
| **Cérebro (LLM)** | 1º Apinex AI / Gemini 3.8 Flash | 2º Cloudflare Workers / OpenAI | **3º Ollama com `gemma4:e2b` (local)** |
| **Ouvido (STT)** | 1º Groq Whisper (ativo) / Cloudflare (ambient) | 2º Fallback recíproco Groq $\leftrightarrow$ Cloudflare | **3º whisper.cpp local na porta 8081 (timeout de 1000ms com falha tolerante e graciosa)** |

### Proteção Sagrada de Hardware: Bloqueio do XTTS-v2
O carregamento de `xtts_v2` é expressamente vetado em `electron/localTts.ts`. Qualquer requisição especificando XTTS-v2 é rejeitada imediatamente com alerta de preservação da integridade da máquina de 8GB.

---

## 3. Componentes Implementados

### A. Monitor de Hardware e Alerta Proativo (`electron/hardwareMonitor.ts`)
- **Métricas Reais e Sem Bloqueio:**
  - RAM física via `os.totalmem()` e `os.freemem()`.
  - CPU: identificação exata do processador (AMD Ryzen 5 5600GT) e contagem de núcleos.
  - Disco: medição nativa de blocos via `fs.statfsSync('C:')` em $< 0.1\text{ ms}$.
  - Processos Pesados: consulta assíncrona agrupada por nome (`Get-Process | Group-Object`) com cache inteligente de 5 segundos.
- **Avaliação de Impacto (`evaluateOfflineSurvivalImpact`):**
  - Identifica restrição se $\text{RAM Total} \le 8.5\text{ GB}$ ou $\text{Uso} \ge 70\%$ ou $\text{RAM Livre} < 2.5\text{ GB}$.
  - Emite diagnóstico recomendando fechar janelas pesadas identificadas (ex: Chrome, Antigravity IDE) para resguardar os motores locais.
- **Alerta Proativo de Queda de Conexão (`checkConnectivityAndNotify`):**
  - Ao entrar em modo offline, emite o evento `network:offline-survival-mode` (cooldown de 60s) e avisa o Senhor verbalmente e no painel HUD.
- **Ferramenta `get_hardware_status` no `ToolRegistry`:**
  - Permite consulta direta por voz: *"Jarvis, como está o uso de memória e CPU do meu PC?"*.

### B. Síntese Local de Contingência (`electron/localTts.ts`)
- Execução do binário `resources/piper/piper.exe` com `cwd` apontando para o diretório do binário, viabilizando o carregamento das DLLs `espeak-ng.dll` e dados de voz.
- Resolução em cascata:
  1. `resources/piper/voices/jarvis_v2.onnx` (Primário).
  2. `resources/piper/voices/jarvis.onnx` (Backup).
- **Codificação UTF-8 via `stdin`:** O texto é transmitido via `Buffer.from(text + '\n', 'utf8')` e `stdin.end()`, assegurando 100% da acentuação correta no português brasileiro sem corrupção de codepage.
- Fallback para **Windows SAPI** via PowerShell `System.Speech.Synthesis.SpeechSynthesizer` caso o Piper não esteja disponível.

### C. Ouvido de Contingência Não-Bloqueante (`electron/localStt.ts`)
- Função `tryLocalWhisperStt(audioBuffer)` conectando em `http://127.0.0.1:8081/inference` com timeout rígido de 1000ms.
- Falha tolerante e graciosa caso a porta 8081 esteja fechada (`ECONNREFUSED` ou timeout), devolvendo `{ success: false, skipped: true, reason: 'local_whisper_offline' }` sem lançar exceções e sem interromper o loop de áudio.

### D. Refactor T11 — `StreamSentenceSplitter` & `TtsSink`
- **`StreamSentenceSplitter` (`src/services/streamSplitter.ts`):**
  - Extrai a lógica de divisão em tempo real de sentenças durante o streaming de tokens.
  - Retém blocos de código markdown abertos (```` ``` ````) e tags `<tool` ou `[[ACTION:` abertas, emitindo imediatamente a prosa que as antecede ao TTS.
  - Elimina duplicação massiva entre `streamQuery`, `streamAudioQuery` e `executeReactStep2`.
- **`TtsSink` (`src/services/ttsSink.ts`):**
  - Centraliza a sanitização fonética (`sanitizeForTts`): valores monetários `R$`, horários `HH:MM`, números extensos e substituição de blocos de código por resumo elegante.
  - Unifica a cascata de reprodução (ElevenLabs REST $\rightarrow$ Fish Audio $\rightarrow$ Piper ONNX $\rightarrow$ Windows SAPI).

---

## 4. Portão de Homologação (36 Suítes)

A suíte `docs/sdd/test_stage10_refactor_and_offline_survival.ts` valida:
1. Hierarquia de Provedores (Nuvem primária, local em fallback).
2. Piper TTS nativo com envio UTF-8 via `stdin`, resolução cascateada de vozes e veto estrito ao `xtts_v2`.
3. Falha graciosa do `whisper.cpp` não instalado na porta 8081 em $< 1200\text{ ms}$.
4. Monitoramento de hardware (RAM, CPU, Disco, Processos) e emissão de alerta proativo de queda de conexão.
5. Refactor T11 (`StreamSentenceSplitter` e `TtsSink`) com retenção de tags e cercas de código.
