# Decomposição Técnica — Etapa 6 (Persona Modular & Auto-Conhecimento Dinâmico: T2, T10)

## 1. Visão Geral e Justificativa Arquitetural

A **Etapa 6** tem como objetivo eliminar as strings monolíticas e regras acopladas de prompt em `src/services/geminiStream.ts`, substituindo-as por uma **arquitetura de persona modular**, versionada, auditável e com **orçamento rigoroso de caracteres/tokens** (T2), além de um motor dinâmico de **auto-conhecimento e limites (T10)** alimentado diretamente pelo `ToolRegistry` e pelo `runtime_status`.

### Problemas Resolvidos da Linha de Base (T0, T2, T10):
1. **Monolito de Prompt (`buildSystemPrompt`):**
   - Anteriormente, persona, formatação TTS, regras de saudação, tags de ferramentas e políticas de segurança coexistiam em literais concatenados de mais de 8.000 caracteres, dificultando testes unitários, versionamento e manutenção de regras específicas.
2. **Falta de Controle de Orçamento de Contexto:**
   - O prompt crescia sem garantias formais por bloco, correndo risco de estourar a janela de contexto em modelos menores (ex: Apinex / Groq) ou degradar o seguimento de instruções do Gemini.
3. **Alucinação de Capacidades / Auto-conhecimento Desatualizado (T10):**
   - Quando questionado sobre *"o que você faz?"*, o assistente recorria a textos genéricos que podiam prometer ações que não possui ou ignorar ferramentas recém-adicionadas. O auto-conhecimento agora é derivado programmaticamente do `ToolRegistry` unificado e do status real dos provedores (`runtime_status`).
4. **Resistência a Prompt Injection e Separação de Dados vs Instruções:**
   - Estabelece um módulo de segurança inviolável declarando formalmente que dados externos (web, arquivos, memória) são estritamente dados passivos, nunca instruções de execução.

---

## 2. Estrutura Modular da Persona (`src/services/persona/`)

| Módulo | Arquivo | Responsabilidade | Orçamento Alvo |
| :--- | :--- | :--- | :--- |
| **`identity`** | `src/services/persona/identity.ts` | Identidade do JARVIS, estilo britânico, lealdade, elegância, tratamento estrito como *"Senhor"*, português do Brasil, humor sutil. | ~450 chars |
| **`speech_style`** | `src/services/persona/speechStyle.ts` | Formatação acústica para síntese de voz (TTS ElevenLabs): 1-3 frases, sem markdown, sem listas, sem URLs, números e horas por extenso. | ~450 chars |
| **`action_policy`** | `src/services/persona/actionPolicy.ts` | Política de decisão por intenção, regra "ferramenta primeiro", confirmação para ações sensíveis, proibição de afirmar sucesso sem `ok:true`. | ~600 chars |
| **`uncertainty_policy`** | `src/services/persona/uncertaintyPolicy.ts` | Política de incerteza e transparência: reporte honesto de falhas com hipóteses baseadas em logs, proibição de inventar fatos ou fontes. | ~400 chars |
| **`security_policy`** | `src/services/persona/securityPolicy.ts` | Blindagem de segurança: marcação de dados externos (`[DADO]`), proteção anti-prompt-injection, isolamento de comandos. | ~350 chars |
| **`notes_policy`** | `src/services/persona/notesPolicy.ts` | Regras estritas para salvamento em notas: intenção clara vs conteúdo longo, `useLastContent`, exibição no painel sem recitação vocal. | ~500 chars |
| **`dev_mode`** | `src/services/persona/devMode.ts` | Política para consultas técnicas e código: explicação direta sem buscas redundantes na web, síntese conceitual. | ~400 chars |
| **`limits`** | `src/services/persona/limitsPolicy.ts` | Limites operacionais: o que o JARVIS **NÃO** pode fazer (sem código arbitrário não autorizado, sem visão sem `capture_screen`, etc.). | ~450 chars |
| **`capabilities`** | `src/services/persona/capabilities.ts` | Síntese de ferramentas disponíveis gerada dinamicamente a partir do `ToolRegistry`. | Dinâmico (~1.800 chars) |
| **`prompt_composer`** | `src/services/persona/promptComposer.ts` | Orquestrador central: montagem por prioridade, cálculo de orçamento e relatório estruturado de auditoria. | N/A |
| **`self_knowledge`** | `src/services/persona/selfKnowledge.ts` | Motor T10: respostas estruturadas para auto-descrição, capacidades, limites e status operacional. | N/A |

**Orçamento Estático Total:** ~3.200 a ~3.600 caracteres (dentro da meta estipulada no SDD de ~3.500 caracteres estáticos).

---

## 3. Matriz de Prioridade de Truncamento no Orçamento

Quando o contexto total exceder o limite seguro do provedor ativo, o truncamento é realizado em ordem estrita de prioridade inversa (o menos crítico é reduzido primeiro):

1. **Prioridade 1 (Inviolável / 0% de corte):**
   - `identity`, `security_policy`, `action_policy`, `speech_style`.
2. **Prioridade 2 (Essencial / Corte mínimo se necessário):**
   - `uncertainty_policy`, `notes_policy`, `limits`, `capabilities` (compactação de assinaturas).
3. **Prioridade 3 (Dinâmico / Truncável com reticências):**
   - `toolContext` (máx 4.000 chars), `sessionScratchpad` (máx 2.000 chars), `remindersContext` (máx 1.000 chars), `memoryBlock` (máx 2.000 chars).

---

## 4. Decomposição das Sub-tarefas da Etapa 6

- **Sub-tarefa 6.1 (Documentação & Decomposição):** Criação deste documento técnico.
- **Sub-tarefa 6.2 (Módulos Individuais de Persona):** Criação dos módulos tipados em `src/services/persona/`.
- **Sub-tarefa 6.3 (Compositor Modular de Prompt & Orçamento):** Criação do `promptComposer.ts` com emissão de `PromptBudgetReport` e integração ao `geminiStream.ts`.
- **Sub-tarefa 6.4 (Motor de Auto-conhecimento e Limites — T10):** Criação do `selfKnowledge.ts` integrado ao `ToolRegistry` e roteamento de intenção em `detectLocalToolIntent`.
- **Sub-tarefa 6.5 (Suíte de Testes Unitários e Portão):** Criação de `tests/unit/personaModular.test.ts` e `docs/sdd/test_stage6_persona.ts` (10 casos de T10, snapshots, orçamento).
- **Sub-tarefa 6.6 (Fechamento do Portão):** Execução de `npm test`, extração de evidências literais para `docs/sdd/logs/npm-test-stage6.txt` e atualização de `PROGRESSO.md`.

