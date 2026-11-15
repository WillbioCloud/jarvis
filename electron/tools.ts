import { shell, ipcMain, app, desktopCapturer } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import net from 'net';
import dns from 'dns';
import { exec, spawn } from 'child_process';
import { launchRegisteredApp, findAppByAlias } from './appRegistry';
import { checkDestructiveToolPermission } from './toolPolicy';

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
 * Verifica se um caminho de arquivo está estritamente contido em uma das raízes autorizadas
 * (Desktop, Documentos, Downloads ou pasta raiz do projeto) e não viola restrições de segurança.
 */
function isPathAllowed(targetPath: string): boolean {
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

    // Raízes autorizadas: Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos e Raiz do projeto (userData e home inteira NÃO permitidos)
    const home = getAppPathSafe('home');
    const allowedRoots = [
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
      if (!fs.existsSync(root)) continue;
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

let spawnImpl: any = spawn;

/**
 * Permite mockar child_process.spawn em testes automatizados para evitar abertura de processos reais.
 */
export function setSpawnImplForTesting(fn?: any) {
  spawnImpl = fn || spawn;
}

/**
 * Inicia aplicativos do sistema a partir do registro extensível em userData/apps.json (Etapa 4.4 - D7).
 * Execução estrita sem shell (shell: false) e com confirmação nativa no processo principal para novos ou desabilitados.
 */
export async function launch_app(appName: string, origin: 'model' | 'user' = 'model'): Promise<ToolResult<{ appName: string; pid?: number }>> {
  return launchRegisteredApp(appName, origin, spawnImpl);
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

  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = raw.slice(2).trim();
  } else if (raw === '~') {
    raw = 'desktop';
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

  // Se já for um caminho absoluto existente no disco
  if (path.isAbsolute(raw) && fs.existsSync(path.resolve(raw))) {
    return path.resolve(raw);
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
  try {
    const raw = (folderPath || '').trim();
    const resolvedPath = resolveUserDirectoryPath(raw);

    // Etapa 3.1.8 e 3.3.2: open_folder passa por isPathAllowed
    if (!isPathAllowed(resolvedPath)) {
      return {
        success: false,
        error: 'Acesso bloqueado: abertura de pastas permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.',
      };
    }

    if (!fs.existsSync(resolvedPath)) {
      return {
        success: false,
        error: `A pasta '${resolvedPath}' não existe no computador.`,
      };
    }

    const openError = await shell.openPath(resolvedPath);
    if (openError) {
      return {
        success: false,
        error: `Erro ao abrir pasta: ${openError}`,
      };
    }

    return {
      success: true,
      message: `Pasta aberta no Explorador de Arquivos: ${resolvedPath}`,
      data: { path: resolvedPath },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Falha ao abrir pasta '${folderPath}': ${error?.message || error}`,
    };
  }
}

/**
 * Lista os arquivos e subpastas de um diretório específico.
 */
export async function list_directory(dirPath: string): Promise<ToolResult<{ path: string; files: string[]; folders: string[] }>> {
  try {
    const raw = (dirPath || '').trim();
    const resolvedPath = resolveUserDirectoryPath(raw);

    // Etapa 3.1.8 e 3.3.2: list_directory passa por isPathAllowed
    if (!isPathAllowed(resolvedPath)) {
      return {
        success: false,
        error: 'Acesso bloqueado: listagem permitida apenas no Desktop, Documentos, Downloads, Imagens, Músicas, Vídeos ou pasta do projeto.',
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

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) {
        folders.push(entry.name);
      } else if (entry.isFile()) {
        files.push(entry.name);
      }
    }

    // No Windows, a Lixeira é uma pasta virtual do Shell no Desktop (Hotfix 7.1)
    const isDesktop = /(?:desktop|[aá]rea\s+de\s+trabalho)$/i.test(resolvedPath.trim().replace(/[\\\/]+$/, ''));
    if (isDesktop && !folders.some(f => /^lixeira\b/i.test(f))) {
      folders.unshift('Lixeira');
    }

    const total = folders.length + files.length;
    let summary = `Pasta '${path.basename(resolvedPath)}' (${resolvedPath}): ${total} itens encontrados (${folders.length} pastas, ${files.length} arquivos).\n`;

    if (folders.length > 0) {
      summary += `Pastas: ${folders.slice(0, 30).join(', ')}${folders.length > 30 ? ` e mais ${folders.length - 30}...` : ''}\n`;
    }
    if (files.length > 0) {
      summary += `Arquivos: ${files.slice(0, 25).join(', ')}${files.length > 25 ? ` e mais ${files.length - 25}...` : ''}`;
    }

    return {
      success: true,
      message: summary,
      data: { path: resolvedPath, files, folders },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao listar diretório '${dirPath}': ${error?.message || error}`,
    };
  }
}

export async function web_search_searxng(
  query: string,
  numResults = 5,
  includeImages = false
): Promise<ToolResult<{ results: string; images?: string[] }>> {
  const base = process.env.SEARXNG_URL || 'http://localhost:8080';
  try {
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', query.trim());
    url.searchParams.set('format', 'json');
    url.searchParams.set('language', 'pt-BR');
    url.searchParams.set('categories', includeImages ? 'images' : 'general');
    url.searchParams.set('safesearch', '0');

    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);

    const data: any = await res.json();
    const items = (data.results || []).slice(0, numResults);

    if (items.length === 0) {
      return { success: false, error: 'SearXNG retornou 0 resultados.' };
    }

    const images: string[] = [];
    if (includeImages) {
      for (const r of (data.results || []).slice(0, numResults)) {
        if (r.img_src) images.push(r.img_src);
      }
    }

    const parts = items.map((r: any) => {
      const title = r.title || '';
      const link = r.url || '';
      const snippet = r.content || '';
      return `[${title}](${link})\n${snippet}`;
    });

    return {
      success: true,
      message: parts.join('\n\n'),
      data: { results: parts.join('\n\n'), images: images.length > 0 ? images : undefined },
    };
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) };
  }
}

