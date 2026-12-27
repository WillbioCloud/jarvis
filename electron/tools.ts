import { shell, ipcMain, app, clipboard } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import net from 'net';
import dns from 'dns';
import { exec, spawn } from 'child_process';
import { DEFAULT_REGISTERED_APPS, launchRegisteredApp, findAppByAlias } from './appRegistry';
import { confirmOpened, openInstalled } from './windowsApps';
import { localFiles } from './localFiles';
import { searchHits, type SearchHit } from './engines/webSearch';
import { checkDestructiveToolPermission, evaluateShellCommandPolicy, SpeakerRole } from './toolPolicy';

export interface ToolResult<T = unknown> {
  success: boolean;
  message?: string;
  data?: T;
  error?: string;
}

/**
 * Retorna o caminho de pastas comuns de forma segura, com fallback para os.homedir()
 * quando executado fora do runtime do Electron (ex: testes automatizados).
 */
export function getAppPathSafe(name: string): string {
  if (typeof app?.getPath === 'function') {
    try {
      return app.getPath(name as any);
    } catch {}
  }
  const home = os.homedir();
  const map: Record<string, string> = {
    desktop: path.join(home, 'Desktop'),
    documents: path.join(home, 'Documents'),
    downloads: path.join(home, 'Downloads'),
    pictures: path.join(home, 'Pictures'),
    music: path.join(home, 'Music'),
    videos: path.join(home, 'Videos'),
    home: home,
  };
  return map[name.toLowerCase()] || home;
}

/**
 * Abre uma URL no navegador padrão ou inicia o Google Chrome.
 */
function getProjectRoot(): string {
  if (typeof app?.getAppPath === 'function') {
    try {
      return path.resolve(app.getAppPath());
    } catch {}
  }
  return path.resolve(__dirname, '..');
}

/**
 * Verifica se o caminho ou arquivo corresponde a diretórios ou arquivos sensíveis (S3 / H8).
 * Casa apenas nomes exatos de arquivos protegidos (.env, id_rsa, credentials, cookies, etc.),
 * evitando falsos positivos com substrings em nomes legítimos (ex: "receita de cookies.docx").
 */
export function isSensitivePath(targetPath: string): boolean {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const normalized = path.normalize(targetPath).toLowerCase();

  // 1. Diretórios protegidos do sistema operacional e do usuário
  if (/(?:[\\\/]|^)(\.git|\.ssh|\.aws|appdata)(?:[\\\/]|$)/i.test(normalized)) {
    return true;
  }

  // 2. Nomes de arquivos sensíveis exatos
  const baseName = path.basename(normalized);

  // Arquivos .env, .env.local, .env.production, etc.
  if (/^\.env(?:\..+)?$/i.test(baseName)) return true;

  // Chaves SSH e certificados conhecidos
  if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$/i.test(baseName)) return true;
  if (/\.(pem|key|pfx|p12)$/i.test(baseName)) return true;

  // Arquivos de credenciais exatos (com ou sem extensão comum)
  if (/^credentials(?:\.(json|ini|xml|txt|yaml|yml))?$/i.test(baseName)) return true;
  if (/^\.(npmrc|git-credentials)$/i.test(baseName)) return true;

  // Dados de navegador (arquivos exatos 'cookies', 'login data', 'local state')
  if (/^(cookies|login data|local state)(?:\.sqlite|\.db)?$/i.test(baseName)) return true;

  return false;
}

export const SENSITIVE_PATTERN = {
  test: (p: string) => isSensitivePath(p),
};

/**
 * Verifica se um caminho está contido nas raízes autorizadas do usuário (os.homedir(),
 * Desktop, Documentos, Downloads e raiz do projeto) e bloqueia pastas críticas do SO e sensíveis.
 */
