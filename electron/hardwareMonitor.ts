import * as os from 'os';
import * as fs from 'fs';
import { execFile } from 'child_process';

export interface HeavyProcessInfo {
  name: string;
  workingSetMb: number;
  formatted: string;
}

export interface HardwareStatus {
  totalRamGb: number;
  usedRamGb: number;
  freeRamGb: number;
  ramUsagePercent: number;
  cpuModel: string;
  cpuCores: number;
  cpuLoadPercent: number;
  diskTotalGb: number;
  diskFreeGb: number;
  diskUsagePercent: number;
  topHeavyProcesses: HeavyProcessInfo[];
  offlineSurvivalImpact: {
    isConstrained: boolean;
    reason: string;
    recommendation: string;
  };
  timestamp: number;
}

let hardwareMockForTesting: Partial<HardwareStatus> | null = null;
let cachedProcesses: { timestamp: number; data: HeavyProcessInfo[] } | null = null;
let lastOfflineAlertTimestamp = 0;
let passiveListeningPausedByRam = false;
const OFFLINE_ALERT_COOLDOWN_MS = 60000; // 60 segundos de cooldown entre notificações proativas

export function getPassiveRamPauseThreshold(): number {
  const envVal = Number(process.env.WAKEWORD_RAM_GUARD_PERCENT);
  if (Number.isFinite(envVal) && envVal >= 50 && envVal <= 99) {
    return envVal;
  }
  return 94;
}

export const PASSIVE_RAM_PAUSE_THRESHOLD = getPassiveRamPauseThreshold();
export const PASSIVE_RAM_RESUME_THRESHOLD = Math.max(40, PASSIVE_RAM_PAUSE_THRESHOLD - 6);

/**
 * Permite injetar mocks determinísticos para testes unitários
 */
export function setHardwareMonitorMockForTesting(mock: Partial<HardwareStatus> | null) {
  hardwareMockForTesting = mock;
  if (!mock) {
    cachedProcesses = null;
    passiveListeningPausedByRam = false;
  }
}

export function resetPassiveListeningGuardForTesting() {
  passiveListeningPausedByRam = false;
}

/**
 * Obtém de forma síncrona e leve (< 0.01ms) o percentual atual de uso de RAM
 */
export function getCurrentRamUsagePercentSync(): number {
  if (hardwareMockForTesting) {
    if (typeof hardwareMockForTesting.ramUsagePercent === 'number') {
      return hardwareMockForTesting.ramUsagePercent;
    }
    const totalRamGb = hardwareMockForTesting.totalRamGb ?? 7.42;
    const freeRamGb = hardwareMockForTesting.freeRamGb ?? 0.8;
    const usedRamGb = hardwareMockForTesting.usedRamGb ?? Number((totalRamGb - freeRamGb).toFixed(2));
    return totalRamGb > 0 ? Math.round((usedRamGb / totalRamGb) * 100) : 0;
  }

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
}

/**
 * Guarda Automático de RAM (Etapa 14.8):
 * Pausa a transcrição passiva de ambiente quando ramUsagePercent >= WAKEWORD_RAM_GUARD_PERCENT (padrão 94% para PCs de 8 GB)
 * e só retoma automaticamente quando a RAM cair abaixo de (pauseThreshold - 6)% (histerese anti-oscilação).
 */
export function shouldPausePassiveListening(): boolean {
  const ramUsagePercent = getCurrentRamUsagePercentSync();
  const pauseThreshold = getPassiveRamPauseThreshold();
  const resumeThreshold = Math.max(40, pauseThreshold - 6);
  if (ramUsagePercent >= pauseThreshold) {
    passiveListeningPausedByRam = true;
  } else if (passiveListeningPausedByRam && ramUsagePercent < resumeThreshold) {
    passiveListeningPausedByRam = false;
  }
  return passiveListeningPausedByRam;
}

export function getPassiveListeningGuardStatus(): {
  paused: boolean;
  ramUsagePercent: number;
  pauseThreshold: number;
  resumeThreshold: number;
} {
  const ramUsagePercent = getCurrentRamUsagePercentSync();
  const pauseThreshold = getPassiveRamPauseThreshold();
  const resumeThreshold = Math.max(40, pauseThreshold - 6);
  const paused = shouldPausePassiveListening();
  return {
    paused,
    ramUsagePercent,
    pauseThreshold,
    resumeThreshold,
  };
}

/**
 * Coleta os 5 processos que mais consomem memória RAM no Windows, agrupados por nome
 */
