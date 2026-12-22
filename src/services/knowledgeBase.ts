/**
 * Motor de Conhecimento Técnico Local e Knowledge Packs com BM25-Lite (Etapa 9 - SDD T8)
 *
 * Fornece respostas técnicas e fundamentadas com 0 tokens externos gastos,
 * latência ultrarrápida (< 5ms) e orçamento máximo de injeção <= 1200 caracteres no prompt.
 */

export interface KnowledgeDocument {
  id: string;
  pack: 'ts_react_tailwind' | 'supabase_postgres_rls' | 'java_springboot_dotnet' | 'ai_agents_n8n_asaas' | 'godot_3d_swift';
  title: string;
  keywords: string[];
  content: string;
}

export class KnowledgeBaseService {
  private documents: KnowledgeDocument[] = [];
  private tokenizedDocs: Array<{ doc: KnowledgeDocument; tokens: string[]; length: number }> = [];
  private avgDocLength = 0;
  private idfMap: Map<string, number> = new Map();

  constructor() {
    this.initPacks();
    this.buildIndex();
  }

  private initPacks(): void {
    this.documents = [
      // -----------------------------------------------------------------------
      // PACK 1: TypeScript, React 19 & Tailwind CSS v4
      // -----------------------------------------------------------------------
      {
        id: 'ts_closures_hoisting',
        pack: 'ts_react_tailwind',
        title: 'JavaScript/TypeScript: Closures e Hoisting',
        keywords: ['closure', 'closures', 'hoisting', 'escopo', 'lexical', 'scope', 'tdz', 'javascript', 'typescript'],
        content:
          'Uma closure é a combinação de uma função agrupada com referências ao seu estado lexical circunvizinho (lexical environment), permitindo que uma função interna acesse o escopo externo mesmo após o retorno da externa. Hoisting é a elevação de declarações de funções e variáveis (var) para o topo do escopo durante a compilação; variáveis declaradas com let e const também são içadas, porém permanecem na Temporal Dead Zone (TDZ) até sua inicialização real.',
      },
      {
        id: 'ts_async_promises_timing',
        pack: 'ts_react_tailwind',
        title: 'Async/Await, Promises, Debounce e Throttle',
        keywords: ['promise', 'promises', 'async', 'await', 'debounce', 'throttle', 'microtask', 'event loop'],
        content:
          'Promises representam a conclusão ou falha de operações assíncronas (estados: pending, fulfilled, rejected), resolvidas na fila de microtasks do Event Loop. Async/await fornece açúcar sintático síncrono e limpo com try/catch. Debounce adia a invocação de uma função até que se passe um período de silêncio pré-determinado após a última chamada (ex: auto-complete). Throttle impõe um limite máximo de taxa de execução contínua ao longo do tempo (ex: redimensionamento de janela ou scroll).',
      },
      {
        id: 'react19_tailwind4',
        pack: 'ts_react_tailwind',
        title: 'React 19 Hooks e Tailwind CSS v4',
        keywords: ['react', 'hooks', 'react 19', 'useref', 'stale closure', 'useactionstate', 'tailwind', 'tailwind v4', '@theme'],
        content:
          'No React 19, hooks como useActionState, useOptimistic e Server Components unificam estados assíncronos. useRef preserva referências mutáveis através de renders sem disparar re-renderizações e previne stale closures em callbacks assíncronos e event listeners. O Tailwind CSS v4 abandona o arquivo tailwind.config.js em favor de CSS nativo com diretivas @import "tailwindcss" e customizações no bloco @theme em CSS puro.',
      },

      // -----------------------------------------------------------------------
      // PACK 2: Supabase, PostgreSQL & RLS
      // -----------------------------------------------------------------------
      {
        id: 'supabase_rls',
        pack: 'supabase_postgres_rls',
        title: 'Supabase PostgreSQL: Row Level Security (RLS)',
        keywords: ['supabase', 'rls', 'row level security', 'postgres', 'postgresql', 'auth.uid', 'politica', 'security definer'],
        content:
          'Row Level Security (RLS) no PostgreSQL controla o acesso granular a cada linha da tabela. Habilitado via "ALTER TABLE t ENABLE ROW LEVEL SECURITY;". Em Supabase, políticas de segurança avaliam expressões booleanas usando a função do token JWT "auth.uid() = user_id" para isolar estritamente os registros do usuário logado em operações SELECT, INSERT, UPDATE e DELETE. Funções SQL criadas com "SECURITY DEFINER" executam com os privilégios do criador e exigem "SET search_path = public" explícito para mitigar vulnerabilidades de injeção de esquemas.',
      },
      {
        id: 'postgres_indexes_edge_functions',
        pack: 'supabase_postgres_rls',
        title: 'Índices Postgres & Supabase Edge Functions',
        keywords: ['supabase', 'edge functions', 'deno', 'postgres', 'indices', 'b-tree', 'gin', 'pgvector', 'foreign key'],
        content:
          'No Postgres, índices B-tree otimizam buscas de igualdade e ordenação; índices GIN são ideais para busca textual e vetores pgvector; e chaves estrangeiras devem ser indexadas explicitamente para evitar sequential scans em joins e cascatas. Supabase Edge Functions rodam em Deno TypeScript no edge global com baixa latência, adequadas para webhooks de pagamentos, integração de APIs e processamento com service_role sem expor chaves no cliente.',
      },

      // -----------------------------------------------------------------------
      // PACK 3: Java Spring Boot & .NET 8 / C#
      // -----------------------------------------------------------------------
      {
        id: 'java_springboot_arch',
        pack: 'java_springboot_dotnet',
        title: 'Spring Boot REST Architecture & JPA',
        keywords: ['spring', 'springboot', 'spring boot', 'controller', 'service', 'repository', 'dto', 'jpa', 'hibernate', 'rest api', 'java'],
        content:
          'A arquitetura canônica de uma API REST em Spring Boot adota camadas estritas: Controller (@RestController, responsável por receber requisições HTTP e validar DTOs com @Valid), Service (@Service, que orquestra a lógica de negócio e transações com @Transactional), Repository (@Repository, estendendo interfaces Spring Data JPA como JpaRepository) e DTOs (Data Transfer Objects com Java Records desacoplando a camada de transporte dos modelos de persistência). Relacionamentos JPA utilizam FetchType.LAZY para mitigar o problema N+1.',
      },
      {
        id: 'dotnet8_csharp_pinvoke',
        pack: 'java_springboot_dotnet',
        title: 'C# .NET 8 & P/Invoke Windows Nativo',
        keywords: ['c#', 'csharp', 'dotnet', '.net', '.net 8', 'pinvoke', 'p/invoke', 'dllimport', 'libraryimport', 'win32', 'windows api'],
        content:
          'No C# .NET 8, Minimal APIs proporcionam rotas de altíssima vazão em microserviços. Para integração nativa com o Windows, P/Invoke (Platform Invocation Services) utiliza o gerador de código [LibraryImport] em substituição ao clássico [DllImport], permitindo invocar diretamente funções Win32 C/C++ de bibliotecas como user32.dll e kernel32.dll para controle cirúrgico de janelas, threads e captura de eventos do sistema operacional com marshaling em tempo de compilação.',
      },

      // -----------------------------------------------------------------------
      // PACK 4: AI Agents, n8n, Asaas & Electron IPC
      // -----------------------------------------------------------------------
      {
        id: 'ai_agents_react_loop',
        pack: 'ai_agents_n8n_asaas',
        title: 'Agentes IA: Loop ReAct e Raciocínio com Ação',
        keywords: ['agente', 'agentes', 'react loop', 'react', 'thought', 'action', 'observation', 'tool calling', 'ai agents'],
        content:
          'O paradigma ReAct (Reasoning + Acting) orquestra agentes de inteligência artificial através de um ciclo iterativo contínuo: Pensamento (Thought — raciocínio dedutivo sobre o objetivo e o estado atual), Ação (Action — seleção e chamada parametrizada de uma ferramenta externa) e Observação (Observation — leitura do resultado retornado pelo ambiente). O loop é delimitado por teto determinístico de passos (maxSteps) para mitigar loops infinitos e manter a integridade operacional.',
      },
      {
        id: 'n8n_asaas_electron_ipc',
        pack: 'ai_agents_n8n_asaas',
        title: 'Automação n8n, API Asaas e Electron IPC',
        keywords: ['n8n', 'asaas', 'split', 'pix', 'webhook', 'electron ipc', 'contextbridge', 'preload'],
        content:
          'No n8n, workflows integram webhooks de entrada validados com segredos criptográficos HMAC a nós de IA e bancos de dados. A API brasileira do Asaas gerencia cobranças via PIX instantâneo, boletos e cartões, suportando Split de Pagamento automático entre contas e subcontas no momento da liquidação. No Electron, a arquitetura IPC isola o processo principal (Node.js nativo) do renderer (React) via contextBridge no preload.ts, desativando nodeIntegration para segurança contra XSS.',
      },

      // -----------------------------------------------------------------------
      // PACK 5: Godot 3D & Swift / Apple Ecosystem
      // -----------------------------------------------------------------------
      {
        id: 'godot_3d_gdscript',
        pack: 'godot_3d_swift',
        title: 'Godot Engine 3D e GDScript 2.0',
        keywords: ['godot', 'godot 3d', 'gdscript', 'node3d', 'characterbody3d', 'move_and_slide', 'gamedev', 'shaders'],
        content:
          'Na Godot Engine 3D, a hierarquia espacial baseia-se em nós Node3D com transformações de matrizes 4x4. Personagens controláveis usam CharacterBody3D, onde a física é calculada na função _physics_process() utilizando move_and_slide() com vetores de velocidade linear e gravidade. O GDScript 2.0 adiciona tipagem estática opcional de alto desempenho, signals tipados com await e shaders GLSL executados diretamente na GPU para efeitos holográficos e partículas.',
      },
      {
        id: 'swift_swiftui_scenekit',
        pack: 'godot_3d_swift',
        title: 'Swift, SwiftUI e Gráficos 3D Apple',
        keywords: ['swift', 'swiftui', 'scenekit', 'realitykit', 'usdz', 'arc', 'ios', 'macos', 'apple'],
        content:
          'A linguagem Swift emprega contagem automática de referências (ARC) e concorrência estruturada moderna com async/await e Actors thread-safe. O framework declarativo SwiftUI gerencia reatividade de interface via property wrappers @State, @Binding e o macro @Observable. Para computação gráfica 3D no ecossistema Apple, SceneKit e RealityKit renderizam malhas, iluminação baseada em física (PBR) e modelos no padrão USDZ nativo.',
      },
    ];
  }

