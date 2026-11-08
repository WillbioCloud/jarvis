import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { app } from 'electron';

function getAppPathSafe(name: string): string {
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
    home: home,
  };
  return map[name.toLowerCase()] || home;
}

export type ProjectStatus =
  | 'desconhecido'
  | 'em_andamento'
  | 'pronto_nao_entregue'
  | 'pausado_cliente'
  | 'entregue'
  | 'abandonado';

export interface AuditedProject {
  id: string;               // Slug único determinístico baseado no path
  name: string;             // Nome do diretório ou nome extraído
  folderName: string;       // Nome real da pasta no disco (basename)
  path: string;             // Caminho absoluto no disco
  stack: string[];          // Stacks inferidas (ex: ['Node.js', 'React', 'TypeScript', 'Electron'])
  codeFilesCount: number;   // Contagem de arquivos de código
  firstActivityAt?: string; // ISO string da data mais antiga
  lastActivityAt?: string;  // ISO string da data mais recente
  daysSpan: number;         // Amplitude em dias
  estimatedHoursInvested: number; // Estimativa determinística de horas
  aiAgentAcceleratedDays: number; // Estimativa de dias com Agente IA (~30% do manual, mín 1 a 3 dias)
  status: ProjectStatus;
  commercialBlocker?: string;
  nextStrategicAction?: string;
  notes?: string;
  lastScannedAt: number;
}

export interface WorkspaceScanResult {
  scannedPaths: string[];
  projectsFound: AuditedProject[];
  totalProjects: number;
  activeProjectsCount: number;
  readyUnreleasedCount: number;
  scanDurationMs: number;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'out',
  'coverage',
  'venv',
  '.venv',
  'env',
  '.env',
  '__pycache__',
  'target',
  'bin',
  'obj',
  'vendor',
  '.vscode',
  '.idea',
  'appdata',
  'local settings',
  'application data',
  'cookies',
  'netcache',
]);

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.gd',
  '.cs',
  '.rs',
  '.go',
  '.cpp',
  '.c',
  '.h',
  '.hpp',
  '.html',
  '.css',
  '.scss',
  '.json',
]);

export function generateProjectId(projectPath: string): string {
  const norm = projectPath.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(projectPath).toLowerCase().replace(/[^a-z0-9_]/g, '_');
  // Hash simples determinístico do path completo para unicidade
  let hash = 0;
  for (let i = 0; i < norm.length; i++) {
    hash = (hash << 5) - hash + norm.charCodeAt(i);
    hash |= 0;
  }
  const hex = Math.abs(hash).toString(16).slice(0, 6);
  return `proj_${base}_${hex}`;
}

export function generateStrategicProjectIntervention(project: AuditedProject): {
  project: AuditedProject;
  message: string;
} {
  const { name, estimatedHoursInvested, aiAgentAcceleratedDays, status } = project;

  let message = '';
  switch (status) {
    case 'desconhecido':
      message = `Senhor, localizei o projeto "${name}" no seu workspace com aproximadamente ${estimatedHoursInvested}h estimadas de investimento. Este projeto já foi entregue ao cliente ou continua sob seu desenvolvimento ativo?`;
      break;
    case 'em_andamento':
      message = `Senhor, o projeto "${name}" totaliza cerca de ${estimatedHoursInvested}h de trabalho. Com a assistência de Agentes de IA acelerando as tarefas, podemos concluir o escopo em cerca de ${aiAgentAcceleratedDays} dia(s). Sugiro fixarmos uma meta de entrega para este próximo ciclo.`;
      break;
    case 'pronto_nao_entregue':
      message = `Senhor, o projeto "${name}" encontra-se tecnicamente pronto, porém ainda não foi entregue. Se houver alguma hesitação quanto à precificação ou envio, recomendo formalizarmos a apresentação e despacharmos ao cliente hoje mesmo.`;
      break;
    case 'pausado_cliente':
      message = `Senhor, o projeto "${name}" está pausado aguardando posicionamento do cliente. Deseja que eu redija uma mensagem formal de acompanhamento para destravar a negociação?`;
      break;
    case 'entregue':
      message = `O projeto "${name}" está arquivado e entregue com sucesso, senhor. Nenhum débito operacional pendente.`;
      break;
    case 'abandonado':
      message = `O projeto "${name}" foi descontinuado conscientemente, senhor.`;
      break;
  }

  return { project, message };
}

export class ProjectAuditor {
  private projects: Map<string, AuditedProject> = new Map();
  private customUserDataDir?: string;

