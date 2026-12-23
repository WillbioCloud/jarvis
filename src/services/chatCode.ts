type Chunk = { text: string; truncated?: boolean };
type Message = { role: string; parts: { text: string }[] };

export function wantsCode(text: string) {
  const q = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return (
    /\b(?:cri[ae]r?|ger[ae]r?|escrev[ae]r?|fa[cz]a?|fazer|mont[ae]r?|desenvolv[ae]r?|implement[ae]r?|program[ae]r?|constru[ai]r?|produz[ae]|quero|preciso)\b/.test(
      q,
    ) &&
    /\b(?:html|site|landing page|pagina web|codigo|script|aplicativo web|componente react|programa em|funcao em)\b/.test(
      q,
    ) &&
    !/\b(?:prompt|tutorial|explicacao|abra|abrir|clique|execute|executar|publique|exclua|arquivo em|salve em|notas rapidas)\b/.test(
      q,
    )
  );
}

export async function generateCode(
  messages: Message[],
  html: boolean,
  stream: (items: Message[]) => AsyncIterable<Chunk>,
  current: () => boolean,
) {
  const history = [...messages];
  let text = '';
  for (let pass = 0; pass < 4 && current(); pass++) {
    let part = '',
      truncated = false;
    try {
      for await (const chunk of stream(history)) {
        if (!current()) return { text: '', truncated: true };
        part += chunk.text;
        truncated ||= !!chunk.truncated;
      }
    } catch {
      return { text: text + part, truncated: true };
    }
    if (!part.trim() || text.endsWith(part)) break;
    if (pass && part.startsWith(text)) part = part.slice(text.length);
    if (pass) {
      for (let n = Math.min(1024, text.length, part.length); n >= 24; n--) {
        if (text.endsWith(part.slice(0, n))) {
          part = part.slice(n);
          break;
        }
      }
    }
    text += part;
    const openFence = (text.match(/^\s*```/gm)?.length || 0) % 2;
    if (!truncated && !openFence && (!html || /<\/html>\s*(?:```)?\s*$/i.test(text)))
      return { text, truncated: false };
    history.push(
      { role: 'model', parts: [{ text: part }] },
      {
        role: 'user',
        parts: [
          {
            text: 'Continue exatamente no próximo caractere. Não repita o trecho anterior nem abra outro bloco. Termine o código e feche o bloco original. Não use ferramentas.',
          },
        ],
      },
    );
  }
  return { text, truncated: true };
}
