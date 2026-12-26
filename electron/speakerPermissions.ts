/**
 * Política de Permissões por Perfil Biométrico de Locutor (Etapa 14 — Parte D.2)
 * Módulo 100% puro em TypeScript (sem dependências de Node/Electron) para compartilhamento
 * seguro entre o Processo Principal (electron/toolPolicy.ts) e o Renderer (src/services/toolRegistry.ts).
 */

export type SpeakerRole = 'owner' | 'family' | 'guest' | 'unknown';

/**
 * Ferramentas permitidas para familiares/moradores ('family'):
 * Conversa, horas, clima/pesquisa web, Spotify, deixar recados/lembretes e consulta de status básico.
 */
export const FAMILY_ALLOWED_TOOLS = new Set<string>([
  'get_system_time',
  'search_web',
  'search_images',
  'fetch_url',
  'recall_last_content',
  'clear_scratchpad',
  'spotify_play',
  'spotify_play_playlist',
  'spotify_list_playlists',
  'spotify_control',
  'set_reminder',
  'list_reminders',
  'show_reminders',
  'save_note',
  'get_self_knowledge',
  'verify_voice_status',
  'close_image_panel',
  'close_notes_panel',
  'close_reminders_panel',
  'set_mode',
]);

/**
 * Ferramentas explicitamente bloqueadas para 'family' (Tato/arquivos, auditoria de projetos e exclusões).
 */
export const FAMILY_EXPLICITLY_BLOCKED_TOOLS = new Set<string>([
  // Tato / manipulação e leitura de arquivos locais
  'read_file',
  'write_file',
  'edit_file',
  'create_folder',
  'move_or_rename_item',
  'copy_item',
  'delete_file_or_folder',
  'open_folder',
  'list_directory',
  'list_folder',
  'search_files',
  'run_shell_command',
  // Auditoria de projetos
  'scan_workspace_projects',
  'inspect_project_summary',
  'update_project_status',
  // Exclusões e ações administrativas/privadas
  'purge_memory',
  'extend_memory',
  'reset_voiceprint',
  'enroll_voice',
  'delete_note',
  'update_note',
  'delete_reminder',
  'update_reminder',
  'capture_screen',
  'get_active_window',
  'read_logs',
]);

/**
 * Ferramentas permitidas para visitantes ('guest' / 'unknown'):
 * Restrito a conversa geral, consultar horas e deixar recados/lembretes.
 */
export const GUEST_ALLOWED_TOOLS = new Set<string>([
  'get_system_time',
  'set_reminder',
  'get_self_knowledge',
  'verify_voice_status',
]);

export function resolveSpeakerRole(
  sv?: {
    verified?: boolean;
    speaker?: string;
    role?: string;
    ownerEnrolled?: boolean;
  } | null
): SpeakerRole {
  if (!sv) return 'owner';
  if (sv.ownerEnrolled === false && !sv.role) return 'unknown';
  if (sv.verified === true || sv.role === 'owner') return 'owner';
  if (sv.role === 'family') return 'family';
  if (sv.role === 'guest') return 'guest';
  return 'unknown';
}

export function evaluateSpeakerToolPermission(
  role: SpeakerRole,
  toolName: string
): { allowed: boolean; errorCode?: string; reason?: string } {
  const norm = (toolName || '').trim().toLowerCase();

  if (role === 'owner') {
    return { allowed: true };
  }

  if (role === 'family') {
    if (!FAMILY_EXPLICITLY_BLOCKED_TOOLS.has(norm) && FAMILY_ALLOWED_TOOLS.has(norm)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      errorCode: 'SPEAKER_PERMISSION_DENIED',
      reason: `Acesso restrito ao proprietário (owner): o perfil familiar não possui permissão para executar '${norm}'.`,
    };
  }

  // 'guest' ou 'unknown'
  if (GUEST_ALLOWED_TOOLS.has(norm)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    errorCode: 'SPEAKER_PERMISSION_DENIED',
    reason: `Acesso restrito: visitantes só podem conversar, consultar as horas ou deixar recados (ferramenta '${norm}' bloqueada).`,
  };
}

export interface ShellCommandPolicyResult {
  allowed: boolean;
  requiresConfirmation: boolean;
  isCatastrophic: boolean;
  isReadOnlyOrDev: boolean;
  errorCode?: string;
  reason?: string;
}

