import { browserDestination } from '../../electron/uiTools';
import { directDesktop } from './localIntent';

const verb = /(?:abr[ae]|abrir|inici[ae]|iniciar|execut[ae]|mostr[ae]|list[ae]|pesquis[ae]|busque|busca|procure|encontr[ae]|apert[ae]|pression[ae]|clique|clicar|clica|tecle|escolha|consult[ae]|vai|vá|ir|entr[ae]|acess[ae]|navegue|selecion[ae]|ativ[ae]|minimiz[ae]|digit[ae]|escrev[ae]|preench[ae]|envi[ae]|mand[ae]|salv[ae]|cri[ae]|criar|faça|faz|fech[ae]|apag[ae]|exclu[ai]|copi[ae]|mov[ae]|rol[ae]|localiz[ae]|toque|toca)(?=\s|$)/i;
const boundary = new RegExp(/(?:[,;.!]\s*(?:e\s+)?|\s+(?:e|depois|então|em seguida)\s+)(?:(?:depois|então|em seguida)\s+)?/.source + '(?=' + verb.source + ')','i');

export function commandClauses(query: string) {
  // "Abra uma aba no Chrome e acesse ..." describes one navigation.
  if (browserDestination(query)?.tab) return [];
  const clauses = query.trim().replace(/^jarvis[, ]+/i,'').split(boundary);
  if (clauses.length < 2 || !verb.test(clauses[0]) || /["“”'\n]|\b(?:se|caso|não|nunca)\b/i.test(query)) return [];
  // These requests already have dedicated executors with their own safety checks.
  if (clauses.length === 2 && directDesktop(query)?.kind === 'prepare_antigravity') return [];
  return clauses;
}

type Receipt = {ok: boolean; verified?: boolean; message: string};
export async function verifiedSequence(steps: string[], current: () => boolean,
  execute: (step: string, index: number) => Promise<Receipt | null | undefined>, onlyFinal=false) {
  if(steps.length>8)return 'O pedido excede o limite de oito etapas, senhor.';
  const messages: string[] = [];
  for (const [index, step] of steps.entries()) {
    if (!current()) return '';
    let result;
    try { result = await execute(step, index); } catch { result = null; }
    if (!current()) return '';
    const number = (index + 1) + '/' + steps.length;
    if (!result?.ok || result.verified !== true) {
      const reason = result?.ok === false && result.message ? result.message : 'Não consegui verificar o resultado, senhor.';
      const pending = steps.slice(index + 1);
      if(onlyFinal)messages.length=0;
      messages.push('Parei na etapa ' + number + ' (“' + step + '”). ' + reason);
      if (pending.length) messages.push('Pendentes — ' + pending.join(', ') + '.');
      break;
    }
    if(!onlyFinal||index===steps.length-1)messages.push(number + ' · ' + result.message);
  }
  return messages.join('\n');
}
