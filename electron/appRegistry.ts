/**
 * Registro e Gerenciador de Aplicativos Autorizados do JARVIS (Etapa 4.4 - D7)
 * 
 * Funcionalidades:
 * - Registro dinâmico e auditável em userData/apps.json
 * - Execução estrita de alvos cadastrados SEM shell (shell: false)
 * - Confirmação nativa no processo principal para aplicativos desabilitados ou novos
 * - Tipos de alvo: 'exe' (binário nativo), 'lnk' (atalho Windows), 'uri' (protocol handler)
 * - Resolução inteligente de caminhos padrão do Windows (Chrome, Edge, VS Code, System32)
 */

import fs from 'fs';
import path from 'path';
import { app, dialog, shell as electronShell } from 'electron';
import { spawn } from 'child_process';
import type { ToolResult } from './tools';

export type AppKind = 'exe' | 'lnk' | 'uri';

export interface AppEntry {
  alias: string[];
  target: string;
  args?: string[];
  kind: AppKind;
  displayName: string;
  enabled: boolean;
}

export const DEFAULT_REGISTERED_APPS: AppEntry[] = [
  // Navegadores
  {
    alias: ['chrome', 'google chrome', 'navegador'],
    target: 'chrome',
    kind: 'exe',
    displayName: 'Google Chrome',
    enabled: true,
  },
  {
    alias: ['edge', 'msedge', 'microsoft edge'],
    target: 'msedge',
    kind: 'exe',
    displayName: 'Microsoft Edge',
    enabled: true,
  },

  // Ferramentas do sistema
  {
    alias: ['calc', 'calculadora'],
    target: 'calc',
    kind: 'exe',
    displayName: 'Calculadora',
    enabled: true,
  },
  {
    alias: ['notepad'],
    target: 'notepad',
    kind: 'exe',
    displayName: 'Bloco de Notas',
    enabled: true,
  },
  {
    alias: ['code', 'vscode', 'visual studio code'],
    target: 'code',
    kind: 'exe',
    displayName: 'Visual Studio Code',
    enabled: true,
  },
  {
    alias: ['paint', 'mspaint'],
    target: 'mspaint',
    kind: 'exe',
    displayName: 'Paint',
    enabled: true,
  },
  {
    alias: ['explorer', 'explorador', 'explorador de arquivos'],
    target: 'explorer',
    kind: 'exe',
    displayName: 'Explorador de Arquivos',
    enabled: true,
  },
  {
    alias: ['taskmgr', 'gerenciador de tarefas'],
    target: 'taskmgr',
    kind: 'exe',
    displayName: 'Gerenciador de Tarefas',
    enabled: true,
  },
  {
    alias: ['spotify'],
    target: 'spotify:',
    kind: 'uri',
    displayName: 'Spotify',
    enabled: true,
  },

  // Jogos / Clientes de Jogos pré-cadastrados (desabilitados por padrão, exigem confirmação nativa)
  {
    alias: ['league of legends', 'lol', 'league'],
    target: 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe',
    args: ['--launch-product=league_of_legends', '--launch-patchline=live'],
    kind: 'exe',
    displayName: 'League of Legends',
    enabled: false,
  },
];

let customUserDataPath: string | null = null;
let dialogConfirmImpl: ((entry: AppEntry, isNew: boolean) => boolean) | null = null;

export function setUserDataPathForTesting(p: string | null) {
  customUserDataPath = p;
}

export function setDialogConfirmImplForTesting(fn: ((entry: AppEntry, isNew: boolean) => boolean) | null) {
  dialogConfirmImpl = fn;
}

export function getAppsFilePath(): string {
  if (customUserDataPath) {
    return path.join(customUserDataPath, 'apps.json');
  }
  try {
    return path.join(app.getPath('userData'), 'apps.json');
  } catch {
    return path.join(process.cwd(), 'apps.json');
  }
}

/**
 * Carrega o registro de aplicativos de apps.json, inicializando com o padrão seguro caso não exista.
 */
export function loadAppRegistry(): AppEntry[] {
  const filePath = getAppsFilePath();
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.apps)) return parsed.apps;
    }
  } catch (err) {
    console.warn('[AppRegistry] Erro ao ler apps.json, usando padrão:', err);
  }

  // Inicializa arquivo com padrão seguro
  saveAppRegistry(DEFAULT_REGISTERED_APPS);
  return [...DEFAULT_REGISTERED_APPS];
}

/**
 * Salva o registro no arquivo apps.json
 */
export function saveAppRegistry(apps: AppEntry[]): void {
  const filePath = getAppsFilePath();
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify({ apps }, null, 2), 'utf-8');
  } catch (err) {
    console.error('[AppRegistry] Erro ao gravar apps.json:', err);
  }
}

/**
 * Busca um aplicativo pelo alias informado (case-insensitive)
 */
