/**
 * Gerenciador de Persistência em Disco da Memória Neural e Grafo Semântico
 * Implementa Quarentena de Arquivos Corrompidos e Escrita Atômica (Etapa 4.6 - G1)
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';

let customMemoryPathForTesting: string | null = null;

export function setMemoryPathForTesting(customPath: string | null): void {
  customMemoryPathForTesting = customPath;
}

export function getMemoryFilePath(userDataDir?: string): string {
  if (customMemoryPathForTesting) {
    return customMemoryPathForTesting;
  }
  return path.join(userDataDir || process.cwd(), 'jarvis_memory.json');
}

export interface MemoryLoadResult {
  success: boolean;
  data: any;
  needMigration: boolean;
  diskRevision?: string;
  corrupted?: boolean;
  error?: string;
}

export interface MemorySaveResult {
  success: boolean;
  error?: string;
}

// A revisão fica só no IPC. O JSON continua compatível com os arquivos anteriores.
const revisionOf = (raw: string) => createHash('sha256').update(raw).digest('hex');
function diskRevision(file: string) {
  try { return revisionOf(fs.readFileSync(file, 'utf-8')); }
  catch (error: any) {
    if (error?.code === 'ENOENT') return 'missing';
    throw error;
  }
}

// Preserve campos legados opcionais. Um payload inválido não pode substituir o último JSON válido.
function validStore(data: any): boolean {
  return Array.isArray(data?.atoms) && data.atoms.every((a: any) =>
    typeof a?.k === 'string' && a.k.length > 0 && typeof a.v === 'string'
    && (a.expiresAt == null || Number.isFinite(a.expiresAt)));
}

/**
 * Carrega a memória do disco (userData/jarvis_memory.json).
 * Se o arquivo estiver corrompido (JSON inválido ou estrutura sem atoms):
 * - Move o arquivo corrompido para quarentena (jarvis_memory.corrupt-<timestamp>.json)
 * - Emite log de erro detalhado
 * - Retorna corrupted: true para permitir inicialização limpa com sementes padrão sem sobrescrever
 */
export function loadMemoryFromDisk(userDataDir?: string): MemoryLoadResult {
  const memoryFilePath = getMemoryFilePath(userDataDir);
  try {
    const raw = fs.readFileSync(memoryFilePath, 'utf-8');
    try {
      const parsed = JSON.parse(raw);
      if (!validStore(parsed)) throw new Error('Estrutura inválida');
      return { success: true, data: parsed, needMigration: false, diskRevision: revisionOf(raw) };
    } catch {
      const dir = path.dirname(memoryFilePath);
      const corruptPath = path.join(dir, `jarvis_memory.corrupt-${Date.now()}.json`);
      try {
        fs.renameSync(memoryFilePath, corruptPath);
        console.error('[Memory IPC] Arquivo de memória corrompido! Movido para quarentena.');
      } catch {
        return { success: false, data: null, needMigration: false, corrupted: true,
          error: 'Falha ao isolar memória corrompida. Gravação suspensa.' };
      }
      return { success: true, data: null, needMigration: false, corrupted: true, diskRevision: 'missing', error: 'JSON de memória inválido' };
    }
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { success: true, data: null, needMigration: true, diskRevision: 'missing' };
    return { success: false, error: 'Falha ao ler memória. Gravação suspensa.', data: null, needMigration: false };
  }
}

/**
 * Salva a memória no disco com escrita atômica via arquivo temporário (.tmp) e renameSync.
 * Impede truncamento ou corrupção caso o processo seja interrompido durante a escrita.
 */
export function saveMemoryToDisk(data: any, userDataDir?: string, injectSaveFailure?: boolean, expectedRevision?: string): MemorySaveResult {
  const memoryFilePath = getMemoryFilePath(userDataDir);
  const dir = path.dirname(memoryFilePath);
  const tempFilePath = path.join(dir, `jarvis_memory.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);

  try {
    if (!validStore(data)) throw new Error('Estrutura de memória inválida. Gravação recusada.');
    const content = JSON.stringify(data, null, 2);
    // Simulação de interrupção abrupta no meio da escrita temporária para testes de resiliência
    if (injectSaveFailure) {
      fs.writeFileSync(tempFilePath, content.slice(0, 15), 'utf-8');
      throw new Error('Falha simulada durante escrita no arquivo temporário');
    }

    fs.writeFileSync(tempFilePath, content, { encoding: 'utf-8', flag: 'wx', flush: true });
    const written = fs.readFileSync(tempFilePath, 'utf-8');
    if (written !== content || !validStore(JSON.parse(written))) {
      throw new Error('Falha na verificação do arquivo temporário de memória.');
    }
    // No Windows, um leitor pode bloquear a troca brevemente. Nunca remova o destino.
    for (let attempt = 0; ; attempt++) {
      try {
        if (expectedRevision !== undefined && diskRevision(memoryFilePath) !== expectedRevision) {
          throw new Error('A memória em disco mudou. Recarregue antes de salvar.');
        }
        fs.renameSync(tempFilePath, memoryFilePath);
        break;
      } catch (e: any) {
        if (process.platform !== 'win32' || attempt >= 3 || !['EPERM', 'EBUSY'].includes(e?.code)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * 2 ** attempt);
      }
    }
    return { success: true };
  } catch (e: any) {
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    } catch {}
    const error = e?.code === 'ENOSPC' ? 'Espaço insuficiente para gravar a memória.' :
      e?.message || 'Falha ao gravar jarvis_memory.json';
    console.error('[Memory IPC] Erro ao salvar memória no disco.', e?.code || 'Falha de validação ou confirmação.');
    return { success: false, error };
  }
}
