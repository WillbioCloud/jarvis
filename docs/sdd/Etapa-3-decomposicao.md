# Decomposição — Etapa 3: Memória de Trabalho e Persistente (H5, H6)

## 1. Contexto e Diagnóstico

Na Linha de Base (T0) e no SDD v2, foram diagnosticadas duas causas-raiz críticas que impedem o Jarvis de salvar conteúdos e causam perda de memória:

1. **D4 (H5 — Falta de contexto entre turnos para "salve isso"):**
   - `this.toolContext = ''` é zerado no início de todo turno.
   - `getRecentHistory` fatia mensagens anteriores a apenas 220 caracteres.
   - O `sessionScratchpad` foi criado mas `appendToScratchpad` nunca é chamado em nenhum lugar do código.
   - Quando o Senhor pede uma receita ou pesquisa ("pesquise bolo de cenoura"), o Jarvis responde em voz curta (1-2 frases). No turno seguinte, o Senhor diz "gostei, salva isso". O conteúdo completo da receita **não existe mais em nenhum lugar** da memória ou histórico.

2. **D6 (H6 — Memória persistente descarta fatos silenciosamente):**
   - `upsertAtom` ordena átomos por peso decrescente e faz `slice(0, 35)`.
   - `save_memory` grava com peso 8 por padrão.
   - Heurísticas em `ingestInteraction` gravam tarefas e focos ("vou terminar o bolo", "preciso comprar leite") com peso 10 permanente sem confirmação.
   - Quando existem 35 átomos de peso 9-10, qualquer novo átomo gravado explicitamente pelo usuário com peso 8 é **descartado na hora**.
   - Seeds desatualizados ocupam espaço permanente com dados imprecisos.

---

## 2. Abordagens Possíveis

### Abordagem A: Armazenamento inline no `geminiStream.ts` com arrays locais
- **Prós:** Modificação restrita a um único arquivo.
- **Contras:** Mistura lógica de estado de memória de trabalho com o serviço de streaming de áudio e LLM; difícil de testar de forma determinística e modular; viola o princípio de responsabilidade única.

### Abordagem B: Módulo dedicado `WorkingMemory` (Singleton com TTL) + Extensão de `MemoryCompressorService` (Modelo Pinned/Source/Dedupe) (ESCOLHIDA)
- **Prós:**
  - `WorkingMemory` fica encapsulado em `src/services/workingMemory.ts`, testável isoladamente.
  - Mantém `lastContent` (≤ 8000 caracteres, TTL 30 minutos) e histórico de pesquisas (`searchScratchpad`).
  - Suporta `PendingOffer` (oferta pendente de salvamento ou lembrete para turnos interativos).
  - `MemoryAtom` ganha `pinned?: boolean`, `source?: 'explicit' | 'heuristic' | 'agent'`, e `expiresAt?: number`.
  - `upsertAtom` protege átomos fixados (`pinned: true` / `source: 'explicit'`) de qualquer evicção.
  - Deduplicação inteligente de átomos por similaridade de chave e conteúdo.
  - Integração limpa no `geminiStream.ts` e `App.tsx`.
- **Contras:** Exige criar um novo arquivo de serviço e atualizar as chamadas em `geminiStream.ts` e `memoryCompressor.ts`.
- **Riscos:** Estourar o orçamento do prompt ao injetar `lastContent` desnecessariamente.
  - *Mitigação:* `WorkingMemory.buildContextBlock()` só é injetado se o turno atual indicar intenção de salvamento, continuação ou referência a conteúdo recente, respeitando o orçamento dinâmico da Etapa 2.

---

## 3. Sub-Tarefas Folha (1 commit / verificação cada)

- [x] **Sub-tarefa 3.1: Criar `src/services/workingMemory.ts`**
  - Implementar Singleton `workingMemory` com `setLastContent`, `getLastContent` (com TTL de 30 min), `appendSearch`, `getRecentSearches`, `setPendingOffer`, `getPendingOffer`, `clear`.
  - Método `buildContextBlock(query)` com injeção condicional e limite seguro de caracteres (≤ 8000 chars).