export function isPathAllowed(targetPath: string): boolean {
  try {
    const rawNormalized = path.normalize(path.resolve(targetPath));
    if (isSensitivePath(rawNormalized)) return false;

    // Resolve o caminho canônico do alvo (desreferencia symlinks)
    let canonicalTarget: string;
    if (fs.existsSync(rawNormalized)) {
      canonicalTarget = fs.realpathSync(rawNormalized);
    } else {
      let current = path.dirname(rawNormalized);
      while (!fs.existsSync(current) && path.dirname(current) !== current) {
        current = path.dirname(current);
      }
      const canonicalParent = fs.existsSync(current) ? fs.realpathSync(current) : path.resolve(current);
      const relFromParent = path.relative(current, rawNormalized);
      canonicalTarget = path.resolve(canonicalParent, relFromParent);
    }

    if (isSensitivePath(canonicalTarget)) return false;

    const lowerTarget = canonicalTarget.toLowerCase();

    // Bloqueia explicitamente pastas críticas do Windows / SO
    const osBlockedPrefixes = [
      process.env.WINDIR || 'C:\\Windows',
      process.env.ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      process.env.ProgramData || 'C:\\ProgramData',
      'C:\\System Volume Information',
      'C:\\Recovery',
    ];
    for (const blocked of osBlockedPrefixes) {
      if (!blocked) continue;
      const normBlocked = path.normalize(path.resolve(blocked)).toLowerCase();
      if (lowerTarget === normBlocked || lowerTarget.startsWith(normBlocked + path.sep)) {
        return false;
      }
    }

    // Bloqueia explicitamente o diretório userData interno do Electron
    if (typeof app?.getPath === 'function') {
      try {
        const userDataDir = app.getPath('userData');
        if (userDataDir) {
          const canonicalUserData = fs.existsSync(userDataDir)
            ? fs.realpathSync(userDataDir)
            : path.normalize(path.resolve(userDataDir));
          const relUd = path.relative(canonicalUserData, canonicalTarget);
          if (relUd === '' || (!relUd.startsWith('..') && !path.isAbsolute(relUd))) {
            return false;
          }
        }
      } catch {
        // ignore
      }
    }

    // Raízes autorizadas: os.homedir(), home do Electron, pastas de usuário e raiz do projeto
    const home = getAppPathSafe('home');
    const osHome = os.homedir();
    const allowedRoots = [
      osHome,
      home,
      getAppPathSafe('desktop'),
      getAppPathSafe('documents'),
      getAppPathSafe('downloads'),
      getAppPathSafe('pictures'),
      getAppPathSafe('music'),
      getAppPathSafe('videos'),
      getProjectRoot(),
      path.join(home, 'OneDrive', 'Desktop'),
      path.join(home, 'OneDrive', 'Área de Trabalho'),
      path.join(home, 'OneDrive', 'Documents'),
      path.join(home, 'OneDrive', 'Documentos'),
    ];

    for (const root of allowedRoots) {
      if (!root || !fs.existsSync(root)) continue;
      const canonicalRoot = fs.realpathSync(root);
      const rel = path.relative(canonicalRoot, canonicalTarget);
      // Deve estar estritamente dentro da raiz (sem retroceder com '..')
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Abre uma URL no navegador padrão ou inicia o Google Chrome.
 */
export async function open_browser(url: string): Promise<ToolResult<{ url?: string; appName?: string }>> {
  try {
    let targetUrl = url ? url.trim() : '';
    if (!targetUrl || targetUrl.toLowerCase() === 'chrome' || targetUrl.toLowerCase() === 'google chrome') {
      const appRes = await launch_app('chrome', 'user');
      return {
        success: appRes.success,
        message: appRes.message,
        data: { appName: 'Google Chrome', url: 'chrome' },
        error: appRes.error,
      };
    }

    // Rejeita esquemas perigosos explicitamente (S3 / H8)
    if (/^(file|javascript|data|vbscript|shell|about):/i.test(targetUrl)) {
      return {
        success: false,
        error: 'Apenas protocolos HTTP e HTTPS são permitidos para navegação externa.',
      };
    }

    // Suporta host:porta (ex: localhost:8080, 127.0.0.1:3000)
    const isHostPort = /^[a-zA-Z0-9.-]+:\d+(\/.*)?$/.test(targetUrl);
    if (!/^https?:\/\//i.test(targetUrl)) {
      if (isHostPort) {
        targetUrl = `http://${targetUrl}`;
      } else if (/^[a-zA-Z0-9+.-]+:/.test(targetUrl)) {
        return {
          success: false,
          error: 'Apenas protocolos HTTP e HTTPS são permitidos para navegação externa.',
        };
      } else {
        targetUrl = `https://${targetUrl}`;
      }
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return { success: false, error: `URL inválida: ${url}` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        success: false,
        error: 'Apenas protocolos HTTP e HTTPS são permitidos por segurança.',
      };
    }

    await shell.openExternal(parsed.href);
    return {
      success: true,
      message: `Navegador aberto em: ${parsed.href}`,
      data: { url: parsed.href },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao abrir URL '${url}': ${error?.message || error}`,
    };
  }
}

/**
 * Lê o conteúdo de um arquivo no sistema operacional de forma segura.
 */
export async function read_file(filePath: string): Promise<ToolResult<string>> {
  try {
    if (!filePath || typeof filePath !== 'string') {
      return { success: false, error: 'Caminho de arquivo inválido.' };
    }

    // Proteção de arquivos sensíveis e credenciais (S3 / H8)
    if (isSensitivePath(filePath)) {
      return {
        success: false,
        error: 'Acesso bloqueado por segurança: arquivos de credenciais, chaves, AppData ou configuração são protegidos.',
      };
    }

    // Se filePath é apenas um nome (não um caminho absoluto), tentar resolver nas pastas comuns
    const isAbsolute = path.isAbsolute(filePath) || /^[a-zA-Z]:[\\\/]/.test(filePath) || filePath.startsWith('/');
    let resolvedPath = isAbsolute ? path.resolve(filePath.trim()) : filePath.trim();

    if (!isAbsolute || !fs.existsSync(resolvedPath)) {
      const commonDirs = [
        getAppPathSafe('desktop'),
        path.join(getAppPathSafe('home'), 'OneDrive', 'Desktop'),
        path.join(getAppPathSafe('home'), 'OneDrive', 'Área de Trabalho'),
        getAppPathSafe('documents'),
        getAppPathSafe('downloads'),
        getAppPathSafe('pictures'),
        getAppPathSafe('music'),
        getAppPathSafe('videos'),
        getProjectRoot(),
      ];
      const searchName = path.basename(filePath.trim());
      for (const dir of commonDirs) {
        if (!fs.existsSync(dir)) continue;
        const found = findFileInDir(dir, searchName);
        if (found) {
          console.log(`[read_file] "${filePath}" resolvido para: ${found}`);
          resolvedPath = found;
          break;
        }
      }
    }

    if (!isPathAllowed(resolvedPath)) {
      return {
        success: false,
        error: 'Acesso bloqueado: leitura permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.',
      };
    }

    if (!fs.existsSync(resolvedPath)) {
      let hint = '';
      try {
        const desktopDir = getAppPathSafe('desktop');
        if (fs.existsSync(desktopDir)) {
          const files = fs.readdirSync(desktopDir).filter(f => !f.startsWith('.')).slice(0, 10);
          if (files.length > 0) hint = ` Arquivos no Desktop: ${files.join(', ')}.`;
        }
      } catch {}
      return { success: false, error: `Arquivo '${filePath}' não encontrado no Desktop/Documentos/Downloads/Imagens/Músicas/Vídeos nem no projeto.${hint}` };
    }

    const stat = await fs.promises.stat(resolvedPath);
    if (stat.isDirectory()) {
      return {
        success: false,
        error: `O caminho indicado é uma pasta, use a listagem de diretório: ${resolvedPath}`,
      };
    }

    if (stat.size > 5 * 1024 * 1024) {
      return {
        success: false,
        error: `Arquivo excede 5MB para leitura direta (${(stat.size / 1024 / 1024).toFixed(2)} MB).`,
      };
    }

    const content = await fs.promises.readFile(resolvedPath, 'utf-8');
    return {
      success: true,
      data: content,
      message: `Arquivo '${path.basename(resolvedPath)}' lido com sucesso (${content.length} caracteres).`,
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao ler arquivo '${filePath}': ${error?.message || error}`,
    };
  }
}

/**
 * Cria ou edita um arquivo no sistema operacional de forma segura (scripts, códigos, notas, etc).
 */
export async function write_file(filePath: string, content: string): Promise<ToolResult<{ filePath: string; bytesWritten: number }>> {
  try {
    if (!filePath || typeof filePath !== 'string') {
      return { success: false, error: 'Caminho de arquivo inválido.' };
    }

    let targetPath = filePath.trim();
    if (!path.isAbsolute(targetPath)) {
      targetPath = path.resolve(getProjectRoot(), targetPath);
    }
    targetPath = path.normalize(path.resolve(targetPath));

    // Etapa 3.3.4: Allowlist estrita de extensões permitidas (.txt, .md, .csv, .json)
    const ALLOWED_WRITE_EXTS = new Set(['.txt', '.md', '.csv', '.json']);
    const ext = path.extname(targetPath).toLowerCase();
    if (!ALLOWED_WRITE_EXTS.has(ext)) {
      return {
        success: false,
        error: `Gravação bloqueada por segurança: extensão '${ext || '(sem extensão)'}' não permitida. Apenas arquivos .txt, .md, .csv e .json podem ser gravados.`,
      };
    }

    // Bloqueia gravação de .json dentro da pasta do projeto (ex: package.json, tsconfig.json)
    if (ext === '.json') {
      const projectRoot = getProjectRoot();
      const canonicalProject = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot);
      const relToProject = path.relative(canonicalProject, targetPath);
      if (relToProject === '' || (!relToProject.startsWith('..') && !path.isAbsolute(relToProject))) {
        return {
          success: false,
          error: 'Gravação bloqueada por segurança: não é permitido criar ou modificar arquivos .json dentro da pasta do projeto.',
        };
      }
    }

    // Bloqueia gravação na pasta Startup
    if (/(?:[\\\/]startup[\\\/]|[\\\/]startup$)/i.test(targetPath)) {
      return {
        success: false,
        error: 'Gravação bloqueada por segurança: não é permitido gravar na pasta Startup.',
      };
    }

    // Bloqueia gravação em credenciais, arquivos de env e padrões sensíveis
    if (isSensitivePath(targetPath) || isSensitivePath(filePath)) {
      return {
        success: false,
        error: 'Gravação bloqueada por segurança: arquivos de credenciais, chaves, AppData ou configuração são protegidos.',
      };
    }

    // Restringe escrita às pastas autorizadas (Desktop, Documentos, Downloads ou projeto)
    if (!isPathAllowed(targetPath)) {
      return {
        success: false,
        error: 'Gravação bloqueada: escrita permitida apenas no Desktop, Documentos, Downloads ou pasta do projeto.',
      };
    }

    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      await fs.promises.mkdir(dir, { recursive: true });
    }

    const data = typeof content === 'string' ? content : String(content || '');
    await fs.promises.writeFile(targetPath, data, 'utf-8');

    return {
      success: true,
      message: `Arquivo salvo com sucesso em: ${targetPath} (${Buffer.byteLength(data, 'utf-8')} bytes)`,
      data: {
        filePath: targetPath,
        bytesWritten: Buffer.byteLength(data, 'utf-8'),
      },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao escrever arquivo '${filePath}': ${error?.message || error}`,
    };
  }
}

export function desktopFiles(beforeOpen?:()=>Promise<void>) {
  const roots: Record<string, string> = { projeto: getProjectRoot() };
  for (const key of ['desktop','documents','downloads','pictures','music','videos']) {
    const root = getAppPathSafe(key);
    if (root && root !== os.homedir()) roots[key] = root;
  }
  return localFiles(roots, isPathAllowed, async dir => {
    await beforeOpen?.();
    const error = await shell.openPath(dir);
    if (error) return 'O Explorador não conseguiu abrir a pasta, senhor.';
    return await confirmOpened('folder', dir) ? '' : 'Não consegui confirmar a pasta solicitada no Explorador, senhor.';
  });
}

export async function create_folder(folderPath: string): Promise<ToolResult<{ path: string }>> {
  if (typeof folderPath !== 'string' || !/[\\/]/.test(folderPath))
    return { success:false, error:'Em qual pasta devo criar, senhor?' };
  const result = await desktopFiles()({kind:'create_folder',parent:path.dirname(folderPath),name:path.basename(folderPath)});
  return result.ok ? {success:true,message:result.message,data:{path:result.items![0].path}} :
    {success:false,error:result.message};
}

/**
 * Move, organiza ou renomeia um arquivo ou pasta dentro das raízes autorizadas (Etapa 9 - SDD Tato).
 */
export async function move_or_rename_item(
  sourcePath: string,
  destinationPath: string
): Promise<ToolResult<{ source: string; destination: string }>> {
  try {
    const rawSrc = (sourcePath || '').trim();
    const rawDest = (destinationPath || '').trim();
    if (!rawSrc || !rawDest) {
      return { success: false, error: 'Caminhos de origem e destino são obrigatórios para mover ou renomear.' };
    }

    const resolvedSrc = resolveUserDirectoryPath(rawSrc);

    let targetDest = rawDest;
    if (
      !path.isAbsolute(rawDest) &&
      !rawDest.includes('/') &&
      !rawDest.includes('\\') &&
      !/^(desktop|downloads|documents|documentos|pictures|imagens|music|m[uú]sicas|videos|v[ií]deos|projeto|jarvis)/i.test(rawDest)
    ) {
      targetDest = path.join(path.dirname(resolvedSrc), rawDest);
    }
    const resolvedDest = path.isAbsolute(targetDest) ? path.normalize(targetDest) : resolveUserDirectoryPath(targetDest);

    if (!fs.existsSync(resolvedSrc)) {
      return { success: false, error: `Origem não encontrada: ${resolvedSrc}` };
    }

    if (isSensitivePath(resolvedSrc) || isSensitivePath(resolvedDest)) {
      return { success: false, error: 'Operação bloqueada: não é permitido manipular itens em diretórios sensíveis ou arquivos protegidos.' };
    }

    if (!isPathAllowed(resolvedSrc) || !isPathAllowed(resolvedDest)) {
      return { success: false, error: 'Operação bloqueada: manipulação permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.' };
    }

    // Bloqueia mover/renomear arquivos .json da raiz do projeto
    const projectRoot = getProjectRoot();
    const canonicalProject = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot);
    for (const p of [resolvedSrc, resolvedDest]) {
      if (path.extname(p).toLowerCase() === '.json') {
        const rel = path.relative(canonicalProject, p);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
          return { success: false, error: 'Operação bloqueada: não é permitido renomear ou mover arquivos .json dentro da raiz do projeto.' };
        }
      }
    }

    // Proteção contra renomear raízes de pastas protegidas
    const protectedRoots = [
      getAppPathSafe('desktop'),
      getAppPathSafe('documents'),
      getAppPathSafe('downloads'),
      getAppPathSafe('pictures'),
      getAppPathSafe('music'),
      getAppPathSafe('videos'),
      projectRoot,
    ];
    if (protectedRoots.some((r) => path.resolve(r).toLowerCase() === path.resolve(resolvedSrc).toLowerCase())) {
      return { success: false, error: 'Operação bloqueada por segurança: não é permitido mover ou renomear diretórios raiz do usuário ou do projeto.' };
    }

    const destDir = path.dirname(resolvedDest);
    if (!fs.existsSync(destDir)) {
      await fs.promises.mkdir(destDir, { recursive: true });
    }

    await fs.promises.rename(resolvedSrc, resolvedDest);
    return {
      success: true,
      message: `Item movido/renomeado com sucesso de '${resolvedSrc}' para '${resolvedDest}'.`,
      data: { source: resolvedSrc, destination: resolvedDest },
    };
  } catch (err: any) {
    return { success: false, error: `Erro ao mover/renomear item: ${err?.message || err}` };
  }
}

/**
 * Copia um arquivo ou pasta dentro das raízes autorizadas (Etapa 9 - SDD Tato).
 */
export async function copy_item(
  sourcePath: string,
  destinationPath: string
): Promise<ToolResult<{ source: string; destination: string }>> {
  try {
    const rawSrc = (sourcePath || '').trim();
    const rawDest = (destinationPath || '').trim();
    if (!rawSrc || !rawDest) {
      return { success: false, error: 'Caminhos de origem e destino são obrigatórios para copiar.' };
    }

    const resolvedSrc = resolveUserDirectoryPath(rawSrc);

    let targetDest = rawDest;
    if (
      !path.isAbsolute(rawDest) &&
      !rawDest.includes('/') &&
      !rawDest.includes('\\') &&
      !/^(desktop|downloads|documents|documentos|pictures|imagens|music|m[uú]sicas|videos|v[ií]deos|projeto|jarvis)/i.test(rawDest)
    ) {
      targetDest = path.join(path.dirname(resolvedSrc), rawDest);
    }
    const resolvedDest = path.isAbsolute(targetDest) ? path.normalize(targetDest) : resolveUserDirectoryPath(targetDest);

    if (!fs.existsSync(resolvedSrc)) {
      return { success: false, error: `Origem não encontrada para cópia: ${resolvedSrc}` };
    }

    if (isSensitivePath(resolvedSrc) || isSensitivePath(resolvedDest)) {
      return { success: false, error: 'Operação bloqueada: não é permitido copiar itens sensíveis ou para diretórios protegidos.' };
    }

    if (!isPathAllowed(resolvedSrc) || !isPathAllowed(resolvedDest)) {
      return { success: false, error: 'Operação bloqueada: cópia permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.' };
    }

    const destDir = path.dirname(resolvedDest);
    if (!fs.existsSync(destDir)) {
      await fs.promises.mkdir(destDir, { recursive: true });
    }

    await fs.promises.cp(resolvedSrc, resolvedDest, { recursive: true });
    return {
      success: true,
      message: `Item copiado com sucesso de '${resolvedSrc}' para '${resolvedDest}'.`,
      data: { source: resolvedSrc, destination: resolvedDest },
    };
  } catch (err: any) {
    return { success: false, error: `Erro ao copiar item: ${err?.message || err}` };
  }
}

/**
 * Edita cirurgicamente ou adiciona conteúdo a um arquivo de texto existente (Etapa 9 - SDD Tato).
 */
export async function edit_file(
  filePath: string,
  options: { mode: 'replace' | 'append' | 'prepend'; search?: string; content: string }
): Promise<ToolResult<{ filePath: string; mode: string }>> {
  try {
    const rawPath = (filePath || '').trim();
    if (!rawPath) {
      return { success: false, error: 'Caminho do arquivo não especificado.' };
    }

    const resolvedPath = resolveUserDirectoryPath(rawPath);

    if (isSensitivePath(resolvedPath)) {
      return { success: false, error: 'Edição bloqueada por segurança: arquivos de credenciais, chaves, AppData ou configuração são protegidos.' };
    }

    if (!isPathAllowed(resolvedPath)) {
      return { success: false, error: 'Edição bloqueada: edição permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.' };
    }

    const ALLOWED_EDIT_EXTS = new Set([
      '.txt', '.md', '.csv', '.json',
      '.ts', '.tsx', '.js', '.py', '.html', '.css',
    ]);
    const ext = path.extname(resolvedPath).toLowerCase();
    if (!ALLOWED_EDIT_EXTS.has(ext)) {
      return { success: false, error: `Edição bloqueada por segurança: extensão '${ext || '(sem extensão)'}' não permitida.` };
    }

    if (ext === '.json') {
      const projectRoot = getProjectRoot();
      const canonicalProject = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : path.resolve(projectRoot);
      const relToProject = path.relative(canonicalProject, resolvedPath);
      if (relToProject === '' || (!relToProject.startsWith('..') && !path.isAbsolute(relToProject))) {
        return {
          success: false,
          error: 'Edição bloqueada por segurança: não é permitido modificar arquivos .json dentro da pasta do projeto.',
        };
      }
    }

    if (!fs.existsSync(resolvedPath)) {
      return { success: false, error: `Arquivo não encontrado para edição: ${resolvedPath}` };
    }

    const mode = options?.mode || 'append';
    const content = options?.content !== undefined ? String(options.content) : '';
    const existing = await fs.promises.readFile(resolvedPath, 'utf-8');

    let updated = '';
    if (mode === 'replace') {
      const search = options?.search;
      if (!search) {
        return { success: false, error: "Termo de busca 'search' é obrigatório no modo 'replace'." };
      }
      if (!existing.includes(search)) {
        return { success: false, error: `Termo de busca não encontrado no arquivo: "${search}"` };
      }
      updated = existing.replace(search, content);
    } else if (mode === 'append') {
      updated = existing.endsWith('\n') ? existing + content : existing + (existing.length > 0 ? '\n' : '') + content;
    } else if (mode === 'prepend') {
      updated = content.endsWith('\n') ? content + existing : content + (content.length > 0 ? '\n' : '') + existing;
    } else {
      return { success: false, error: `Modo de edição inválido: '${mode}'. Esperado 'replace', 'append' ou 'prepend'.` };
    }

    await fs.promises.writeFile(resolvedPath, updated, 'utf-8');
    return {
      success: true,
      message: `Arquivo editado com sucesso em: ${resolvedPath} (modo: ${mode})`,
      data: { filePath: resolvedPath, mode },
    };
  } catch (err: any) {
    return { success: false, error: `Erro ao editar arquivo '${filePath}': ${err?.message || err}` };
  }
}

/**
 * Exclui um arquivo ou pasta movendo com segurança para a Lixeira do sistema (Etapa 9 - SDD Tato).
 */
export async function delete_file_or_folder(
  targetPath: string
): Promise<ToolResult<{ path: string; trashed: boolean }>> {
  try {
    const raw = (targetPath || '').trim();
    if (!raw) {
      return { success: false, error: 'Caminho do item a ser excluído não informado.' };
    }

    const resolvedPath = resolveUserDirectoryPath(raw);

    if (isSensitivePath(resolvedPath)) {
      return { success: false, error: 'Exclusão bloqueada: arquivos ou diretórios protegidos do sistema não podem ser excluídos.' };
    }

    if (!isPathAllowed(resolvedPath)) {
      return { success: false, error: 'Exclusão bloqueada: operações permitidas apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.' };
    }

    const protectedRoots = [
      getAppPathSafe('desktop'),
      getAppPathSafe('documents'),
      getAppPathSafe('downloads'),
      getAppPathSafe('pictures'),
      getAppPathSafe('music'),
      getAppPathSafe('videos'),
      getProjectRoot(),
      path.join(getAppPathSafe('home'), 'OneDrive', 'Desktop'),
      path.join(getAppPathSafe('home'), 'OneDrive', 'Área de Trabalho'),
      path.join(getAppPathSafe('home'), 'OneDrive', 'Documents'),
      path.join(getAppPathSafe('home'), 'OneDrive', 'Documentos'),
    ];

    if (protectedRoots.some((r) => path.resolve(r).toLowerCase() === path.resolve(resolvedPath).toLowerCase())) {
      return {
        success: false,
        error: 'Operação bloqueada por segurança: não é permitido excluir a raiz de diretórios protegidos do sistema ou do projeto.',
      };
    }

    if (!fs.existsSync(resolvedPath)) {
      return { success: false, error: `Item não encontrado para exclusão: ${resolvedPath}` };
    }

    if (typeof shell?.trashItem === 'function') {
      try {
        await shell.trashItem(resolvedPath);
        return {
          success: true,
          message: `Item movido para a Lixeira com sucesso: ${resolvedPath}`,
          data: { path: resolvedPath, trashed: true },
        };
      } catch (err: any) {
        if (process.env.NODE_ENV !== 'test') {
          return { success: false, error: `Falha ao mover item para a lixeira: ${err?.message || err}` };
        }
      }
    }

    // Fallback seguro em ambiente de teste Node mockado
    if (process.env.NODE_ENV === 'test' || !shell?.trashItem) {
      const stat = await fs.promises.stat(resolvedPath);
      if (stat.isDirectory()) {
        await fs.promises.rm(resolvedPath, { recursive: true, force: true });
      } else {
        await fs.promises.unlink(resolvedPath);
      }
      return {
        success: true,
        message: `Item excluído com sucesso em ambiente de testes: ${resolvedPath}`,
        data: { path: resolvedPath, trashed: true },
      };
    }

    return { success: false, error: 'Não foi possível mover o item para a Lixeira.' };
  } catch (err: any) {
    return { success: false, error: `Erro ao excluir item '${targetPath}': ${err?.message || err}` };
  }
}

let spawnImpl: any = spawn;

/**
 * Permite mockar child_process.spawn em testes automatizados para evitar abertura de processos reais.
 */
export function setSpawnImplForTesting(fn?: any) {
  spawnImpl = fn || spawn;
}

/**
 * Resolve aliases conhecidos como nomes de exibição. O destino vem do catálogo do Windows.
 */
export async function launch_app(appName: string, origin: 'model' | 'user' = 'model'): Promise<ToolResult<{ appName: string; pid?: number; choices?: string[]; notFound?:boolean; verified?: boolean }>> {
  if (typeof appName !== 'string') return {success:false,error:'Qual aplicativo, senhor?'};
  if (spawnImpl !== spawn) return launchRegisteredApp(appName, origin, spawnImpl);
  // Aliases are hints for the catalog, never executable paths or arguments from apps.json.
  const alias = app?.isReady() ? findAppByAlias(appName) : findAppByAlias(appName, DEFAULT_REGISTERED_APPS);
  if (alias && !alias.enabled) return {success:false,error:'Este aplicativo está desativado no registro local, senhor.'};
  const result = await openInstalled(alias?.displayName || appName);
  return {success:result.ok, message:result.ok ? result.message : undefined,
    error:result.ok ? undefined : result.message, data:{appName,choices:result.choices,notFound:result.notFound,verified:result.verified}};
}

/**
 * Resolve caminhos de diretório do usuário de forma inteligente e tolerante (Hotfix 5.6.2):
 * - Trata vazios, aspas, '~/', './', 'Desktop/', 'área de trabalho' e prefixos alucinados do Windows.
 * - Mapeia prefixos para raízes autorizadas (desktop, downloads, documents, pictures, music, videos, project).
 * - Se for nome de pasta/subpasta sem barra (ex: "Links Page" ou "Linkspage"), busca dentro das raízes autorizadas.
 */
export function resolveUserDirectoryPath(rawInput: string): string {
  let raw = (rawInput || '').trim();
  raw = raw.replace(/^["']+|["']+$/g, '').trim();

  if (!raw || /^(p|path|pasta|diret[oó]rio)$/i.test(raw)) {
    return getAppPathSafe('desktop');
  }

  let hadTildePrefix = false;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = raw.slice(2).trim();
    hadTildePrefix = true;
  } else if (raw === '~' || /^(home|user|usu[aá]rio|perfil)$/i.test(raw)) {
    return os.homedir();
  } else if (raw.startsWith('./') || raw.startsWith('.\\')) {
    raw = raw.slice(2).trim();
  }

  let normalizedSlashes = raw.replace(/\\/g, '/');

  // Detecta caminhos absolutos do Windows com usuário alucinado pelo LLM (ex: C:/Users/Senhor/Desktop/... ou C:/Users/xyz/Desktop/...)
  const winUserPrefixMatch = normalizedSlashes.match(
    /^[a-zA-Z]:\/Users\/[^\/]+\/(desktop|area de trabalho|área de trabalho|downloads|documents|documentos|pictures|imagens|fotos|music|músicas|musica|videos|vídeos|projeto|jarvis)(.*)$/i
  );
  if (winUserPrefixMatch) {
    const rootName = winUserPrefixMatch[1].toLowerCase();
    const rest = winUserPrefixMatch[2].replace(/^\/+/, '');
    normalizedSlashes = rest ? `${rootName}/${rest}` : rootName;
  }

  const rootPrefixes: Array<{
    patterns: RegExp[];
    baseKey: 'desktop' | 'downloads' | 'documents' | 'pictures' | 'music' | 'videos' | 'project';
  }> = [
    {
      patterns: [/^desktop(?:\/(.*))?$/i, /^área de trabalho(?:\/(.*))?$/i, /^area de trabalho(?:\/(.*))?$/i],
      baseKey: 'desktop',
    },
    { patterns: [/^downloads?(?:\/(.*))?$/i], baseKey: 'downloads' },
    { patterns: [/^documents?(?:\/(.*))?$/i, /^documentos?(?:\/(.*))?$/i], baseKey: 'documents' },
    { patterns: [/^pictures?(?:\/(.*))?$/i, /^imagens?(?:\/(.*))?$/i, /^fotos?(?:\/(.*))?$/i], baseKey: 'pictures' },
    { patterns: [/^music(?:\/(.*))?$/i, /^m[uú]sicas?(?:\/(.*))?$/i], baseKey: 'music' },
    { patterns: [/^videos?(?:\/(.*))?$/i, /^v[ií]deos?(?:\/(.*))?$/i], baseKey: 'videos' },
    { patterns: [/^projeto(?:\/(.*))?$/i, /^jarvis(?:\/(.*))?$/i, /^root(?:\/(.*))?$/i], baseKey: 'project' },
  ];

  for (const { patterns, baseKey } of rootPrefixes) {
    for (const pat of patterns) {
      const match = normalizedSlashes.match(pat);
      if (match) {
        const subPath = (match[1] || '').trim();
        const baseDir = baseKey === 'project' ? getProjectRoot() : getAppPathSafe(baseKey);
        if (!subPath) return baseDir;

        const candidateStandard = path.join(baseDir, subPath);
        if (fs.existsSync(candidateStandard)) return candidateStandard;

        if (baseKey === 'desktop') {
          const home = getAppPathSafe('home');
          const od1 = path.join(home, 'OneDrive', 'Desktop', subPath);
          if (fs.existsSync(od1)) return od1;
          const od2 = path.join(home, 'OneDrive', 'Área de Trabalho', subPath);
          if (fs.existsSync(od2)) return od2;
        } else if (baseKey === 'documents') {
          const home = getAppPathSafe('home');
          const od1 = path.join(home, 'OneDrive', 'Documents', subPath);
          if (fs.existsSync(od1)) return od1;
          const od2 = path.join(home, 'OneDrive', 'Documentos', subPath);
          if (fs.existsSync(od2)) return od2;
        }
        return candidateStandard;
      }
    }
  }

  // Se já for um caminho absoluto
  if (path.isAbsolute(raw)) {
    return path.resolve(raw);
  }

  // Se veio com prefixo ~/ e não era um atalho conhecido, resolve relativo a os.homedir()
  if (hadTildePrefix) {
    const homeCandidate = path.join(os.homedir(), raw);
    if (fs.existsSync(homeCandidate)) return homeCandidate;
  }

  // Se for nome de pasta ou subpasta simples (ex: "Links Page" ou "Linkspage")
  const searchRoots = [
    getAppPathSafe('desktop'),
    path.join(getAppPathSafe('home'), 'OneDrive', 'Desktop'),
    path.join(getAppPathSafe('home'), 'OneDrive', 'Área de Trabalho'),
    getAppPathSafe('documents'),
    path.join(getAppPathSafe('home'), 'OneDrive', 'Documents'),
    path.join(getAppPathSafe('home'), 'OneDrive', 'Documentos'),
    getAppPathSafe('downloads'),
    getProjectRoot(),
  ];

  const normTarget = raw.toLowerCase().replace(/[\s\-_]+/g, '');

  for (const root of searchRoots) {
    if (!fs.existsSync(root)) continue;

    // Busca nas pastas filhas imediatas ignorando case, hífens e espaços
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const entryNorm = entry.name.toLowerCase().replace(/[\s\-_]+/g, '');
        if (entryNorm === normTarget) {
          return path.join(root, entry.name);
        }
      }
    } catch {}

    const directCandidate = path.join(root, raw);
    if (fs.existsSync(directCandidate)) return directCandidate;
  }

  return path.resolve(raw);
}

/**
 * Abre uma pasta no Explorador de Arquivos do Windows (Explorer).
 * Suporta atalhos: 'downloads', 'desktop', 'documents', 'pictures', 'projeto', etc.
 */
export async function open_folder(folderPath: string): Promise<ToolResult<{ path: string }>> {
  const result = await desktopFiles()({kind:'open_folder',folder:folderPath});
  return result.ok ? {success:true,message:result.message,data:{path:result.items![0].path}} :
    {success:false,error:result.message};
}

export interface DirectoryItemMetadata {
  name: string;
  type: 'folder' | 'file';
  size: number;
  modifiedAt: string;
}

/**
 * Lista os arquivos e subpastas de um diretório específico com metadados (tamanho e data de modificação).
 */
export async function list_directory(
  dirPath: string
): Promise<ToolResult<{ path: string; files: string[]; folders: string[]; items?: DirectoryItemMetadata[] }>> {
  try {
    const raw = (dirPath || '').trim();
    const resolvedPath = resolveUserDirectoryPath(raw);

    if (!isPathAllowed(resolvedPath)) {
      return {
        success: false,
        error: 'Acesso bloqueado: diretório protegido pelo sistema ou política de segurança.',
      };
    }

    if (!fs.existsSync(resolvedPath)) {
      return {
        success: false,
        error: `O diretório '${resolvedPath}' não foi encontrado.`,
      };
    }

    const stat = await fs.promises.stat(resolvedPath);
    if (!stat.isDirectory()) {
      return {
        success: false,
        error: `O caminho indicado não é uma pasta: '${resolvedPath}'`,
      };
    }

    const entries = await fs.promises.readdir(resolvedPath, { withFileTypes: true });
    const folders: string[] = [];
    const files: string[] = [];
    const items: DirectoryItemMetadata[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const fullItemPath = path.join(resolvedPath, entry.name);
      let itemSize = 0;
      let modifiedAt = '';
      try {
        const itemStat = await fs.promises.stat(fullItemPath);
        itemSize = entry.isFile() ? itemStat.size : 0;
        modifiedAt = itemStat.mtime.toISOString();
      } catch {
        // ignore stat failure for virtual/inaccessible entries
      }

      if (entry.isDirectory()) {
        folders.push(entry.name);
        items.push({ name: entry.name, type: 'folder', size: 0, modifiedAt });
      } else if (entry.isFile()) {
        files.push(entry.name);
        items.push({ name: entry.name, type: 'file', size: itemSize, modifiedAt });
      }
    }

    // No Windows, a Lixeira é uma pasta virtual do Shell no Desktop (Hotfix 7.1)
    const isDesktop = /(?:desktop|[aá]rea\s+de\s+trabalho)$/i.test(resolvedPath.trim().replace(/[\\\/]+$/, ''));
    if (isDesktop && !folders.some((f) => /^lixeira\b/i.test(f))) {
      folders.unshift('Lixeira');
      items.unshift({ name: 'Lixeira', type: 'folder', size: 0, modifiedAt: '' });
    }

    const total = folders.length + files.length;
    let summary = `Pasta '${path.basename(resolvedPath)}' (${resolvedPath}): ${total} itens encontrados (${folders.length} pastas, ${files.length} arquivos).\n`;

    if (folders.length > 0) {
      summary += `Pastas: ${folders.slice(0, 30).join(', ')}${folders.length > 30 ? ` e mais ${folders.length - 30}...` : ''}\n`;
    }
    if (files.length > 0) {
      const formattedFiles = items
        .filter((it) => it.type === 'file')
        .slice(0, 25)
        .map((it) => `${it.name} (${it.size} B)`);
      summary += `Arquivos: ${formattedFiles.join(', ')}${files.length > 25 ? ` e mais ${files.length - 25}...` : ''}`;
    }

    return {
      success: true,
      message: summary,
      data: { path: resolvedPath, files, folders, items },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao listar diretório '${dirPath}': ${error?.message || error}`,
    };
  }
}

export interface SearchFileMatch {
  name: string;
  path: string;
  type: 'file' | 'folder';
}

/**
 * Busca recursiva de arquivos/pastas por padrão glob ou substring dentro de uma raiz permitida.
 */
export async function search_files(rootPath: string, pattern: string, maxResults = 50):
    Promise<ToolResult<{ rootPath: string; pattern: string; matches: SearchFileMatch[] }>> {
  if (typeof pattern !== 'string') return {success:false,error:'Qual nome devo procurar, senhor?'};
  const result = await desktopFiles()({kind:'search_files',root:rootPath === '~' ? undefined : rootPath,
    query:pattern.startsWith('*.') ? pattern : pattern.replace(/^\*|\*$/g,'') || '*'});
  if (!result.ok) return {success:false,error:result.message};
  const matches = (result.items || []).slice(0,Math.min(80,Math.max(1,maxResults))).map(item => ({
    name:item.name, path:item.path, type:item.folder ? 'folder' as const : 'file' as const,
  }));
  return {success:true,message:result.message,data:{rootPath,pattern,matches}};
}

export interface RunShellCommandOptions {
  command: string;
  cwd?: string;
  shell?: 'powershell' | 'cmd' | 'bash';
  timeoutMs?: number;
  role?: SpeakerRole;
  confirmed?: boolean;
}

export interface RunShellCommandData {
  command: string;
  cwd: string;
  shell: 'powershell' | 'cmd' | 'bash';
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
}

const MAX_SHELL_OUTPUT_CHARS = 8000;

function truncateShellOutput(text: string): { value: string; truncated: boolean } {
  if (!text) return { value: '', truncated: false };
  if (text.length <= MAX_SHELL_OUTPUT_CHARS) {
    return { value: text, truncated: false };
  }
  return {
    value: `${text.slice(0, MAX_SHELL_OUTPUT_CHARS)}\n...[saída truncada após ${MAX_SHELL_OUTPUT_CHARS} caracteres]`,
    truncated: true,
  };
}

function resolveBashExecutable(): string {
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Windows\\System32\\bash.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'bash';
}

/**
 * Executa comando real no Shell / PowerShell / Bash do sistema com guardrails de segurança.
 */
export async function run_shell_command(
  options: RunShellCommandOptions
): Promise<ToolResult<RunShellCommandData>> {
  const command = (options?.command || '').trim();
  const role: SpeakerRole = options?.role || 'owner';
  const policy = evaluateShellCommandPolicy(command, role);

  if (!policy.allowed) {
    return {
      success: false,
      error: policy.reason || 'Execução de comando bloqueada pela política de segurança.',
    };
  }

  if (policy.requiresConfirmation && !options?.confirmed) {
    const perm = await checkDestructiveToolPermission('run_shell_command', {
      target: command,
      preview: command,
    });
    if (!perm.allowed) {
      return {
        success: false,
        error: perm.reason || 'Execução do comando cancelada pelo usuário.',
      };
    }
  }

  const targetCwd = options?.cwd?.trim() ? resolveUserDirectoryPath(options.cwd) : getProjectRoot();
  if (!isPathAllowed(targetCwd)) {
    return {
      success: false,
      error: `Diretório de trabalho bloqueado por segurança: '${targetCwd}'.`,
    };
  }
  if (!fs.existsSync(targetCwd)) {
    return {
      success: false,
      error: `Diretório de trabalho não encontrado: '${targetCwd}'.`,
    };
  }

  const requestedShell: 'powershell' | 'cmd' | 'bash' = options?.shell || 'powershell';
  const timeoutMs = Math.min(Math.max(Number(options?.timeoutMs) || 15000, 1000), 60000);
  const t0 = Date.now();

  let exe = 'powershell.exe';
  let spawnArgs = ['-NoProfile', '-NonInteractive', '-Command', command];
  if (requestedShell === 'cmd') {
    exe = process.env.ComSpec || 'cmd.exe';
    spawnArgs = ['/d', '/s', '/c', command];
  } else if (requestedShell === 'bash') {
    exe = resolveBashExecutable();
    spawnArgs = ['-lc', command];
  }

  console.log(`[ShellTool] (${requestedShell}) cwd="${targetCwd}" cmd="${command}"`);

  return await new Promise<ToolResult<RunShellCommandData>>((resolve) => {
    let stdoutRaw = '';
    let stderrRaw = '';
    let timedOut = false;
    let settled = false;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, spawnArgs, {
        cwd: targetCwd,
        windowsHide: true,
        env: process.env,
      });
    } catch (spawnErr: any) {
      resolve({
        success: false,
        error: `Falha ao iniciar ${requestedShell}: ${spawnErr?.message || spawnErr}`,
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {}
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (stdoutRaw.length < MAX_SHELL_OUTPUT_CHARS * 2) {
        stdoutRaw += chunk.toString();
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderrRaw.length < MAX_SHELL_OUTPUT_CHARS * 2) {
        stderrRaw += chunk.toString();
      }
    });

    child.on('error', (err: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        success: false,
        error: `Erro ao executar comando no ${requestedShell}: ${err?.message || err}`,
      });
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Date.now() - t0;
      const outRes = truncateShellOutput(stdoutRaw.trimEnd());
      const errRes = truncateShellOutput(stderrRaw.trimEnd());
      const truncated = outRes.truncated || errRes.truncated;

      if (timedOut) {
        resolve({
          success: false,
          error: `Comando expirou após ${timeoutMs}ms.`,
          data: {
            command,
            cwd: targetCwd,
            shell: requestedShell,
            stdout: outRes.value,
            stderr: errRes.value,
            exitCode,
            durationMs,
            truncated,
          },
        });
        return;
      }

      const ok = exitCode === 0;
      const msgParts = [`Comando executado (${requestedShell}, exitCode=${exitCode}, ${durationMs}ms).`];
      if (outRes.value) msgParts.push(`STDOUT:\n${outRes.value}`);
      if (errRes.value) msgParts.push(`STDERR:\n${errRes.value}`);

      resolve({
        success: ok,
        message: msgParts.join('\n'),
        error: ok ? undefined : (errRes.value || `Comando retornou código ${exitCode}`),
        data: {
          command,
          cwd: targetCwd,
          shell: requestedShell,
          stdout: outRes.value,
          stderr: errRes.value,
          exitCode,
          durationMs,
          truncated,
        },
      });
    });
  });
}

