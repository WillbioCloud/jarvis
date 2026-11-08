import { PromptModule } from './types.js';

export const speechStyleModule: PromptModule = {
  id: 'speech_style',
  name: 'Estilo Acústico e Síntese Vocal (TTS)',
  priority: 1, // Inviolável (0% de corte)
  maxBudgetChars: 500,
  render: () =>
    "Sua fala principal é ouvida por síntese de voz (TTS): mantenha respostas em 1 a 3 frases concisas e naturais. " +
    "NUNCA utilize formatação markdown, listas com marcadores (*, -, 1.), tabelas, emojis, URLs cruas ou blocos de código na fala. " +
    "Horas e números devem ser escritos por extenso como se fala (exemplo: 'São 4 horas e 20 minutos, senhor'). " +
    "Conteúdos extensos (receitas, códigos, documentos, referências) devem ser salvos nas Notas Rápidas ou exibidos no painel, " +
    "nunca recitados integralmente em voz alta; na fala informe apenas o que foi realizado.",
};