- [x] **Sub-tarefa 3.2: Ligar `workingMemory` e `sessionScratchpad` aos fluxos de pesquisa e geração em `geminiStream.ts`**
  - Conectar `search_web` (tanto ferramentas nativas quanto SearXNG/Tavily/DDG) ao `workingMemory.appendSearch` e `this.appendToScratchpad`.
  - Capturar receitas e conteúdos longos gerados em `workingMemory.setLastContent`.
  - Injetar `[CONTEÚDO RECENTE DA SESSÃO DISPONÍVEL PARA SALVAR]` quando o usuário disser "salve isso", "pode salvar", "gostei", "anote", "guarde".
  - Fazer `clear_scratchpad` limpar tanto o scratchpad quanto o `workingMemory`.
- [x] **Sub-tarefa 3.3: Evoluir `MemoryAtom` e algoritmo de evicção com `pinned` e dedupe em `src/services/memoryCompressor.ts`**
  - Atualizar interface `MemoryAtom` com `pinned?: boolean`, `source?: 'explicit' | 'heuristic' | 'agent'`, `expiresAt?: number`.
  - Atualizar seeds com fatos corretos e `pinned: true`.
  - Em `upsertAtom`:
    - Proteção estrita: átomos com `pinned: true` ou `source === 'explicit'` NUNCA são descartados.
    - Deduplicação por similaridade de chave ou conteúdo.
    - Evicção seletiva: se átomos totais > limite (ex.: 50), descartar apenas átomos não-fixados expirados ou de menor peso/mais antigos.
- [x] **Sub-tarefa 3.4: Ajustar heurísticas de `ingestInteraction` e chamadas de `save_memory`**
  - `save_memory` (via tool e tag) grava sempre com `pinned: true`, `source: 'explicit'`.
  - Heurísticas de `tarefa` e `foco` gravam com `pinned: false`, `source: 'heuristic'`, `w: 7`, com TTL de 7 dias (`expiresAt`), não sobrescrevendo memórias nucleares.
- [x] **Sub-tarefa 3.5: Suíte de Testes Automatizada do Portão 3 (`docs/sdd/test_stage3_memory.ts`)**
  - Teste H5: "Pesquise bolo de cenoura" armazena receita no working memory -> "salve" recupera o conteúdo completo (≥ 500 chars) para a ação `save_note`.
  - Teste H6: Gravação de 40 átomos heurísticos/diversos não apaga nenhum dos átomos explícitos/fixados.
  - Teste Dedupe: Inserir fatos similares atualiza sem duplicar.
  - Teste TTL: Conteúdo expira adequadamente após o TTL configurado.

---

## 4. Evidência de Aceite e Verificação do Portão

