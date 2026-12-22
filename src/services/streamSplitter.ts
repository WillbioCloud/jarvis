import { extractHoloCues, hologramEngine, HoloCue } from './hologramEngine';

export interface ExtractedAction {
  toolName: string;
  args: Record<string, any>;
}

export interface SplitterPushResult {
  readySentences: string[];
  extractedActions: ExtractedAction[];
  extractedHoloCues?: HoloCue[];
  hasPendingTag: boolean;
  hasOpenCodeBlock: boolean;
  buffer: string;
}

export interface SplitterFlushResult {
  finalSentence: string;
  finalActions: ExtractedAction[];
  finalHoloCues?: HoloCue[];
}

export type ActionExtractorFn = (text: string) => {
  cleanText: string;
  actions: ExtractedAction[];
  hasUnclosedTag?: boolean;
};

/**
 * Remove blocos de raciocínio interno (<think>...</think>), inclusive blocos abertos ainda em streaming,
 * garantindo que pensamentos internos jamais sejam lidos pelo TTS.
 */
export function stripThinkBlocks(text: string): string {
  if (!text) return '';
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<think\b[^>]*>[\s\S]*$/gi, '')
    .replace(/<\/think>/gi, '');
}

/**
 * StreamSentenceSplitter
 * 
 * Processa streaming token a token em tempo real:
 * 1. Extrai tags de ferramentas completas (<tool> e [[ACTION:]]) para execução antes da fala.
 * 2. Retém blocos de código Markdown abertos (```) emitindo imediatamente a prosa anterior.
 * 3. Retém tags abertas emitindo imediatamente a prosa anterior ao TTS.
 * 4. Divide sentenças em boundaries naturais [.?!]\s ou quebras de linha para streaming de voz.
 */
export class StreamSentenceSplitter {
  private static readonly MIN_CHUNK_CHARS = 180;
  private static readonly SINGLE_AUDIO_THRESHOLD = 350;

  private buffer = '';
  private fullText = '';
  private emittedAnyChunk = false;
  private actionExtractor?: ActionExtractorFn;

  constructor(actionExtractor?: ActionExtractorFn) {
    this.actionExtractor = actionExtractor;
  }

  public setActionExtractor(fn: ActionExtractorFn) {
    this.actionExtractor = fn;
  }

  public reset() {
    this.buffer = '';
    this.fullText = '';
    this.emittedAnyChunk = false;
  }

  public getBuffer(): string {
    return this.buffer;
  }

  public getFullText(): string {
    return this.fullText;
  }