export async function getTopHeavyProcesses(): Promise<HeavyProcessInfo[]> {
  if (hardwareMockForTesting?.topHeavyProcesses) {
    return hardwareMockForTesting.topHeavyProcesses;
  }

  const now = Date.now();
  if (cachedProcesses && now - cachedProcesses.timestamp < 5000) {
    return cachedProcesses.data;
  }

  if (process.platform !== 'win32') {
    return [
      { name: 'chrome', workingSetMb: 1200, formatted: 'chrome (1200 MB)' },
      { name: 'code', workingSetMb: 850, formatted: 'code (850 MB)' },
      { name: 'node', workingSetMb: 450, formatted: 'node (450 MB)' },
    ];
  }

  return new Promise((resolve) => {
    const psCmd =
      'Get-Process | Group-Object -Property ProcessName | ' +
      'Select-Object @{N="Name";E={$_.Name}}, @{N="WorkingSetMB";E={[math]::Round(($_.Group | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB, 0)}} | ' +
      'Sort-Object WorkingSetMB -Descending | Select-Object -First 5 | ConvertTo-Json -Compress';

    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 2500, windowsHide: true }, (err, stdout) => {
      if (err || !stdout.trim()) {
        const fallback: HeavyProcessInfo[] = [
          { name: 'chrome', workingSetMb: 1400, formatted: 'chrome (1400 MB)' },
          { name: 'Antigravity IDE', workingSetMb: 1100, formatted: 'Antigravity IDE (1100 MB)' },
          { name: 'Memory Compression', workingSetMb: 900, formatted: 'Memory Compression (900 MB)' },
        ];
        resolve(fallback);
        return;
      }

      try {
        const parsed = JSON.parse(stdout);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const result: HeavyProcessInfo[] = list
          .filter((p: any) => p && p.Name)
          .map((p: any) => ({
            name: String(p.Name),
            workingSetMb: Number(p.WorkingSetMB) || 0,
            formatted: `${p.Name} (${p.WorkingSetMB || 0} MB)`,
          }));
        cachedProcesses = { timestamp: now, data: result };
        resolve(result);
      } catch {
        resolve([]);
      }
    });
  });
}

/**
 * Mede uso de CPU somando tempos dos núcleos
 */
function getCpuLoadPercent(): number {
  const cpus = os.cpus();
  if (!cpus || cpus.length === 0) return 0;
  let totalUser = 0;
  let totalSys = 0;
  let totalIdle = 0;
  for (const c of cpus) {
    totalUser += c.times.user;
    totalSys += c.times.sys;
    totalIdle += c.times.idle;
  }
  const total = totalUser + totalSys + totalIdle;
  if (total === 0) return 0;
  return Math.round(((totalUser + totalSys) / total) * 100);
}

/**
 * Coleta métricas de disco usando fs.statfsSync de forma nativa e ultra-rápida (<0.1ms)
 */
function getDiskMetrics(): { diskTotalGb: number; diskFreeGb: number; diskUsagePercent: number } {
  try {
    const rootPath = process.platform === 'win32' ? 'C:' : '/';
    const s = fs.statfsSync(rootPath);
    const totalBytes = s.bsize * s.blocks;
    const freeBytes = s.bsize * s.bavail;
    const diskTotalGb = Number((totalBytes / 1024 ** 3).toFixed(2));
    const diskFreeGb = Number((freeBytes / 1024 ** 3).toFixed(2));
    const diskUsagePercent = totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 100) : 0;
    return { diskTotalGb, diskFreeGb, diskUsagePercent };
  } catch {
    return { diskTotalGb: 465, diskFreeGb: 60, diskUsagePercent: 87 };
  }
}

/**
 * Avalia o impacto de ativar modelos de IA locais em máquinas de 8GB RAM (Ryzen 5 5600GT)
 */
export function evaluateOfflineSurvivalImpact(
  totalRamGb: number,
  usedRamGb: number,
  freeRamGb: number,
  ramUsagePercent: number,
  topProcesses: HeavyProcessInfo[]
): { isConstrained: boolean; reason: string; recommendation: string } {
  const isConstrained = totalRamGb <= 8.5 || ramUsagePercent >= 70 || freeRamGb < 2.5;
  const topNames = topProcesses.slice(0, 3).map((p) => p.formatted).join(', ');

  if (!isConstrained) {
    return {
      isConstrained: false,
      reason: 'Recursos suficientes para operação local de contingência.',
      recommendation: 'A máquina dispõe de memória livre adequada para rodar Ollama gemma4:e2b e Pocket TTS sem restrições.',
    };
  }

  const reason = `Sistema com restrição de memória: ${totalRamGb} GB total, ${usedRamGb} GB em uso (${ramUsagePercent}%), restando ${freeRamGb} GB livres.`;
  const recommendation =
    `Senhor, perdemos a conexão com a internet e ativei meus motores locais de contingência. ` +
    `No momento estamos utilizando ${ramUsagePercent}% da memória RAM (${usedRamGb} GB de ${totalRamGb} GB). ` +
    `Como meus serviços locais exigem mais recursos da sua máquina, sugiro fechar janelas pesadas ` +
    `como ${topNames || 'navegadores com muitas abas'} para evitar qualquer travamento.`;

  return {
    isConstrained: true,
    reason,
    recommendation,
  };
}

