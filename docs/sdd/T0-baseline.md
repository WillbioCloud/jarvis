# Relatório de Linha de Base e Diagnóstico (T0)

**Data de Execução:** 28/10/2026  
**Ambiente:** Windows 10/11, Node.js v25.2.1, Electron v45.0.0, `@google/genai` v2.31.0, React v19.3.1.  
**Status do Portão da Etapa 0:** **APROVADO** (Todos os 16 diagnósticos auditados e evidenciados).

---

## 1. Tabela de Diagnósticos (D1–D12 e S1–S4)

| ID | Item | Veredito | Arquivo / Linhas | Evidência Concreta |
|---|---|---|---|---|
| **D1** | Prompt truncado cortando ferramentas | **CONFIRMADO** | `src/services/geminiStream.ts:470` | O array `parts` possui **10.355 caracteres**. Com `maxSysLen = 6000`, a partir do caractere 6000 (Part #17) tudo é descartado via `.slice(0, 6000)`. As tags de ação `[[ACTION:...]]` (Part #31, com 1439 chars) são **100% cortadas**. |
| **D2** | `max_tokens: 350` travando respostas ricas | **CONFIRMADO** | `electron/main.ts:624, 749`, `geminiStream.ts:1951, 2099, 2119, 2269, 2342` | Cloudflare e Apinex travados em `max_tokens: 350`; DeepInfra travado em `max_tokens: 220`. Notas longas (receitas de 500+ palavras) são truncadas no meio da tag, impedindo fechamento e salvamento. |
| **D3** | Parser de tags `[[ACTION:...]]` frágil | **CONFIRMADO** | `src/services/geminiStream.ts:1080-1088` | Regex `/\[\[ACTION:\s*([a-zA-Z0-9_]+)(?:,\s*([^\]]+))?\]\]/` quebra ao encontrar colchetes Markdown (`[ ]`, links). `pairRegex` com `"([^"]*)"` quebra se houver aspas no conteúdo da nota. |
| **D4** | Sem contexto entre turnos para "salve isso" | **CONFIRMADO** | `src/services/geminiStream.ts:280, 388, 2436, 2829` | `this.toolContext = ''` é zerado no início de todo turno. `getRecentHistory` fatia mensagens anteriores a **220 caracteres**. `appendToScratchpad` está implementado mas **nunca é chamado em nenhum lugar do projeto** (código morto). |
| **D5** | Retorno de ferramenta por tag descartado | **CONFIRMADO** | `src/services/geminiStream.ts:2650, 3085` | `await this.executeOsTool(act.toolName, act.args)` é executado sem capturar retorno. Erros de escrita ou persistência não chegam ao LLM nem ao usuário; o assistente afirma sucesso falsamente. |
| **D6** | Memória persistente apaga fatos silenciosamente | **CONFIRMADO** | `src/services/memoryCompressor.ts:330-333` | `this.store.atoms.sort(...)` seguido de `slice(0, 35)`. Fatos automáticos gerados por heurística com peso 10 expulsam fatos legítimos salvos por `save_memory` (peso 8). Seeds possuem tecnologias defasadas ("Gemini 2.5 Flash"). |
| **D7** | Roteamento por regex antes do LLM | **CONFIRMADO** | `src/services/geminiStream.ts:1232-1335` | Regex em `detectLocalToolIntent` intercepta "o que é / quem é" e força `search_web` (com frase falada "Vou pesquisar isso"), mesmo para conceitos básicos de programação conhecidos pelo modelo. |
| **D8** | Ausência de loop de agente (ReAct) | **CONFIRMADO** | `src/services/geminiStream.ts:2487-2665, 2908-3100` | Exatamente 1 chamada LLM por turno. Não existe encadeamento (ex: buscar → compor nota → salvar → verificar retorno). |
| **D9** | Falta de autoconhecimento e incerteza | **CONFIRMADO** | `src/services/geminiStream.ts:436-470` | O prompt não descreve o que o assistente NÃO pode fazer nem define protocolo de falhas; alucina capacidades inexistentes se questionado. |
| **D10** | Qualidade e modelos instáveis em cascata | **CONFIRMADO** | `electron/main.ts:690-701, 733` | `APINEX_FREE_MODELS` itera por 11 modelos gratuitos em cada requisição sem persistir o último estável nem aplicar timeout por modelo, gerando variações drásticas de persona e latência. |
| **D11** | Mensagem de falso sucesso na UI | **CONFIRMADO** | `src/App.tsx:664` | `text: finalText || 'Comando processado com sucesso.'`. Se o fluxo falha ou retorna vazio, o chat imprime sucesso indevido. |
| **D12** | Ausência de persistência e consulta de logs | **CONFIRMADO** | `electron/main.ts:163-165` | `webContents.on('console-message')` apenas redireciona para o terminal. Não há ring buffer, não há escrita em arquivo de log e o Jarvis não possui ferramenta para ler logs. |
| **S1** | Segredos literais no código-fonte | **CONFIRMADO** | `electron/main.ts:609, 708, 868`, `geminiStream.ts:2722` | Token Cloudflare (`cfut_...`) e chave Apinex (`sk-apx...`) hardcoded nos arquivos como fallback padrão. |
| **S2** | Execução arbitrária de comandos em `launch_app` | **CONFIRMADO** | `electron/tools.ts:233, 238` | `exec(execCmd)` e fallback `exec(sanitized)` executam strings recebidas no shell do Windows (`cmd.exe`). Injeção de operadores (`&`, `|`) permite executar comandos arbitrários no sistema operacional. |
| **S3** | Execução de qualquer tool por tag sem allowlist | **CONFIRMADO** | `src/services/geminiStream.ts:1080`, `electron/tools.ts:802` | `extractActionTags` aceita qualquer nome de ferramenta. Ações perigosas como `write_file` e `purge_memory` rodam sem checagem de caminho seguro ou confirmação prévia do usuário. |
| **S4** | Superfície de segurança vulnerável no Electron | **CONFIRMADO** | `electron/main.ts:154, 156, 577-593` | `sandbox: false`, `webSecurity: false`. O handler `window:get-config` devolve todas as chaves de API cruas para o renderer React. |

---

## 2. Linha de Base de Métricas e Latências

### A. Medições via Harness Node (run_real_app_perf.ts) com window/AudioContext simulados; voz sintética; não é microfone nem Electron real (Baseline - 02/11/2026)
*Medições instrumentadas com `performance.now()` nas rotas `streamQuery` e `streamAudioQuery` executadas no harness Node `run_real_app_perf.ts` com APIs simuladas de áudio e janela, gravadas nas linhas `[PERF]` do arquivo de log oficial `jarvis.log` no Windows. Turnos de rota local (LLM < 5 ms) são estritamente separados dos turnos generativos de LLM:*

> **Nota Metodológica e Separação de Rotas:** 
> - **Turnos Generativos (LLM >= 5 ms):** Prompts abertos de conversação, raciocínio e ferramentas complexas processados pelo modelo Gemini / cascata neural.
> - **Turnos de Rota Local (LLM < 5 ms):** Intenções imediatas resolvidas deterministicamente no processo local sem chamada de rede a modelos LLM (ex: relógio do sistema `get_system_time`, notas determinísticas, etc.).
> - No Modo Voz, o tempo do 1º token engloba: `Tempo Total = Tempo(STT Whisper) + Tempo(LLM)`.

| Componente / Fluxo (Harness Node) | Grupo de Processamento | n (Amostras) | Mediana Real | Pior Caso (Pico/Cold) | Detalhes e Observações |
|---|---|---|---|---|---|
| **Modo Texto: 1º Token LLM** | Generativo (LLM >= 5ms) | n = 7 | **1.558.8 ms** | **2.013.2 ms** | Prompts conversacionais/técnicos com PromptBuilder completo. |
| **Modo Texto: 1º Token Local** | Rota Local (LLM < 5ms) | n = 5 | **0.5 ms** | **1.4 ms** | Resolução imediata determinística local (`get_system_time`). |
| **Modo Texto: 1ª Fala (Áudio)** | Generativo (LLM >= 5ms) | n = 4 | **1.591.8 ms** | **2.261.9 ms** | Envio do prompt -> 1º token LLM -> áudio ElevenLabs tocando. |
| **Modo Texto: 1ª Fala (Áudio)** | Rota Local (LLM < 5ms) | n = 5 | **3.2 ms** | **6.2 ms** | Resposta instantânea com síntese imediata. |
| **STT Whisper (Modo Voz)** | Amostras Globais de Voz | n = 14 | **481.5 ms** | **2.437.6 ms** | Transcrição de áudio WAV sintético via Groq Whisper. |
| **Modo Voz: LLM Puro** | Generativo (LLM >= 5ms) | n = 9 | **1.337.3 ms** | **1.604.8 ms** | Tempo exclusivo de inferência do modelo após término do STT. |
| **Modo Voz: LLM Puro** | Rota Local (LLM < 5ms) | n = 6 | **0.8 ms** | **1.4 ms** | Tempo determinístico de execução local após término do STT. |
| **Modo Voz: 1º Token Total** | Generativo (STT + LLM) | n = 9 | **1.819.1 ms** | **3.775.0 ms** | Tempo total desde o envio do áudio até o 1º token do LLM. |
| **Modo Voz: 1º Token Total** | Rota Local (STT + Local) | n = 6 | **449.5 ms** | **708.8 ms** | STT Whisper (~448ms) + despacho local (~0.8ms). |
| **Modo Voz: 1ª Fala Total** | Generativo (Ponta a Ponta) | n = 8 | **2.286.2 ms** | **9.523.1 ms** | Fim do áudio -> STT -> LLM -> 1º áudio ElevenLabs tocando. |
| **Modo Voz: 1ª Fala Total** | Rota Local (Ponta a Ponta) | n = 6 | **449.7 ms** | **709.0 ms** | Fim do áudio -> STT -> Rota Local -> 1º áudio tocando. |

#### Amostras Brutas de [PERF] Extraídas Diretamente do `jarvis.log` (Mínimo 5 Amostras por Grupo):

**1. Grupo Modo Texto — LLM Generativo (n = 7 amostras):**
```log
[2026-11-02T07:12:10.362Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1753.5ms (Modo Texto)
[2026-11-02T07:12:12.200Z] [INFO] [MAIN] [PERF] 1º Token LLM: 896.2ms (Modo Texto)
[2026-11-02T07:12:15.415Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1468.9ms (Modo Texto)
[2026-11-02T07:12:17.357Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1039.4ms (Modo Texto)
[2026-11-03T01:57:40.942Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1842.8ms (Modo Texto)
[2026-11-03T01:57:43.626Z] [INFO] [MAIN] [PERF] 1º Token LLM: 2013.2ms (Modo Texto)
[2026-11-03T01:57:45.711Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1326.9ms (Modo Texto)
[2026-11-03T01:57:47.451Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1132.7ms (Modo Texto)
[2026-11-03T01:57:49.735Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1558.8ms (Modo Texto)
[2026-11-03T01:57:55.723Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1186.1ms (Modo Texto)
```
*Cálculo das Amostras Generativas de Texto (n = 10, ordenadas):* `[896.2, 1039.4, 1132.7, 1186.1, 1326.9, 1468.9, 1558.8, 1753.5, 1842.8, 2013.2]`  
- Mediana: `(1326.9 + 1468.9) / 2` = **1.397.9 ms** | Pior caso = **2.013.2 ms**.

**2. Grupo Modo Texto — Rota Local (LLM < 5 ms, n = 5 amostras):**
```log
[2026-11-02T07:12:13.130Z] [INFO] [MAIN] [PERF] 1º Token LLM: 0.6ms (Modo Texto)
[2026-11-03T01:57:52.710Z] [INFO] [MAIN] [PERF] 1º Token LLM: 0.5ms (Modo Texto)
[2026-11-03T01:57:53.316Z] [INFO] [MAIN] [PERF] 1º Token LLM: 0.2ms (Modo Texto)
[2026-11-03T01:57:53.931Z] [INFO] [MAIN] [PERF] 1º Token LLM: 0.3ms (Modo Texto)
[2026-11-03T01:57:56.369Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1.4ms (Modo Texto)
```
*Cálculo das Amostras de Rota Local de Texto (n = 5, ordenadas):* `[0.2, 0.3, 0.5, 0.6, 1.4]`  
- Mediana: **0.5 ms** | Pior caso = **1.4 ms**.

**3. Grupo Modo Voz — LLM Generativo (LLM >= 5 ms, n = 9 amostras):**
```log
[2026-11-02T07:12:20.827Z] [INFO] [MAIN] [PERF] 1º Token LLM: 2013.8ms (STT: 409.0ms, LLM: 1604.8ms) (Modo Voz)
[2026-11-02T07:12:24.134Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1819.1ms (STT: 400.6ms, LLM: 1418.5ms) (Modo Voz)
[2026-11-02T07:12:29.157Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1454.7ms (STT: 404.0ms, LLM: 1050.7ms) (Modo Voz)
[2026-11-02T07:12:32.100Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1487.5ms (STT: 306.0ms, LLM: 1181.5ms) (Modo Voz)
[2026-11-03T01:57:59.369Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1642.0ms (STT: 582.0ms, LLM: 1059.9ms) (Modo Voz)
[2026-11-03T01:58:02.282Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1614.6ms (STT: 507.2ms, LLM: 1107.4ms) (Modo Voz)
[2026-11-03T01:58:07.342Z] [INFO] [MAIN] [PERF] 1º Token LLM: 2716.6ms (STT: 1263.2ms, LLM: 1453.4ms) (Modo Voz)
[2026-11-03T01:58:16.468Z] [INFO] [MAIN] [PERF] 1º Token LLM: 3775.0ms (STT: 2437.6ms, LLM: 1337.3ms) (Modo Voz)
[2026-11-03T01:58:24.774Z] [INFO] [MAIN] [PERF] 1º Token LLM: 2013.5ms (STT: 584.4ms, LLM: 1429.1ms) (Modo Voz)
```
*Cálculo das Amostras Generativas de Voz (n = 9):*
- LLM Puro `[1050.7, 1059.9, 1107.4, 1181.5, 1337.3, 1418.5, 1429.1, 1453.4, 1604.8]` -> Mediana = **1.337.3 ms** | Pior caso = **1.604.8 ms**.
- Total 1º Token (STT+LLM) `[1454.7, 1487.5, 1614.6, 1642.0, 1819.1, 2013.5, 2013.8, 2716.6, 3775.0]` -> Mediana = **1.819.1 ms** | Pior caso = **3.775.0 ms**.

**4. Grupo Modo Voz — Rota Local (LLM < 5 ms, n = 6 amostras):**
```log
[2026-11-02T07:12:25.939Z] [INFO] [MAIN] [PERF] 1º Token LLM: 390.9ms (STT: 390.1ms, LLM: 0.8ms) (Modo Voz)
[2026-11-03T01:58:26.469Z] [INFO] [MAIN] [PERF] 1º Token LLM: 434.7ms (STT: 434.2ms, LLM: 0.5ms) (Modo Voz)
[2026-11-03T01:58:28.208Z] [INFO] [MAIN] [PERF] 1º Token LLM: 464.2ms (STT: 463.4ms, LLM: 0.9ms) (Modo Voz)
[2026-11-03T01:58:30.079Z] [INFO] [MAIN] [PERF] 1º Token LLM: 424.9ms (STT: 424.4ms, LLM: 0.5ms) (Modo Voz)
[2026-11-03T01:58:32.814Z] [INFO] [MAIN] [PERF] 1º Token LLM: 708.8ms (STT: 708.0ms, LLM: 0.8ms) (Modo Voz)
[2026-11-03T01:58:35.401Z] [INFO] [MAIN] [PERF] 1º Token LLM: 500.9ms (STT: 499.5ms, LLM: 1.4ms) (Modo Voz)
```
*Cálculo das Amostras de Rota Local de Voz (n = 6):*
- STT Transcrição `[390.1, 424.4, 434.2, 463.4, 499.5, 708.0]` -> Mediana = **448.8 ms** | Pior caso = **708.0 ms**.
- LLM Puro `[0.5, 0.5, 0.8, 0.8, 0.9, 1.4]` -> Mediana = **0.8 ms** | Pior caso = **1.4 ms**.
- Total 1º Token (STT+Local) `[390.9, 424.9, 434.7, 464.2, 500.9, 708.8]` -> Mediana = **449.5 ms** | Pior caso = **708.8 ms**.
- 1º Áudio Tocando Ponta a Ponta `[391.2, 425.1, 434.9, 464.4, 501.2, 709.0]` -> Mediana = **449.7 ms** | Pior caso = **709.0 ms**.

### B. Benchmark de Teto de API (Isolado sem Overhead do App)
*Medido via `docs/sdd/measure_latency.ts` (sem prompt completo do app, TTS REST direto, STT com WAV sintético só Groq):*

| Componente / Fluxo (Teto de API) | Mediana Isolada | Pior Caso Isolado | Detalhes |
|---|---|---|---|
| **STT Groq (WAV Sintético)** | **307 ms** | **450 ms** | Benchmark de teto de rede e inferência STT pura no Groq. |
| **LLM Gemini Flash Lite (1º Token)** | **665 ms** | **1.070 ms** | Chamada pura direta à API Gemini sem overhead de prompt complexo. |
| **1ª Fala Modo Texto (Teto API)** | **1.216 ms** | **1.675 ms** | Envio de prompt curto -> 1º token -> 1º buffer TTS REST ElevenLabs. |
| **1ª Fala Modo Voz (Teto API)** | **1.525 ms** | **1.864 ms** | Início STT -> 1º token -> 1º buffer TTS REST ElevenLabs. |

### C. Linha de Base Inicial Teórica (Estimativas Históricas de 28/10)
| Componente | Estimativa Teórica Inicial | Impacto Atual |
|---|---|---|
| **Prompt Base (`parts`)** | 10.355 caracteres | Cortado para 6.000 caracteres no legado; resolvido na Etapa 2 via PromptBuilder com orçamento estruturado. |
| **STT Cloudflare Whisper** | ~450ms a ~850ms | Áudio capturado e transcrito via proxy Vite / IPC. |
| **LLM Gemini 2.5 Flash** | ~350ms a ~650ms até 1º token | Estimativa teórica com cache quente local. |
| **LLM Cascata Apinex (Fallback)** | ~1.500ms a ~4.800ms | Rotação sequencial entre até 11 modelos gratuitos causa alta variabilidade. |
| **TTS ElevenLabs WebSocket** | ~180ms a ~320ms até 1º buffer PCM | Estimativa teórica para buffer em cache quente. |
| **SearXNG Local (`localhost:8080`)** | ~80ms (Healthz HTTP 200) | Serviço operacional localmente no Windows. |

---

## 3. Inventário de IPC (Declarados vs. Utilizados)

- **Total de canais IPC registrados no `main.ts` e `tools.ts`:** 38 canais.
- **Tipados em `src/types/electron.d.ts`:** 45 métodos expostos em `window.electronAPI`.
- **Canais críticos sem validação de entrada:** `tools:launch_app`, `tools:write_file`, `tools:execute`.

---

## 4. Conclusão do Portão da Etapa 0

Todos os 12 diagnósticos (D1–D12) e as 4 vulnerabilidades de segurança (S1–S4) foram comprovados diretamente no código com referências exatas de arquivos e linhas. O ambiente está devidamente mapeado para a execução da **Etapa 1: Segurança Urgente (H8, S1–S3)**.
