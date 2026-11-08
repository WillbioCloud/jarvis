# Decomposição Técnica — Etapa 7 (Loop de Agente ReAct Multi-Passo, Encadeamento Pesquisa → Salvamento com Fontes, Dedução Contextual de STT e Polimento Visual do NotesEditor)

## 1. Visão Geral e Justificativa Arquitetural

A **Etapa 7** tem como objetivo resolver as falhas operacionais e de experiência do usuário reportadas em testes reais do assistente (exemplo canônico: *"Ok, Jarvis, pesquisa pra mim uma receita de bolo de cenoura com cobertura de chocolate e guarde como nota nas notas rápidas"*):

1. **Ausência de Encadeamento Multi-Passo (ReAct):**
   - O assistente executava `search_web`, mas parava sem sintetizar o conteúdo nem invocar `save_note` para salvar nas notas. Além disso, o dump cru de links e snippets era concatenado diretamente na mensagem de texto exibida ao usuário (`toolPrefixMessage`), poluindo o chat.
2. **Promessas Verbais Vazias sem Execução:**
   - Ao ser cobrado pelo salvamento (*"eu pedi pra você salvar essa receita e o modo de preparo nas notas rápidas"*), o modelo respondia com promessa verbal (*"Vou corrigir e salvar a receita imediatamente"*), mas não emitia a tag `<tool name="save_note">`, deixando o usuário sem a nota criada.
3. **Falha de Compreensão em STT com Ruído Fonético:**
   - Quando o usuário confirmava por voz e o STT transcrevia com ruído aproximado (ex: *"Dajaj, vai só vá"* ou *"vai só vá"* para *"Tá Jarvis, pode salvar"*), o assistente não deduzia pelo contexto recente que se tratava de uma autorização de salvamento pendente.
4. **Falta de Citação de Fontes Consultadas:**
   - Ao salvar notas provenientes de pesquisas na web, os links e títulos originais das fontes eram descartados, impedindo a rastreabilidade das informações.
5. **Problema Visual no `NotesEditor.tsx`:**
   - No Tailwind CSS v4, a classe `.prose` do `@tailwindcss/typography` não funcionava por padrão, fazendo com que textos em markdown no editor de notas ficassem ilegíveis sobre o fundo escuro (`bg-slate-950`).

---

## 2. Os 4 Pilares de Engenharia da Etapa 7

### Pilar 1: Encadeamento de Intenção Composta e Ferramenta Composta (`search_and_save_note`)
- Em `src/services/toolRegistry.ts`:
  - Criação da ferramenta de alto nível `search_and_save_note`, que primeiro executa a pesquisa web (`search_web`), extrai fontes confiáveis para a memória de trabalho (`workingMemory`), sintetiza o resultado completo em formato estruturado (com ingredientes e modo de preparo quando for receita) e executa `save_note` gerando a nota com a seção de fontes.
- Em `src/services/geminiStream.ts`:
  - `normalizeIntentPrompt`: normalização avançada que remove vocativos e saudações compostas (`ok, jarvis`, `por favor jarvis`, etc.).
  - `detectLocalToolIntent`: detecção de padrões encadeados como `(?:pesquise|procure|busque).*(?:e\s+)?(?:salve|guarde|anote|adicione).*(?:nota|notas|bloco)`, roteando imediatamente para `search_and_save_note`.
  - Tratamento direto em FASE 0.0 de `streamQuery` e `streamAudioQuery` para execução sem latência desnecessária.
  - Eliminação da atribuição de `toolPrefixMessage` à variável `fullText`, impedindo que os snippets brutos de busca vazem no balão de chat do usuário.

### Pilar 2: Citação Automática de Fontes e Extração na Memória de Trabalho
- Em `src/services/workingMemory.ts`:
  - Inclusão do campo `sources?: Array<{ title: string; url: string }>` em `WorkingMemoryItem`.
  - Método `extractSourcesFromText(rawText: string)` com regexes para Markdown `[Título](URL)` e URLs puras `https://...` com fallback de hostname legível.
  - Persistência e propagação automática de fontes em `setLastContent`.
