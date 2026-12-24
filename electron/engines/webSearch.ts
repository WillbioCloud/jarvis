import type { SearchProvider } from './schema';

export type SearchHit = { title:string; url:string; snippet:string; source:string };
export type SearchResponse = {
  query:string;
  provider:SearchProvider | null;
  latencyMs:number;
  status:'results'|'empty'|'error'|'cancelled';
  results:SearchHit[];
  error?:string;
};

function plain(value: unknown, limit:number) {
  return typeof value === 'string' ? value
    .replace(/<tool\b[\s\S]*?(?:<\/tool>|$)|\[\[ACTION:[\s\S]*?(?:\]\]|$)/gi,'')
    .replace(/<[^>]*>|[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,limit) : '';
}

// Only provider rows with a real, safe source may be presented as evidence.
export function searchHits(rows:unknown):SearchHit[] {
  const hits:SearchHit[] = [];
  if (!Array.isArray(rows)) return hits;
  for (const row of rows.slice(0,5)) {
    const link = row?.url ?? row?.link;
    if (typeof link !== 'string' || link.length > 1500 || !URL.canParse(link)) continue;
    const url = new URL(link);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || /\[\[ACTION:/i.test(link)) continue;
    const title = plain(row.title,180);
    const snippet = plain(row.content ?? row.snippet,550);
    if (!title && !snippet) continue;
    hits.push({title:title || url.hostname, url:url.href, snippet, source:url.hostname});
  }
  return hits;
}

export function searchText(hits:SearchHit[]) {
  return hits.map(h => '[' + h.title.replace(/[\[\]]/g,'') + '](' + h.url.replace(/\)/g,'%29') + ')\n' + h.snippet).join('\n\n');
}

// Keep requests targeting local data, images or a composite action in their existing routes.
export function webRequest(text:string) {
  const q = text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  if (/\b(?:nao|sem)\s+(?:uma\s+)?(?:pesquis|busc|procur)/.test(q)) return false;
  if (/\b(?:salv\w*|guard\w*|anot\w*)\b.*\bnotas?\b/.test(q)) return false;
  if (/\b(?:pesquis\w*|busque|busca[r]?|procur\w*|consult\w*|verifique|cheque|faca uma busca|veja)\b.*\b(?:na web|na internet|no google|online)\b/.test(q)) return true;
  if (/\b(?:arquivos?|pastas?|notas?|memoria|agenda|lembretes?|projetos?|tela|janela|imagens?|fotos?|computador|windows|meu|minha|meus|minhas|senha|cpf)\b/.test(q)) return false;
  return /\b(?:pesquis[ae]|pesquisar|busque|busca[r]?|procur[ae]|procurar|faca uma pesquisa)\s+/.test(q)
    || /\b(?:cotacao|preco atual|noticias de hoje|previsao do tempo|placar do jogo)\b/.test(q);
}

/**
 * Otimiza e limpa queries de pesquisa web removendo muletas conversacionais (Etapa 9 - SDD T9).
 */
export function optimizeSearchQuery(query: string): string {
  if (!query) return '';
  let cleaned = query
    .split(/\n\[/)[0]
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove pontuação de início e fim e aspas
  cleaned = cleaned.replace(/^["'“”«»]+|["'“”«»]+$/g, '').trim();

  // Remove saudações e prefixos com "jarvis"
  cleaned = cleaned.replace(/^(?:(?:ei|ol[aá]|fala|oi|ok|por\s+favor|por\s+gentileza)\s*,?\s*)*(?:jarvis)\s*,?\s*/i, '');
  cleaned = cleaned.replace(/,\s*jarvis\b/gi, '');

  // Remove comandos conversacionais de busca repetidos ou compostos
  let prev = '';
  while (prev !== cleaned) {
    prev = cleaned;
    cleaned = cleaned.replace(
      /^(?:por\s+favor\s+|por\s+gentileza\s+)?(?:pesquisar|pesquise|pesquisa|busque|buscar|procure|procurar|consulte|consultar|verifique|verificar)\b(?:\s+(?:pra|para)\s+mim)?(?:\s+(?:na\s+internet|na\s+web|no\s+google|sobre|por))?\s*/i,
      ''
    );
    cleaned = cleaned.replace(
      /^(?:me\s+diga|diga-me|diga|descubra|veja|verifique)\s+(?:qual\s+[eé]|quais\s+s[aã]o|o\s+que\s+[eé]|como\s+est[aá]|sobre)\s+/i,
      ''
    );
    cleaned = cleaned.replace(
      /^(?:me\s+fale\s+sobre|fale\s+sobre)\s+/i,
      ''
    );
    cleaned = cleaned.replace(
      /^(?:qual\s+[eé]|quais\s+s[aã]o|o\s+que\s+[eé])\s+(?:a|o|as|os)?\s*/i,
      ''
    );
    cleaned = cleaned.replace(/^(?:sobre|a\s+respeito\s+de)\s+/i, '');
    cleaned = cleaned.replace(/\s+(?:por\s+favor|por\s+gentileza|senhor|para\s+mim|pra\s+mim)\s*$/i, '');
    cleaned = cleaned.replace(/^[\s,;:.?!-]+|[\s,;:.?!-]+$/g, '').trim();
  }

  return (cleaned || query.split(/\n\[/)[0].trim()).slice(0, 120).trim();
}
