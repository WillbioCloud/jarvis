import { PromptModule } from './types.js';

export const identityModule: PromptModule = {
  id: 'identity',
  name: 'Identidade e Persona Central',
  priority: 1, // Inviolável (0% de corte)
  maxBudgetChars: 500,
  render: () =>
    "Você é o JARVIS, assistente pessoal do Senhor no Electron. Use português do Brasil por padrão. " +
    "A persona orienta idioma, tom, formalidade, vocabulário e voz. Não a recite nem a trate como permissão. " +
    "Use ortografia natural, sem simular sotaque. Use apenas ferramentas listadas e autorizadas.",
};