  public push(token: string): SplitterPushResult {
    if (!token) {
      return {
        readySentences: [],
        extractedActions: [],
        hasPendingTag: false,
        hasOpenCodeBlock: false,
        buffer: this.buffer,
      };
    }

    this.fullText += token;
    this.buffer += token;

    const readySentences: string[] = [];
    const extractedActions: ExtractedAction[] = [];

    // 0. Descarta blocos completos de pensamento (<think>...</think>) e retém blocos <think abertos
    this.buffer = this.buffer.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
    const openThinkMatch = this.buffer.match(/<think(?:\b[^>]*>|\s|$)/i) || this.buffer.match(/<(?:th|thi|thin|think)$/i);
    if (openThinkMatch && openThinkMatch.index !== undefined) {
      const thinkIdx = openThinkMatch.index;
      if (thinkIdx > 0) {
        const proseBefore = this.buffer.slice(0, thinkIdx).trim();
        if (proseBefore.length > 3) {
          readySentences.push(proseBefore);
        }
        this.buffer = this.buffer.slice(thinkIdx);
      }
      return {
        readySentences,
        extractedActions,
        hasPendingTag: true,
        hasOpenCodeBlock: false,
        buffer: this.buffer,
      };
    }
    this.buffer = this.buffer.replace(/<\/think>/gi, '');

    // 0.5. Extrai e enfileira tags de coreografia holográfica (<holo>{JSON}</holo>) e retém <holo aberto (Etapa 15)
    const extractedHoloCues: HoloCue[] = [];
    const holoMatches = [...this.buffer.matchAll(/<holo\b[^>]*>([\s\S]*?)<\/holo>/gi)];
    if (holoMatches.length > 0) {
      for (const hm of holoMatches) {
        const parsedRes = extractHoloCues(hm[0]);
        if (parsedRes.cues.length > 0) {
          extractedHoloCues.push(...parsedRes.cues);
          hologramEngine.enqueueCues(parsedRes.cues);
        }
      }
      this.buffer = this.buffer.replace(/<holo\b[^>]*>[\s\S]*?<\/holo>/gi, ' ');
    }
    const openHoloMatch =
      this.buffer.match(/<holo(?:\b[^>]*>|\s|$)/i) ||
      this.buffer.match(/<(?:h|ho|hol|holo)$/i);
    if (openHoloMatch && openHoloMatch.index !== undefined) {
      const holoIdx = openHoloMatch.index;
      if (holoIdx > 0) {
        const proseBefore = this.buffer.slice(0, holoIdx).trim();
        if (proseBefore.length > 3) {
          readySentences.push(proseBefore);
        }
        this.buffer = this.buffer.slice(holoIdx);
      }
      return {
        readySentences,
        extractedActions,
        extractedHoloCues,
        hasPendingTag: true,
        hasOpenCodeBlock: false,
        buffer: this.buffer,
      };
    }
    this.buffer = this.buffer.replace(/<\/holo>/gi, '');

    // 1. Extração de tags completas
    if (this.actionExtractor) {
      const extracted = this.actionExtractor(this.buffer);
      if (extracted.actions.length > 0) {
        extractedActions.push(...extracted.actions);
        this.buffer = extracted.cleanText;
      }
    }

    // 2. Retenção de bloco de código Markdown aberto (``` sem fechamento)
    const codeFencesCount = (this.buffer.match(/```/g) || []).length;
    const hasOpenCodeBlock = codeFencesCount % 2 === 1;
    if (hasOpenCodeBlock) {
      const firstFenceIdx = this.buffer.indexOf('```');
      if (firstFenceIdx > 0) {
        const proseBefore = this.buffer.slice(0, firstFenceIdx).trim();
        if (proseBefore.length > 3) {
          readySentences.push(proseBefore);
        }
        this.buffer = this.buffer.slice(firstFenceIdx);
      }
      return {
        readySentences,
        extractedActions,
        hasPendingTag: false,
        hasOpenCodeBlock: true,
        buffer: this.buffer,
      };
    }

    // 3. Retenção de tags abertas ([[ACTION: ou <tool)
    const actionIdx = this.buffer.indexOf('[[ACTION:');
    const toolMatch = this.buffer.match(/<tool[\s>]/i);
    const toolIdx = toolMatch && toolMatch.index !== undefined ? toolMatch.index : -1;
    let tagStartIdx = -1;
    if (actionIdx !== -1 && toolIdx !== -1) {
      tagStartIdx = Math.min(actionIdx, toolIdx);
    } else if (actionIdx !== -1) {
      tagStartIdx = actionIdx;
    } else if (toolIdx !== -1) {
      tagStartIdx = toolIdx;
    }

    const hasPendingTag = tagStartIdx !== -1;
    if (hasPendingTag) {
      const proseBefore = this.buffer.slice(0, tagStartIdx).trim();
      if (proseBefore.length > 3) {
        readySentences.push(proseBefore);
      }
      this.buffer = this.buffer.slice(tagStartIdx);
      return {
        readySentences,
        extractedActions,
        hasPendingTag: true,
        hasOpenCodeBlock: false,
        buffer: this.buffer,
      };
    }

    // 4. Splitter agrupado em texto puro:
    // - Respostas curtas de até ~350 chars aguardam o flush() para sair em 1 único áudio contínuo
    // - Respostas longas são agrupadas em blocos mínimos de ~180 chars ou parágrafo inteiro
    const minCutLength = this.emittedAnyChunk
      ? StreamSentenceSplitter.MIN_CHUNK_CHARS
      : StreamSentenceSplitter.SINGLE_AUDIO_THRESHOLD;

    if (this.buffer.trim().length >= minCutLength) {
      const paragraphMatches = [...this.buffer.matchAll(/\n{2,}/g)];
      const boundaryMatches =
        paragraphMatches.length > 0
          ? paragraphMatches
          : [...this.buffer.matchAll(/[.?!](?=\s)|\n/g)];

      if (boundaryMatches.length > 0) {
        const lastBoundary = boundaryMatches[boundaryMatches.length - 1];
        const cutIndex = lastBoundary.index! + lastBoundary[0].length;
        const completedRaw = this.buffer.slice(0, cutIndex).trim();
        const remainingRaw = this.buffer.slice(cutIndex);

        if (completedRaw.length >= StreamSentenceSplitter.MIN_CHUNK_CHARS) {
          readySentences.push(completedRaw);
          this.emittedAnyChunk = true;
          this.buffer = remainingRaw;
        }
      }
    }

    return {
      readySentences,
      extractedActions,
      extractedHoloCues,
      hasPendingTag: false,
      hasOpenCodeBlock: false,
      buffer: this.buffer,
    };
  }

  public flush(): SplitterFlushResult {
    const finalActions: ExtractedAction[] = [];
    const finalHoloCues: HoloCue[] = [];
    this.buffer = stripThinkBlocks(this.buffer);
    const holoRes = extractHoloCues(this.buffer);
    if (holoRes.cues.length > 0) {
      finalHoloCues.push(...holoRes.cues);
      hologramEngine.enqueueCues(holoRes.cues);
    }
    this.buffer = holoRes.cleanText;
    let finalCleanSentence = this.buffer;

    if (this.actionExtractor) {
      const finalExtracted = this.actionExtractor(this.buffer);
      if (finalExtracted.actions.length > 0) {
        finalActions.push(...finalExtracted.actions);
      }
      finalCleanSentence = extractHoloCues(stripThinkBlocks(finalExtracted.cleanText)).cleanText;
    }

    const trimmed = finalCleanSentence.trim();
    this.buffer = '';
    return {
      finalSentence: trimmed,
      finalActions,
      finalHoloCues,
    };
  }
}
