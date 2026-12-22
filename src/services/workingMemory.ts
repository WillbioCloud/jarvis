/**
 * WorkingMemory (Memória de Trabalho de Curto Prazo do JARVIS)
 * 
 * Implementa o requisito H5 da arquitetura SDD v2:
 * - Mantém o último conteúdo longo pesquisado ou gerado (<= 8000 caracteres, TTL ~30 minutos)
 * - Scratchpad de pesquisas recentes da sessão
 * - Oferta pendente de ação (pendingOffer) para confirmações contextuais ("gostei, vou fazer sábado")
 * - Injeção condicional no prompt quando o usuário expressa intenção de salvar ou referenciar
 */

export interface WorkingMemoryItem {
  id: string;
  type: 'search_result' | 'generated_content' | 'tool_result';
  title?: string;
  query?: string;
  content: string;
  kind?: 'recipe' | 'note' | 'document' | 'reference';
  sources?: Array<{ title: string; url: string }>;
  timestamp: number;
}

export interface PendingOffer {
  type: 'save_note' | 'set_reminder' | 'save_memory';
  payload: any;
  promptText: string;
  timestamp: number;
}

export interface BackgroundTaskMemorySummary {
  id: string;
  goal: string;
  status: 'running' | 'paused' | 'completed' | 'failed';
  completedStepsCount: number;
  summary: string;
  timestamp: number;
}

export class WorkingMemoryService {
  private lastContent: WorkingMemoryItem | null = null;
  private searchScratchpad: Array<{ query: string; snippet: string; timestamp: number }> = [];
  private pendingOffer: PendingOffer | null = null;
  private backgroundTaskSummary: BackgroundTaskMemorySummary | null = null;

  private readonly ttlMs: number = 30 * 60 * 1000; // 30 minutos
  private readonly maxContentChars: number = 8000;
  private readonly maxSearchItems: number = 5;

  constructor(customTtlMs?: number) {
    if (customTtlMs && customTtlMs > 0) {
      this.ttlMs = customTtlMs;
    }
  }