- Em `src/services/toolRegistry.ts`:
  - `save_note`: quando acionado para salvar conteúdo de pesquisa (`last.type === 'search_result'`), utiliza `ctx.generateNonStreaming` para gerar um documento ou receita estruturada (com `## Ingredientes` e `## Modo de Preparo`), anexando automaticamente a seção `### 🌐 Fontes Consultadas` no final do conteúdo salvo.

### Pilar 3: Guardião contra Promessa Vazia e Dedução Contextual de STT com Ruído
- Em `src/services/persona/actionPolicy.ts`:
  - Reforço da regra no protocolo de ação: *"NUNCA faça promessas verbais vazias (ex: 'vou salvar', 'vou anotar') sem emitir o bloco de ferramenta na mesma resposta"*.
- Em `src/services/geminiStream.ts`:
  - **Dedução Contextual de STT:** no topo de `detectLocalToolIntent`, transcrições curtas e aproximadas (como `"vai só vá"`, `"dajaj, vai só vá"`, `"pode salvar"`, `"isso salve"`) acionam a verificação de contexto recente. Se houver pesquisa recente ou proposta de nota, a ação `save_note` é imediatamente inferida e disparada.
  - **Guardião de Promessa Pós-Stream:** se o usuário pediu para salvar ou o assistente emitiu uma promessa verbal de salvamento em `spokenAnswer` e nenhuma ferramenta de salvamento foi executada, o Guardião intercepta o fluxo, recupera o conteúdo da memória de trabalho ou da resposta gerada e executa `save_note` no `toolRegistry` antes de concluir o turno.

### Pilar 4: Polimento Visual de Alto Contraste no `NotesEditor.tsx`
- Em `src/components/NotesEditor.tsx`:
  - Substituição da dependência frágil de `.prose` por mapeamento explícito de `components` no `<ReactMarkdown>`:
    - Textos base: `text-slate-100 font-sans leading-relaxed`.
    - Cabeçalhos: `h1` em `text-cyan-400 font-bold`, `h2` em `text-emerald-400 font-bold`, `h3` em `text-amber-400 font-semibold`.
    - Listas: `ul` e `ol` estilizados com marcadores ciano e numeração bem espaçada.
    - Links: `a` estilizado em `text-cyan-400 underline hover:text-cyan-300`, acionando `window.electronAPI.openBrowser(href)` no clique.
    - Blocos de código: `code` em `bg-slate-800 text-cyan-300 px-1.5 py-0.5 rounded`.

---

## 3. Matriz de Riscos e Mitigações

| Risco | Impacto | Mitigação |
| :--- | :--- | :--- |
| **Execução duplicada de salvamento (duplo `save_note`)** | Médio | O Guardião verifica se `save_note` ou `search_and_save_note` já constam em `pendingActions`, `actions` ou `executedResults`. Se já constar, não executa novamente. |
| **Geração de receita sintética incompleta caso a IA falhe** | Baixo | `save_note` faz fallback para o texto bruto da memória de trabalho, garantindo que o usuário nunca perca os dados pesquisados. |
| **Falsos positivos na dedução de STT ruidoso** | Baixo | A dedução só dispara se houver conteúdo ativo recente em `workingMemory` (`last.type === 'search_result'` ou `last.type === 'generated_content'`). |
| **Conflito de estilos Markdown com o resto do app** | Nulo | O mapeamento de componentes é restrito ao container de renderização do `NotesEditor.tsx`. |

---

## 4. Plano de Validação e Testes Automatizados

O arquivo `docs/sdd/test_stage7_agent_loop.ts` valida:
1. **Roteamento de Intenção Composta:** chamada encadeada *"Ok, Jarvis, pesquisa pra mim uma receita de bolo de cenoura e guarde como nota nas notas rápidas"* roteando para `search_and_save_note`.
2. **Execução Multi-Passo com Citação de Fontes:** execução de `search_web` + síntese de receita + injeção de `### 🌐 Fontes Consultadas` na nota salva.
3. **Guardião de Promessa Vazia:** interceptação de resposta com promessa verbal sem tag `<tool>` e execução forçada do salvamento em `save_note`.
4. **Dedução Contextual de STT com Ruído Fonético:** transcrição `"Dajaj, vai só vá"` deduzindo a autorização de salvamento a partir do contexto da memória de trabalho.

