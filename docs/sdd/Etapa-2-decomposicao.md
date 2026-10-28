# Decomposição — Etapa 2: Hotfix de Salvamento (H1, H2, H3, H4, H9)

**Status:** Concluída  
**Data:** 2026-10-28  
**Autor:** Antigravity / Gemini  
**Referência SDD:** SDD_JARVIS_AGENTE_v2.md (§2.1 D1–D5, §2.2 D11, §5 Fase 0 H1–H4, H9)  
**Portão de Aceite:** Prompt sem cortes arbitrário (log); receita longa salva íntegra em Notas; falha de `notesCreate` vira fala com erro real; sem "sucesso" falso na UI.

---

## 1. Contexto e Diagnóstico

Na linha de base (Etapa 0) e no SDD v2, identificou-se que o salvamento de notas, memórias e receitas falhava devido a 5 causas interligadas:
1. **D1 / H1 — Prompt truncado pela cauda:** `buildSystemPrompt()` acumulava regras repetitivas e executava `.slice(0, maxSysLen)` (6000 ou 10000 caracteres), cortando justamente a lista de tags `[[ACTION:...]]` que ficava no final.
2. **D2 / H2 — Limite rígido de `max_tokens: 350`:** Fixado nos handlers IPC do Electron (`cloudflare:stream-start`, `apinex:stream-start`) e em chamadas diretas no `geminiStream.ts`. Uma receita ou nota longa é cortada no meio, quebrando a tag antes de fechar.
3. **D3 / H3 — Parser de tags frágil:** Regex `\[\[ACTION:\s*([a-zA-Z0-9_]+)(?:,\s*([^\]]+))?\]\]` usava `[^\]]+` e quebrava ao encontrar qualquer colchete (`[ ]` de checklist Markdown, `[link](url)`), além de falhar com aspas contendo vírgulas.
4. **D5 / H4 — Descarte do retorno de ferramentas:** `await this.executeOsTool(...)` descartava silenciosamente o retorno textual. Se uma ferramenta falhasse, o modelo já havia afirmado sucesso.
5. **D11 / H9 — Falso sucesso na UI:** Em `src/App.tsx:664`, `text: finalText || 'Comando processado com sucesso.'` mascarava respostas vazias ou erros não tratados.

---

## 2. Abordagens Consideradas

### Abordagem A: Regex aprimorado com lookahead e heurísticas pontuais
- **Descrição:** Manter a estrutura de `[[ACTION:...]]`, aumentando limites para números mágicos maiores e adicionando casos especiais no regex.
- **Prós:** Menor volume de código alterado no curto prazo.
- **Contras:** Altamente frágil; não resolve aninhamento complexo de JSON, checklists e URLs markdown; não resolve o problema arquitetural de streaming de fala anterior à execução da ferramenta.

### Abordagem B: Orçamento modular de prompt + Parser dual (`<tool>` JSON + `[[ACTION]]` balanceado) + Parametrização dinâmica de tokens + Feedback de erro (ESCOLHIDA)
- **Descrição:**
  1. **Prompt com prioridades estritas:** Bloco de identidade e ferramentas é prioridade 1 (nunca cortado). Contextos dinâmicos (`mem`, `scratchpad`, `toolContext`) possuem orçamentos próprios dedicados. Emissão de `console.warn` se houver qualquer corte de contexto dinâmico. Deduplicação e enxugamento de regras repetitivas de notas.
  2. **`maxTokens` parametrizável:** Suportado no IPC (`streamCloudflare`, `streamApinex`), permitindo até 2048+ tokens quando há geração de receitas/documentos ou notas longas.
  3. **Parser robusto dual:** Suporta o protocolo v2 `<tool name="...">JSON</tool>` e uma varredura balanceada para `[[ACTION:...]]` tolerante a colchetes internos, quebras de linha e markdown.
  4. **Retorno real de ferramenta & proteção anti-falso sucesso:** Capturar o retorno de `executeOsTool`; se houver erro/falha, verbalizar o erro real ("Senhor, não consegui salvar a nota: [motivo]") e logar no console. Em `App.tsx`, remover o fallback `'Comando processado com sucesso.'` e exibir diagnóstico verdadeiro.
