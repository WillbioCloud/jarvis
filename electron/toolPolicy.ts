import { dialog, BrowserWindow } from 'electron';
import {
  SpeakerRole,
  ShellCommandPolicyResult,
  FAMILY_ALLOWED_TOOLS,
  FAMILY_EXPLICITLY_BLOCKED_TOOLS,
  GUEST_ALLOWED_TOOLS,
  resolveSpeakerRole,
  evaluateSpeakerToolPermission,
  evaluateShellCommandPolicy,
} from './speakerPermissions';

export {
  SpeakerRole,
  ShellCommandPolicyResult,
  FAMILY_ALLOWED_TOOLS,
  FAMILY_EXPLICITLY_BLOCKED_TOOLS,
  GUEST_ALLOWED_TOOLS,
  resolveSpeakerRole,
  evaluateSpeakerToolPermission,
  evaluateShellCommandPolicy,
};

export const DESTRUCTIVE_TOOLS = new Set([
  'write_file',
  'purge_memory',
  'delete_note',
  'delete_reminder',
  'reset_voiceprint',
  'delete_file_or_folder',
  'run_shell_command',
]);

export interface VoiceAuthorization {
  toolName: string;
  identifier?: string;
  expiresAt: number;
}

let activeAuthorizations: VoiceAuthorization[] = [];

type DialogConfirmMock = (
  toolName: string,
  details: { target?: string; size?: number; preview?: string }
) => Promise<boolean> | boolean;

let testDialogConfirmMock: DialogConfirmMock | null = null;

export function setDialogConfirmForTesting(mock: DialogConfirmMock | null) {
  testDialogConfirmMock = mock;
}

export function authorizeDestructiveActionFromVoice(toolName: string, identifier?: string, ttlMs = 45000): void {
  const expiresAt = Date.now() + ttlMs;
  activeAuthorizations.push({ toolName, identifier, expiresAt });
}

export function isActionAuthorized(toolName: string, identifier?: string): boolean {
  const now = Date.now();
  activeAuthorizations = activeAuthorizations.filter((a) => a.expiresAt > now);
  return activeAuthorizations.some(
    (a) => a.toolName === toolName && (!a.identifier || !identifier || a.identifier === identifier)
  );
}

export function consumeAuthorization(toolName: string, identifier?: string): boolean {
  const now = Date.now();
  activeAuthorizations = activeAuthorizations.filter((a) => a.expiresAt > now);
  const idx = activeAuthorizations.findIndex(
    (a) => a.toolName === toolName && (!a.identifier || !identifier || a.identifier === identifier)
  );
  if (idx !== -1) {
    activeAuthorizations.splice(idx, 1);
    return true;
  }
  return false;
}

export function clearAuthorizations(): void {
  activeAuthorizations = [];
}

/**
 * Valida a permissão para execução de ferramentas sensíveis ou destrutivas no processo principal.
 * 1. Verifica se houve autorização prévia por voz (via confirmação vocal ou biometria vocal).
 * 2. Em ambiente de teste, utiliza mock injetável determinístico ou permite execução headless.
 * 3. Em execução interativa com janela, exibe caixa de diálogo nativa (dialog.showMessageBox) com Cancelar como padrão.
 */
export async function checkDestructiveToolPermission(
  toolName: string,
  details: { target?: string; size?: number; preview?: string } = {},
  windowGetter?: () => BrowserWindow | null
): Promise<{ allowed: boolean; reason?: string }> {
  if (!DESTRUCTIVE_TOOLS.has(toolName)) {
    return { allowed: true };
  }

  // 1. Autorização prévia por voz
  if (isActionAuthorized(toolName, details.target)) {
    consumeAuthorization(toolName, details.target);
    return { allowed: true };
  }

  // 2. Mock determinístico de testes
  if (testDialogConfirmMock) {
    const mockRes = await testDialogConfirmMock(toolName, details);
    if (mockRes) return { allowed: true };
    return { allowed: false, reason: 'Ação cancelada pelo usuário no diálogo nativo de confirmação.' };
  }

  // 3. Ambiente headless de testes
  if (process.env.NODE_ENV === 'test') {
    return { allowed: true };
  }

  // 4. Diálogo nativo interativo no Electron Main
  try {
    const win = windowGetter ? windowGetter() : null;
    const targetLabel = details.target ? `\nAlvo: ${details.target}` : '';
    const sizeLabel = typeof details.size === 'number' ? `\nTamanho: ${details.size} caracteres` : '';
    const previewLabel = details.preview ? `\nPrévia: "${details.preview.slice(0, 150)}..."` : '';

    const message = `O JARVIS recebeu uma solicitação para executar a ação destrutiva: [${toolName}].${targetLabel}${sizeLabel}${previewLabel}\n\nDeseja autorizar a execução desta ação?`;

    const choice = await dialog.showMessageBox(win as any, {
      type: 'warning',
      buttons: ['Cancelar', 'Confirmar'],
      defaultId: 0,
      cancelId: 0,
      title: 'JARVIS — Confirmação de Ação Destrutiva',
      message: 'Autorização de Ação do Sistema',
      detail: message,
      noLink: true,
    });

    if (choice.response === 1) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Ação cancelada pelo usuário no diálogo nativo de confirmação.' };
  } catch (err: any) {
    return { allowed: false, reason: `Erro ao exibir diálogo de confirmação: ${err?.message || err}` };
  }
}
