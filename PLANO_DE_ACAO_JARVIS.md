# PLANO DE AÇÃO — como o agente executa o SDD_JARVIS_AGENTE_v2.md

## 1. PROMPT MESTRE (cole no agente de código, na raiz do repositório)

```
Você vai evoluir o Jarvis seguindo o SDD em docs/sdd/SDD_JARVIS_AGENTE_v2.md e o plano em docs/sdd/PLANO_DE_ACAO_JARVIS.md.

REGRAS:
1. Leia o SDD inteiro e o PLANO. Depois leia docs/sdd/PROGRESSO.md (se existir) e continue de onde parou. Se não existir, crie-o com a lista de etapas do PLANO, todas "pendente".
2. Trabalhe UMA etapa por vez, na ordem do PLANO. Não avance sem o portão (gate) da etapa passar.
3. Para cada etapa: (a) escreva docs/sdd/<etapa>-decomposicao.md com abordagens possíveis, prós/contras, riscos, escolha e sub-tarefas folha; (b) implemente sub-tarefa por sub-tarefa, 1 commit cada; (c) rode a verificação do portão e cole a EVIDÊNCIA (log, saída de teste, medida) no arquivo de decomposição; (d) atualize PROGRESSO.md.
4. Inspecione o código real antes de agir. Se algo contradiz o SDD, o código vence: registre em docs/sdd/DIVERGENCIAS.md.
5. Nunca declare "concluído" sem evidência. Se não conseguir verificar, marque "bloqueado" e diga por quê.
6. Mudanças cirúrgicas e reversíveis. Não quebre o pipeline de voz. Nunca imprima nem commite segredos.
7. Ao fim de cada etapa, pare e entregue um resumo de no máximo 10 linhas: o que mudou, evidência, riscos, próxima etapa. Aguarde meu "continue".
Comece pela Etapa 0.
```

## 2. ETAPAS, ORDEM E PORTÕES

Cada etapa cabe numa sessão do agente. O estado vive em `docs/sdd/PROGRESSO.md` (o agente retoma dali, mesmo sem memória da conversa anterior).

| Etapa | Escopo (SDD) | Portão (só avança se...) |
|---|---|---|
| **0. Linha de base** | T0 | Cada D1–D12/S1–S4 tem veredito com evidência; latências medidas (1ª fala voz e texto); `DIVERGENCIAS.md` criado |
| **1. Segurança urgente** | H8, S1–S3, T12 parcial | Segredos fora do código; **você rotacionou** Cloudflare e Apinex (ação sua, o agente só avisa); `launch_app "calc & calc"` rejeitado; tag com `write_file` não executa |
| **2. Hotfix de salvamento** | H1, H2, H3, H4, H9 | Prompt sem cortes (log); receita longa salva íntegra em Notas; falha de `notesCreate` vira fala com erro real; sem "sucesso" falso |
| **3. Memória de trabalho** | H5, H6 | "Pesquise X" → "salve" salva o conteúdo completo; 40 átomos gravados não apagam os explícitos |
| **4. Observabilidade** | T7 | `read_logs`/`runtime_status` funcionam; segredos redigidos nos logs; falha simulada é diagnosticada com causa correta |
| **5. ToolRegistry** | T3 | Todas as ferramentas migradas; matriz de risco aplicada; confirmação por voz funcionando em `write_file`/`purge_memory` |
| **6. Persona modular** | T2, T10 | Prompt por módulos com relatório de orçamento; "o que você faz?" gerado do registry |
| **7. Loop de agente** | T4, T5 | Fluxos 1–5 da T4 passam; 0 afirmações de sucesso sem `ok:true`; latência da 1ª fala dentro da margem |
| **8. Inteligência de agenda/notas/memória** | T6 | Tabela de decisão implementada; casos 1–7, 11, 12, 18 da T13 passam |
| **9. Conhecimento e pesquisa** | T8, T9 | Casos 8–10 da T13 passam; `fetch_url` com bloqueio de rede privada; 20 perguntas técnicas com rubrica |
| **10. Refactor** | T11 | Testes de caracterização verdes antes e depois; diff líquido negativo |
| **11. Evals e rollout** | T13, T14 | 20 casos da T13 passam; flags e rollback testados; `RELATORIO_FINAL.md` |

**Por que essa ordem:** primeiro o que protege (1), depois o que conserta o que você sente hoje (2–3), depois o que permite medir e diagnosticar (4), e só então a base nova (5–7). Assim, cada etapa deixa o app melhor do que estava e nunca em estado quebrado.

## 3. MODELO DO `docs/sdd/PROGRESSO.md` (o agente cria e mantém)

```
# PROGRESSO
Etapa atual: 0
| Etapa | Status (pendente/em andamento/bloqueado/concluída) | Evidência (link p/ arquivo) | Commit final |
| 0 | pendente | | |
...
## Decisões tomadas
## Pendências / bloqueios
## Divergências SDD x código (resumo)
```

## 4. COMO VOCÊ CONDUZ (gasto mínimo de tokens)

1. Cole o prompt mestre. Espere o resumo da Etapa 0.
2. Leia só o resumo (10 linhas) e o portão. Se estiver ok, responda apenas: `continue`.
3. Se o agente disser "bloqueado" ou "divergência", cole a mensagem aqui comigo que eu ajusto o plano.
4. **Ação sua obrigatória na Etapa 1:** rotacionar o token da Cloudflare e a chave da Apinex nos painéis deles e colocar os novos só no `.env`.
5. Teste manual rápido ao fim das etapas 2, 3 e 7 (são as que mudam o que você sente): peça uma receita, diga "gostei, salva", e provoque uma falha (desligue a internet) para ver o diagnóstico.

## 5. SE O AGENTE TRAVAR OU SE PERDER

- Sem contexto da sessão anterior: peça "leia PROGRESSO.md e continue".
- Etapa grande demais: peça "desmembre a etapa em duas sessões e registre no PROGRESSO.md".
- Regressão na voz: reverta o último commit e peça para refazer em flag desligada (T14).
- Divergência recorrente do SDD: peça para atualizar o SDD (não só o código) para refletir a realidade.