- **Prós:** Resolve 100% dos diagnósticos D1, D2, D3, D5, D11 e atende estritamente a H1, H2, H3, H4, H9 sem regressão no pipeline de voz.
- **Riscos e Mitigações:**
  - *Risco:* Alteração no parser de tags quebrar tags de ferramentas existentes.
    *Mitigação:* Testes unitários cobrindo todos os formatos legados e novos (spotify, lembretes, notas com markdown, checklist `[ ]`, links, aspas).
  - *Risco:* Áudio ElevenLabs tentar sintetizar blocos `<tool>` ou tags.
    *Mitigação:* Filtrar rigorosamente tags e blocos `<tool>` tanto no splitter em tempo real quanto no sanitizador de texto final.

---

## 3. Sub-tarefas Folha Atômicas

| Sub-tarefa | Descrição | Arquivos Afetados | Critério de Aceite |
|---|---|---|---|
| **2.1** | Prompt sem corte arbitrário (H1): prioridade estruturada, ferramentas nunca cortadas, deduplicação de regras de notas, log de tamanho por bloco. | `src/services/geminiStream.ts` | 100% das ferramentas no prompt; 0 cortes da lista de ferramentas; aviso em caso de corte de contexto. |
| **2.2** | Parametrização de `max_tokens` (H2): suporte a `maxTokens` nos payloads IPC e provedores (padrão 600, 2048 para notas/receitas longas); remoção de limites 350/220 fixos. | `electron/main.ts`, `electron/preload.ts`, `src/types/electron.d.ts`, `src/services/geminiStream.ts` | Geração de texto longo (>600 palavras) sem truncamento prematuro. |
| **2.3** | Parser robusto de tags & formato `<tool>` (H3): varredura balanceada de colchetes, suporte a `<tool name="...">JSON</tool>`, tolerância a `[ ]`, links Markdown e aspas com vírgulas. | `src/services/geminiStream.ts` | Nota com `[ ]`, links `[x](y)`, aspas e quebras de linha salva íntegra sem quebrar o parse. |
| **2.4** | Feedback real de execução & proteção anti-falso sucesso (H4, H9): captura de erro em `executeOsTool`, fala de erro no áudio, remoção de `'Comando processado com sucesso.'` em `App.tsx`. | `src/services/geminiStream.ts`, `src/App.tsx` | Falha simulada de ferramenta gera fala explícita de erro; resposta vazia vira diagnóstico honesto. |
| **2.5** | Validação automatizada e evidências do portão: suite de testes cobrindo H1–H4, H9. | `docs/sdd/test_stage2_hotfix.ts`, `docs/sdd/PROGRESSO.md` | Todos os testes verdes e registrados com evidências no documento. |

---

## 4. Evidências do Portão (Execução 100% Aprovada)

Executado comando `npx tsx docs/sdd/test_stage2_hotfix.ts`:

```
================================================================
INICIANDO BATERIA DE TESTES DA ETAPA 2 (HOTFIX DE SALVAMENTO)
================================================================

TESTE 1: H1 - Orçamento e Preservação da Lista de Ferramentas...
[PromptBuilder] identity=540ch tools=1460ch rules=2497ch dynamic=607ch -> total=5104ch (cortes de ferramentas: 0)
[PromptBuilder] identity=540ch tools=1460ch rules=2497ch dynamic=4719ch -> total=9216ch (cortes de ferramentas: 0)
  -> PASSOU: Ferramentas e identidade 100% presentes sem cortes arbitrarios.

TESTE 2: H3 - Parser Robusto de Tags (Legado e v2)...
  -> PASSOU: Parser dual aceita Markdown complexo, checklists [ ], links e JSON v2.

TESTE 3: H4 - Retorno Real de executeOsTool e Detecção de Falha...
  -> PASSOU: executeOsTool captura erro real de notesCreate e classifica falhas.

TESTE 4: H9/D11 - Verificação de Falso Sucesso no App.tsx...
  -> PASSOU: Fallback 'Comando processado com sucesso.' removido do App.tsx.

TESTE 5: H2 - Parametrização de max_tokens nos Provedores...
  -> PASSOU: max_tokens parametrizado para suportar respostas longas (>600 e 2048 tokens).

================================================================
🎉 TODOS OS TESTES DA ETAPA 2 (HOTFIX DE SALVAMENTO) PASSARAM!
================================================================
```

Compilações TypeScript validadas com código de saída 0:
- `npx tsc -p tsconfig.electron.json` -> Código 0 (limpo)
- `npx tsc --noEmit` -> Código 0 (limpo)
- `npx tsx docs/sdd/test_stage1_security.ts` -> Código 0 (sem regressões)
