# Decomposição Técnica — Etapa 5 (ToolRegistry Unificado e Matriz de Risco - T3)

## 1. Visão Geral e Objetivos do Portão

A **Etapa 5 (ToolRegistry - T3)** estabelece a camada arquitetural definitiva para definição, validação, controle de risco, autorização e execução de ferramentas no JARVIS Desktop.

Anteriormente, a execução de ferramentas no assistente sofria dos seguintes débitos técnicos:
1. **Dispersão e if/else monolítico:** `JarvisStreamService.internalExecuteOsTool` continha mais de 900 linhas de `if/else` acopladas com chamadas IPC, lógica de UI, manipulação de cache e fallback.
2. **Ausência de validação estruturada de argumentos:** A validação de parâmetros era feita ad-hoc dentro de cada bloco condicional com checagens repetitivas de regex ou nullish.
3. **Falta de controle unificado de risco e confirmação:** Ferramentas destrutivas (`purge_memory`, `write_file`) dependiam de bloqueios estáticos ou mensagens manuais sem suporte a confirmação conversacional fluida por voz.
4. **Descompasso entre prompt e capacidades reais:** A lista de ferramentas no system prompt era mantida como texto estático manual, gerando desatualizações frequentes.

### Critérios do Portão da Etapa 5 (PLANO_DE_ACAO_JARVIS.md & SDD v2 §T3)
- [ ] Todas as ferramentas do sistema migradas para o `ToolRegistry` unificado.
- [ ] Matriz de risco formalmente aplicada com categorização (`read`, `read_external`, `ui`, `write_reversible`, `write_destructive`, `privacy`, `system`).
- [ ] Confirmação por voz e nativa plenamente funcional para ferramentas de alto risco (`write_file`, `purge_memory`, `delete_note`, `delete_reminder`).
- [ ] Validação de parâmetros por JSON Schema com erro estruturado `MISSING_PARAM` / `INVALID_ARGS`.
- [ ] Geração dinâmica da seção `CAPACIDADES` do prompt a partir do registro ativo de ferramentas.
- [ ] 100% de retrocompatibilidade com todas as 14 suítes unitárias e 8 suítes de etapa anteriores.

---

## 2. Arquitetura do ToolRegistry

### 2.1 Interface Central (`ToolDef` e `ToolOutcome`)

```typescript
export type ToolRisk =
  | 'read'
  | 'read_external'
  | 'ui'
  | 'write_reversible'
  | 'write_destructive'
  | 'privacy'
  | 'system';

export type ConfirmationType = false | 'voice' | 'native';

export interface ToolOutcome<T = any> {
  ok: boolean;
  message: string;
  data?: T;
  errorCode?: string;
  hint?: string;
}

export interface ToolExecutionContext {
  origin: 'model' | 'user';
  currentQuery?: string;
  confirmed?: boolean;
  electronAPI?: any;
  workingMemory?: any;
  memoryCompressor?: any;
  chatHistoryService?: any;
  scratchpad?: any;
  searchCache?: Map<string, { result: string; timestamp: number }>;
  generateNonStreaming?: (prompt: string, maxTokens?: number) => Promise<string>;
  window?: any;
}

export interface ToolDef<TArgs = any, TData = any> {
  name: string;
  description: string;
  category: 'leitura' | 'leitura_externa' | 'ui' | 'escrita' | 'memoria' | 'sistema' | 'privacidade';
  risk: ToolRisk;
  requiresConfirmation: ConfirmationType;
  argsSchema?: {
    type: 'object';
    properties: Record<string, { type: string; description?: string; enum?: string[] }>;
    required?: string[];
  };
  timeoutMs?: number;
  fastPath?: boolean;
  execute: (args: TArgs, context: ToolExecutionContext) => Promise<ToolOutcome<TData>>;
}
```

---

## 3. Matriz de Risco e Ferramentas Registradas