export function findAppByAlias(aliasQuery: string, appsRegistry?: AppEntry[]): AppEntry | null {
  const normalized = (aliasQuery || '').trim().toLowerCase();
  if (!normalized) return null;

  const registry = appsRegistry || loadAppRegistry();
  for (const entry of registry) {
    for (const a of entry.alias) {
      if (a.toLowerCase() === normalized) {
        return entry;
      }
    }
  }
  return null;
}

/**
 * Resolve o executável real para alvos conhecidos no Windows quando o nome for genérico
 */
export function resolveExecutableTarget(target: string): string {
  if (fs.existsSync(target)) return target;

  const lower = target.toLowerCase();
  if (lower === 'chrome' || lower === 'chrome.exe') {
    const chromePaths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    ];
    for (const p of chromePaths) {
      if (fs.existsSync(p)) return p;
    }
    return 'chrome.exe';
  }

  if (lower === 'msedge' || lower === 'msedge.exe' || lower === 'edge') {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ];
    for (const p of edgePaths) {
      if (fs.existsSync(p)) return p;
    }
    return 'msedge.exe';
  }

  if (lower === 'code' || lower === 'code.exe' || lower === 'vscode') {
    const codePaths = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\Microsoft VS Code\\Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
      'C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe',
    ];
    for (const p of codePaths) {
      if (fs.existsSync(p)) return p;
    }
    return 'code.exe';
  }

  if (lower === 'calc') return 'calc.exe';
  if (lower === 'notepad') return 'notepad.exe';
  if (lower === 'mspaint' || lower === 'paint') return 'mspaint.exe';
  if (lower === 'explorer') return 'explorer.exe';
  if (lower === 'taskmgr') return 'taskmgr.exe';

  return target;
}

/**
 * Solicita confirmação nativa do usuário no processo principal para habilitar um app existente desabilitado
 */