  constructor(customUserDataDir?: string) {
    this.customUserDataDir = customUserDataDir;
    this.loadIndex();
  }

  public getIndexPath(): string {
    const dir = this.customUserDataDir || (app?.getPath ? app.getPath('userData') : process.cwd());
    return path.join(dir, 'jarvis_projects_index.json');
  }

  public loadIndex(): void {
    const filePath = this.getIndexPath();
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            this.projects.clear();
            for (const p of parsed) {
              if (p && p.id && p.path) {
                this.projects.set(p.id, p);
              }
            }
          }
        } catch (parseErr: any) {
          const dir = path.dirname(filePath);
          const corruptPath = path.join(dir, `jarvis_projects_index.corrupt-${Date.now()}.json`);
          try {
            fs.renameSync(filePath, corruptPath);
            console.error(`[ProjectAuditor] Índice corrompido movido para quarentena: ${corruptPath}`);
          } catch {}
          this.projects.clear();
        }
      }
    } catch (e) {
      console.warn('[ProjectAuditor] Erro ao carregar índice:', e);
    }
  }

  public saveIndex(): void {
    const filePath = this.getIndexPath();
    const dir = path.dirname(filePath);
    const tempPath = path.join(dir, `jarvis_projects_index.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);

    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const data = Array.from(this.projects.values());
      fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
      fs.renameSync(tempPath, filePath);
    } catch (e) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      console.error('[ProjectAuditor] Erro ao salvar índice:', e);
    }
  }

  public getProjects(): AuditedProject[] {
    return Array.from(this.projects.values());
  }

  /**
   * Busca difusa (fuzzy match) de projetos por id, name, folderName ou caminho (Hotfix 5.6.2)
   */
  public findProject(query: string): AuditedProject | undefined {
    if (!query) return undefined;
    if (this.projects.has(query)) return this.projects.get(query);

    const norm = (s: string) =>
      (s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

    const qNorm = norm(query);
    if (!qNorm) return undefined;

    const all = Array.from(this.projects.values());

    // 1. Exact match normalizado em id, name ou folderName
    const exact = all.find(
      (p) =>
        p.id === query ||
        norm(p.id) === qNorm ||
        norm(p.name) === qNorm ||
        norm(p.folderName) === qNorm
    );
    if (exact) return exact;

    // 2. Match parcial (includes) em name, folderName ou id
    const partial = all.find(
      (p) =>
        norm(p.name).includes(qNorm) ||
        norm(p.folderName).includes(qNorm) ||
        (norm(p.name).length >= 3 && qNorm.includes(norm(p.name))) ||
        (norm(p.folderName).length >= 3 && qNorm.includes(norm(p.folderName))) ||
        norm(p.id).includes(qNorm)
    );
    if (partial) return partial;

    // 3. Match em path
    return all.find((p) => norm(p.path).includes(qNorm));
  }

  public getProject(idOrName: string): AuditedProject | undefined {
    return this.findProject(idOrName);
  }

  public updateProjectStatus(
    idOrName: string,
    status: ProjectStatus,
    details?: { commercialBlocker?: string; notes?: string; nextStrategicAction?: string }
  ): AuditedProject | undefined {
    const project = this.getProject(idOrName);
    if (!project) return undefined;

    project.status = status;
    if (details?.commercialBlocker !== undefined) project.commercialBlocker = details.commercialBlocker;
    if (details?.notes !== undefined) project.notes = details.notes;
    if (details?.nextStrategicAction !== undefined) project.nextStrategicAction = details.nextStrategicAction;

    this.projects.set(project.id, project);
    this.saveIndex();
    return project;
  }

  public getNextIntervention(): { project: AuditedProject; message: string } | null {
    // Prioriza projetos prontos não entregues (bloqueio comercial), seguidos de em andamento e desconhecidos
    const all = this.getProjects();
    const readyUnreleased = all.find((p) => p.status === 'pronto_nao_entregue');
    if (readyUnreleased) return generateStrategicProjectIntervention(readyUnreleased);

    const inProgress = all.find((p) => p.status === 'em_andamento');
    if (inProgress) return generateStrategicProjectIntervention(inProgress);

    const unknown = all.find((p) => p.status === 'desconhecido');
    if (unknown) return generateStrategicProjectIntervention(unknown);

    const paused = all.find((p) => p.status === 'pausado_cliente');
    if (paused) return generateStrategicProjectIntervention(paused);

    return null;
  }

  /**
   * Scanner local zero-token em pastas de workspace do usuário (Desktop, Documents, Downloads).
   * Varre até 2 níveis de subpastas, identifica projetos de software e calcula métricas em milissegundos.
   */
  public async scanWorkspace(overridePaths?: string[]): Promise<WorkspaceScanResult> {
    const startTime = Date.now();
    let rootDirs: string[] = [];

    if (overridePaths && overridePaths.length > 0) {
      rootDirs = overridePaths.filter((p) => fs.existsSync(p));
    } else {
      const home = getAppPathSafe('home');
      const candidates = [
        getAppPathSafe('desktop'),
        getAppPathSafe('documents'),
        getAppPathSafe('downloads'),
        path.join(home, 'OneDrive', 'Desktop'),
        path.join(home, 'OneDrive', 'Área de Trabalho'),
        path.join(home, 'OneDrive', 'Documents'),
        path.join(home, 'OneDrive', 'Documentos'),
      ];
      rootDirs = candidates.filter((p) => fs.existsSync(p));
    }

    const candidateProjectDirs = new Set<string>();

    for (const root of rootDirs) {
      this.collectProjectDirs(root, 0, candidateProjectDirs);
    }

    const scannedProjects: AuditedProject[] = [];

    for (const dir of candidateProjectDirs) {
      try {
        const audited = this.auditSingleProject(dir);
        if (audited) {
          // Preserva metadados anteriores de status/bloqueios se o projeto já estava catalogado
          const existing = this.projects.get(audited.id);
          if (existing) {
            audited.status = existing.status;
            audited.commercialBlocker = existing.commercialBlocker;
            audited.notes = existing.notes;
            audited.nextStrategicAction = existing.nextStrategicAction;
          }
          this.projects.set(audited.id, audited);
          scannedProjects.push(audited);
        }
      } catch (err) {
        console.warn(`[ProjectAuditor] Erro ao auditar projeto em ${dir}:`, err);
      }
    }

    this.saveIndex();

    const activeCount = scannedProjects.filter((p) => p.status === 'em_andamento').length;
    const readyCount = scannedProjects.filter((p) => p.status === 'pronto_nao_entregue').length;

    return {
      scannedPaths: rootDirs,
      projectsFound: scannedProjects,
      totalProjects: scannedProjects.length,
      activeProjectsCount: activeCount,
      readyUnreleasedCount: readyCount,
      scanDurationMs: Date.now() - startTime,
    };
  }

  private collectProjectDirs(currentDir: string, currentDepth: number, results: Set<string>): void {
    if (currentDepth > 2) return;

    try {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });

      // Verifica se o diretório atual é a raiz de um projeto
      if (this.isProjectDirectory(currentDir, entries)) {
        results.add(currentDir);
        // Não aprofunda dentro de um projeto já identificado para evitar sub-módulos duplicados
        return;
      }

      if (currentDepth < 2) {
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const nameLower = entry.name.toLowerCase();
            if (IGNORED_DIRS.has(nameLower) || nameLower.startsWith('.')) continue;

            const subPath = path.join(currentDir, entry.name);
            this.collectProjectDirs(subPath, currentDepth + 1, results);
          }
        }
      }
    } catch {}
  }

  private isProjectDirectory(dir: string, entries: fs.Dirent[]): boolean {
    const fileNames = new Set(entries.map((e) => e.name.toLowerCase()));

    return (
      fileNames.has('package.json') ||
      fileNames.has('tsconfig.json') ||
      fileNames.has('requirements.txt') ||
      fileNames.has('pyproject.toml') ||
      fileNames.has('pipfile') ||
      fileNames.has('project.godot') ||
      fileNames.has('cargo.toml') ||
      fileNames.has('pom.xml') ||
      fileNames.has('build.gradle') ||
      fileNames.has('go.mod') ||
      fileNames.has('.git') ||
      fileNames.has('index.html') ||
      fileNames.has('main.py') ||
      fileNames.has('app.tsx') ||
      fileNames.has('docker-compose.yml') ||
      fileNames.has('.env.example') ||
      Array.from(fileNames).some((f) => f.endsWith('.sln') || f.endsWith('.csproj'))
    );
  }

  private auditSingleProject(projectPath: string): AuditedProject | null {
    const id = generateProjectId(projectPath);
    const folderName = path.basename(projectPath);
    let name = folderName;
    const stackSet = new Set<string>();

    let codeFilesCount = 0;
    let minTime = Infinity;
    let maxTime = -Infinity;

    // Inspeciona arquivos na raiz do projeto
    try {
      const pkgPath = path.join(projectPath, 'package.json');
      if (fs.existsSync(pkgPath)) {
        stackSet.add('Node.js');
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
          if (pkg.name && typeof pkg.name === 'string') {
            const genericNames = new Set(['vite-project', 'my-app', 'app', 'client', 'frontend', 'backend', 'server', 'web']);
            if (!genericNames.has(pkg.name.trim().toLowerCase())) {
              name = pkg.name;
            }
          }
          const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
          if (deps['react'] || deps['react-dom']) stackSet.add('React');
          if (deps['electron']) stackSet.add('Electron');
          if (deps['three']) stackSet.add('Three.js');
          if (deps['typescript']) stackSet.add('TypeScript');
          if (deps['vite']) stackSet.add('Vite');
          if (deps['next']) stackSet.add('Next.js');
          if (deps['express'] || deps['fastify'] || deps['koa']) stackSet.add('Backend JS');
          if (deps['tailwindcss']) stackSet.add('Tailwind');
        } catch {}
      }

      if (fs.existsSync(path.join(projectPath, 'tsconfig.json'))) {
        stackSet.add('TypeScript');
      }
      if (
        fs.existsSync(path.join(projectPath, 'requirements.txt')) ||
        fs.existsSync(path.join(projectPath, 'pyproject.toml'))
      ) {
        stackSet.add('Python');
      }
      if (fs.existsSync(path.join(projectPath, 'project.godot'))) {
        stackSet.add('Godot');
        stackSet.add('GDScript');
      }
      if (fs.existsSync(path.join(projectPath, 'Cargo.toml'))) {
        stackSet.add('Rust');
      }
      if (fs.existsSync(path.join(projectPath, 'go.mod'))) {
        stackSet.add('Go');
      }

      // Varredura de arquivos de código (máx profundidade 2 dentro do projeto)
      const countAndDates = this.scanCodeFiles(projectPath, 0);
      codeFilesCount = countAndDates.count;
      minTime = countAndDates.minTime;
      maxTime = countAndDates.maxTime;
    } catch (e) {
      console.warn(`[ProjectAuditor] Erro ao analisar arquivos de ${projectPath}:`, e);
    }

    if (stackSet.size === 0) {
      stackSet.add('Software');
    }

    const now = Date.now();
    const validMinTime = isFinite(minTime) && minTime > 0 ? minTime : now - 7 * 24 * 3600 * 1000;
    const validMaxTime = isFinite(maxTime) && maxTime > 0 ? maxTime : now;

    const daysSpan = Math.max(1, Math.round((validMaxTime - validMinTime) / (1000 * 60 * 60 * 24)));
    const estimatedHoursInvested = Math.max(4, Math.round(daysSpan * 2.5 + Math.min(codeFilesCount * 0.25, 120)));
    const aiAgentAcceleratedDays = Math.max(1, Math.min(daysSpan, Math.max(1, Math.round(daysSpan * 0.3))));

    return {
      id,
      name,
      folderName,
      path: projectPath,
      stack: Array.from(stackSet),
      codeFilesCount,
      firstActivityAt: new Date(validMinTime).toISOString(),
      lastActivityAt: new Date(validMaxTime).toISOString(),
      daysSpan,
      estimatedHoursInvested,
      aiAgentAcceleratedDays,
      status: 'desconhecido',
      lastScannedAt: now,
    };
  }

  private scanCodeFiles(
    dir: string,
    depth: number
  ): { count: number; minTime: number; maxTime: number } {
    let count = 0;
    let minTime = Infinity;
    let maxTime = -Infinity;

    if (depth > 2) return { count, minTime, maxTime };

    try {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const item of items) {
        const lowerName = item.name.toLowerCase();
        if (IGNORED_DIRS.has(lowerName) || lowerName.startsWith('.')) continue;

        const fullPath = path.join(dir, item.name);
        if (item.isDirectory()) {
          const sub = this.scanCodeFiles(fullPath, depth + 1);
          count += sub.count;
          if (sub.minTime < minTime) minTime = sub.minTime;
          if (sub.maxTime > maxTime) maxTime = sub.maxTime;
        } else if (item.isFile()) {
          const ext = path.extname(lowerName);
          if (CODE_EXTENSIONS.has(ext)) {
            count++;
            try {
              const stat = fs.statSync(fullPath);
              const mtime = stat.mtimeMs || stat.ctimeMs;
              const birthtime = stat.birthtimeMs || mtime;
              const earliest = Math.min(mtime, birthtime);
              if (earliest < minTime) minTime = earliest;
              if (mtime > maxTime) maxTime = mtime;
            } catch {}
          }
        }
      }
    } catch {}

    return { count, minTime, maxTime };
  }
}

export const projectAuditor = new ProjectAuditor();