export async function web_search_searxng(
  query: string,
  numResults = 5,
  includeImages = false,
  signal?: AbortSignal,
  baseUrl = process.env.SEARXNG_URL || 'http://localhost:8080',
): Promise<ToolResult<{ status: 'results' | 'empty' | 'error'; count: number; results: string; images?: string[]; hits?: SearchHit[] }>> {
  const rawBase = baseUrl.replace(/\/+$/, '');
  const cleanQuery = (query || '').trim().slice(0, 120);
  if (!cleanQuery) {
    return {
      success: true,
      message: '',
      data: { status: 'empty', count: 0, results: '' },
    };
  }

  const candidateBases = [rawBase];
  try {
    const parsedBase = new URL(rawBase);
    if (parsedBase.hostname === 'localhost') {
      parsedBase.hostname = '127.0.0.1';
      candidateBases.push(parsedBase.toString().replace(/\/+$/, ''));
    }
  } catch {}

  const deadline = Date.now() + 5000;
  let lastError = 'SearXNG indisponível.';

  for (const base of candidateBases) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 150) break;
    try {
      const url = new URL(`${base}/search`);
      url.searchParams.set('q', cleanQuery);
      url.searchParams.set('format', 'json');
      url.searchParams.set('language', 'pt-BR');
      url.searchParams.set('categories', includeImages ? 'images' : 'general');
      url.searchParams.set('safesearch', '0');

      const timeout = AbortSignal.timeout(remainingMs);
      const res = await fetch(url.toString(), { redirect:'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!res.ok) {
        return {
          success: false,
          error: `SearXNG HTTP ${res.status}`,
          data: { status: 'error', count: 0, results: '' },
        };
      }

      const data: any = await res.json();
      if (!Array.isArray(data?.results)) throw Error('Resposta inválida do SearXNG.');
      const rawItems = data.results;
      const items = rawItems.slice(0, numResults);

      if (items.length === 0) {
        return {
          success: true,
          message: '',
          data: { status: 'empty', count: 0, results: '' },
        };
      }

      const images: string[] = [];
      if (includeImages) {
        for (const r of items) {
          if (r.img_src) images.push(r.img_src);
        }
      }

      const parts = items.map((r: any) => {
        const title = r.title || '';
        const link = r.url || '';
        const snippet = r.content || '';
        return `[${title}](${link})\n${snippet}`;
      });
      const joined = parts.join('\n\n');

      return {
        success: true,
        message: joined,
        data: {
          status: 'results',
          count: items.length,
          results: joined,
          hits: searchHits(items),
          images: images.length > 0 ? images : undefined,
        },
      };
    } catch (e: any) {
      if (signal?.aborted) break;
      lastError = e?.message || String(e);
      const causeCode = e?.cause?.code || '';
      const isConnRefused = causeCode === 'ECONNREFUSED' || /econnrefused|fetch failed/i.test(lastError);
      if (!isConnRefused) break;
    }
  }

  return {
    success: false,
    error: lastError,
    data: { status: 'error', count: 0, results: '' },
  };
}

