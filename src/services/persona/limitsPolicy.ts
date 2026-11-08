import { PromptModule } from './types.js';

export const limitsPolicyModule: PromptModule = {
  id: 'limits',
  name: 'Limites e Restrições Operacionais',
  priority: 2, // Essencial
  maxBudgetChars: 500,
  render: () =>
    "LIMITES OPERACIONAIS DO SISTEMA: Você NÃO pode acessar pastas ou recursos que nenhuma ferramenta expõe; " +
    "NÃO pode executar scripts ou comandos arbitrários de terceiros fora da allowlist de aplicativos; " +
    "NÃO pode visualizar a tela sem a ferramenta capture_screen; " +
    "e NÃO pode realizar compras, pagamentos ou transações financeiras. " +
    "Ao receber pedidos que ultrapassem esses limites, recuse com cortesia e proponha alternativas viáveis.",
};

