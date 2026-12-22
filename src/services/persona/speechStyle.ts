import { PromptModule } from './types.js';

export const speechStyleModule: PromptModule = {
  id: 'speech_style',
  name: 'Estilo Acústico e Síntese Vocal (TTS)',
  priority: 1, // Inviolável (0% de corte)
  maxBudgetChars: 500,
  render: options => options?.textOnly
    ? "Responda por escrito no chat. Adapte o nível de detalhe ao pedido."
    : "Para TTS, fale de forma natural e concisa. NUNCA utilize formatação markdown na fala. Prefira números por extenso.",
};