export async function web_search_tavily(query: string, maxResults = 5, signal?: AbortSignal,
  apiKey = process.env.TAVILY_API_KEY): Promise<ToolResult<{ results: string; hits: SearchHit[] }>> {
  if (!apiKey) return { success: false, error: 'TAVILY_API_KEY não configurada.' };
  try {
    const res = await fetch('https://api.tavily.com/search', {
      signal, redirect:'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query: query.trim(),
        max_results: maxResults,
        include_answer: true,
        include_images: true,
        search_depth: 'basic',
      }),
    });
    if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
    const data: any = await res.json();
    const parts: string[] = [];
    if (data.answer) parts.push(`Resposta sintetizada: ${data.answer}`);
    for (const r of data.results || []) {
      parts.push(`[${r.title}](${r.url})\n${r.content}`);
    }
    const images: string[] = Array.isArray(data.images) ? data.images : [];
    if (images.length > 0) {
      parts.push(`\n[IMAGENS_ENCONTRADAS]: ${images.slice(0, 3).join(', ')}`);
    }
    return { success: true, message: parts.join('\n\n') || 'Nenhum resultado encontrado.', data: { results: parts.join('\n\n'), hits: searchHits(data.results) } };
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) };
  }
}

export async function web_search_serper(query: string, numResults = 5, signal?: AbortSignal,
  apiKey = process.env.SERPER_API_KEY): Promise<ToolResult<{ results: string; hits: SearchHit[] }>> {
  if (!apiKey) return { success: false, error: 'SERPER_API_KEY não configurada.' };
  try {
    const res = await fetch('https://google.serper.dev/search', {
      signal, redirect:'error',
      method: 'POST',
      headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: query.trim(), num: numResults, gl: 'br', hl: 'pt-br' }),
    });
    if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
    const data: any = await res.json();
    const parts: string[] = [];
    if (data.answerBox?.answer) parts.push(`Resposta: ${data.answerBox.answer}`);
    else if (data.answerBox?.snippet) parts.push(`Resposta: ${data.answerBox.snippet}`);
    if (data.knowledgeGraph?.description) parts.push(`[${data.knowledgeGraph.title || ''}]: ${data.knowledgeGraph.description}`);
    for (const r of (data.organic || []).slice(0, numResults)) {
      parts.push(`[${r.title}](${r.link})\n${r.snippet || ''}`);
    }
    return { success: true, message: parts.join('\n\n') || 'Nenhum resultado.', data: { results: parts.join('\n\n'), hits: searchHits(data.organic) } };
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) };
  }
}