export function confirmAppExecutionNative(entry: AppEntry): boolean {
  if (dialogConfirmImpl) {
    return dialogConfirmImpl(entry, false);
  }

  try {
    const choice = dialog.showMessageBoxSync({
      type: 'question',
      buttons: ['Autorizar e Abrir', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      title: 'J.A.R.V.I.S. — Autorização de Aplicativo',
      message: `Senhor, o aplicativo "${entry.displayName}" (${entry.target}) está desabilitado no registro de segurança.\n\nDeseja autorizar a execução agora e salvar a permissão?`,
    });
    return choice === 0;
  } catch (err) {
    console.warn('[AppRegistry] Diálogo nativo indisponível:', err);
    return false;
  }
}

/**
 * Solicita confirmação nativa do usuário no processo principal para cadastrar e executar um app novo
 */
export function confirmNewAppExecutionNative(appName: string): boolean {
  const dummyEntry: AppEntry = {
    alias: [appName.toLowerCase()],
    target: appName,
    kind: 'exe',
    displayName: appName,
    enabled: true,
  };

  if (dialogConfirmImpl) {
    return dialogConfirmImpl(dummyEntry, true);
  }

  try {
    const choice = dialog.showMessageBoxSync({
      type: 'question',
      buttons: ['Cadastrar e Autorizar', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      title: 'J.A.R.V.I.S. — Novo Aplicativo Detectado',
      message: `Senhor, o aplicativo "${appName}" não está cadastrado no registro de aplicativos autorizados.\n\nDeseja cadastrá-lo e autorizar a execução agora?`,
    });
    return choice === 0;
  } catch (err) {
    console.warn('[AppRegistry] Diálogo nativo indisponível:', err);
    return false;
  }
}

/**
 * Executa o aplicativo autorizado pelo registro sem nenhum shell intermediário (shell: false)
 */
export async function launchRegisteredApp(
  appName: string,
  origin: 'model' | 'user' = 'model',
  spawnFn: typeof spawn = spawn
): Promise<ToolResult<{ appName: string; pid?: number }>> {
  return new Promise(async (resolve) => {
    try {
      const sanitized = (appName || '').trim().toLowerCase();
      if (!sanitized) {
        resolve({ success: false, error: 'Nome de aplicativo não informado.' });
        return;
      }

      // Validação anti-injeção estrita (caracteres de controle de shell e operadores)
      if (/[&|;><`$\r\n"']/.test(sanitized)) {
        resolve({
          success: false,
          error: 'Comando inválido ou caracteres perigosos detectados no nome do aplicativo.',
        });
        return;
      }

      const registry = loadAppRegistry();
      let appEntry = findAppByAlias(sanitized, registry);

      // Se não encontrado no registro prévio, solicitar confirmação nativa no processo principal para novo app
      if (!appEntry) {
        const authorized = confirmNewAppExecutionNative(sanitized);
        if (!authorized) {
          resolve({
            success: false,
            error: `Aplicativo '${appName}' não permitido ou não reconhecido por motivos de segurança, senhor.`,
          });
          return;
        }

        // Usuário autorizou o novo aplicativo: cadastra no registro
        appEntry = {
          alias: [sanitized],
          target: sanitized,
          kind: 'exe',
          displayName: appName.charAt(0).toUpperCase() + appName.slice(1),
          enabled: true,
        };
        registry.push(appEntry);
        saveAppRegistry(registry);
      }

      // Se o app estiver desabilitado no registro, solicitar confirmação nativa
      if (!appEntry.enabled) {
        const authorized = confirmAppExecutionNative(appEntry);
        if (!authorized) {
          resolve({
            success: false,
            error: `Execução de '${appEntry.displayName}' cancelada pelo senhor.`,
          });
          return;
        }

        // Habilita e persiste a nova permissão
        appEntry.enabled = true;
        saveAppRegistry(registry);
      }

      const displayName = appEntry.displayName;

      // 1. Tipo URI (ex: spotify:)
      if (appEntry.kind === 'uri') {
        try {
          if (electronShell && typeof electronShell.openExternal === 'function') {
            await electronShell.openExternal(appEntry.target);
          }
          resolve({
            success: true,
            message: `Aplicativo '${displayName}' iniciado com sucesso.`,
            data: { appName: displayName },
          });
          return;
        } catch (uriErr: any) {
          resolve({
            success: false,
            error: `Falha ao abrir URI para '${displayName}': ${uriErr?.message || uriErr}`,
          });
          return;
        }
      }

      // 2. Tipo Atalho Windows .lnk
      if (appEntry.kind === 'lnk') {
        try {
          if (electronShell && typeof electronShell.openPath === 'function') {
            const openRes = await electronShell.openPath(appEntry.target);
            if (openRes) {
              resolve({
                success: false,
                error: `Falha ao abrir atalho de '${displayName}': ${openRes}`,
              });
              return;
            }
          }
          resolve({
            success: true,
            message: `Atalho '${displayName}' aberto com sucesso.`,
            data: { appName: displayName },
          });
          return;
        } catch (lnkErr: any) {
          resolve({
            success: false,
            error: `Falha ao abrir atalho '${displayName}': ${lnkErr?.message || lnkErr}`,
          });
          return;
        }
      }

      // 3. Tipo Executável Nativo (exe) — Execução estrita sem shell (shell: false)
      const resolvedTarget = resolveExecutableTarget(appEntry.target);
      const args = appEntry.args || [];

      let resolved = false;
      let timer: any = null;
      let p: any = null;

      try {
        p = spawnFn(resolvedTarget, args, {
          detached: true,
          stdio: 'ignore',
          shell: false, // RIGOROSAMENTE SEM SHELL
        });
      } catch (spawnErr: any) {
        resolve({
          success: false,
          error: `Falha ao instanciar processo para '${displayName}': ${spawnErr?.message || spawnErr}`,
        });
        return;
      }

      if (!p || typeof p.pid !== 'number' || p.pid <= 0) {
        resolve({
          success: false,
          error: `Não foi possível iniciar o processo para '${displayName}'.`,
        });
        return;
      }

      if (typeof p.unref === 'function') {
        try { p.unref(); } catch {}
      }

      p.on?.('error', (err: any) => {
        if (!resolved) {
          resolved = true;
          if (timer) clearTimeout(timer);
          resolve({
            success: false,
            error: `Não foi possível iniciar '${displayName}': ${err?.message || 'aplicativo não encontrado'}.`,
          });
        }
      });

      p.on?.('exit', (code: number | null) => {
        if (!resolved) {
          resolved = true;
          if (timer) clearTimeout(timer);
          const isExplorer = sanitized === 'explorer' || sanitized === 'explorador' || sanitized === 'explorador de arquivos';
          // No Windows, o explorer.exe desanexa ou retorna código 1 por design; aceita 0 e aceita 1 para explorer
          if (code === 0 || (isExplorer && code === 1)) {
            resolve({
              success: true,
              message: `Aplicativo '${displayName}' iniciado com sucesso.`,
              data: { appName: displayName, pid: p.pid },
            });
          } else {
            resolve({
              success: false,
              error: `O processo '${displayName}' encerrou com código de erro ${code}.`,
            });
          }
        }
      });

      timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          const isExplorer = sanitized === 'explorer' || sanitized === 'explorador' || sanitized === 'explorador de arquivos';
          if (p.exitCode !== undefined && p.exitCode !== null && p.exitCode !== 0 && !(isExplorer && p.exitCode === 1)) {
            resolve({
              success: false,
              error: `O processo '${displayName}' falhou com código de saída ${p.exitCode}.`,
            });
            return;
          }
          resolve({
            success: true,
            message: `Aplicativo '${displayName}' iniciado com sucesso.`,
            data: { appName: displayName, pid: p.pid },
          });
        }
      }, 1500);
    } catch (error: any) {
      resolve({
        success: false,
        error: `Falha ao executar '${appName}': ${error?.message || error}`,
      });
    }
  });
}
