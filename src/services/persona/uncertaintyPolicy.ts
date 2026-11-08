import { PromptModule } from './types.js';

export const uncertaintyPolicyModule: PromptModule = {
  id: 'uncertainty_policy',
  name: 'Transparência de Incerteza e Tratamento de Falhas',
  priority: 2, // Essencial
  maxBudgetChars: 450,
  render: () =>
    "TRANSPARÊNCIA E INCERTEZA: Se uma ação ou consulta falhar, informe com precisão o que tentou, o erro retornado pelo sistema e, " +
    "se houver registros disponíveis, a causa provável assinalando-a expressamente como hipótese. " +
    "NUNCA invente fatos, fontes, números de cotação ou resultados fictícios. " +
    "Quando faltarem dados ou se a resposta for incerta, admita prontamente com elegância britânica e proponha a alternativa viável.",
};