/**
 * Consulta em tempo real na internet (DuckDuckGo + Wikipedia).
 */
export async function search_web(query: string): Promise<ToolResult<{ query: string; results: string }>> {
  try {
    const q = (query || '').trim();
    if (!q) {
      return { success: false, error: 'Termo de busca vazio.' };
    }

    // 1. DuckDuckGo HTML
    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });
      const html = await res.text();
      const regex = /<a class="result__snippet[^>]*>(.*?)<\/a>/gs;
      const snippets: string[] = [];
      let match;
      while ((match = regex.exec(html)) !== null && snippets.length < 5) {
        const clean = match[1]
          .replace(/<[^>]+>/g, '')
          .replace(/&quot;/g, '"')
          .replace(/&#x27;/g, "'")
          .replace(/&amp;/g, '&')
          .trim();
        if (clean) snippets.push(clean);
      }
      if (snippets.length > 0) {
        const joined = snippets.join('\n\n');
        return {
          success: true,
          message: `Resultados da busca web para "${q}":\n${joined}`,
          data: { query: q, results: joined },
        };
      }
    } catch (e: any) {
      console.warn('[Search Web] DDG fallback:', e?.message);
    }

    // 2. Wikipedia API Fallback
    try {
      const wikiRes = await fetch(
        `https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&utf8=1`
      );
      const wikiData = await wikiRes.json();
      if (wikiData.query && wikiData.query.search && wikiData.query.search.length > 0) {
        const joined = wikiData.query.search
          .slice(0, 3)
          .map((item: any) => `[${item.title}]: ${item.snippet.replace(/<[^>]+>/g, '')}`)
          .join('\n\n');
        return {
          success: true,
          message: `Resultados da Wikipedia para "${q}":\n${joined}`,
          data: { query: q, results: joined },
        };
      }
    } catch (e: any) {
      console.warn('[Search Web] Wiki fallback:', e?.message);
    }

    return {
      success: false,
      error: `Não foi possível buscar "${q}" na web. Tavily, Serper, DuckDuckGo e Wikipedia não retornaram resultados.`,
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao pesquisar na internet: ${error?.message || error}`,
    };
  }
}

export async function search_images(
  query: string,
  numResults = 8
): Promise<ToolResult<{ images: string[]; query: string }>> {
  const q = (query || '').trim();
  if (!q) return { success: false, error: 'Termo de busca de imagens vazio.' };

  // 1º: SearXNG com categoria images (rápido, ilimitado, local)
  try {
    const searxRes = await web_search_searxng(q, numResults, true);
    if (searxRes.success && searxRes.data?.images && searxRes.data.images.length > 0) {
      console.log(`[Images] ✅ SearXNG: ${searxRes.data.images.length} imagens sobre "${q}"`);
      return {
        success: true,
        message: `Encontrei ${searxRes.data.images.length} imagem(ns) sobre "${q}".`,
        data: { images: searxRes.data.images, query: q },
      };
    }
  } catch (e: any) {
    console.warn('[Images] SearXNG falhou:', e?.message);
  }

  // 2º: Tavily com include_images (retorna até 3 URLs)
  try {
    const tavilyRes = await web_search_tavily(q);
    const match = tavilyRes.message?.match(/\[IMAGENS_ENCONTRADAS\]:\s*(.+?)(?:\n|$)/);
    if (match) {
      const urls = match[1].split(/,\s*/).map((s) => s.trim()).filter((s) => /^https?:\/\//.test(s));
      if (urls.length > 0) {
        console.log(`[Images] ✅ Tavily: ${urls.length} imagens sobre "${q}"`);
        return {
          success: true,
          message: `Encontrei ${urls.length} imagem(ns) sobre "${q}".`,
          data: { images: urls, query: q },
        };
      }
    }
  } catch (e: any) {
    console.warn('[Images] Tavily falhou:', e?.message);
  }

  return { success: false, error: `Nenhuma imagem encontrada para "${q}".` };
}

export function get_system_time(): ToolResult<{
  time: string;
  date: string;
  timezone: string;
  spokenTime: string;
}> {
  const now = new Date();
  const time = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const date = now.toLocaleDateString('pt-BR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const hh = now.getHours();
  const mm = now.getMinutes();
  const prefix = (hh === 0 || hh === 1 || hh === 12) ? 'É' : 'São';
  let hStr = '';
  if (hh === 0) hStr = 'meia-noite';
  else if (hh === 12) hStr = 'meio-dia';
  else if (hh === 1) hStr = '1 hora';
  else hStr = `${hh} horas`;

  const mStr = mm === 0 ? 'em ponto' : (mm === 1 ? '1 minuto' : `${mm} minutos`);
  const spokenTime = mm === 0 ? `${prefix} ${hStr} em ponto` : `${prefix} ${hStr} e ${mStr}`;

  return {
    success: true,
    message: `${spokenTime}, senhor (${time}, fuso ${timezone}).`,
    data: { time, date, timezone, spokenTime: `${spokenTime}, senhor.` },
  };
}

// Legacy tool and IPC stay callable, but neither may authorize a screenshot.
export async function capture_screen(): Promise<ToolResult<{ base64Image: string; width: number; height: number }>> {
  return { success: false, error: 'Selecione uma janela em Ferramentas → Guia visual no HUD, senhor.' };
}

/**
 * Busca recursiva por um arquivo por nome (case-insensitive) em um diretório.
 * Retorna o caminho completo do primeiro match ou null.
 */
function findFileInDir(
  dir: string,
  targetName: string,
  maxDepth = 3,
  currentDepth = 0
): string | null {
  if (currentDepth > maxDepth || !fs.existsSync(dir)) return null;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const target = targetName.toLowerCase();

    // 1. Match exato primeiro
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase() === target) {
        return path.join(dir, entry.name);
      }
    }
    // 2. Match sem extensão (usuário digitou "notas" e arquivo é "notas.txt")
    for (const entry of entries) {
      if (entry.isFile()) {
        const baseName = entry.name.toLowerCase().replace(/\.[^.]+$/, '');
        if (baseName === target) {
          return path.join(dir, entry.name);
        }
      }
    }
    // 3. Match por prefixo (primeira correspondência)
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().startsWith(target)) {
        return path.join(dir, entry.name);
      }
    }
    // 4. Descer em subdiretórios (ignorando pastas de sistema)
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        const found = findFileInDir(path.join(dir, entry.name), targetName, maxDepth, currentDepth + 1);
        if (found) return found;
      }
    }
  } catch {}
  return null;
}

export interface SelectedTextResult {
  text: string;
  windowTitle: string;
  processName?: string;
  charCount: number;
  note?: string;
}

/**
 * Captura silenciosamente o texto selecionado com o mouse na janela ativa do Windows (Etapa 14.8).
 * Preserva e restaura o conteúdo anterior do clipboard do usuário.
 */
export async function readSelectedText(): Promise<ToolResult<SelectedTextResult>> {
  const MAX_CHARS = 6000;
  let previousClipboard = '';
  let hasClipboardApi = false;
  try {
    if (clipboard && typeof clipboard.readText === 'function' && typeof clipboard.writeText === 'function') {
      previousClipboard = String((await Promise.resolve(clipboard.readText())) || '');
      hasClipboardApi = true;
    }
  } catch {}

  let windowTitle = 'Janela desconhecida';
  let processName = '';

  if (process.platform === 'win32') {
    const winInfo = await new Promise<{ title: string; processName: string }>((resolve) => {
      const psScript = `
        Add-Type @"
          using System;
          using System.Runtime.InteropServices;
          public class Win32Sel {
            [DllImport("user32.dll")]
            public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")]
            public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
            [DllImport("user32.dll")]
            public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
          }
"@
        $ptr = [Win32Sel]::GetForegroundWindow()
        $sb = New-Object System.Text.StringBuilder 512
        [Win32Sel]::GetWindowText($ptr, $sb, 512) | Out-Null
        $title = $sb.ToString().Trim()
        $pidOut = 0
        [Win32Sel]::GetWindowThreadProcessId($ptr, [ref]$pidOut) | Out-Null
        $procName = ''
        if ($pidOut -gt 0) {
          try { $procName = (Get-Process -Id $pidOut -ErrorAction SilentlyContinue).ProcessName } catch {}
        }
        [PSCustomObject]@{ title = $title; processName = $procName } | ConvertTo-Json -Compress
      `;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      exec(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, { timeout: 2500 }, (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve({ title: 'Janela desconhecida', processName: '' });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve({
            title: String(parsed?.title || 'Janela desconhecida').trim() || 'Janela desconhecida',
            processName: String(parsed?.processName || '').trim(),
          });
        } catch {
          resolve({ title: stdout.trim() || 'Janela desconhecida', processName: '' });
        }
      });
    });
    windowTitle = winInfo.title;
    processName = winInfo.processName;
  }

  const probeSentinel = `__JARVIS_SEL_PROBE_${Date.now()}__`;

  try {
    if (hasClipboardApi) {
      clipboard.writeText(probeSentinel);
    }

    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        const sendKeysScript = `
          Add-Type -AssemblyName System.Windows.Forms
          [System.Windows.Forms.SendKeys]::SendWait('^c')
        `;
        const encoded = Buffer.from(sendKeysScript, 'utf16le').toString('base64');
        exec(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, { timeout: 2000 }, () => resolve());
      });
      await new Promise((resolve) => setTimeout(resolve, 110));
    }

    const copiedRaw = hasClipboardApi
      ? String((await Promise.resolve(clipboard.readText())) || '')
      : '';
    const hasNewSelection = copiedRaw.length > 0 && copiedRaw !== probeSentinel;

    if (!hasNewSelection) {
      return {
        success: true,
        message: 'Nenhum texto selecionado no momento.',
        data: {
          text: '',
          windowTitle,
          processName,
          charCount: 0,
          note: 'Nenhum texto selecionado no momento.',
        },
      };
    }

    const trimmed = copiedRaw.length > MAX_CHARS ? copiedRaw.slice(0, MAX_CHARS) : copiedRaw;
    return {
      success: true,
      message: `Trecho selecionado capturado (${trimmed.length} caracteres — ${windowTitle}).`,
      data: {
        text: trimmed,
        windowTitle,
        processName,
        charCount: trimmed.length,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Falha ao ler texto selecionado: ${err?.message || err}`,
      data: {
        text: '',
        windowTitle,
        processName,
        charCount: 0,
        note: 'Nenhum texto selecionado no momento.',
      },
    };
  } finally {
    if (hasClipboardApi) {
      try {
        clipboard.writeText(previousClipboard);
      } catch {}
    }
  }
}

