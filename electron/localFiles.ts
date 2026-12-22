import fs from 'node:fs';
import path from 'node:path';
import type { LocalAction, LocalItem, LocalResult } from './localTypes';

type FileAction = Extract<LocalAction, { kind: 'search_files' | 'open_folder' | 'create_folder' }>;
export const normalizeName = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const invalid = (message: string): LocalResult => ({ ok: false, message });
const blocked = 'Esse caminho está fora das pastas habilitadas ou contém um atalho, senhor.';
const aliases: Record<string, string> = {
  'area de trabalho': 'desktop', documentos: 'documents', imagens: 'pictures', fotos: 'pictures',
  musicas: 'music', videos: 'videos', jarvis: 'projeto', download: 'downloads',
};
const safePart = (s: string) => !!s && s.length <= 255 &&
  !/^[.]|[. ]$|[<>:"/\\|?*\x00-\x1f]|^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)|\.(lnk|url|scf|website)$|^startup$/i.test(s);

function inside(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Check the path from the volume down, including the configured root itself.
// A junction back into a permitted tree is still not a valid destination.
export function realDirectory(dir: string): boolean {
  try {
    if (!path.isAbsolute(dir) || dir.startsWith('\\\\')) return false;
    let current = path.parse(dir).root;
    for (const part of dir.slice(current.length).split(path.sep)) {
      current = path.join(current,part);
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
    return path.relative(fs.realpathSync.native(dir), dir) === '';
  } catch { return false; }
}

export function localFiles(configured: Record<string, string>, allowed: (p: string) => boolean,
                           open: (p: string) => Promise<string>) {
  const roots = Object.entries(configured).filter(([, p]) => realDirectory(p) && allowed(p));
  const permitted = (p: string) => roots.some(([, root]) => inside(root, p)) && allowed(p);
  function direct(raw: string) {
    const [first, ...rest] = raw.split(/[\\/]/);
    const key = normalizeName(first);
    const root = roots.find(([alias]) => alias === (Object.hasOwn(aliases, key) ? aliases[key] : key));
    if (root && rest.every(safePart)) return path.join(root[1], ...rest);
    if (path.isAbsolute(raw) && !/^[\\/]{2}/.test(raw) && !raw.split(/[\\/]/).includes('..')) {
      // Validate only the user-selected suffix. A configured project may itself
      // be under a hidden parent; it has already passed realDirectory and policy.
      for (const [, base] of roots) {
        const rel = path.relative(base,raw);
        if (inside(base,raw) && (!rel || rel.split(path.sep).every(safePart))) return path.join(base,rel);
      }
    }
    return '';
  }

  async function find(query: string, foldersOnly: boolean, root?: string, shallow = false) {
    const queue = root ? [direct(root)] : roots.map(([, p]) => p);
    if (!queue.length || queue.some(p => !p || !realDirectory(p) || !permitted(p))) throw Error();
    const seen = new Set<string>();
    const matches: LocalItem[] = [];
    const key = normalizeName(query).replace(/^\*/, '');
    let incomplete = false;
    let count = 0;
    scan: for (const dir of queue) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      if (seen.size > 6000) { incomplete = true; break; }
      try {
        // Children come only from Dirent directories. Verify realpath before traversal.
        if (path.relative(await fs.promises.realpath(dir), dir)) { incomplete = true; continue; }
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (++count > 80000 || matches.length >= 80) { incomplete = true; break scan; }
          const folder = entry.isDirectory();
          if (entry.isSymbolicLink() || (!folder && !entry.isFile()) || !safePart(entry.name)) continue;
          const p = path.join(dir, entry.name);
          if (!shallow && folder && !/^(node_modules|target|__pycache__|appdata|credentials|cookies|login data|local state)$/i.test(entry.name)) queue.push(p);
          if ((foldersOnly && !folder) || !normalizeName(entry.name).includes(key)) continue;
          if (!permitted(p) || fs.lstatSync(p).isSymbolicLink() || path.relative(fs.realpathSync.native(p), p)) continue;
          matches.push({ name: entry.name, path: p, folder });
        }
      } catch { incomplete = true; }
    }
    matches.sort((a, b) => Number(normalizeName(b.name) === key) - Number(normalizeName(a.name) === key));
    return { matches, incomplete };
  }

  return async (action: FileAction): Promise<LocalResult> => {
    try {
      const search = action.kind === 'search_files';
      const create = action.kind === 'create_folder';
      const raw = search ? action.query : create ? action.parent : action.folder;
      if (typeof raw !== 'string' || !raw.trim() || raw.length > 1000 || /[\x00-\x1f]/.test(raw))
        return invalid(search ? 'Qual nome devo procurar, senhor?' : 'Qual pasta, senhor?');
      if (create && (typeof action.name !== 'string' || !safePart(action.name) || action.name.trim() !== action.name))
        return invalid('Qual nome válido devo usar para a pasta, senhor?');
      let dir = search && action.root ? '' : direct(raw);
      if (!dir) {
        if (/[\\/:]/.test(raw) || (!(search && raw === '*') && !safePart(raw.replace(/^\*\./, 'ext.')))) return invalid(blocked);
        const { matches, incomplete } = await find(raw, !search || !!action.foldersOnly, search ? action.root : undefined, search && action.shallow);
        if (!matches.length) return invalid(incomplete ? 'A busca foi parcial e não encontrei esse nome, senhor.' :
          'Não encontrei esse nome nas pastas habilitadas, senhor.');
        if (search) return { ok: true, verified: true, items: matches, message: incomplete ?
          'A busca foi parcial, senhor. Mostrei o que encontrei.' : 'Encontrei, senhor. Os caminhos estão no painel.' };
        const exact = matches.filter(m => normalizeName(m.name) === normalizeName(raw));
        if (incomplete || exact.length !== 1) return { ok: false, items: matches,
          message: 'Qual é o caminho exato da pasta, senhor?' };
        dir = exact[0].path;
      }
      if (!realDirectory(dir) || !permitted(dir)) return invalid(blocked);
      const item = (p: string) => ({ name: path.basename(p), path: p, folder: true });
      if (search) return { ok: true, verified: true, message: 'Encontrei a pasta, senhor.', items: [item(dir)] };
      if (create) {
        const dest = path.join(dir, action.name);
        if (!permitted(dest) || !realDirectory(dir)) return invalid(blocked);
        fs.mkdirSync(dest, { recursive: false });
        return { ok: true, verified: true, message: 'Criei a pasta, senhor.', items: [item(dest)] };
      }
      const error = await open(dir);
      if (error) return invalid(error);
      return { ok: true, verified: true, message: 'Abri a pasta, senhor.', items: [item(dir)] };
    } catch (error: any) {
      return invalid(error.code === 'EEXIST' ? 'Esse nome já existe, senhor. Mantive tudo como estava.' :
        'Não consegui acessar essa pasta, senhor. Confira o caminho e as permissões.');
    }
  };
}