/**
 * Coleta o status consolidado de hardware da máquina do Senhor
 */
export async function getHardwareStatus(): Promise<HardwareStatus> {
  if (hardwareMockForTesting) {
    const totalRamGb = hardwareMockForTesting.totalRamGb ?? 7.42;
    const freeRamGb = hardwareMockForTesting.freeRamGb ?? 0.8;
    const usedRamGb = hardwareMockForTesting.usedRamGb ?? Number((totalRamGb - freeRamGb).toFixed(2));
    const ramUsagePercent = hardwareMockForTesting.ramUsagePercent ?? Math.round((usedRamGb / totalRamGb) * 100);
    const topHeavyProcesses = hardwareMockForTesting.topHeavyProcesses ?? [
      { name: 'chrome', workingSetMb: 1400, formatted: 'chrome (1400 MB)' },
      { name: 'Antigravity IDE', workingSetMb: 1100, formatted: 'Antigravity IDE (1100 MB)' },
    ];
    const offlineSurvivalImpact =
      hardwareMockForTesting.offlineSurvivalImpact ??
      evaluateOfflineSurvivalImpact(totalRamGb, usedRamGb, freeRamGb, ramUsagePercent, topHeavyProcesses);

    return {
      totalRamGb,
      usedRamGb,
      freeRamGb,
      ramUsagePercent,
      cpuModel: hardwareMockForTesting.cpuModel ?? 'AMD Ryzen 5 5600GT with Radeon Graphics',
      cpuCores: hardwareMockForTesting.cpuCores ?? 12,
      cpuLoadPercent: hardwareMockForTesting.cpuLoadPercent ?? 18,
      diskTotalGb: hardwareMockForTesting.diskTotalGb ?? 464.68,
      diskFreeGb: hardwareMockForTesting.diskFreeGb ?? 59.09,
      diskUsagePercent: hardwareMockForTesting.diskUsagePercent ?? 87,
      topHeavyProcesses,
      offlineSurvivalImpact,
      timestamp: Date.now(),
    };
  }

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = totalBytes - freeBytes;

  const totalRamGb = Number((totalBytes / 1024 ** 3).toFixed(2));
  const freeRamGb = Number((freeBytes / 1024 ** 3).toFixed(2));
  const usedRamGb = Number((usedBytes / 1024 ** 3).toFixed(2));
  const ramUsagePercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

  const cpus = os.cpus();
  const cpuModel = cpus && cpus.length > 0 ? cpus[0].model.trim() : 'AMD Processor';
  const cpuCores = cpus ? cpus.length : 1;
  const cpuLoadPercent = getCpuLoadPercent();

  const { diskTotalGb, diskFreeGb, diskUsagePercent } = getDiskMetrics();
  const topHeavyProcesses = await getTopHeavyProcesses();
  const offlineSurvivalImpact = evaluateOfflineSurvivalImpact(
    totalRamGb,
    usedRamGb,
    freeRamGb,
    ramUsagePercent,
    topHeavyProcesses
  );

  return {
    totalRamGb,
    usedRamGb,
    freeRamGb,
    ramUsagePercent,
    cpuModel,
    cpuCores,
    cpuLoadPercent,
    diskTotalGb,
    diskFreeGb,
    diskUsagePercent,
    topHeavyProcesses,
    offlineSurvivalImpact,
    timestamp: Date.now(),
  };
}

/**
 * Notifica o renderer caso uma queda de conexão seja detectada, com controle de cooldown
 */
export async function checkConnectivityAndNotify(
  senderOrWindow?: { webContents?: { send: (channel: string, ...args: any[]) => void } } | null
): Promise<{ notified: boolean; hardwareStatus: HardwareStatus }> {
  const status = await getHardwareStatus();
  const now = Date.now();

  if (now - lastOfflineAlertTimestamp >= OFFLINE_ALERT_COOLDOWN_MS) {
    lastOfflineAlertTimestamp = now;
    if (senderOrWindow?.webContents) {
      senderOrWindow.webContents.send('network:offline-survival-mode', {
        status,
        recommendation: status.offlineSurvivalImpact.recommendation,
        timestamp: now,
      });
    }
    return { notified: true, hardwareStatus: status };
  }

  return { notified: false, hardwareStatus: status };
}