export async function get_active_window(): Promise<ToolResult<{ title: string }>> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ success: false, error: 'Análise de janela ativa implementada apenas para Windows.' });
      return;
    }
    // Script nativo do PowerShell para pegar a janela em primeiro plano
    const psScript = `
      Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class Win32 {
          [DllImport("user32.dll")]
          public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")]
          public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
        }
"@
      $ptr = [Win32]::GetForegroundWindow()
      $text = New-Object System.Text.StringBuilder 256
      [Win32]::GetWindowText($ptr, $text, 256) | Out-Null
      $title = $text.ToString().Trim()
      if (-not $title) {
        $p = Get-Process | Where-Object { $_.MainWindowHandle -eq $ptr } | Select-Object -First 1
        if ($p) { $title = $p.MainWindowTitle }
      }
      $title
    `;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    exec(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, (err, stdout) => {
      const title = stdout ? stdout.trim() : '';
      if (err || !title) resolve({ success: false, error: 'Não foi possível ler a janela ativa.' });
      else resolve({ success: true, data: { title }, message: `Janela ativa: ${title}` });
    });
  });
}

/**
 * Função injetável para testes unitários de resolução DNS.
 */
export type DnsLookupFunction = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
let customDnsLookup: DnsLookupFunction | null = null;

export function setDnsLookupForTesting(fn: DnsLookupFunction | null) {
  customDnsLookup = fn;
}

