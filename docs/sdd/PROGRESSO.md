# PROGRESSO — SDD v2 JARVIS

Etapa atual: 3.2 (Patch curto de rigor e estabilização v2) — Concluída, aguardando aprovação ("continue")

| Etapa | Escopo (SDD) | Status | Evidência | Portão |
|---|---|---|---|---|
| **0. Linha de base** | T0 | concluída | [T0-baseline.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/T0-baseline.md) | Cada D1–D12/S1–S4 tem veredito com evidência; latências medidas; DIVERGENCIAS.md criado |
| **1. Segurança urgente** | H8, S1–S3, T12 parcial | 1: concluída, pendente: rotação de credenciais (usuário) | [Etapa-1-decomposicao.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/Etapa-1-decomposicao.md), [test_stage1_security.ts](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/test_stage1_security.ts) | 100% segredos literais removidos; launch_app com aliases exatos e shell user-only; path.relative + realpath; bloqueio de AppData/.ssh/.aws/credentials/extensões/Startup; host:porta aceito; extractActionTags real validado |
| **2. Hotfix de salvamento** | H1, H2, H3, H4, H9 | concluída | [Etapa-2-decomposicao.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/Etapa-2-decomposicao.md), [test_stage2_hotfix.ts](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/test_stage2_hotfix.ts) | Prompt sem cortes (orçamento estruturado); max_tokens parametrizado; dual-parser v2/<tool>; captura real de executeOsTool; fallback de falso sucesso removido |
| **3. Memória de trabalho** | H5, H6 | concluída | [Etapa-3-decomposicao.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/Etapa-3-decomposicao.md), [test_stage3_memory.ts](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/test_stage3_memory.ts) | "Pesquise X" → "salve" salva conteúdo completo via workingMemory; 40 átomos não apagam explícitos (pinned protection); deduplicação por similaridade ativa |
| **3.1. Patch de rigor** | Itens 1–8 (Patch) | concluída | [Etapa-3.1-decomposicao.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/Etapa-3.1-decomposicao.md), [test_stage3_1_patch.ts](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/test_stage3_1_patch.ts) | 78/78 testes aprovados; ToolOutcome {ok, message, errorCode}; isolamento de tags abertas contra truncamento; save_note com useLastContent e notas curtas preservadas; workingMemory <=3000ch; memoryCompressor com negações e teto 80; H6 com 40 fatos distintos preservando explícitos; Gemini tokens >=2048; isPathAllowed em list_dir/open_folder e mock seguro em launch_app; 0 chaves hardcoded. |
| **3.2. Patch de rigor v2** | Itens 1–8 (Patch v2) | concluída | [Etapa-3.2-decomposicao.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/Etapa-3.2-decomposicao.md), [test_stage3_2_patch.ts](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/test_stage3_2_patch.ts) | 51/51 testes aprovados (129 no total); isToolFailure usa SOMENTE .ok; streaming TTS emite prosa antes da tag; save_note com useLastContent (aceita string "true") ou hasSaveIntent na consulta; lastContent higienizado e search_result protegido; migração não expira átomos sem source (salvo voláteis); chave única para "lembre que"; hasSaveIntent sem "salve" isolado; chamada real ao Gemini (688 palavras, finishReason: STOP); launch_app valida spawn e código de saída. |
| **4. Observabilidade** | T7 | pendente | | read_logs/runtime_status funcionam; segredos redigidos; diagnóstico com causa |
| **5. ToolRegistry** | T3 | pendente | | Todas ferramentas migradas; matriz de risco; confirmação por voz em ações críticas |
| **6. Persona modular** | T2, T10 | pendente | | Prompt por módulos com orçamento; auto-conhecimento gerado do registry |
| **7. Loop de agente** | T4, T5 | pendente | | Fluxos 1–5 passam; 0 afirmações de sucesso sem ok:true; latência controlada |
| **8. Inteligência de agenda/notas/memória** | T6 | pendente | | Tabela de decisão implementada; evals de casos reais passam |
| **9. Conhecimento e pesquisa** | T8, T9 | pendente | | Casos técnicos passam; fetch_url seguro; sem fontes inventadas |
| **10. Refactor** | T11 | pendente | | Testes de caracterização verdes antes/depois; diff líquido negativo |
| **11. Evals e rollout** | T13, T14 | pendente | | 20 casos T13 passam; flags e rollback testados; RELATORIO_FINAL.md |

## Decisões tomadas
- Inicialização do plano de ação em 28/10/2026.
- Etapa 2: Implementado safeParseJson para strings multilinha, extração antecipada de tags no splitter de TTS e remoção de falso sucesso.
- Etapa 3: Criado WorkingMemoryService (TTL 30 min) para retenção de receitas e buscas; suporte a pinned/source em MemoryAtom com proteção total contra evicção de fatos explícitos; deduplicação Jaccard; fallback de save_note para lastContent.
- Etapa 3.2: Rigor absoluto em isToolFailure (.ok exclusivo), desacoplamento de prosa em streaming TTS, proteção de busca web, migração segura de memória, suporte a chave semântica única para "lembre que", e validação de processos via spawn/exitCode no launch_app.

## Pendências / bloqueios
- Nenhuma no momento.

## Limitações conhecidas registradas para etapas futuras
- **Etapa 7 (Loop de agente com Tool antes da fala):** No fluxo atual do modelo Gemini via streaming de turno único, a resposta textual com confirmação de sucesso ("Salvei a nota, senhor") pode ser emitida pelo modelo no mesmo turno em que a tag de ação é emitida, precedendo a resolução assíncrona da ferramenta (`executeOsTool`). Caso a ferramenta falhe na execução em segundo plano, o Jarvis reporta o erro sequencialmente após a frase inicial. Esta limitação de arquitetura de turno será integralmente sanada na **Etapa 7** através da adoção do loop de agente ReAct/Tool Calling estrito, onde a ferramenta é executada e seu resultado estruturado (`ok: true/false`) é retornado ao modelo antes da composição da fala definitiva do assistente.

## Divergências SDD x código (resumo)
- Registrado em [DIVERGENCIAS.md](file:///c:/Users/willbio/Desktop/jarvis/docs/sdd/DIVERGENCIAS.md): `electron.d.ts` localizado em `src/types/electron.d.ts`; fallback DeepInfra em 220 tokens; SearXNG local ativo com status HTTP 200.
