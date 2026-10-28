# Decomposição — Etapa 3.1: Patch de Rigor e Estabilização

## 1. Contexto e Requisitos do Usuário

O usuário solicitou um patch de rigor e estabilização cobrindo 8 itens fundamentais antes de avançar para a Etapa 4, com **uma sub-tarefa por commit Git**:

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

## 2. Sub-Tarefas Folha e Commits Realizados

- [x] **Sub-tarefa 3.1.1: `executeOsTool` estruturado e `isToolFailure` abrangente**  
  *Commit:* `43de71b` — `feat(3.1.1): executeOsTool estruturado ToolOutcome e isToolFailure abrangente`  
  Implementada classe `ToolOutcome` com interface dual (objeto `{ ok, message, errorCode, data }` e compatibilidade com string). `isToolFailure` atualizado com todas as frases obrigatórias e checagem booleana de `!result.ok`.

- [x] **Sub-tarefa 3.1.2: `extractActionTags` protegendo tags não fechadas e verbalização de truncamento**  
  *Commit:* `960fe29` — `feat(3.1.2): extractActionTags isola tags abertas de TTS/UI/histórico e trata truncamento`  
  `extractActionTags` detecta tags incompletas (`[[ACTION:` ou `<tool`) no final do stream, isola o texto limpo impedindo vazamento de JSON cortado para TTS ou tela, e sinaliza `hasUnclosedTag: true` para verbalização honesta de truncamento.

- [x] **Sub-tarefa 3.1.3 e 3.1.4: `save_note` com `useLastContent`, notas curtas preservadas e `workingMemory` orçado**  
  *Commit:* `96a37e1` — `feat(3.1.3-3.1.4): save_note com useLastContent e workingMemory limpo com limite 3000ch e regex estrito`  
  `save_note` preserva notas curtas ditadas (ex: "4821") sem substituição forçada; `lastContent` é injetado somente se `content` estiver vazio com intenção clara (`useLastContent: true`). `workingMemory` remove `toolPrefixMessage`, limita o bloco no prompt estritamente a 3000 chars e usa regex estrito sem falsos positivos em "isso"/"lembr" isolados.

- [x] **Sub-tarefa 3.1.5: `memoryCompressor.ts` negações, TTL, teto 80 fixados e deduplicação estrita**  
  *Commit:* `3aced84` — `feat(3.1.5): memoryCompressor com negações ignoradas, heurísticas w<=7 e TTL, dedupe >=0.8 na mesma source, teto 80 fixados e migração`  
  Negações ("não gosto de", "nunca prefiro") são ignoradas; heurísticas recebem `source: 'heuristic'`, `pinned: false`, `w <= 7` e TTL de 30 dias. Deduplicação unifica apenas na mesma `source` e similaridade `>= 0.8`, nunca sobrescrevendo átomos explícitos/fixados. Teto de 80 fixados respeitado com aviso.

- [x] **Sub-tarefa 3.1.6: Ajuste de tokens no Gemini SDK (`effectiveGeminiTokens >= 2048`)**  
  *Commit:* `6d17afc` — `feat(3.1.6): maxOutputTokens >= 2048 no Gemini SDK com orcamento de thinking e sem corte`  
  Eliminada restrição artificial de 220 tokens no Gemini; `effectiveGeminiTokens` padronizado em `>= 2048` permitindo raciocínio fluido sem respostas truncadas.

- [x] **Sub-tarefa 3.1.7: `electron/tools.ts`: `isPathAllowed` em `list_directory`/`open_folder` e validação de `pid` em `launch_app`**  
  *Commit:* `aff43a7` — `feat(3.1.7): isPathAllowed em list_directory/open_folder e validacao de pid em launch_app`  
  `list_directory` e `open_folder` bloqueiam acessos a pastas do sistema fora do Desktop/Docs/Downloads/Projeto (`AppData`, `.ssh`, etc.); `launch_app` valida se o processo foi instanciado com `pid` real.

- [x] **Sub-tarefa 3.1.8: Suíte de Testes Automatizada do Patch 3.1 e Refatoração H6 (40 fatos distintos)**  
  *Commit:* `88a836c` — `test(3.1.8): suite de testes completa do patch 3.1 com H6 40 fatos distintos (77/77 aprovados)`  
  Criada suíte completa em `docs/sdd/test_stage3_1_patch.ts` mockando `spawn` (zero processos abertos) e testando todos os 8 itens com 77 asserções cobrindo cenários reais de erro e sucesso.

---

## 3. Evidência de Aceite e Verificação do Portão

- **Execução da suíte de testes:** `npx tsx docs/sdd/test_stage3_1_patch.ts`
  - **Total de testes:** 77
  - **Aprovados:** 77 (100%)
  - **Falhas:** 0
- **Verificação de tipagem TypeScript:**
  - `npx tsc --noEmit` (Frontend): 0 erros
  - `npx tsc -p tsconfig.electron.json` (Backend Electron): 0 erros
- **Auditoria de credenciais:**
  - 100% das chaves lidas de `.env` através de `process.env`.
  - Zero chaves hardcoded na base de código.
- **Portão de Controle:**
  - Etapa 3.1 concluída com sucesso. Trabalho pausado aguardando autorização explícita do usuário ("continue") para prosseguir para a Etapa 4.