/**
 * Validação rigorosa de IPs privados, loopback, link-local, CGNAT e faixas reservadas (IPv4 e IPv6).
 */
export function isPrivateIp(ipStr: string): boolean {
  if (!ipStr || typeof ipStr !== 'string') return true;
  let ip = ipStr.trim().toLowerCase();

  // Remove colchetes de IPv6 se houver ([::1] -> ::1)
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }

  // Extrai IPv4 mapeado em IPv6 (::ffff:a.b.c.d)
  const v4MappedMatch = ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (v4MappedMatch) {
    ip = v4MappedMatch[1];
  }

  const ipFamily = net.isIP(ip);
  if (!ipFamily) return false;

  if (ipFamily === 4) {
    const parts = ip.split('.').map((p) => parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return true;
    const [p0, p1] = parts;

    // 0.0.0.0/8 (Broadcast/Unspecified)
    if (p0 === 0) return true;
    // 127.0.0.0/8 (Loopback completo, incluindo 127.0.0.2)
    if (p0 === 127) return true;
    // 10.0.0.0/8 (Rede Privada)
    if (p0 === 10) return true;
    // 172.16.0.0/12 (Rede Privada 172.16.0.0 - 172.31.255.255)
    if (p0 === 172 && p1 >= 16 && p1 <= 31) return true;
    // 192.168.0.0/16 (Rede Privada)
    if (p0 === 192 && p1 === 168) return true;
    // 169.254.0.0/16 (Link-Local)
    if (p0 === 169 && p1 === 254) return true;
    // 100.64.0.0/10 (CGNAT / Shared Address Space 100.64.0.0 - 100.127.255.255)
    if (p0 === 100 && p1 >= 64 && p1 <= 127) return true;

    return false;
  }

  if (ipFamily === 6) {
    // ::1 (Loopback IPv6)
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return true;
    // :: (Não especificado IPv6)
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
    // fe80::/10 (Link-Local IPv6)
    if (/^fe[89ab]/i.test(ip)) return true;
    // fc00::/7 (Unique Local Address: fc00 - fdff)
    if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^fc00/i.test(ip) || /^fd[0-9a-f]{2}/i.test(ip)) return true;

    return false;
  }

  return true;
}

/**
 * Verifica se um host ou IP é privado/local (anti-SSRF), resolvendo DNS de domínios.
 */
export async function isPrivateHost(hostname: string): Promise<boolean> {
  if (!hostname || typeof hostname !== 'string') return true;
  let h = hostname.trim().toLowerCase();

  // Remove colchetes de IPv6 ([::1] -> ::1)
  if (h.startsWith('[') && h.endsWith(']')) {
    h = h.slice(1, -1);
  }

  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }

  // Se já for IP literal
  if (net.isIP(h)) {
    return isPrivateIp(h);
  }

  // Resolução DNS obrigatória para domínios antes da conexão
  try {
    let addresses: Array<{ address: string; family: number }> = [];
    if (customDnsLookup) {
      addresses = await customDnsLookup(h);
    } else {
      addresses = await dns.promises.lookup(h, { all: true });
    }

    if (!addresses || addresses.length === 0) {
      return true;
    }

    // Se QUALQUER um dos IPs resolvidos for privado, bloqueia o host inteiro
    for (const addr of addresses) {
      if (isPrivateIp(addr.address)) {
        return true;
      }
    }

    return false;
  } catch {
    return true; // Erro de DNS bloqueia por segurança
  }
}

/**
 * Busca e extrai o conteúdo textual de uma URL pública na web com proteção anti-SSRF completa.
 * - Valida IP e resolve DNS contra redes privadas, CGNAT, loopback e IPv4-mapeado.
 * - Suporta até 3 saltos de redirecionamento manual revalidando a cada salto.
 * - Valida Content-Type aceitando apenas text/*, application/json, xml.
 * - Leitura por stream com teto estrito de 512 KB (524.288 bytes) e timeout global.
 */
