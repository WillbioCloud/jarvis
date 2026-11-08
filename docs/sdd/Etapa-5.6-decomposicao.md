# Decomposição Técnica — Etapa 5.6 (Autonomia Cognitiva, Grafo Hierárquico, Auditoria de Projetos e Roteamento de IA)

## 1. Visão Geral e Justificativa Arquitetural

A **Etapa 5.6** consolida a transição do JARVIS de um assistente puramente reativo para um **agente executivo autônomo e parceiro cognitivo de alto nível**. Esta etapa resolve limitações identificadas no uso diário:

1. **Roteamento Dinâmico de Modelos (Pilar 1):**
   - Substituição da seleção estática de modelos Apinex por um roteador do Sistema 1 (`selectOptimalModel`) operando em `< 5ms` na CPU, selecionando o modelo especializado com base no perfil da tarefa (`code_architecture`, `cognitive_reflection`, `creative_writing`, `quick_classification`, `fast_voice_chat`) e isolando modelos instáveis via quarentena temporária (pinning de saúde).
2. **Grafo Cognitivo Hierárquico e Biometria Visível (Pilar 2):**
   - Expansão do modelo de dados do `MemoryAtom` com 4 novas categorias (`conhecimentos`, `comportamento`, `biometria`, `comercial`) e caminhos hierárquicos multi-nível (`hierarchyPath`), com renderização em constelações ramificadas no `KnowledgeGraphView.tsx` e espelhamento automático da biometria vocal (`bio_perfil_vocal_senhor`).
3. **Extrator Cognitivo Autônomo (Pilar 2 & 3):**
   - Aprendizado contínuo sobre noções, técnicas, gargalos de comportamento (esquecimento, perfeccionismo, adiamento de entregas) e aspectos comerciais (clientes, receio de cobrar), convertidos em regras de conduta para o Jarvis.
4. **Auditor Autônomo de Projetos Zero-Token (Pilar 3):**
   - Scanner local em Node.js (`electron/projectAuditor.ts`) que mapeia diretórios de código no Desktop, Documents e Downloads em `< 200ms` sem gastar tokens, calculando horas investidas, aceleração com Agentes IA (`aiAgentAcceleratedDays`) e formulando intervenções estratégicas para destravar projetos e prazos.
5. **Sentinela Proativo "Intrometido Inteligente" (Pilar 4):**
   - Ampliação de `evaluateAmbientDoubt` no `wakeWordService.ts` com apoio do `SystemOneEngine`, permitindo aprendizado silencioso de preferências faladas no ambiente e intervenção imediata em hesitações e dilemas abertos (cooldown reduzido para 35s).

---

## 2. Análise de Abordagens, Prós e Contras

| Critério | Abordagem A: Processamento em Nuvem Integral (Tokens Pesados) | Abordagem B: Heurísticas Simples e Regex Local | Abordagem C: Híbrido Sistema 1 Local + Auditor Zero-Token + Nuvem Especializada (Adotada) |
| :--- | :--- | :--- | :--- |
| **Custo de Tokens** | Crítico (gastaria milhões lendo código e ouvindo ambiente) | Zero, porém cego e incapaz de entender contexto | **Mínimo Absoluto (Zero tokens no scanner local e Sistema 1 na CPU)** |
| **Latência de Roteamento** | Alta (> 300ms via API externa) | Baixa (< 1ms), porém rígida | **Ultrabaixa (< 5ms na CPU via Sistema 1)** |
| **Precisão de Grafo** | Média (alucinações frequentes) | Baixa (limitada a tags fixas) | **Alta (Grafo com hierarquia estruturada `hierarchyPath`)** |
| **Independência Offline** | Nula (requer internet para tudo) | Total, mas sem inteligência | **Alta (Auditoria, Sistema 1 e Grafo funcionam 100% offline)** |

---

## 3. Matriz de Riscos e Mitigações

1. **Risco: Regressão em testes existentes de memória (Etapas 3 a 3.4):**
   - *Mitigação:* `ingestInteraction` preserva integralmente as regras e regexes legadas, estendendo com `ingestAutonomousCognitiveInsights` sem alterar os contratos dos testes já validados.
