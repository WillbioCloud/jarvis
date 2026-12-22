import { stripThinkBlocks } from './streamSplitter';

export function usefulProse(text: string): string {
  return stripThinkBlocks(text).split(/[[<\x60]/, 1)[0].trimStart()
    .replace(/^(?:uhum|hum|hmm|certo|claro|entendido|pois não|sim)(?=[.!?,\s]|$)(?:,\s*senhor)?[.!?,\s]*/iu, '');
}

// A única síntese especulativa é uma frase fechada da resposta, após o STT final.
// O resto aguarda a conclusão do modelo, inclusive qualquer ação.
export class OrbSpeech {
  private prefix = '';
  private playback?: Promise<boolean>;
  private attempted = false;

  constructor(private readonly play: (text: string) => Promise<boolean>) {}

  observe(text: string) {
    if (this.playback || /[[<\x60]/.test(text)) return;
    const sentence = text.trimStart().match(/^.+?[.!?](?=\s)/s)?.[0];
    if (!sentence || !/\p{L}{3}/u.test(usefulProse(sentence)) ||
        /\b(?:dr|dra|sr|sra|ex|etc)\.$/i.test(sentence) ||
        /\b(?:vou|verificando|aguarde|consultando|buscando|pesquisando)\b/i.test(sentence)) return;
    this.prefix = sentence;
    this.attempted = true;
    this.playback = this.play(sentence).catch(() => false);
  }

  async remainder(final: string) {
    const played = await this.playback;
    const text = stripThinkBlocks(final).trim();
    if (this.attempted && !played) return '';
    return played && text.startsWith(this.prefix) ? text.slice(this.prefix.length).trim() : text;
  }
}