const CATASTROPHIC_SHELL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bformat\s+[a-z]:/i, label: 'formatação de disco (format)' },
  { pattern: /\bdiskpart\b/i, label: 'particionamento de disco (diskpart)' },
  { pattern: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/|~|\*|\.\.)(?:\s|$)/i, label: 'remoção recursiva catastrófica (rm -rf /)' },
  { pattern: /\brm\s+-[a-z]*f[a-z]*r[a-z]*\s+(?:\/|~|\*|\.\.)(?:\s|$)/i, label: 'remoção recursiva catastrófica (rm -fr /)' },
  { pattern: /\bdel\s+\/s\s+\/q\s+[a-z]:\\/i, label: 'exclusão recursiva de unidade (del /s /q)' },
  { pattern: /\brd\s+\/s\s+\/q\s+[a-z]:\\/i, label: 'exclusão recursiva de diretório raiz (rd /s /q)' },
  { pattern: /\bremove-item\b[^\n]*-recurse[^\n]*(?:[a-z]:\\\s*$|\/\*|\s\/\s)/i, label: 'Remove-Item recursivo na raiz' },
  { pattern: /\bshutdown\s+\/p\b|\bshutdown\s+-s\b|\bstop-computer\b/i, label: 'desligamento forçado do sistema' },
  { pattern: /\breg\s+delete\s+hklm\b/i, label: 'exclusão de chave crítica HKLM do Registro' },
  { pattern: /\bbcdedit\b/i, label: 'alteração de boot (bcdedit)' },
  { pattern: /\bcipher\s+\/w:[a-z]:/i, label: 'limpeza destrutiva de espaço livre (cipher /w)' },
];

const DESTRUCTIVE_WRITE_SHELL_PATTERNS: RegExp[] = [
  /\b(?:rm|del|erase|rmdir|rd|remove-item|clear-content|set-content|out-file|move-item|mv|ren|rename-item|stop-process|taskkill|kill|sc\s+delete|reg\s+add)\b/i,
  /(?:^|[^0-9])>>?(?!&)/,
];

const SAFE_READ_DEV_SHELL_PREFIXES =
  /^(?:ls|dir|pwd|cd|echo|cat|type|head|tail|more|findstr|grep|rg|where|which|whoami|hostname|date|get-childitem|get-content|get-location|get-date|get-process|test-path|resolve-path|git\s+(?:status|log|diff|branch|show|rev-parse)|node\s+-v|node\s+--version|npm\s+(?:--version|-v|list|ls|test|run)|npx\s+tsc|python\s+--version|py\s+--version|pip\s+list)\b/i;

/**
 * Avalia a segurança de um comando Shell/PowerShell/Bash conforme o papel do locutor (owner/family/guest).
 */
export function evaluateShellCommandPolicy(
  command: string,
  role: SpeakerRole = 'owner'
): ShellCommandPolicyResult {
  if (role !== 'owner') {
    return {
      allowed: false,
      requiresConfirmation: false,
      isCatastrophic: false,
      isReadOnlyOrDev: false,
      errorCode: 'SPEAKER_PERMISSION_DENIED',
      reason: `Execução de comandos no terminal é exclusiva do proprietário (owner). Perfil '${role}' bloqueado.`,
    };
  }

  const trimmed = (command || '').trim();
  if (!trimmed) {
    return {
      allowed: false,
      requiresConfirmation: false,
      isCatastrophic: false,
      isReadOnlyOrDev: false,
      errorCode: 'EMPTY_COMMAND',
      reason: 'Comando vazio não pode ser executado.',
    };
  }

  for (const rule of CATASTROPHIC_SHELL_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return {
        allowed: false,
        requiresConfirmation: false,
        isCatastrophic: true,
        isReadOnlyOrDev: false,
        errorCode: 'CATASTROPHIC_COMMAND_BLOCKED',
        reason: `Comando bloqueado categoricamente por segurança: ${rule.label}.`,
      };
    }
  }

  const isDestructiveWrite = DESTRUCTIVE_WRITE_SHELL_PATTERNS.some((p) => p.test(trimmed));
  if (isDestructiveWrite) {
    return {
      allowed: true,
      requiresConfirmation: true,
      isCatastrophic: false,
      isReadOnlyOrDev: false,
      reason: 'Comando envolve escrita, alteração ou exclusão e exige confirmação.',
    };
  }

  const isReadOnlyOrDev = SAFE_READ_DEV_SHELL_PREFIXES.test(trimmed);
  return {
    allowed: true,
    requiresConfirmation: false,
    isCatastrophic: false,
    isReadOnlyOrDev,
  };
}