  /**
   * Constrói o índice BM25 em memória (tokenização e cálculo de IDF)
   */
  private buildIndex(): void {
    this.tokenizedDocs = this.documents.map((doc) => {
      const fullText = `${doc.title} ${doc.keywords.join(' ')} ${doc.content}`;
      const tokens = this.tokenize(fullText);
      return { doc, tokens, length: tokens.length };
    });

    const totalLen = this.tokenizedDocs.reduce((acc, d) => acc + d.length, 0);
    this.avgDocLength = this.tokenizedDocs.length > 0 ? totalLen / this.tokenizedDocs.length : 1;

    // Calcula IDF para cada termo único
    const docCount = this.tokenizedDocs.length;
    const dfMap = new Map<string, number>();

    for (const { tokens } of this.tokenizedDocs) {
      const uniqueTokens = new Set(tokens);
      for (const term of uniqueTokens) {
        dfMap.set(term, (dfMap.get(term) || 0) + 1);
      }
    }

    this.idfMap.clear();
    for (const [term, df] of dfMap.entries()) {
      // Fórmula de Robertson-Spärck Jones para IDF com suavização
      const idf = Math.log((docCount - df + 0.5) / (df + 0.5) + 1);
      this.idfMap.set(term, Math.max(0.1, idf));
    }
  }