export async function web_search_tavily(query: string, maxResults = 5): Promise<ToolResult<{ results: string }>> {
  console.log('[Tavily] chamado. key?', !!process.env.TAVILY_API_KEY, 'len=', (process.env.TAVILY_API_KEY || '').length);
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return { success: false, error: 'TAVILY_API_KEY não configurada.' };
  try {
    const res = await fetch('https://api.tavily.com/search', {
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
    return { success: true, message: parts.join('\n\n') || 'Nenhum resultado encontrado.', data: { results: parts.join('\n\n') } };
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) };
  }
}

export async function web_search_serper(query: string, numResults = 5): Promise<ToolResult<{ results: string }>> {
  const apiKey = process.env.SERPER_API_KEY;
  if (!apiKey) return { success: false, error: 'SERPER_API_KEY não configurada.' };
  try {
    const res = await fetch('https://google.serper.dev/search', {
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
    return { success: true, message: parts.join('\n\n') || 'Nenhum resultado.', data: { results: parts.join('\n\n') } };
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

/**
 * Captura nativa da tela do usuário via Electron desktopCapturer em formato JPEG base64 compactado.
 */
export async function capture_screen(): Promise<ToolResult<{ base64Image: string; width: number; height: number }>> {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });

    if (!sources || sources.length === 0) {
      return {
        success: false,
        error: 'Nenhuma fonte de tela encontrada para captura.',
      };
    }

    // Seleciona a tela primária
    const primarySource = sources[0];
    const image = primarySource.thumbnail;
    const jpegBuffer = image.toJPEG(75);
    const base64Image = jpegBuffer.toString('base64');
    const size = image.getSize();

    return {
      success: true,
      message: `Tela capturada com sucesso (${size.width}x${size.height}).`,
      data: {
        base64Image,
        width: size.width,
        height: size.height,
      },
    };
  } catch (error: any) {
    return {
      success: false,
      error: `Erro ao capturar a tela: ${error?.message || error}`,
    };
  }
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
  ipc.handle('tools:search_web', async (_event, query: string) => search_web(query));
  ipc.handle('tools:search_images', async (_e, q: string, num?: number) => search_images(q, num));
  ipc.handle('tools:web_search_searxng', async (_e, q: string, num?: number, incImg?: boolean) => web_search_searxng(q, num, incImg));
  ipc.handle('tools:web_search_tavily', async (_e, q: string) => web_search_tavily(q));
  ipc.handle('tools:web_search_serper', async (_e, q: string) => web_search_serper(q));
  ipc.handle('tools:get_system_time', async () => get_system_time());
  ipc.handle('tools:capture_screen', async () => capture_screen());
  ipc.handle('tools:get_active_window', async () => get_active_window());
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

  ipc.handle('tools:execute', async (_event, toolName: string, args: any) => {
    switch (toolName) {
      case 'open_browser':
        return await open_browser(args?.url || args?.target);
      case 'fetch_url':
        return await fetch_url(args?.url || args?.target || args?.link);
      case 'read_file':
        return await read_file(args?.filePath || args?.path);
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