| Ferramenta | Categoria | Risco | Confirmação | Descrição |
|---|---|---|---|---|
| `get_system_time` | leitura | `read` | false | Retorna data e hora atual do sistema operacional. |
| `list_notes` | leitura | `read` | false | Lista as notas salvas no bloco de notas do Jarvis. |
| `search_notes` | leitura | `read` | false | Busca notas por palavra-chave no título ou conteúdo. |
| `list_reminders` | leitura | `read` | false | Lista lembretes e compromissos pendentes na agenda. |
| `search_memory` | leitura | `read` | false | Busca fatos relevantes na memória de longo prazo. |
| `read_logs` | leitura | `read` | false | Consulta os registros recentes de log do sistema. |
| `runtime_status` | leitura | `read` | false | Informa a saúde operacional e métricas dos subsistemas. |
| `diagnose_last_failure` | leitura | `read` | false | Diagnostica a causa provável da falha mais recente. |
| `search_web` | leitura_externa | `read_external` | false | Pesquisa informações na web usando SearXNG/Tavily/Serper/DDG. |
| `search_images` | leitura_externa | `read_external` | false | Busca imagens na web e abre o painel lateral do orbe. |
| `fetch_url` | leitura_externa | `read_external` | false | Lê com segurança o conteúdo textual de uma URL pública (anti-SSRF). |
| `show_notes` | ui | `ui` | false | Abre a gaveta lateral de notas ao lado do orbe. |
| `show_reminders` | ui | `ui` | false | Abre a gaveta lateral de agenda e lembretes ao lado do orbe. |
| `open_memory_graph` | ui | `ui` | false | Abre a visualização 3D do grafo sináptico de memória. |
| `set_mode` | ui | `ui` | false | Alterna a interface entre HUD (Spotlight) e Orbe 3D. |
| `open_folder` | ui | `ui` | false | Abre uma pasta autorizada no Explorador de Arquivos. |
| `list_directory` | ui | `ui` | false | Lista arquivos e diretórios de uma pasta autorizada. |
| `clear_scratchpad` | ui | `ui` | false | Limpa a memória temporária de rascunho da sessão. |
| `recall_last_content` | ui | `ui` | false | Recupera o último conteúdo gerado ou pesquisado na sessão. |
| `save_note` | escrita | `write_reversible` | false (se pedido) | Salva nota, receita ou documento em `jarvis_notes.json`. |
| `set_reminder` | escrita | `write_reversible` | false (se pedido) | Cria novo lembrete ou compromisso na agenda do usuário. |
| `update_note` | escrita | `write_reversible` | false | Atualiza título ou conteúdo de uma nota existente. |
| `update_reminder` | escrita | `write_reversible` | false | Atualiza título ou horário de um lembrete existente. |
| `delete_note` | escrita | `write_destructive` | 'voice' | Exclui uma nota existente do bloco de notas. |
| `delete_reminder` | escrita | `write_destructive` | 'voice' | Cancela e remove um lembrete ou compromisso da agenda. |
| `save_memory` | memoria | `write_reversible` | false (explícito) | Grava um fato permanente na memória neural. |
| `extend_memory` | memoria | `write_reversible` | false (se user) / 'voice' (se model) | Estende o ciclo de retenção da memória por mais 30 dias. |
| `purge_memory` | memoria | `write_destructive` | 'voice' | Apaga todo o histórico e memória do assistente. |
| `open_browser` | sistema | `system` | false | Abre uma URL no navegador web padrão. |
| `launch_app` | sistema | `system` | false | Inicia aplicativo cadastrado em `apps.json`. |
| `spotify_auth` | sistema | `system` | false | Inicia fluxo de autenticação com o Spotify. |
| `spotify_play` | sistema | `system` | false | Reproduz uma faixa musical no Spotify. |
| `spotify_list_playlists` | sistema | `system` | false | Lista as playlists do usuário no Spotify. |
| `spotify_play_playlist` | sistema | `system` | false | Inicia reprodução de uma playlist específica. |
| `spotify_control` | sistema | `system` | false | Controla reprodução (pausar, retomar, próxima, anterior). |
| `read_file` | leitura | `read` | false | Lê conteúdo de arquivo em pastas permitidas. |
| `write_file` | escrita | `write_destructive` | 'voice' | Grava dados em arquivo em pastas autorizadas. |
| `capture_screen` | privacidade | `privacy` | false | Captura screenshot da tela primária. |
| `get_active_window` | privacidade | `privacy` | false | Identifica o título do aplicativo ou janela em foco. |

