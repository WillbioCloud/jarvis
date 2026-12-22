import { chatHistoryService } from './chatHistoryService';
import { vaults } from './vaults';

// Só comandos diretos e inteiros podem alterar o estilo. A autorização é do chamador.
export function requestedFormality(text: string) {
  return text.trim().match(/^(?:jarvis[, ]+)?(?:por favor[, ]+)?(?:fala|fale|seja) (?:um pouco )?(menos formal|mais formal|mais informal)(?: comigo)?(?:,? por favor)?[.!]?$/iu)?.[1]?.toLowerCase();
}

export function updateFormality(value: string) {
  const profile = vaults.active;
  if (profile !== vaults.items[0]) return;
  const other = (profile.persona || '').split('\n').filter(line => !/^Formalidade:/i.test(line));
  const style = value === 'mais formal' ? 'mais formal' : 'menos formal, conversa natural';
  const line = 'Formalidade: ' + style;
  profile.persona = [other.join('\n').trim(), line].filter(Boolean).join('\n');
  vaults.persist();
}

export function assistantPersona() {
  return vaults.active.persona?.trim().slice(-1500) || 'Português do Brasil, tom calmo, preciso e cortês. Tratamento padrão de senhor.';
}

export function vocabulary() {
  const cutoff = Date.now() - 30 * 86400000;
  const scores = new Map<string,{count:number;score:number}>();
  const stop = /^(?:jarvis|senhor|quero|pode|poderia|sobre|você|voce|como|para|porque|aqui|agora|isso|essa|esse|então|também|quando|muito|mais|meus|minha|faça|favor|alguma|qual|quais|estou|preciso|seria|tenho)$/i;
  for (const m of chatHistoryService.loadMessages()) {
    const time = m.createdAt || Number(m.id.match(/(?:^|[-])(\d{13})$/)?.[1]);
    if (m.sender !== 'user' || !(time >= cutoff) || /https?:|@|senha|token|chave de api/i.test(m.text)) continue;
    for (const word of new Set(m.text.toLocaleLowerCase('pt-BR').match(/(?<![\p{L}\d])[\p{L}][\p{L}-]{3,22}(?!\p{L})/gu) || [])) {
      if (stop.test(word)) continue;
      const record = scores.get(word) || {count:0,score:0};
      record.count++; record.score += m.source === 'voice' ? 2 : 1;
      scores.set(word,record);
    }
  }
  return [...scores].filter(([,r])=>r.count >= 2).sort((a,b)=>b[1].score-a[1].score).slice(0,16).map(([word])=>word);
}

export function voiceStyle(persona: string) {
  return persona.split('\n').filter(s=>/\b(tom|idioma|formalidade|voz|ritmo|pausas?|sotaque|entonação|devagar|depressa)\b/i.test(s)).slice(0,4).join('. ').slice(0,350);
}