  /**
   * Extrai links Markdown [Título](URL) e URLs brutas presentes em um texto de busca (Etapa 7)
   */
  public extractSourcesFromText(rawText: string): Array<{ title: string; url: string }> {
    if (!rawText || typeof rawText !== 'string') return [];
    const sources: Array<{ title: string; url: string }> = [];
    const seenUrls = new Set<string>();

    // 1. Links Markdown: [Título](https://...)
    const mdLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s\)]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = mdLinkRegex.exec(rawText)) !== null) {
      const title = match[1].trim();
      const url = match[2].trim();
      if (!seenUrls.has(url)) {
        seenUrls.add(url);
        sources.push({ title: title || url, url });
      }
    }

    // 2. URLs brutas: https://... ou http://...
    const rawUrlRegex = /(https?:\/\/[^\s\)\],\"\'<>]+)/g;
    while ((match = rawUrlRegex.exec(rawText)) !== null) {
      const url = match[1].trim().replace(/[\.,;:!\)]+$/, '');
      if (!seenUrls.has(url)) {
        seenUrls.add(url);
        let title = url;
        try {
          const u = new URL(url);
          title = u.hostname.replace(/^www\./, '');
        } catch {}
        sources.push({ title, url });
      }
    }

    return sources;
  }

  /**
   * Armazena o último conteúdo significativo gerado ou pesquisado
   */
  public setLastContent(
    content: string,
    meta?: {
      title?: string;
      kind?: 'recipe' | 'note' | 'document' | 'reference';
      query?: string;
      type?: 'search_result' | 'generated_content' | 'tool_result';
      sources?: Array<{ title: string; url: string }>;
    }
  ): WorkingMemoryItem | null {
    if (!content || typeof content !== 'string') return null;

    // Etapa 3.1.4: Nunca incluir toolPrefixMessage dentro do lastContent
    const cleanContent = content
      .replace(/\[(?:Ação do Sistema|Resultado da Ação \/ Sistema)\]:?[\s\S]*?\n\n/gi, '')
      .replace(/^\[(?:Ação do Sistema|Resultado da Ação \/ Sistema)\]:?\s*/i, '')
      .replace(/^Senhor,\s+(?:encontrei|obtive|verifiquei|registrei)[\s\S]*?\n\n/i, '')
      .trim();

    if (cleanContent.length < 20) return null;

    const truncated = cleanContent.slice(0, this.maxContentChars);
    const extractedSources = (meta?.sources && meta.sources.length > 0)
      ? meta.sources
      : this.extractSourcesFromText(cleanContent);

    const item: WorkingMemoryItem = {
      id: `wm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      type: meta?.type || 'generated_content',
      title: meta?.title?.trim() || undefined,
      kind: meta?.kind || 'note',
      query: meta?.query?.trim() || undefined,
      content: truncated,
      sources: extractedSources.length > 0 ? extractedSources : undefined,
      timestamp: Date.now(),
    };

    this.lastContent = item;
    console.log(`[WorkingMemory] Conteúdo recente armazenado (${truncated.length} chars, kind=${item.kind}, type=${item.type})`);

    if (meta?.query) {
      this.appendSearch(meta.query, truncated.slice(0, 500));
    }

    return item;
  }

  /**
   * Avalia intenção de salvar/referenciar na query (Etapa 3.3.1)
   * Remove saudações isoladas e perguntas sem ação de salvar.
   * Aceita "pode salvar", "salva/guarda/anota nas notas/no bloco", "salva isso",
   * mesmo com "vou fazer" ou "como era" presente na mesma sentença.
   */
  public hasSaveIntent(query: string): boolean {
    if (!query) return false;
    const clean = query.trim().toLowerCase();

    // 1. Ignora 'salve' isolado ou como saudação ("salve", "salve jarvis", "salve amigo")
    if (/^salve\b(?:\s+(?:jarvis|amigo|mano|cara|senhor|a[ií]))?$/i.test(clean)) {
      return false;
    }

    // 2. Identifica se há verbo de intenção de salvamento
    const hasSaveVerb =
      /\b(?:pode\s+)?(?:salv(?:ar?|e|a|ou)|guard(?:ar?|e|a|ou)|anot(?:ar?|e|a|ou)|memoriz(?:ar?|e|a)|preserv(?:ar?|e|a))\b/i.test(
        clean
      );

    // Se NÃO houver verbo de ação de salvar, perguntas como "como era", "qual era" ou "vou fazer" retornam false
    if (!hasSaveVerb) {
      return false;
    }

    // 3. Verifica se a ação é direcionada a notas, bloco ou ao conteúdo anterior:
    // a) salva/guarda/anota em notas/nota/bloco: (nas|na|no|em|pro|para o) (notas|nota|bloco)
    // b) salva/guarda demonstrativo: isso/isto/aquilo/essa receita/o resultado
    // c) termos diretos: "pode salvar", "salva aí", "salvar resultado"
    return (
      /(?:salv(?:ar?|e|a)|guard(?:ar?|e|a)|anot(?:ar?|e|a)|memoriz(?:ar?|e|a)|preserv(?:ar?|e|a))\s+(?:(?:nas?|nos?|em|pr[ao]|para\s+(?:o|a))\s+)?(?:notas?|bloco)/i.test(
        clean
      ) ||
      /(?:salv(?:ar?|e|a)|guard(?:ar?|e|a)|anot(?:ar?|e|a)|memoriz(?:ar?|e|a)|preserv(?:ar?|e|a))\s+(?:isso|isto|aquilo|a\s+receita|o\s+texto|o\s+resultado|a\s+nota|ess[ae]|est[ae])/i.test(
        clean
      ) ||
      /\b(?:pode\s+salvar|salvar\s+resultado|guardar\s+essa\s+receita|salva\s+a[ií]|anota\s+a[ií])\b/i.test(
        clean
      ) ||
      /\b(?:guarda|salva|anota)\b.*?\b(?:isso|isto|aquilo|na\s+nota|no\s+bloco|nas\s+notas)\b/i.test(
        clean
      )
    );
  }

  /**
   * Avalia intenção de referência/continuação a conteúdo recente na query (Etapa 3.4.1)
   * Casos: "gostei", "adorei", "curti", "quero fazer/tentar/preparar", "vou fazer/tentar/preparar".
   * Requer que exista conteúdo recente válido na memória de trabalho.
   */
  public hasReferenceIntent(query: string): boolean {
    if (!query || !this.getLastContent()) return false;
    const clean = query.trim().toLowerCase();
    return /\b(?:gostei|adorei|curti|quero\s+(?:fazer|tentar|preparar)|vou\s+(?:fazer|tentar|preparar))\b/i.test(
      clean
    );
  }

  /**
   * Retorna o último conteúdo armazenado se ainda não tiver expirado pelo TTL
   */
  public getLastContent(): WorkingMemoryItem | null {
    if (!this.lastContent) return null;
    const ageMs = Date.now() - this.lastContent.timestamp;
    if (ageMs > this.ttlMs) {
      console.log(`[WorkingMemory] lastContent expirado (${Math.round(ageMs / 1000)}s > ${Math.round(this.ttlMs / 1000)}s TTL).`);
      this.lastContent = null;
      return null;
    }
    return this.lastContent;
  }

  /**
   * Adiciona um resultado de busca ao scratchpad da sessão
   */
  public appendSearch(query: string, snippet: string) {
    if (!query || !snippet) return;
    const cleanQuery = query.trim();
    const cleanSnippet = snippet.trim();
    if (!cleanQuery || !cleanSnippet) return;

    // Remove busca duplicada anterior se houver
    this.searchScratchpad = this.searchScratchpad.filter(
      (s) => s.query.toLowerCase() !== cleanQuery.toLowerCase()
    );

    this.searchScratchpad.push({
      query: cleanQuery,
      snippet: cleanSnippet.slice(0, 1000),
      timestamp: Date.now(),
    });

    if (this.searchScratchpad.length > this.maxSearchItems) {
      this.searchScratchpad.shift();
    }
  }

  /**
   * Retorna pesquisas recentes válidas
   */
  public getRecentSearches(limit = 3): Array<{ query: string; snippet: string }> {
    const now = Date.now();
    return this.searchScratchpad
      .filter((s) => now - s.timestamp <= this.ttlMs)
      .slice(-limit)
      .map(({ query, snippet }) => ({ query, snippet }));
  }

  /**
   * Registra oferta proativa pendente de confirmação
   */
  public setPendingOffer(offer: PendingOffer) {
    this.pendingOffer = offer;
    console.log(`[WorkingMemory] Oferta pendente registrada: ${offer.type}`);
  }

  /**
   * Retorna oferta pendente válida (expira em 5 minutos)
   */
  public getPendingOffer(): PendingOffer | null {
    if (!this.pendingOffer) return null;
    if (Date.now() - this.pendingOffer.timestamp > 5 * 60 * 1000) {
      this.pendingOffer = null;
      return null;
    }
    return this.pendingOffer;
  }

  public clearPendingOffer() {
    this.pendingOffer = null;
  }

  /**
   * Sincroniza resumo de tarefa em segundo plano (Etapa 11 — Background Task Runner)
   */
  public syncBackgroundTaskSummary(summary: BackgroundTaskMemorySummary | null): void {
    this.backgroundTaskSummary = summary;
  }

  public getBackgroundTaskSummary(): BackgroundTaskMemorySummary | null {
    if (!this.backgroundTaskSummary) return null;
    if (Date.now() - this.backgroundTaskSummary.timestamp > this.ttlMs) {
      this.backgroundTaskSummary = null;
      return null;
    }
    return this.backgroundTaskSummary;
  }

  /**
   * Limpa apenas o último conteúdo armazenado
   */
  public clearLastContent(): void {
    this.lastContent = null;
  }

  /**
   * Limpa o scratchpad e o último conteúdo
   */
  public clearScratchpad(): void {
    this.searchScratchpad = [];
    this.clearLastContent();
    this.pendingOffer = null;
  }

  /**
   * Limpa todo o estado da memória de trabalho (acionado por clear_scratchpad)
   */
  public clear() {
    this.clearScratchpad();
    console.log('[WorkingMemory] Memória de trabalho limpa.');
  }

  /**
   * Constrói bloco de contexto para injeção no prompt
   * Se query indica intenção de salvar/referenciar, injeta o conteúdo completo (até 3000 chars).
   * Se for turno normal, injeta no máximo um lembrete conciso de contexto recente.
   */
  public buildContextBlock(query = ''): string {
    const activeContent = this.getLastContent();
    const recentSearches = this.getRecentSearches(2);
    const isSaveOrReferenceIntent = this.hasSaveIntent(query) || this.hasReferenceIntent(query);

    const blocks: string[] = [];

    if (activeContent) {
      if (isSaveOrReferenceIntent) {
        // Etapa 3.1.4 & 3.4.1: Limite estrito de 3000 chars no prompt dentro do orçamento
        const header =
          `[ÚLTIMO CONTEÚDO OBTIDO / SESSÃO DISPONÍVEL PARA SALVAR]:\n` +
          `Título: ${activeContent.title || activeContent.query || 'Conteúdo Recente'}\n` +
          `Categoria (kind): ${activeContent.kind || 'note'}\n` +
          `Conteúdo Completo:\n`;
        const instruction =
          activeContent.type === 'search_result'
            ? 'componha a nota em Markdown a partir deste conteúdo e passe em content'
            : 'emita save_note com useLastContent:true (o sistema preenche o conteúdo completo automaticamente)';

        const footer = `\nINSTRUÇÃO DE USO: Se o Senhor pedir para salvar, anotar ou guardar este conteúdo, ${instruction}.`;
        const maxContentBudget = Math.max(100, 3000 - header.length - footer.length);
        const isTruncated = activeContent.content.length > maxContentBudget;
        const injectedContent =
          activeContent.content.slice(0, isTruncated ? maxContentBudget - 50 : maxContentBudget) +
          (isTruncated ? '\n... [conteúdo truncado para economia de tokens]' : '');
        blocks.push(header + injectedContent + footer);
      } else {
        // Bloco conciso de memória de trabalho recente (Etapa 3.4.1: se type === 'search_result', NÃO instruir useLastContent:true)
        if (activeContent.type === 'search_result') {
          blocks.push(
            `[MEMÓRIA DE TRABALHO DA SESSÃO]: Tópico pesquisado recente: "${activeContent.title || activeContent.query || 'Conteúdo anterior'}" (${activeContent.kind || 'resultado de busca'}).`
          );
        } else {
          blocks.push(
            `[MEMÓRIA DE TRABALHO DA SESSÃO]: Tópico recente: "${activeContent.title || activeContent.query || 'Conteúdo anterior'}" (${activeContent.kind || 'nota'}). Para salvar este conteúdo emita save_note com useLastContent:true.`
          );
        }
      }
    }

    if (recentSearches.length > 0 && !isSaveOrReferenceIntent) {
      const searchLines = recentSearches
        .map((s) => `• "${s.query}": ${s.snippet.slice(0, 160)}...`)
        .join('\n');
      blocks.push(`[BUSCAS RECENTES DA SESSÃO]:\n${searchLines}`);
    }

    return blocks.join('\n\n');
  }
}

export const workingMemory = new WorkingMemoryService();
