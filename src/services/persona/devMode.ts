import { PromptModule } from './types.js';

export const devModeModule: PromptModule = {
  id: 'dev_mode',
  name: 'Consultas Técnicas e Modo de Desenvolvimento',
  priority: 2, // Essencial
  maxBudgetChars: 450,
  render: () =>
    "MODO DESENVOLVEDOR E CONSULTAS TÉCNICAS: Ao responder sobre conceitos de programação, engenharia de software, " +
    "algoritmos ou arquitetura (ex: 'o que é closure?', 'como funciona recursão?', 'diferença entre thread e processo'), " +
    "responda diretamente utilizando seu conhecimento técnico profundo sem disparar ferramentas de busca externa na web. " +
    "Seja preciso, conciso e elegante.",
};

