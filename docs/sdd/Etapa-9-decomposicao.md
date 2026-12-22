# Etapa 9 — Conhecimento Técnico Local, Qualidade da Pesquisa Web & Membro "Tato" Completo

## 1. Visão Geral da Entrega

A **Etapa 9** unifica três pilares fundamentais de maturidade autônoma do JARVIS:
1. **SDD T8 — Conhecimento Técnico Local & Knowledge Packs BM25-Lite:**
   Motor semântico determinístico de altíssima velocidade (< 5ms de latência) que indexa conhecimentos essenciais da stack de engenharia (TypeScript/React 19, Supabase RLS, Spring Boot/.NET 8, Agentes IA/n8n/Asaas, Godot 3D/Swift) com **zero consumo de tokens externos** e injeção controlada sob orçamento estrito `<= 1200 caracteres`.
2. **SDD T9 — Qualidade da Pesquisa Web, Reescrita de Query e Atribuição:**
   Otimização semântica de queries (`optimizeSearchQuery`) removendo muletas conversacionais, detecção de tópicos voláteis/tempo real (`isVolatileQuery`) com bypass forçado de cache de 15 minutos, deduplicação de fontes por URL e enriquecimento automático via `fetch_url` para snippets curtos (< 180 chars). Neutralização estrita de prompt injection contra tentativas de injeção de tags em dados externos.
3. **Membro "Tato" Completo no Sistema Operacional:**
   Conjunto de 5 ferramentas táticas e seguras de manipulação de sistema de arquivos dentro das raízes autorizadas (`Desktop`, `Documents`, `Downloads`, `Pictures`, `Music`, `Videos` e raiz do projeto), respeitando rigorosamente a barreira de caminhos sensíveis (`isSensitivePath`):
   - `create_folder`: Criação recursiva de diretórios e subpastas.
   - `move_or_rename_item`: Movimentação e renomeação cirúrgica com verificação de integridade e bloqueio de arquivos `.json` na raiz do projeto.
   - `copy_item`: Cópia recursiva segura entre destinos autorizados.
   - `edit_file`: Edição atômica nos modos `replace`, `append` e `prepend` com allowlist de extensões de código/texto e proteção contra arquivos sensíveis.
   - `delete_file_or_folder`: Exclusão protegida com envio para a **Lixeira do Sistema** (`shell.trashItem`), exigência obrigatória de confirmação vocal (`requiresConfirmation: 'voice'`) e blindagem inviolável contra exclusão das raízes de pastas do usuário e do projeto.

---

## 2. Arquitetura do Membro "Tato" (`electron/tools.ts`, `electron/toolPolicy.ts`, `src/services/toolRegistry.ts`)

```
+-----------------------------------------------------------------------------------+
|                            COMANDOS DO USUÁRIO                                   |
|   "crie uma pasta X no desktop"  |  "renomeie A para B"  |  "exclua o arquivo Y"   |
+-----------------------------------------------------------------------------------+
                                         │
                                         ▼
                     ┌───────────────────────────────────────┐
                     │ detectLocalToolIntent (geminiStream)  │
                     └───────────────────────────────────────┘
                                         │
                                         ▼
                     ┌───────────────────────────────────────┐
                     │   ToolRegistry (Matriz de Risco)      │
                     │  - create_folder: write_reversible   │
                     │  - move_or_rename_item: reversible   │
                     │  - copy_item: write_reversible       │
                     │  - edit_file: write_reversible       │
                     │  - delete_file_or_folder: DESTRUCTIVE │ ──► Exige Confirmação Vocal
                     └───────────────────────────────────────┘
                                         │
                                         ▼ IPC
                     ┌───────────────────────────────────────┐
                     │     Processo Principal (tools.ts)     │
                     │  - resolveUserDirectoryPath()         │
                     │  - isSensitivePath() (Anti-Vazamento) │
                     │  - isPathAllowed() (Raízes Seguras)   │
                     │  - Proteção de Raízes do Sistema      │
                     └───────────────────────────────────────┘
                                         │
            ┌────────────────────────────┼────────────────────────────┐
            ▼                            ▼                            ▼
  fs.promises.mkdir            fs.promises.rename / cp       shell.trashItem
   (create_folder)               (move / copy / edit)       (delete para Lixeira)
```

