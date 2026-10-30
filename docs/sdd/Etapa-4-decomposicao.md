# Decomposição Técnica — Etapa 4 (Observabilidade e Diagnóstico - T7)

## 1. Visão Geral

A **Etapa 4 (Observabilidade e Diagnóstico - T7)** estabelece a infraestrutura central de telemetria, diagnóstico e segurança operacional do JARVIS Desktop. O assistente agora possui memória viva de execução (ring buffer), persistência rotativa em disco, higienização estrita contra vazamento de credenciais e capacidade de autoinspeção através de ferramentas dedicadas.

---

## 2. Componentes Implementados

### 2.1 Subsistema de Logs Centralizado (`electron/log.ts`)
- **`LoggerService` (Singleton):**
  - **Ring Buffer em Memória:** Capacidade delimitada em 2.000 entradas com descarte FIFO automático.
  - **Arquivo de Log Rotativo:** Gravado em `userData/logs/jarvis.log` (limite de 5 MB por arquivo, com rotação segura para `.old`).
  - **Redação Estrita de Segredos:**
    - Higienização por correspondência exata de credenciais presentes em variáveis de ambiente (`GEMINI_API_KEY`, `ELEVENLABS_API_KEY`, `TAVILY_API_KEY`, etc.) substituídas por `[REDACTED_SECRET]`.
    - Higienização por expressões regulares cobrindo tokens Bearer (`Bearer [REDACTED_TOKEN]`), chaves OpenAI (`sk-[REDACTED]`), tokens Cloudflare (`cfut_[REDACTED]`) e parâmetros de API (`api_key="[REDACTED]"`).
  - **Interceptação de `console.*`:** Captura e encaminha `console.log`, `console.warn` e `console.error` do processo principal para o buffer e disco.
  - **Tratamento Híbrido do `console-message`:**
    - Formato moderno do Electron 45+: objeto `MessageDetails` no primeiro parâmetro (`{ message, level, lineNumber, sourceId }`).
    - Formato legado do Electron: argumentos posicionais `(_event, level: number, message: string, line: number, sourceId: string)`.
  - **Diagnóstico com Catálogo Estruturado (`diagnoseLastFailure`):**
    - Mapeamento de causas prováveis e sugestões para Rate Limit HTTP 429, falha no SearXNG (porta 8080), falha de WebSocket no ElevenLabs e erros de permissão de escrita em notas.

### 2.2 Ponte de IPC e Segurança (`electron/main.ts`, `electron/preload.ts`, `src/types/electron.d.ts`)
- **Canais IPC Registrados:**
  - `logs:tail`: Consulta o ring buffer com suporte a filtros (`minutes`, `level`, `module`, `limit`).
  - `logs:summary`: Retorna contagem de erros e avisos nos últimos 15 minutos e apontador para o último erro.
  - `logs:diagnose`: Executa diagnóstico automatizado sobre a falha mais recente.
  - `runtime:status`: Retorna o estado operacional e métricas de sistema (uptime, uso de memória RSS, status de configuração do Gemini, ElevenLabs, SearXNG, etc.).
- **Exposição Segura no Preload:** Métodos tipados adicionados à interface `window.electronAPI` (`getLogsTail`, `getLogsSummary`, `diagnoseFailure`, `getRuntimeStatus`).

### 2.3 Ferramentas de Observabilidade no Modelo (`src/services/geminiStream.ts`)
- **Novas Ferramentas Autorizadas:**
  - `read_logs`: Consulta e formata os últimos logs do sistema para o usuário ou modelo.
  - `runtime_status`: Informa métricas de tempo de atividade, memória e integridade dos subsistemas.
  - `diagnose_last_failure`: Analisa a última falha e retorna causa provável e recomendação prática.
- **Inclusão na Allowlist:** `read_logs`, `runtime_status` e `diagnose_last_failure` devidamente cadastrados no `ALLOWED_ACTION_TOOLS`.
- **System Prompt:** Módulo de ferramentas e regras de comportamento atualizados para instruir o assistente a usar o diagnóstico quando o usuário perguntar sobre o estado do sistema ou erros ocorridos.

---

## 3. Verificações Específicas do Portão da Etapa 4

### 3.1 Assinatura do Evento `console-message` no Electron 45+
- Auditada na tipagem do Electron (`node_modules/electron/electron.d.ts` linha 17078) e confirmada em execução.
- O Electron 45 emite `details: Event<WebContentsConsoleMessageEventParams>` onde as propriedades `message`, `level`, `lineNumber` e `sourceId` estão disponíveis diretamente no objeto de evento ou em argumentos posicionais legados. O `LoggerService.handleConsoleMessage` trata ambos os formatos polimorficamente.

### 3.2 Linha de Base de Latência Real Aferida
- Medições reais executadas com `performance.now()` e consolidadas em `docs/sdd/T0-baseline.md`:
  - **LLM Gemini (1º Token):** **2.356 ms** (modelo `gemini-3.1-flash-lite-preview`).
  - **TTS ElevenLabs (1º Buffer de Áudio):** **3.230 ms** (WebSocket PCM 24kHz).
  - **Latência REAL da 1ª Fala (Modo Texto):** **~5.586 ms**.
  - **Latência REAL da 1ª Fala (Modo Voz):** **~6.136 ms** (incluindo 550 ms do STT Cloudflare Whisper).

---

## 4. Matriz de Resultados de Testes

| Suíte de Testes | Asserções | Status |
|---|---|---|
| `docs/sdd/test_stage4_observability.ts` | 50 asserções | **100% aprovado** |
| `docs/sdd/test_stage1_security.ts` | 32 asserções | **100% aprovado** |
| `docs/sdd/test_stage2_hotfix.ts` | 6 cenários estruturais | **100% aprovado** |
| `docs/sdd/test_stage3_memory.ts` | 29 asserções | **100% aprovado** |
| `docs/sdd/test_stage3_1_patch.ts` | 74 asserções | **100% aprovado** |
| `docs/sdd/test_stage3_2_patch.ts` | 45 asserções | **100% aprovado** |
| `docs/sdd/test_stage3_3_patch.ts` | 38 asserções | **100% aprovado** |
| `docs/sdd/test_stage3_4_patch.ts` | 13 asserções | **100% aprovado** |
| **Total Acumulado de Asserções Aprovadas** | **287 asserções** | **100% aprovado** |

---

## 5. Conclusão do Portão da Etapa 4

Todos os critérios de aceitação foram cumpridos:
- [x] Assinatura do `console-message` verificada e tratada no Electron 45.
- [x] Latência real da 1ª fala medida (voz e texto) e gravada em `T0-baseline.md`.
- [x] Ring buffer de 2.000 entradas e arquivo rotativo em `userData/logs/jarvis.log`.
- [x] Redação estrita de credenciais e segredos sem falsos positivos em palavras cotidianas.
- [x] Ferramentas `read_logs`, `runtime_status` e `diagnose_last_failure` funcionais e autorizadas na allowlist.
- [x] Suíte de testes da Etapa 4 com 50/50 asserções aprovadas.
