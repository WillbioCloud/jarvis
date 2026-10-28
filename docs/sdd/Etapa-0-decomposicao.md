# Decomposição — Etapa 0: Linha de Base e Diagnóstico (T0)

## 1. Abordagens Possíveis para a Linha de Base

- **Abordagem A (Estática / Apenas leitura de código):** Verificar hipóteses D1–D12 e S1–S4 apenas inspecionando arquivos com grep/cat.
  - *Prós:* Rápida, sem execução.
  - *Contras:* Não mede latência real, não captura tamanhos exatos de strings em tempo de execução nem comportamento de rede.
- **Abordagem B (Estática + Análise Dinâmica com Scripts de Medição):**
  - Inspecionar cada arquivo fonte confirmando linha exata e mecanismo de D1–D12 e S1–S4.
  - Executar scripts de medição no Node/Chromium para auditar tamanho de `buildSystemPrompt`, `max_tokens`, latência de sintetizador e rede, e verificar dependências reais (`package.json`, `@google/genai`, Electron).
  - *Prós:* Atende 100% aos requisitos de evidência científica do SDD v2.
  - *Contras:* Requer execução cuidadosa de testes sem quebrar o dev server.
- **Escolha Justificada:** **Abordagem B**. Fornece números exatos, logs e provas irrefutáveis para o portão da Etapa 0.

---

## 2. Sub-tarefas Folha da Etapa 0

- [x] **0.1 Auditoria das Dependências e Versões:** Electron, `@google/genai`, Node.js.
- [x] **0.2 Confirmação de D1 a D6 (Problemas de Salvamento e Memória):**
  - D1: Medição do tamanho das partes do `buildSystemPrompt` e ponto de corte.
  - D2: Confirmação de `max_tokens: 350` no Electron main e fallbacks.
  - D3: Análise do regex de tags de ação com Markdown/aspas.
  - D4: Análise do ciclo de vida de `toolContext`, `sessionScratchpad` e `appendToScratchpad`.
  - D5: Análise do descarte de retorno em `executeOsTool`.
  - D6: Análise do descarte de memória no `memoryCompressor.ts` (`slice(0, 35)` e seeds).
- [x] **0.3 Confirmação de D7 a D12 (Roteamento, Loop, Persona, Logs):**
  - D7: Roteamento por regex antes do LLM em `detectLocalToolIntent`.
  - D8: Ausência de loop ReAct / multi-turn tool calling.
  - D9: Falta de auto-conhecimento e política de incerteza no prompt.
  - D10: Rotação de modelos Apinex / provedores.
  - D11: String de fallback falsa na UI (`'Comando processado com sucesso.'`).
  - D12: Falta de persistência de logs e exposição de erro ao modelo.
- [x] **0.4 Confirmação de S1 a S4 (Vulnerabilidades de Segurança):**
  - S1: Segredos literais no código-fonte (`main.ts`, `geminiStream.ts`).
  - S2: Execução arbitrária de comandos em `launch_app`.
  - S3: Falta de allowlist e confirmação em ferramentas perigosas.
  - S4: Superfície de ataque do Electron (`webSecurity: false`, IPC genérico).
- [x] **0.5 Medições de Linha de Base:**
  - Tamanho em caracteres e tokens aproximados de `buildSystemPrompt`.
  - Latência estimada de STT, LLM e TTS.
  - Inventário de canais IPC declarados vs utilizados.
- [x] **0.6 Criação dos Entregáveis:**
  - `docs/sdd/T0-baseline.md`
  - `docs/sdd/DIVERGENCIAS.md`
  - Atualização do `docs/sdd/PROGRESSO.md`