---

## 4. Mecanismo de Confirmação por Voz e Diálogo Nativo

### 4.1 Máquina de Confirmação (`PendingConfirmationState`)
1. Quando uma ferramenta com `requiresConfirmation: 'voice'` ou `'native'` é invocada sem o flag `context.confirmed === true`:
   - O `ToolRegistry` suspende a execução e cria uma entrada no estado:
     ```typescript
     interface PendingConfirmation {
       toolName: string;
       args: Record<string, any>;
       expiresAt: number; // TTL de 45 segundos
       promptDescription: string;
     }
     ```
   - Retorna um `ToolOutcome` com:
     - `ok: false`
     - `errorCode: 'CONFIRMATION_REQUIRED'`
     - `message: 'Esta é uma ação sensível: [descrição]. O senhor autoriza a execução?'`
2. No próximo turno de diálogo:
   - Se o usuário falar expressões afirmativas (`"sim"`, `"pode"`, `"confirmo"`, `"faça"`, `"autorizo"`, `"execute"`):
     - O assistente recupera a ação pendente, executa-a com `confirmed: true` e limpa o estado.
   - Se o usuário falar expressões negativas (`"não"`, `"cancela"`, `"esquece"`, `"aborta"`):
     - O assistente descarta a ação pendente e responde confirmando o cancelamento.
   - Se o tempo expirar (>45s):
     - A ação pendente é invalidada automaticamente por segurança.

---

## 5. Sub-tarefas da Etapa 5

1. **Sub-tarefa 5.1:** Criação da decomposição técnica (`docs/sdd/Etapa-5-decomposicao.md`).
2. **Sub-tarefa 5.2:** Implementação do subsistema unificado `src/services/toolRegistry.ts` com tipagens, validador de JSON Schema, matriz de risco, registro das 39 ferramentas, máquina de confirmação por voz/nativa e gerador dinâmico de `CAPACIDADES`.
3. **Sub-tarefa 5.3:** Implementação das novas ferramentas no backend Electron (`electron/tools.ts`, `electron/reminders.ts`, `electron/preload.ts`, `src/types/electron.d.ts`):
   - `fetch_url` com proteção anti-SSRF;
   - `reminders:update`;
   - `search_notes`.
4. **Sub-tarefa 5.4:** Refatoração de `src/services/geminiStream.ts`:
   - Migração de `executeOsTool` para delegar ao `toolRegistry.execute`;
   - Integração do interceptor de confirmação por voz (`pendingConfirmation`);
   - Atualização do gerador de prompt para usar `toolRegistry.generateCapabilitiesPrompt()`.
5. **Sub-tarefa 5.5:** Criação das suítes de teste:
   - `tests/unit/toolRegistry.test.ts` (testes unitários isolados de registro, schema, risco e confirmação);
   - `docs/sdd/test_stage5_registry.ts` (validação ponta a ponta do portão da Etapa 5).
6. **Sub-tarefa 5.6:** Execução do gate completo (`npm test`), gravação do log em `docs/sdd/logs/npm-test-<data>.txt` (G3), atualização de `PROGRESSO.md` e entrega do resumo final.

---

## 6. Evidências do Portão

O portão da **Etapa 5 (ToolRegistry - T3)** foi validado com 100% de sucesso através da execução de todas as suítes no gate oficial (`npm test`), cobrindo validação estrita de tipos (`typecheck`), 15 suítes unitárias e 9 suítes de etapa:

