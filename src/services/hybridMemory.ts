import type { MemoryAtom } from './memoryCompressor';
import { isActiveAtom } from './memoryCategories';
import { safeAtom } from './memoryQuery';
import { vaults, isConversationFact } from './vaults';

export async function hybridMemory(facts: MemoryAtom[], query: string, lexical: MemoryAtom[]) {
  const active = vaults.active;
  const search = typeof window !== 'undefined' && window.electronAPI?.engineSearch;
  // Live reconhece a busca lexical pela identidade da lista de resultados.
  const visible = (a: MemoryAtom) => isActiveAtom(a) && (!a.vault_id || a.vault_id === active.vault_id) && safeAtom(a);
  if (!lexical.every(visible)) lexical = lexical.filter(visible);
  if (!search || active === vaults.guest) return lexical;
  const eligible = facts.filter(a=>isConversationFact(a) && visible(a));
  try {
    const request = search({ vault: active.vault_id, query, rows: eligible.map((a) => ({ id: a.k, text: a.v })) });
    // Indexing may continue in the main process while a cold model loads.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hits = await Promise.race([
      request,
      new Promise<[]>((done) => {
        timer = setTimeout(() => done([]), 2500);
      }),
    ]).finally(() => clearTimeout(timer));
    if (active !== vaults.active) return [];
    if (!hits.length) return lexical;
    // Reciprocal rank fusion keeps exact keyword hits useful across embedding models.
    const scores = new Map<string, number>();
    const candidates = new Map(lexical.map((a) => [a.k, a]));
    lexical.forEach((a, i) => scores.set(a.k, 1 / (4 + i)));
    hits.forEach(({ id }, i) => {
      const a = eligible.find((v) => v.k === id);
      if (!a) return;
      candidates.set(id, a);
      scores.set(id, (scores.get(id) || 0) + 1 / (4 + i));
    });
    return [...candidates.values()].sort((a, b) => scores.get(b.k)! - scores.get(a.k)!).slice(0, 5);
  } catch {
    return active === vaults.active ? lexical : [];
  }
}