  /**
   * Tokenização simples e normalizada (remove acentos, pontuação e stopwords básicas)
   */
  public tokenize(text: string): string[] {
    if (!text) return [];
    const normalized = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const rawTokens = normalized
      .replace(/[^a-z0-9_#+.\-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1);

    const stopwords = new Set([
      'de', 'a', 'o', 'as', 'os', 'em', 'um', 'uma', 'para', 'com', 'por', 'que', 'do', 'da',
      'dos', 'das', 'no', 'na', 'nos', 'nas', 'se', 'ao', 'aos', 'como', 'qual', 'quais', 'sobre',
      'the', 'is', 'at', 'which', 'on', 'and', 'or', 'in', 'of', 'to', 'for', 'it', 'an'
    ]);

    return rawTokens.filter((t) => !stopwords.has(t));
  }

  /**
   * Recupera o contexto técnico mais relevante via pontuação BM25-lite
   * Respeita estritamente o teto de maxChars (<= 1200 caracteres).
   */
  public retrieveRelevantContext(userText: string, maxChars = 1200): string | null {
    if (!userText || typeof userText !== 'string') return null;

    const queryTokens = this.tokenize(userText);
    if (queryTokens.length === 0) return null;

    const k1 = 1.5;
    const b = 0.75;

    const scoredDocs: Array<{ doc: KnowledgeDocument; score: number }> = [];

    for (const item of this.tokenizedDocs) {
      let score = 0;
      const termFreqs: Record<string, number> = {};
      for (const t of item.tokens) {
        termFreqs[t] = (termFreqs[t] || 0) + 1;
      }

      for (const qToken of queryTokens) {
        const tf = termFreqs[qToken] || 0;
        if (tf === 0) continue;
        const idf = this.idfMap.get(qToken) || 0.2;
        const numerator = tf * (k1 + 1);
        const denominator = tf + k1 * (1 - b + b * (item.length / this.avgDocLength));
        score += idf * (numerator / denominator);
      }

      // Bônus se keywords específicas coincidirem exatamente
      for (const kw of item.doc.keywords) {
        const kwNorm = kw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (queryTokens.includes(kwNorm)) {
          score += 2.0;
        }
      }

      if (score > 0.5) {
        scoredDocs.push({ doc: item.doc, score });
      }
    }

    if (scoredDocs.length === 0) return null;

    scoredDocs.sort((a, b) => b.score - a.score);

    let accumulated = '';
    for (const { doc } of scoredDocs) {
      const entry = `• [${doc.title}]: ${doc.content}`;
      if (accumulated.length + entry.length + 2 <= maxChars) {
        accumulated += (accumulated ? '\n\n' : '') + entry;
      } else {
        const remaining = maxChars - accumulated.length - 15;
        if (remaining > 60) {
          accumulated += (accumulated ? '\n\n' : '') + entry.slice(0, remaining) + '...';
        }
        break;
      }
    }

    return accumulated || null;
  }

  /**
   * Retorna todos os pacotes de conhecimento disponíveis
   */
  public getDocuments(): KnowledgeDocument[] {
    return [...this.documents];
  }
}

export const knowledgeBase = new KnowledgeBaseService();
