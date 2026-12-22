/**
 * Gerenciador de Persistência em Disco da Memória Neural e Grafo Semântico
 * Implementa Quarentena de Arquivos Corrompidos e Escrita Atômica (Etapa 4.6 - G1)
 */
import fs from 'fs';
import path from 'path';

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
  corrupted?: boolean;
  error?: string;
}

export interface MemorySaveResult {
  success: boolean;
  error?: string;
}

export const HARD_MAX_TOTAL_ATOMS = 150;

/**
 * Impõe o teto rígido absoluto de 150 átomos em jarvis_memory.json no SSD (Etapa 14 — Parte E),
 * evictando primeiro átomos expirados e não-fixados mais fracos/antigos.
 */
export function enforceHardSsdAtomLimit(atoms: any[], maxTotal = HARD_MAX_TOTAL_ATOMS): any[] {
  if (!Array.isArray(atoms)) return [];
  const now = Date.now();
  let filtered = atoms.filter((a) => a && (!a.expiresAt || a.expiresAt > now));
  if (filtered.length <= maxTotal) return filtered;

  const nonPinned = filtered.filter((a) => !a.pinned && a.source !== 'explicit');
  const pinned = filtered.filter((a) => a.pinned || a.source === 'explicit');

  nonPinned.sort((a, b) => (a.w || 5) - (b.w || 5) || (a.t || 0) - (b.t || 0));

  const excess = filtered.length - maxTotal;
  if (nonPinned.length >= excess) {
    const keepNonPinned = nonPinned.slice(excess);
    return [...pinned, ...keepNonPinned].sort((a, b) => (b.w || 5) - (a.w || 5) || (b.t || 0) - (a.t || 0));
  }

  // Se até os fixados excederem o teto absoluto de 150, preserva os mais fortes/recentes e sementes críticas
  pinned.sort((a, b) => {
    const aCrit = a.k === 'regra_comportamento' || a.k === 'bio_perfil_vocal_senhor' ? 100 : 0;
    const bCrit = b.k === 'regra_comportamento' || b.k === 'bio_perfil_vocal_senhor' ? 100 : 0;
    return (aCrit + (a.w || 5)) - (bCrit + (b.w || 5)) || (a.t || 0) - (b.t || 0);
  });
  return pinned
    .slice(pinned.length - maxTotal)
    .sort((a, b) => (b.w || 5) - (a.w || 5) || (b.t || 0) - (a.t || 0));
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
    if (fs.existsSync(memoryFilePath)) {
      const raw = fs.readFileSync(memoryFilePath, 'utf-8');
      try {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.atoms)) {
          return { success: true, data: parsed, needMigration: false };
        } else {
          throw new Error('Estrutura inválida: propriedade "atoms" deve ser um array.');
        }
      } catch (parseErr: any) {
        const dir = path.dirname(memoryFilePath);
        const corruptPath = path.join(dir, `jarvis_memory.corrupt-${Date.now()}.json`);
        try {
          fs.renameSync(memoryFilePath, corruptPath);
          console.error(`[Memory IPC] Arquivo de memória corrompido! Movido para quarentena: ${corruptPath}`, parseErr?.message || parseErr);
        } catch (renameErr) {
          console.error('[Memory IPC] Falha ao mover arquivo de memória corrompido para quarentena:', renameErr);
        }
        return {
          success: true,
          data: null,
          needMigration: false,
          corrupted: true,
          error: parseErr?.message || 'JSON inválido',
        };
      }
    }
    return { success: true, data: null, needMigration: true };
  } catch (e: any) {
    console.warn('[Memory IPC] Erro ao carregar memória do disco:', e?.message || e);
    return { success: false, error: e?.message, data: null, needMigration: true };
  }
}

/**
 * Salva a memória no disco com escrita atômica via arquivo temporário (.tmp) e renameSync.
 * Impede truncamento ou corrupção caso o processo seja interrompido durante a escrita.
 */
export function saveMemoryToDisk(data: any, userDataDir?: string, injectSaveFailure?: boolean): MemorySaveResult {
  const memoryFilePath = getMemoryFilePath(userDataDir);
  const dir = path.dirname(memoryFilePath);
  const tempFilePath = path.join(dir, `jarvis_memory.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);

  try {
    const sanitizedData =
      data && Array.isArray(data.atoms)
        ? { ...data, atoms: enforceHardSsdAtomLimit(data.atoms, HARD_MAX_TOTAL_ATOMS) }
        : data;
    const content = JSON.stringify(sanitizedData, null, 2);
    // Simulação de interrupção abrupta no meio da escrita temporária para testes de resiliência
    if (injectSaveFailure) {
      fs.writeFileSync(tempFilePath, content.slice(0, 15), 'utf-8');
      throw new Error('Falha simulada durante escrita no arquivo temporário');
    }

    fs.writeFileSync(tempFilePath, content, 'utf-8');
    fs.renameSync(tempFilePath, memoryFilePath);
    return { success: true };
  } catch (e: any) {
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    } catch {}
    console.error('[Memory IPC] Erro ao salvar memória no disco:', e?.message || e);
    return { success: false, error: e?.message || 'Falha ao gravar jarvis_memory.json' };
  }
}
