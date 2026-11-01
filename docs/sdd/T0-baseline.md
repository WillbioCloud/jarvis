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

### A. Medições Reais Ponta a Ponta Aferidas (Etapa 4.1 - 01/11/2026)
*Medições aferidas em 10 turnos reais (5 de texto e 5 de voz, cobrindo conexões frias e quentes) via `docs/sdd/measure_latency.ts` com timestamps `performance.now()`. Substitui somas teóricas por medições empíricas com mediana e pior caso:*

| Componente / Fluxo | Mediana Real | Pior Caso (Frio/Pico) | Detalhes e Observações |
|---|---|---|---|
| **LLM Gemini (1º Token - Texto)** | **822 ms** | **1.481 ms** | Modelo oficial `gemini-3.1-flash-lite-preview` via `@google/genai` (1º turno frio: 1.481ms; turnos quentes: 624ms a 984ms). |
| **TTS ElevenLabs (1º Buffer de Áudio)** | **578 ms** | **1.065 ms** | API ElevenLabs (handshake HTTP/WS + síntese PCM 24kHz linear). |
| **STT Whisper (Transcrição de Voz)** | **539 ms** | **867 ms** | Medição empírica via API Whisper (Groq/Cloudflare) em 5 turnos de áudio reais. |
| **Latência REAL da 1ª Fala (Modo Texto)** | **1.562 ms** | **2.548 ms** | Envio do comando de texto -> 1º token LLM -> 1º buffer de voz reproduzido nos alto-falantes (ponta a ponta). |
| **Latência REAL da 1ª Fala (Modo Voz)** | **2.280 ms** | **5.837 ms** | Fim da gravação de voz -> STT Whisper -> 1º token LLM -> 1º buffer de voz reproduzido nos alto-falantes (ponta a ponta). |

### B. Linha de Base Inicial Teórica (Estimativas Históricas de 28/10)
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