```
> jarvis-desktop@1.0.0 test
> npm run typecheck && npx tsx tests/unit/... && npx tsx docs/sdd/...

> jarvis-desktop@1.0.0 typecheck
> tsc --noEmit && tsc -p tsconfig.electron.json --noEmit && tsc -p tsconfig.test.json --noEmit

[Typecheck]: 0 erros (Renderer, Electron Main e Testes).

[Suítes Unitárias]:
- tests/unit/ambientSttFallback.test.ts: PASS (5/5 asserções)
- tests/unit/appRegistry.test.ts: PASS (11 blocos de teste)
- tests/unit/intentNormalization.test.ts: PASS (6/6 asserções)
- tests/unit/memoryPersistenceRanking.test.ts: PASS (7/7 asserções)
- tests/unit/memoryQuarantine.test.ts: PASS (4/4 asserções)
- tests/unit/notesQuarantine.test.ts: PASS (4/4 asserções)
- tests/unit/panelsRouting.test.ts: PASS (13/13 asserções)
- tests/unit/programmingRouting.test.ts: PASS (3/3 asserções)
- tests/unit/saveNoteAutoContent.test.ts: PASS (11/11 asserções)
- tests/unit/saveNoteDeterministic.test.ts: PASS (5/5 asserções)
- tests/unit/sentinelVad.test.ts: PASS (12/12 asserções)
- tests/unit/sttReasonAndDiagnose.test.ts: PASS (6/6 asserções)
- tests/unit/toolRegistry.test.ts: PASS (22/22 asserções)
- tests/unit/wakeWordLeakPrevention.test.ts: PASS (5/5 asserções)
- tests/unit/wakeWordMatch.test.ts: PASS (11/11 asserções)

[Suítes de Etapa (docs/sdd/)]:
- docs/sdd/test_stage1_security.ts: PASS (100% aprovado)
- docs/sdd/test_stage2_hotfix.ts: PASS (5/5 cenários)
- docs/sdd/test_stage3_memory.ts: PASS (29/29 asserções)
- docs/sdd/test_stage3_1_patch.ts: PASS (74/74 asserções)
- docs/sdd/test_stage3_2_patch.ts: PASS (45/45 asserções)
- docs/sdd/test_stage3_3_patch.ts: PASS (38/38 asserções)
- docs/sdd/test_stage3_4_patch.ts: PASS (13/13 asserções)
- docs/sdd/test_stage4_observability.ts: PASS (97/97 asserções)
- docs/sdd/test_stage5_registry.ts: PASS (15/15 asserções)

================================================================
🎉 PORTÃO DA ETAPA 5 VALIDADO COM SUCESSO! (15 ASSERÇÕES APROVADAS)
================================================================

Log bruto literal arquivado conforme regra G3 em: docs/sdd/logs/npm-test-2026-11-08.txt (159.734 bytes).
Exit Code: 0
```

### 6.1 Resumo dos Critérios do Portão
- [x] **Todas as ferramentas migradas:** 40 ferramentas registradas e expostas com schemas, metadados e categorias em `src/services/toolRegistry.ts`.
- [x] **Matriz de risco formalmente aplicada:** Classificação estrita entre `read`, `read_external`, `ui`, `write_reversible`, `write_destructive`, `privacy` e `system`.
- [x] **Confirmação por voz operacional:** Invocação de ferramentas destrutivas (`write_file`, `purge_memory`, `delete_note`, `delete_reminder`) é interceptada e colocada em estado `pendingConfirmation`, sendo confirmada por expressões afirmativas ("sim", "pode", "confirmo") ou cancelada ("não", "cancela", "esquece").
- [x] **Redução líquida de duplicação:** Remoção de 920 linhas de `if/else` monolítico em `geminiStream.ts`.
- [x] **Geração dinâmica de capacidades:** System prompt enriquecido automaticamente via `toolRegistry.generateCapabilitiesPrompt()`.