2. **Risco: Lentidão ou travamento de I/O no escaneamento de arquivos do disco:**
   - *Mitigação:* Limite estrito de 2 níveis de profundidade, exclusão obrigatória de pastas pesadas (`node_modules`, `.git`, `dist`, `build`, `.next`, `out`, `AppData`), leitura assíncrona com `fs.promises` e tolerância a falhas de permissão (`try/catch`).
3. **Risco: Falhas consecutivas de modelos na Apinex causando lentidão no stream:**
   - *Mitigação:* Mapa de quarentena `apinexModelQuarantine` de 10 minutos. Se um modelo falhar por timeout ou 4xx/5xx, os próximos turnos pulam o modelo imediatamente sem aguardar novos timeouts.
4. **Risco: Intervenções excessivas do Sentinela causando incômodo ao usuário:**
   - *Mitigação:* Threshold de confiança calibrado (0.62) e cooldown de segurança de 35 segundos entre intervenções não solicitadas.

---

## 4. Decomposição das Sub-tarefas

### Sub-tarefa 5.6.1: Roteador Dinâmico de Modelos via Sistema 1
- Em `electron/systemOne.ts`: interface `ModelSelectionDecision`, tipos de `TaskProfile` e método `selectOptimalModel`.
- Em `electron/main.ts`: mapa de quarentena `apinexModelQuarantine`, seleção dinâmica em `apinex:stream-start`, adição de `free/qwen-3.8-max` e IPC `systemone:select-model`.
- Em `electron/preload.ts`, `src/types/electron.d.ts` e `src/services/systemOneClient.ts`: exposição da API protegida.
- Em `src/services/geminiStream.ts`: consumo de `selectModel` para ajuste de modelo e tokens.

### Sub-tarefa 5.6.2: Grafo Hierárquico Multi-Nível e Espelhamento da Biometria Vocal
- Em `src/services/memoryCompressor.ts`: expansão de `MemoryCategory` e `MemoryAtom` (`hierarchyPath`, `parentKey`, `source`), suporte em `upsertAtom` e método `syncBiometricProfileAtom`.
- Em `src/services/toolRegistry.ts` e `src/services/geminiStream.ts`: chamada automática a `syncBiometricProfileAtom`.
- Em `src/components/KnowledgeGraphView.tsx`: suporte a 4 novas categorias visuais, montagem de sub-ramos intermediários em `buildGraphData` e exibição de breadcrumbs no drawer.

### Sub-tarefa 5.6.3: Extrator Cognitivo Autônomo de Conversa
- Em `src/services/memoryCompressor.ts`: método `ingestAutonomousCognitiveInsights` capturando conhecimentos artísticos/técnicos, estilo de trabalho, pontos de atenção (esquecimento, prazos) e contexto comercial (clientes, precificação).
- Integração em `geminiStream.ts` pós-turno (`onComplete`).

### Sub-tarefa 5.6.4: Auditor Autônomo de Projetos Zero-Token e Conselheiro de Entrega
- Criar `electron/projectAuditor.ts`: varredura local zero-token em Desktop, Documents e Downloads, cálculo de horas e `aiAgentAcceleratedDays`, persistência atômica em `jarvis_projects_index.json` e formulação de intervenções estratégicas.
- IPCs em `electron/main.ts`: `projects:scan`, `projects:list`, `projects:update-status`, `projects:next-intervention`.
- Novas ferramentas em `src/services/toolRegistry.ts`: `scan_workspace_projects`, `update_project_status`, `inspect_project_summary`.

### Sub-tarefa 5.6.5: Sentinela Proativo "Intrometido Inteligente"
- Em `electron/systemOne.ts`: `evaluateAmbientIntervention(transcript)`.
- Em `src/services/wakeWordService.ts`: ampliação de `evaluateAmbientDoubt` com cooldown 35s, limite 12 chars e aprendizado passivo contínuo.

### Sub-tarefa 5.6.6: Testes Unitários, Teste de Portão e Gate Oficial
- Criar `tests/unit/projectAuditor.test.ts`.
- Criar `tests/unit/autonomousMemoryAndRouting.test.ts`.
- Criar `docs/sdd/test_stage5_6_autonomy_projects.ts`.
- Atualizar `package.json` (`test` script), rodar `npm test`, salvar log literal em `docs/sdd/logs/npm-test-stage5_6.txt`, atualizar `PROGRESSO.md` e `DIVERGENCIAS.md`.

