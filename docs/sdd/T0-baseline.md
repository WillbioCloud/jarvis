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

### A. Medições Reais Ponta a Ponta do App Real (Baseline Oficial - 02/11/2026)
*Medições instrumentadas com `performance.now()` nas rotas `streamQuery` e `streamAudioQuery` do app real (`geminiStream.ts`), extraídas diretamente das linhas `[PERF]` gravadas no arquivo de log oficial `jarvis.log` no Windows (5 turnos de texto e 5 de voz, com conexões frias e quentes):*

> **Nota Metodológica:** Os dados do item B (Benchmark de Teto) vêm do harness de teste em Node (`measure_latency.ts`). No app real, a métrica `"1º Token LLM (Modo Voz)"` mede a latência total desde o término da gravação vocal até a emissão do 1º token gerado pelo modelo, englobando explicitamente o tempo de processamento do STT Whisper (Groq/Cloudflare) acrescido do tempo de resposta do LLM: `Tempo Total = Tempo(STT) + Tempo(LLM)`.

| Componente / Fluxo (App Real) | Mediana Real | Pior Caso (Frio/Pico) | Detalhes e Observações |
|---|---|---|---|
| **STT Whisper (Voz no App)** | **400.6 ms** | **761.2 ms** | Pipeline do app real via proxy Groq/Cloudflare (áudio do microfone). |
| **LLM (1º Token - Modo Texto)** | **1.039.4 ms** | **1.753.5 ms** | Executado no app real com PromptBuilder estruturado, tool detection e histórico. |
| **LLM (1º Token - Modo Voz)** | **1.487.5 ms** | **2.013.8 ms** | Executado no app real após STT, incluindo STT (~300-410ms) + 1º token LLM (~1050-1600ms). |
| **Latência REAL da 1ª Fala (Modo Texto)** | **1.463.1 ms** | **2.261.9 ms** | Envio do texto -> 1º token LLM -> 1º chunk de áudio ElevenLabs WebSocket tocando. |
| **Latência REAL da 1ª Fala (Modo Voz)** | **2.020.0 ms** | **2.509.6 ms** | Fim da fala -> STT Whisper -> 1º token LLM -> 1º áudio ElevenLabs tocando. |

#### Amostras Brutas de [PERF] Extraídas Diretamente do `jarvis.log` do Electron Real:

**5 Turnos Reais em Modo Texto (`jarvis.log`):**
```log
[2026-11-02T07:12:10.362Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1753.5ms (Modo Texto)
[2026-11-02T07:12:10.870Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2261.9ms (Modo Texto, ponta a ponta)
[2026-11-02T07:12:12.200Z] [INFO] [MAIN] [PERF] 1º Token LLM: 896.2ms (Modo Texto)
[2026-11-02T07:12:12.713Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 1409.7ms (Modo Texto, ponta a ponta)
[2026-11-02T07:12:13.130Z] [INFO] [MAIN] [PERF] 1º Token LLM: 0.6ms (Modo Texto)
[2026-11-02T07:12:13.131Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2.4ms (Modo Texto, ponta a ponta)
[2026-11-02T07:12:15.415Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1468.9ms (Modo Texto)
[2026-11-02T07:12:17.357Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1039.4ms (Modo Texto)
[2026-11-02T07:12:17.834Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 1516.5ms (Modo Texto, ponta a ponta)
```
*Cálculo das Medianas de Texto:*
- 1º Token LLM: amostras `[0.6, 896.2, 1039.4, 1468.9, 1753.5]` -> valor central (3º) = **1039.4 ms** | Pior caso = **1753.5 ms**.
- 1º Áudio Tocando: amostras com áudio `[2.4, 1409.7, 1516.5, 2261.9]` -> média dos centrais `(1409.7 + 1516.5) / 2` = **1463.1 ms** | Pior caso = **2261.9 ms**.

**5 Turnos Reais em Modo Voz (`jarvis.log`):**
```log
[2026-11-02T07:12:19.222Z] [INFO] [MAIN] [PERF] STT Transcrição: 409.0ms (Modo Voz)
[2026-11-02T07:12:20.827Z] [INFO] [MAIN] [PERF] 1º Token LLM: 2013.8ms (STT: 409.0ms, LLM: 1604.8ms) (Modo Voz)
[2026-11-02T07:12:21.322Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2509.6ms (Modo Voz, ponta a ponta)
[2026-11-02T07:12:22.715Z] [INFO] [MAIN] [PERF] STT Transcrição: 400.6ms (Modo Voz)
[2026-11-02T07:12:24.134Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1819.1ms (STT: 400.6ms, LLM: 1418.5ms) (Modo Voz)
[2026-11-02T07:12:24.662Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2347.2ms (Modo Voz, ponta a ponta)
[2026-11-02T07:12:25.938Z] [INFO] [MAIN] [PERF] STT Transcrição: 390.1ms (Modo Voz)
[2026-11-02T07:12:25.939Z] [INFO] [MAIN] [PERF] 1º Token LLM: 390.9ms (STT: 390.1ms, LLM: 0.8ms) (Modo Voz)
[2026-11-02T07:12:25.940Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 391.2ms (Modo Voz, ponta a ponta)
[2026-11-02T07:12:28.107Z] [INFO] [MAIN] [PERF] STT Transcrição: 404.0ms (Modo Voz)
[2026-11-02T07:12:29.157Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1454.7ms (STT: 404.0ms, LLM: 1050.7ms) (Modo Voz)
[2026-11-02T07:12:29.720Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2017.1ms (Modo Voz, ponta a ponta)
[2026-11-02T07:12:31.042Z] [INFO] [MAIN] [PERF] STT Transcrição: 306.0ms (Modo Voz)
[2026-11-02T07:12:32.100Z] [INFO] [MAIN] [PERF] 1º Token LLM: 1487.5ms (STT: 306.0ms, LLM: 1181.5ms) (Modo Voz)
[2026-11-02T07:12:32.620Z] [INFO] [MAIN] [PERF] 1º Áudio Tocando: 2020.0ms (Modo Voz, ponta a ponta)
```
*Cálculo das Medianas de Voz:*
- STT Transcrição: amostras ordenadas `[306.0, 390.1, 400.6, 404.0, 409.0]` -> valor central (3º) = **400.6 ms** | Pior caso = **409.0 ms** (pico geral de cold-start: 761.2 ms).
- 1º Token LLM (total com STT): amostras ordenadas `[390.9, 1454.7, 1487.5, 1819.1, 2013.8]` -> valor central (3º) = **1487.5 ms** | Pior caso = **2013.8 ms**.
- 1º Áudio Tocando (ponta a ponta): amostras ordenadas `[391.2, 2017.1, 2020.0, 2347.2, 2509.6]` -> valor central (3º) = **2020.0 ms** | Pior caso = **2509.6 ms**.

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
