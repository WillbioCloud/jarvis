# Decomposição — Etapa 3.1: Patch de Rigor e Estabilização

## 1. Contexto e Requisitos do Usuário

O usuário solicitou um patch de rigor e estabilização cobrindo 8 itens fundamentais antes de avançar para a Etapa 4:

1. **`executeOsTool` estruturado:** Devolver `{ ok: boolean, message: string, errorCode?: string, data?: any }`. `isToolFailure` cobrindo explicitamente: `"não salvei"`, `"não especificad"`, `"desconhecida"`, `"bloqueada"`, `"não encontrei"`, `"Senhor, não consegui"`, `"Erro"`, `"Falha"`, `"Exceção"`. Testes com as strings reais de cada ferramenta.
2. **`extractActionTags` sem vazamento de tags abertas:** Trecho não fechado (`[[ACTION:` ou `<tool` sem fechamento) nunca vaza para TTS, texto da UI ou histórico. Se a geração terminar com tag aberta, tratar como falha por truncamento e verbalizar erro real.
3. **`save_note` com `useLastContent`:** Usar `lastContent` somente se `content` estiver vazio E a intenção for salvar conteúdo anterior (flag `useLastContent: true`). Nunca substituir nota curta ditada pelo usuário. Mudar instrução de working memory para "emita save_note SEM content; o sistema preenche".
4. **`lastContent` limpo e orçado:** Nunca incluir `toolPrefixMessage` dentro do `lastContent`. Limite de 3000 caracteres no prompt. Regex de intenção estrito (sem "isso" ou "lembr" soltos).
5. **`memoryCompressor` com regras estritas:** Heurísticas viram `source: 'heuristic'`, `pinned: false`, `w <= 7`, com TTL. Ignorar negações ("não gosto de"). Migrar `localStorage` existente (reaplicar seeds corrigidos, não fixar por `w >= 9`, fixar só explícito real). Teto para fixados (ex: 80) com aviso. Deduplicação apenas na mesma `source` e similaridade `>= 0.80`, nunca sobrescrevendo fixado por heurístico.
6. **Teste H6 com 40 fatos distintos:** 40 fatos com vocabulários totalmente distintos, provando que a evicção funciona e os explícitos sobrevivem.
7. **Gemini SDK sem corte de tokens:** Remover `maxOutputTokens` restritivo ou definir `>= 2048`, garantindo que não corte respostas nem retorne vazio.
8. **Segurança em `electron/tools.ts`:** `list_directory` e `open_folder` passam por `isPathAllowed`. `launch_app` só reporta sucesso se o processo realmente iniciou. Testes mockam `spawn` e não disparam apps reais.
9. **Segredos e chaves:** Garantir 0 chaves hardcoded no código e todas lidas exclusivamente do `.env` via `electron/main.ts`.

---

## 2. Sub-Tarefas Folha

- [ ] **Sub-tarefa 3.1.1: `executeOsTool` estruturado e `isToolFailure` abrangente (`src/services/geminiStream.ts`)**
- [ ] **Sub-tarefa 3.1.2: `extractActionTags` protegendo tags não fechadas e verbalização de truncamento**
- [ ] **Sub-tarefa 3.1.3: `save_note` com `useLastContent` e preservação de notas curtas**
- [ ] **Sub-tarefa 3.1.4: `workingMemory.ts` sem `toolPrefixMessage`, limite de 3000 chars e regex de intenção estrito**
- [ ] **Sub-tarefa 3.1.5: `memoryCompressor.ts` com proteção de negações, migração, teto de 80 e dedupe estrito (>=0.8 na mesma source)**
- [ ] **Sub-tarefa 3.1.6: Ajuste de `maxOutputTokens` no Gemini SDK (`geminiStream.ts`)**
- [ ] **Sub-tarefa 3.1.7: `electron/tools.ts`: `isPathAllowed` em `list_directory`/`open_folder` e verificação de processo em `launch_app`**
- [ ] **Sub-tarefa 3.1.8: Suíte de Testes Automatizada do Patch 3.1 (`docs/sdd/test_stage3_1_patch.ts`)**

---

## 3. Evidência de Aceite e Verificação do Portão

*(Será preenchido após a execução dos testes automatizados)*
