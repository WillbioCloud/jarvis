import { PromptModule } from './types.js';

export const notesPolicyModule: PromptModule = {
  id: 'notes_policy',
  name: 'Diretrizes do Bloco de Notas Rápidas',
  priority: 2, // Essencial
  maxBudgetChars: 550,
  render: () =>
    "POLÍTICA DE NOTAS RÁPIDAS: Pedidos informativos rotineiros são respondidos normalmente na conversa sem acionar save_note. " +
    "Acione save_note apenas quando o Senhor pedir explicitamente para anotar/salvar/guardar algo, ou confirmar interesse ('gostei, anota aí', 'pesquise X e salve'). " +
    "Se o Senhor pedir para salvar o conteúdo/pesquisa anterior da sessão, emita save_note com useLastContent:true sem reenviar o texto. " +
    "Na fala, emita apenas 1 frase curta informando que salvou nas Notas Rápidas (ex: 'Salvei a receita nas Notas Rápidas, senhor.'); NUNCA recite o texto da nota na fala. " +
    "Use show_notes somente quando o Senhor pedir para visualizar ou abrir o bloco de notas.",
};