export async function fetch_url(urlStr: string): Promise<ToolResult<{ url: string; length: number; text: string }>> {
  try {
    const raw = (urlStr || '').trim();
    if (!raw) {
      return { success: false, error: 'URL não informada.' };
    }

    let currentUrl = raw;
    let redirectsCount = 0;
    const maxRedirects = 3;
    let resp: Response | null = null;
    const overallTimeoutMs = 8000;
    const maxBytes = 512 * 1024; // 512 KB = 524.288 bytes

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), overallTimeoutMs);

    try {
      while (redirectsCount <= maxRedirects) {
        let parsed: URL;
        try {
          parsed = new URL(currentUrl);
        } catch {
          return { success: false, error: 'URL inválida ou malformada.' };
        }

        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { success: false, error: 'Protocolo não suportado: apenas HTTP e HTTPS são permitidos.' };
        }

        // Validação anti-SSRF rigorosa com DNS
        const isBlocked = await isPrivateHost(parsed.hostname);
        if (isBlocked) {
          return {
            success: false,
            error: 'Acesso bloqueado por segurança: requisições para a rede local, loopback ou IPs privados não são permitidas (anti-SSRF).',
          };
        }

        resp = await fetch(parsed.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 JarvisAgent/2.0',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.7',
          },
        });

        // Loop de redirecionamentos manuais (máximo 3 saltos)
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get('location');
          if (!loc) {
            return { success: false, error: `Redirecionamento HTTP ${resp.status} sem header Location.` };
          }
          redirectsCount++;
          if (redirectsCount > maxRedirects) {
            return { success: false, error: 'Número máximo de redirecionamentos excedido (limite de 3 saltos).' };
          }
          currentUrl = new URL(loc, parsed).toString();
          continue;
        }

        break;
      }

      if (!resp) {
        return { success: false, error: 'Nenhuma resposta obtida da URL.' };
      }

      if (!resp.ok) {
        return { success: false, error: `Servidor retornou status HTTP ${resp.status} (${resp.statusText})` };
      }

      // Validação estrita de Content-Type
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      const isAllowedType =
        contentType.startsWith('text/') ||
        contentType.includes('application/json') ||
        contentType.includes('application/xml') ||
        contentType.includes('application/xhtml+xml');

      if (!isAllowedType && contentType) {
        return {
          success: false,
          error: `Tipo de conteúdo não suportado: '${contentType}'. Esperado texto, HTML, JSON ou XML.`,
        };
      }

      // Leitura do corpo por stream com teto estrito de 512 KB
      if (!resp.body) {
        return { success: false, error: 'Corpo de resposta vazio retornado pelo servidor.' };
      }

      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.length;
          if (totalBytes > maxBytes) {
            reader.cancel();
            return { success: false, error: 'O conteúdo da URL excede o tamanho máximo permitido de 512 KB.' };
          }
          chunks.push(value);
        }
      }

      const totalBuffer = Buffer.concat(chunks);
      const htmlOrText = totalBuffer.toString('utf-8');

      const stripped = htmlOrText
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
        .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, '')
        .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();

      const maxLen = 3500;
      const cleanText = stripped.length > maxLen ? stripped.slice(0, maxLen) + '... [conteúdo truncado]' : stripped;

      return {
        success: true,
        message: cleanText || 'A página foi acessada mas nenhum texto legível foi extraído.',
        data: {
          url: currentUrl,
          length: cleanText.length,
          text: cleanText,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { success: false, error: 'Tempo limite esgotado ao tentar acessar a URL (timeout de 8s).' };
    }
    return { success: false, error: `Falha ao obter URL: ${err?.message || err}` };
  }
}

/**
 * Registra os listeners IPC para todas as ferramentas nativas.
 */
export function registerToolsIPC(ipc: Electron.IpcMain = ipcMain) {
  ipc.handle('tools:open_browser', async (_event, url: string) => open_browser(url));
  ipc.handle('tools:fetch_url', async (_event, url: string) => fetch_url(url));
  ipc.handle('tools:read_file', async (_event, filePath: string) => read_file(filePath));
  ipc.handle('tools:launch_app', async (_event, appName: string, _origin?: 'model' | 'user') => launch_app(appName, 'model'));
  ipc.handle('apps:find', async (_event, alias: string) => {
    try {
      const entry = findAppByAlias(alias);
      if (entry) {
        return { found: true, appName: alias, displayName: entry.displayName, target: entry.target };
      }
      return { found: false };
    } catch {
      return { found: false };
    }
  });
  ipc.handle('tools:open_folder', async (_event, folderPath: string) => open_folder(folderPath));
  ipc.handle('tools:list_directory', async (_event, dirPath: string) => list_directory(dirPath));
  ipc.handle('tools:search_files', async (_event, rootPath: string, pattern: string, maxResults?: number) =>
    search_files(rootPath, pattern, maxResults)
  );
  const shellDisabled = () => ({success:false,error:'Comandos livres estão desativados, senhor.'});
  ipc.handle('tools:run-shell', shellDisabled);
  ipc.handle('tools:run_shell_command', shellDisabled);
  ipc.handle('tools:search_web', async (_event, query: string) => search_web(query));
  ipc.handle('tools:search_images', async (_e, q: string, num?: number) => search_images(q, num));
  ipc.handle('tools:web_search_searxng', async (_e, q: string, num?: number, incImg?: boolean) => web_search_searxng(q, num, incImg));
  ipc.handle('tools:web_search_tavily', async (_e, q: string) => web_search_tavily(q));
  ipc.handle('tools:web_search_serper', async (_e, q: string) => web_search_serper(q));
  ipc.handle('tools:get_system_time', async () => get_system_time());
  ipc.handle('tools:capture_screen', async () => capture_screen());
  ipc.handle('tools:get_active_window', async () => get_active_window());
  ipc.handle('tools:read-selected-text', async () => readSelectedText());
  ipc.handle('tools:read_selected_text', async () => readSelectedText());
  ipc.handle('tools:write_file', async (_event, filePath: string, content: string) => {
    const perm = await checkDestructiveToolPermission('write_file', {
      target: filePath,
      size: content?.length,
      preview: content,
    });
    if (!perm.allowed) {
      return { success: false, error: perm.reason || 'Gravação bloqueada por política de segurança.' };
    }
    return write_file(filePath, content);
  });
  ipc.handle('tools:create_folder', async (_event, folderPath: string) => create_folder(folderPath));
  ipc.handle('tools:move_or_rename_item', async (_event, src: string, dest: string) => move_or_rename_item(src, dest));
  ipc.handle('tools:copy_item', async (_event, src: string, dest: string) => copy_item(src, dest));
  ipc.handle('tools:edit_file', async (_event, filePath: string, options: any) => edit_file(filePath, options));
  ipc.handle('tools:delete_file_or_folder', async (_event, targetPath: string) => {
    const perm = await checkDestructiveToolPermission('delete_file_or_folder', {
      target: targetPath,
    });
    if (!perm.allowed) {
      return { success: false, error: perm.reason || 'Exclusão bloqueada por política de segurança.' };
    }
    return delete_file_or_folder(targetPath);
  });

  ipc.handle('tools:execute', async (_event, toolName: string, args: any) => {
    switch (toolName) {
      case 'create_folder':
        return await create_folder(args?.folderPath || args?.path || args?.name);
      case 'move_or_rename_item':
        return await move_or_rename_item(
          args?.sourcePath || args?.source || args?.src,
          args?.destinationPath || args?.destination || args?.dest
        );
      case 'copy_item':
        return await copy_item(
          args?.sourcePath || args?.source || args?.src,
          args?.destinationPath || args?.destination || args?.dest
        );
      case 'edit_file':
        return await edit_file(args?.filePath || args?.path, {
          mode: args?.mode || 'append',
          search: args?.search,
          content: args?.content || args?.text || '',
        });
      case 'delete_file_or_folder': {
        const targetPath = args?.targetPath || args?.path || args?.filePath || args?.folderPath || '';
        const perm = await checkDestructiveToolPermission('delete_file_or_folder', {
          target: targetPath,
        });
        if (!perm.allowed) {
          return { success: false, error: perm.reason || 'Exclusão bloqueada por política de segurança.' };
        }
        return await delete_file_or_folder(targetPath);
      }
      case 'open_browser':
        return await open_browser(args?.url || args?.target);
      case 'fetch_url':
        return await fetch_url(args?.url || args?.target || args?.link);
      case 'read_file':
        return await read_file(args?.filePath || args?.path);
      case 'read_selected_text':
        return await readSelectedText();
      case 'write_file': {
        const filePath = args?.filePath || args?.path || '';
        const content = args?.content || args?.text || '';
        const perm = await checkDestructiveToolPermission('write_file', {
          target: filePath,
          size: content?.length,
          preview: content,
        });
        if (!perm.allowed) {
          return { success: false, error: perm.reason || 'Gravação bloqueada por política de segurança.' };
        }
        return await write_file(filePath, content);
      }
      case 'launch_app':
        return await launch_app(args?.appName || args?.name, 'model');
      case 'open_folder':
        return await open_folder(args?.folderPath || args?.path);
      case 'list_directory':
      case 'list_folder':
        return await list_directory(args?.dirPath || args?.path);
      case 'search_files':
        return await search_files(
          args?.rootPath || args?.dirPath || args?.path || '~',
          args?.pattern || args?.query || '*',
          args?.maxResults
        );
      case 'run_shell_command':
        return shellDisabled();
      case 'search_web':
        return await search_web(args?.query || args?.q);
      case 'search_images':
        return await search_images(args?.query || args?.q, args?.numResults || args?.count || 8);
      case 'web_search_searxng':
        return await web_search_searxng(args?.query || args?.q, args?.numResults, args?.includeImages);
      case 'web_search_tavily':
        return await web_search_tavily(args?.query || args?.q);
      case 'web_search_serper':
        return await web_search_serper(args?.query || args?.q);
      case 'get_system_time':
        return get_system_time();
      case 'capture_screen':
        return await capture_screen();
      case 'get_active_window':
        return await get_active_window();
      case 'save_note':
      case 'list_notes':
      case 'show_notes':
        return { success: true, message: `${toolName} é executado client-side` };
      default:
        return {
          success: false,
          error: `Ferramenta desconhecida no registro do sistema: '${toolName}'`,
        };
    }
  });
}
