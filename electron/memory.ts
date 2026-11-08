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
    const content = JSON.stringify(data, null, 2);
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