### 2.1 Políticas de Segurança das Ferramentas do Tato
- **Allowlist de Raízes:** Apenas Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos e pasta do projeto. `AppData`, `System32`, `.ssh`, `.aws`, `.git` são bloqueados imediatamente.
- **Proteção Anti-Destruição de Raiz:** Tentativas de deletar ou mover a própria pasta `Desktop`, `Documents`, `Downloads` ou a pasta do projeto JARVIS são interceptadas com erro de segurança.
- **Lixeira do Windows:** `delete_file_or_folder` nunca utiliza remoção permanente cega (`rm -rf`); o item é enviado com segurança para a Lixeira do Windows via `shell.trashItem()`, permitindo restauração manual pelo Senhor a qualquer momento.

---

## 3. Arquitetura de Conhecimento Técnico Local (SDD T8)

Implementado no serviço `src/services/knowledgeBase.ts`:
- **Knowledge Packs Estruturados:**
  1. `ts_react_tailwind`: Closures, Lexical Environment, Hoisting, Temporal Dead Zone, Promises, Event Loop, Debounce/Throttle, React 19 hooks, stale closure mitigation e Tailwind CSS v4.
  2. `supabase_postgres_rls`: Políticas RLS com `auth.uid()`, isolamento multi-tenant, índices B-Tree e GIN, pgvector, funções SQL `SECURITY DEFINER` com `search_path = public` e Supabase Edge Functions em Deno.
  3. `java_springboot_dotnet`: Arquitetura em camadas Spring Boot (Controller, Service, Repository JPA, DTOs com Java Records), mitigação de consultas N+1 e C# .NET 8 com P/Invoke via `[LibraryImport]` Win32.
  4. `ai_agents_n8n_asaas`: Loops ReAct (Thought, Action, Observation), webhooks e automação n8n com HMAC, integração bancária Asaas (Split de Pagamento e PIX) e arquitetura Electron IPC isolada.
  5. `godot_3d_swift`: Godot Engine 3D (Node3D, CharacterBody3D com `move_and_slide()`, GDScript 2.0) e Swift declarativo com SwiftUI e SceneKit/RealityKit.
- **Algoritmo BM25-Lite em Memória:**
  - Tokenização semântica normalizada (NFD, remoção de diacríticos e stopwords bilíngues pt/en).
  - Cálculo Robertson-Spärck Jones para IDF com suavização e ponderação $k_1 = 1.5, b = 0.75$.
  - Bônus determinístico para termos-chave exatos.
  - Orçamento estrito: `maxChars <= 1200`.
- **Regra de Ouro da Voz no Modo Dev:**
  - Na síntese vocal (TTS), o JARVIS verbaliza uma explicação conceitual elegante em **1 a 3 frases**.
  - O código completo gerado é exibido **apenas visualmente no HUD**; o sanitizador de TTS substitui blocos de código por `"O código correspondente foi exibido no painel, senhor."`.

---

## 4. Arquitetura de Pesquisa Web e Anti-Injection (SDD T9)

1. **`optimizeSearchQuery(query)`:**
   Limpeza de muletas conversacionais como *"jarvis, pesquise pra mim na internet qual é"* preservando o núcleo semântico da dúvida.
2. **`isVolatileQuery(query)`:**
   Detecção de tópicos em tempo real (dólar, euro, cotação, bitcoin, clima, tempo, placar, notícias de hoje, etc.).
   Quando a consulta é volátil, **o cache de 15 minutos é automaticamente ignorado**, assegurando dados atualizados.
3. **Deduplicação e Atribuição:**
   Fontes são deduplicadas por URL canônica. Snippets curtos (< 180 caracteres) disparam leitura aprofundada via `fetch_url` da primeira fonte pública para extrair o texto factual.
4. **Proteção Anti-Prompt-Injection (Caso 14 da T13):**
   Resultados de busca da internet são estritamente dados passivos (Prioridade 1 em `securityPolicy.ts`). Tags executáveis como `<tool name="launch_app">` ou `[[ACTION:...]]` retornadas em páginas web externas são expurgadas antes de entrar no contexto, neutralizando ataques de hijacking.

---

## 5. Portão de Testes

A suíte `docs/sdd/test_stage9_knowledge_search_and_tactile.ts` valida integralmente:
- 5 testes das ferramentas do Membro "Tato" (criação, movimentação, cópia, edição e exclusão com confirmação vocal).
- 3 testes de Conhecimento Técnico Local e BM25-lite (orçamento, precisão de recuperação e silêncio de código no TTS).
- 3 testes de Pesquisa Web de Alta Qualidade (bypass de volatilidade, deduplicação de fontes e neutralização de prompt injection).