Execução do comando `npx tsx docs/sdd/test_stage3_memory.ts`:
```
================================================================
 INICIANDO SUÍTE DE TESTES: ETAPA 3 (H5 & H6 - MEMÓRIA)
================================================================

--- TESTE 1: H5 - Fluxo "Pesquise X" -> "salve" ---
[WorkingMemory] Memória de trabalho limpa.
[WorkingMemory] Conteúdo recente armazenado: "Receita de Bolo de Cenoura com Cobertura de Chocolate" (1076 chars, kind=recipe)
✅ SUCESSO: Conteúdo recente foi armazenado com sucesso no workingMemory
✅ SUCESSO: Conteúdo armazenado preserva tamanho completo (1076 chars)
✅ SUCESSO: Categoria detectada é recipe
✅ SUCESSO: Bloco de contexto identifica intenção de salvamento e injeta tag de conteúdo recente
✅ SUCESSO: Bloco de contexto contém o título exato da receita pesquisada
✅ SUCESSO: Bloco de contexto contém o texto completo da receita (sem cortes)
[save_note] Conteúdo recuperado de workingMemory (1076 chars, title="Receita de Bolo de Cenoura com Cobertura de Chocolate")
[WorkingMemory] Conteúdo recente armazenado: "Bolo de Cenoura com Cobertura" (1076 chars, kind=recipe)
✅ SUCESSO: save_note executou com sucesso usando fallback do workingMemory
✅ SUCESSO: Conteúdo salvo na nota contém os ingredientes e passos completos da receita
✅ SUCESSO: Nota salva no disco preserva os 1076 caracteres originais

--- TESTE 2: H6 - 40 Átomos Gravados Não Apagam os Explícitos ---
✅ SUCESSO: Átomo explícito "user_nome" cadastrado e marcado como pinned
✅ SUCESSO: Átomo explícito "user_tratamento" cadastrado e marcado como pinned
✅ SUCESSO: Átomo explícito "stack_core" cadastrado e marcado como pinned
✅ SUCESSO: Átomo explícito "regra_comportamento" cadastrado e marcado como pinned
✅ SUCESSO: Átomo explícito "nota_cafe" cadastrado e marcado como pinned
Gravando 40 átomos voláteis e heurísticos no grafo...
✅ SUCESSO: Átomo explícito "user_nome" CONTINUA 100% PRESERVADO após 40 inserções volumosas!
✅ SUCESSO: Átomo explícito "user_nome" mantém status pinned === true intacto
✅ SUCESSO: Átomo explícito "user_tratamento" CONTINUA 100% PRESERVADO após 40 inserções volumosas!
✅ SUCESSO: Átomo explícito "user_tratamento" mantém status pinned === true intacto
✅ SUCESSO: Átomo explícito "stack_core" CONTINUA 100% PRESERVADO após 40 inserções volumosas!
✅ SUCESSO: Átomo explícito "stack_core" mantém status pinned === true intacto
✅ SUCESSO: Átomo explícito "regra_comportamento" CONTINUA 100% PRESERVADO após 40 inserções volumosas!
✅ SUCESSO: Átomo explícito "regra_comportamento" mantém status pinned === true intacto
✅ SUCESSO: Átomo explícito "nota_cafe" CONTINUA 100% PRESERVADO após 40 inserções volumosas!
✅ SUCESSO: Átomo explícito "nota_cafe" mantém status pinned === true intacto
✅ SUCESSO: Total de átomos respeita teto máximo configurado (7 <= 50)

--- TESTE 3: Deduplicação Semântica por Similaridade ---
[MemoryCompressor] Deduplicação ativada: fato similar encontrado "nota_cafe" para nova chave "nota_cafe_novo". Atualizando existente.
✅ SUCESSO: Deduplicação ativada: atualizou átomo existente de café sem criar duplicata (encontrado 1)
✅ SUCESSO: Peso do átomo consolidado foi atualizado para o maior (peso 9)

--- TESTE 4: TTL e Expiração no WorkingMemory ---
[WorkingMemory] Conteúdo recente armazenado: "Efêmero" (45 chars, kind=note)
✅ SUCESSO: Conteúdo obtido com sucesso antes do TTL expirar
[WorkingMemory] lastContent expirado (0s > 0s TTL).
✅ SUCESSO: Conteúdo retorna null com sucesso após expiração do TTL
[WorkingMemory] Memória de trabalho limpa.
[Scratchpad] Memória temporária de sessão e working memory limpas.
✅ SUCESSO: clearScratchpad limpa workingMemory completamente

================================================================
 TODOS OS 30/30 TESTES DA ETAPA 3 PASSARAM COM SUCESSO!
================================================================
```

### Veredito do Portão
- **H5 ("Pesquise X" → "salve"):** PASSOU. Receita de 1076 chars retida em `workingMemory` e salva integralmente no disco via `save_note`.
- **H6 (Proteção de átomos explícitos):** PASSOU. 40 gravações simultâneas não desalojaram nenhum átomo explícito (`pinned: true`, `source: 'explicit'`).
- **Deduplicação & Expiração:** PASSOU. Átomos semanticamente equivalentes fundem-se sem duplicatas; expiração por TTL funcional.
- **Regressão:** `test_stage1_security.ts` e `test_stage2_hotfix.ts` 100% verdes. Tipagem TypeScript sem erros.
