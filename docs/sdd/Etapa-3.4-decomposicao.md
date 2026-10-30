# Decomposição Técnica — Etapa 3.4 (Mini-Patch de Fidelidade, Limites e Observância)

## 1. Visão Geral

Esta mini-etapa conclui os refinamentos finais de integridade para a memória de trabalho, execução de aplicativos no Windows e dimensionamento da memória de longo prazo, preparando a base para a Etapa 4 (Observabilidade).

---

## 2. Itens Implementados

### 2.1 workingMemory: `hasReferenceIntent` e Bloco Conciso de Busca
- **`hasReferenceIntent(query)`:** Detecta intenções de referência e continuação ("gostei", "adorei", "curti", "quero fazer/tentar/preparar", "vou fazer/tentar/preparar") quando há conteúdo recente válido na memória de trabalho.
- **Injeção do Bloco Completo:** Quando `hasReferenceIntent(query)` ou `hasSaveIntent(query)` é verdadeiro, injeta o bloco completo (respeitando o teto de 3000 caracteres) e as instruções operacionais adequadas.
- **Bloco Conciso:** Para resultados de busca web (`type === 'search_result'`), o bloco conciso de turnos normais **não** orienta o uso de `useLastContent:true`, evitando que o modelo tente delegar ao sistema a síntese de uma busca em vez de compor a nota em Markdown.
- **Teste de Fluxo:** "pesquise receita de bolo" → "gostei, vou fazer sábado" injeta o conteúdo completo e orienta a composição em Markdown.

### 2.2 launch_app: `start ""` e Tolerância para Explorer
- Aplicativos `explorer`, `taskmgr` e `mspaint` foram configurados no mapa com o prefixo `start "" <app>`.
- Adicionada tolerância para o Explorador de Arquivos (`explorer`), aceitando código de saída 1 (comportamento nativo do Windows quando a instância já está integrada ao shell do desktop).
- **Validação no Windows Real:** Executado teste em 9 aplicativos reais do Windows:
  - `chrome`: sucesso
  - `edge`: sucesso
  - `calc`: sucesso
  - `notepad`: sucesso
  - `code`: sucesso
  - `explorer`: sucesso
  - `taskmgr`: sucesso
  - `spotify`: sucesso
  - `app_inexistente_xyz`: bloqueado por segurança

### 2.3 memoryCompressor: Teto 80 Fixados + 40 Voláteis e Deduplicação Restrita
- **Capacidade Diferenciada:** O teto de memória foi reestruturado para `MAX_PINNED_ATOMS = 80` e `MAX_VOLATILE_ATOMS = 40` (totalizando até 120 átomos).
- **Sobrevivência de Voláteis:** Voláteis agora coexistem e entram normalmente mesmo quando há 55+ átomos fixados.
- **Deduplicação Restrita:** A deduplicação por similaridade semântica (Jaccard >= 0.8) atua **exclusivamente** sobre átomos heurísticos/voláteis. Átomos explícitos são atualizados apenas por chave exata (`k`), impedindo que intenções explícitas distintas do usuário sejam mescladas.

### 2.4 Saneamento dos Testes
- **`tests/integration/gemini_live.test.ts`:** Utiliza o serviço real `jarvisStreamService` e valida chamada externa com o modelo ativo `gemini-3.1-flash-lite-preview`. Rejeita estritamente `finishReason === 'MAX_TOKENS'` como sucesso (exige `STOP`).
- **`docs/sdd/test_stage3_2_patch.ts`:** O teste de streaming TTS afere que exatamente 1 chunk do modelo foi consumido no momento em que o primeiro `ws.send` foi despachado para o TTS, comprovando matematicamente que a prosa inicial saiu antes do fechamento da tag de ação.
- **Remoção de Imports Inválidos:** Eliminado o import de `isPathAllowed` (função não exportada) de todas as suítes de teste.

### 2.5 Requisitos Registrados para a Etapa 5
- `get-config` entrega todas as chaves ao renderer (vulnerabilidade a mitigar no processo principal).
- `webSecurity: false` e `sandbox: false` tornam parâmetros de IPC (como `args.origin`) não confiáveis vindos do renderer; confirmação de ações de alto privilégio exigirá diálogo nativo no main.
- `tools:write_file` permite arquivos `.json` fora da raiz do projeto, bloqueando-os dentro do projeto.

---

## 3. Matriz de Resultados

| Suíte de Testes | Asserções | Status |
|---|---|---|
| `docs/sdd/test_stage1_security.ts` | 32 asserções | 100% aprovado |
| `docs/sdd/test_stage2_hotfix.ts` | 6 cenários estruturais | 100% aprovado |
| `docs/sdd/test_stage3_memory.ts` | 29 asserções | 100% aprovado |
| `docs/sdd/test_stage3_1_patch.ts` | 74 asserções | 100% aprovado |
| `docs/sdd/test_stage3_2_patch.ts` | 45 asserções | 100% aprovado |
| `docs/sdd/test_stage3_3_patch.ts` | 38 asserções | 100% aprovado |
| `docs/sdd/test_stage3_4_patch.ts` | 13 asserções | 100% aprovado |
| `tests/integration/gemini_live.test.ts` | 1 chamada real com 545 palavras e finishReason: STOP | 100% aprovado |
