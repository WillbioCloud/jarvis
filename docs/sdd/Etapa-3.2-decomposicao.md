# Etapa 3.2: Patch de Rigor e Estabilização v2 (Decomposição)

## 1. Escopo e Motivação
Sanar inconsistências remanescentes de precisão, streaming TTS, persistência de notas, memória neural e validação de processos identificadas após o patch 3.1:
1. **`isToolFailure`**: Eliminação de falsos erros em buscas web contendo palavras "erro" ou "falha" e em resultados vazios legítimos (`show_reminders` sem lembretes, `search_memory` sem itens). `ToolOutcome` avalia exclusivamente `.ok`. Strings legadas avaliam estritamente via `startsWith`.
2. **Streaming TTS**: Emissão imediata da prosa que antecede tags abertas (`[[ACTION:` ou `<tool`), retendo apenas a tag no buffer para não atrasar a fala de introdução enquanto o modelo gera o conteúdo longo da ferramenta.
3. **`save_note` estruturado**: Uso de `lastContent` restrito a `useLastContent: true` (aceitando booleano ou string `"true"`) ou ausência de `content` com `hasSaveIntent` na consulta atual. Demais casos sem conteúdo falham com código `EMPTY_CONTENT`.
4. **`lastContent` higienizado**: Armazena apenas o conteúdo do modelo sem tags (`spokenAnswer`), nunca mensagens internas de sistema (`toolPrefixMessage`) ou fala curta de confirmação. Injeção de instruções contextuais personalizadas para `search_result` vs `generated_content` no prompt.
5. **`memoryCompressor` seguro**: Migração não expira átomos sem `source`, exceto prefixos voláteis (`tarefa_`, `foco_`, `stack_`, `proj_`, `pref_`, `estilo_`). Seeds reaplicam metadados mantendo o peso existente. Atalho "lembre que" gera chave semântica única, preservando múltiplos fatos.
6. **`hasSaveIntent` calibrado**: Remoção de falsos positivos como saudações ("salve", "salve jarvis") e termos de consulta passiva ("como era", "qual era", "vou fazer").
7. **Processos e Testes Reais**: `launch_app` valida o evento `'spawn'` e o código de término do `cmd.exe`. Testes com caminhos dinâmicos do sistema operacional (sem strings fixas de usuário). Validação real do Gemini SDK gerando receita de ~600 palavras sem truncamento (`finishReason: STOP`).
8. **Limitação Conhecida Registrada**: Registro explícito para a Etapa 7 da emissão de fala preliminar antes da execução da ferramenta.

---

## 2. Sub-tarefas e Histórico de Commits

- [x] **Sub-tarefa 3.2.1: `isToolFailure` rigoroso com `.ok` e `startsWith` estrito**  
  *Commit:* `e394ac3` — `feat(3.2.1): isToolFailure usa exclusivamente .ok para ToolOutcome e startsWith estrito para strings legadas`  
  *Evidência:* Sucessos contendo termos técnicos "erro" e "falha" em buscas não ativam o handler de erro. Resultados vazios legítimos mantêm `ok: true`.

- [x] **Sub-tarefa 3.2.2: Streaming TTS com emissão antecipada de prosa precedente**  
  *Commit:* `1a1a5a3` — `feat(3.2.2): streaming TTS emite prosa anterior a tags abertas imediatamente sem bloquear fala`  
  *Evidência:* Ao detectar `[[ACTION:` ou `<tool`, o buffer emite o texto narrativo imediatamente ao WebSocket de áudio e retém somente a tag para aguardar fechamento.

- [x] **Sub-tarefa 3.2.3: `save_note` com recuperação controlada por flag ou intenção na consulta atual**  
  *Commit:* `ccb2b26` — `feat(3.2.3): save_note usa lastContent apenas sob useLastContent ou hasSaveIntent na consulta atual`  
  *Evidência:* Notas curtas ditadas são preservadas; `useLastContent: "true"` (string) aceito; ausência de conteúdo sem intenção retorna `EMPTY_CONTENT`.

- [x] **Sub-tarefa 3.2.4: `lastContent` higienizado e instrução condicional no `workingMemory`**  
  *Commit:* `37ac4ee` — `feat(3.2.4): lastContent limpo sem toolPrefixMessage, search_result protegido e instrucao condicional em workingMemory`  
  *Evidência:* `search_result` não é sobrescrito por confirmação oral curta; instruções no prompt orientam compor Markdown para buscas e omitir `content` para conteúdos gerados.

- [x] **Sub-tarefa 3.2.5: Migração de memória sem expiração indevida e chave única para "lembre que"**  
  *Commit:* `deb001c` — `feat(3.2.5): migracao preserva atomos sem source, reaplica seeds mantendo peso e atalho lembre-que usa chave unica`  
  *Evidência:* Fatos anteriores não expiram em 30 dias; múltiplos comandos "lembre que..." coexistem perfeitamente no grafo neural.

- [x] **Sub-tarefa 3.2.6: `hasSaveIntent` refinado**  
  *Evidência:* Testes unitários confirmam `false` para "salve", "salve jarvis", "como era", "qual era", "vou fazer", e `true` para "salve isso", "guarde isto", "anote a receita".

- [x] **Sub-tarefa 3.2.7: `launch_app` robusto e validação de geração real do Gemini**  
  *Commit:* `4944a25` — `feat(3.2.7): launch_app valida spawn e exit code de cmd, chamada real ao Gemini e suite 3.2`  
  *Evidência:* Processos com erro de saída não reportam falso sucesso; chamada real ao Gemini via `gemini-3-flash-preview` gerou 3983 caracteres (688 palavras) com `finishReason: STOP`.

- [x] **Sub-tarefa 3.2.8: Registro formal de limitação conhecida para a Etapa 7**  
  *Commit:* Próximo commit de documentação (`docs(3.2.8)`)  
  *Limitação conhecida:* No modelo atual, o assistente pode verbalizar a confirmação de execução antes da resposta da ferramenta assíncrona; isso será arquiteturalmente desacoplado na Etapa 7 (Loop de agente com Tool antes da fala).

---

## 3. Cobertura da Suíte de Testes
- `test_stage3_1_patch.ts`: 78/78 testes aprovados (100% green).
- `test_stage3_2_patch.ts`: 51/51 testes aprovados (100% green).
- Total de asserções executadas: 129/129 aprovadas.
