import { vaults } from './vaults';
import { toolRegistry, ToolOutcome } from './toolRegistry';
import { workingMemory } from './workingMemory';
import { stripThinkBlocks } from './streamSplitter';

export type BackgroundTaskStatus = 'running' | 'paused' | 'completed' | 'failed';

export interface CompletedTaskStep {
  stepIndex: number;
  toolName: string;
  args: Record<string, any>;
  result: string;
  ok: boolean;
  timestamp: number;
}

export interface BackgroundTaskState {
  vault_id?:string;
  id: string;
  goal: string;
  completedSteps: CompletedTaskStep[];
  status: BackgroundTaskStatus;
  iteration: number;
  maxIterations: number;
  finalSummary?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ParsedTaskAction {
  toolName: string;
  args: Record<string, any>;
}

export type LlmStepGenerator = (
  prompt: string,
  state: Readonly<BackgroundTaskState>,
  signal: AbortSignal
) => Promise<string>;

export type ToolStepExecutor = (
  toolName: string,
  args: Record<string, any>,
  signal: AbortSignal,
  taskId: string
) => Promise<{ ok: boolean; message: string; errorCode?: string }>;

export interface StartBackgroundTaskOptions {
  taskId?: string;
  goal: string;
  initialSteps?: CompletedTaskStep[];
  maxIterations?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  llmStepGenerator?: LlmStepGenerator;
  toolExecutor?: ToolStepExecutor;
  speakCallback?: (text: string) => Promise<any>;
  silentCompletionTts?: boolean;
}

export const BACKGROUND_TASK_STORAGE_KEY = 'jarvis_background_task_state_v1';

/**
 * Extrator autônomo de tags <tool name="...">...</tool> e [[ACTION:...]]
 * para evitar dependência circular com geminiStream.ts
 */
export function parseTaskActionTags(rawText: string): {
  cleanText: string;
  actions: ParsedTaskAction[];
} {
  const withoutThink = stripThinkBlocks(rawText || '');
  const actions: ParsedTaskAction[] = [];

  // 1. Formato XML v2: <tool name="nome_tool">{"k":"v"}</tool>
  let clean = withoutThink.replace(
    /<tool\s+name=["']([a-zA-Z0-9_]+)["']\s*>([\s\S]*?)<\/tool>/gi,
    (_full, toolName, jsonBody) => {
      const name = String(toolName || '').trim();
      let parsedArgs: Record<string, any> = {};
      const bodyTrim = String(jsonBody || '').trim();
      if (bodyTrim) {
        try {
          parsedArgs = JSON.parse(bodyTrim);
        } catch {
          try {
            const sanitized = bodyTrim.replace(/\r?\n/g, '\\n');
            parsedArgs = JSON.parse(sanitized);
          } catch {}
        }
      }
      if (name) {
        actions.push({ toolName: name, args: parsedArgs });
      }
      return '';
    }
  );

  // 2. Formato legado: [[ACTION:tool_name, k:"v", n:1]]
  clean = clean.replace(/\[\[ACTION:([a-zA-Z0-9_]+)(?:,\s*([\s\S]*?))?\]\]/gi, (_full, toolName, rawParams) => {
    const name = String(toolName || '').trim();
    const args: Record<string, any> = {};
    if (rawParams) {
      const kvRegex = /([a-zA-Z0-9_]+)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,\]]+))/g;
      let m: RegExpExecArray | null;
      while ((m = kvRegex.exec(rawParams)) !== null) {
        const key = m[1];
        if (m[2] !== undefined) args[key] = m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n');
        else if (m[3] !== undefined) args[key] = m[3].replace(/\\'/g, "'").replace(/\\n/g, '\n');
        else if (m[4] !== undefined) {
          const rawVal = m[4].trim();
          if (rawVal === 'true') args[key] = true;
          else if (rawVal === 'false') args[key] = false;
          else if (!isNaN(Number(rawVal)) && rawVal !== '') args[key] = Number(rawVal);
          else args[key] = rawVal;
        }
      }
    }
    if (name) {
      actions.push({ toolName: name, args });
    }
    return '';
  });

  return {
    cleanText: clean.trim(),
    actions,
  };
}

function stableArgsSignature(toolName: string, args: Record<string, any>): string {
  const sortedKeys = Object.keys(args || {}).sort();
  const normObj: Record<string, any> = {};
  for (const k of sortedKeys) {
    normObj[k] = args[k];
  }
  return `${toolName.toLowerCase().trim()}::${JSON.stringify(normObj)}`;
}

export class BackgroundTaskRunnerService {
  private activeControllers = new Map<string, AbortController>();
  private tasks = new Map<string, BackgroundTaskState>();
  private lastTaskId: string | null = null;
  private stateListeners = new Set<() => void>();
  private completionListeners = new Set<(state: BackgroundTaskState) => void>();
  private executingDirectStepTaskIds = new Set<string>();

  private defaultLlmGenerator?: LlmStepGenerator;
  private defaultSpeakCallback?: (text: string) => Promise<any>;
  private customActionExtractor?: (text: string) => { cleanText: string; actions: ParsedTaskAction[] };

  constructor() {
    this.loadPersistedState();

    // Hook automático no ToolRegistry: salva checkpoint em localStorage e workingMemory
    // a cada ferramenta executada vinculada a uma tarefa ativa
    toolRegistry.onToolExecuted(({ toolName, args, outcome, context }) => {
      const targetId = context.backgroundTaskId || this.getActiveRunningTaskId();
      if (!targetId) return;
      if (this.executingDirectStepTaskIds.has(targetId)) {
        // Será gravado de forma atômica pelo próprio loop com dedupe
        return;
      }
      const task = this.tasks.get(targetId);
      if (!task || task.status !== 'running') return;

      this.appendStepAndCheckpoint(task, {
        toolName,
        args,
        result: outcome.message,
        ok: outcome.ok,
      });
    });
  }

  public configureDefaults(defaults: {
    llmStepGenerator?: LlmStepGenerator;
    speakCallback?: (text: string) => Promise<any>;
    actionExtractor?: (text: string) => { cleanText: string; actions: ParsedTaskAction[] };
  }) {
    if (defaults.llmStepGenerator) this.defaultLlmGenerator = defaults.llmStepGenerator;
    if (defaults.speakCallback) this.defaultSpeakCallback = defaults.speakCallback;
    if (defaults.actionExtractor) this.customActionExtractor = defaults.actionExtractor;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  public onTaskCompleted = (listener: (state: BackgroundTaskState) => void): (() => void) => {
    this.completionListeners.add(listener);
    return () => {
      this.completionListeners.delete(listener);
    };
  };

  public get hasRunningTasks(): boolean {
    for (const t of this.tasks.values()) {
      if (t.status === 'running' && this.activeControllers.has(t.id)) {
        return true;
      }
    }
    return false;
  }

  public getHasRunningTasks = (): boolean => {
    return this.hasRunningTasks;
  };

  private getActiveRunningTaskId(): string | null {
    for (const [id, t] of this.tasks.entries()) {
      if (t.status === 'running' && this.activeControllers.has(id)) {
        return id;
      }
    }
    return null;
  }

  private notifyStateChange() {
    for (const listener of this.stateListeners) {
      try {
        listener();
      } catch {}
    }
  }

  private storageKey(id = vaults.active.vault_id) {
    return BACKGROUND_TASK_STORAGE_KEY + (id === 'owner' ? '' : '.' + id);
  }

  private persistState(state: BackgroundTaskState) {
    if ((state.vault_id ?? 'owner') !== vaults.active.vault_id || vaults.active === vaults.guest) return;
    this.tasks.set(state.id, state);
    this.lastTaskId = state.id;

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.storageKey(), JSON.stringify(state));
      }
    } catch {}

    // Sincroniza resumo em workingMemory.ts
    const stepSummary = state.completedSteps
      .map((s, idx) => `${idx + 1}. ${s.toolName}: ${s.result.slice(0, 120)}`)
      .join(' | ');

    workingMemory.syncBackgroundTaskSummary({
      id: state.id,
      goal: state.goal,
      status: state.status,
      completedStepsCount: state.completedSteps.length,
      summary: state.finalSummary || stepSummary || 'Iniciando execução em segundo plano',
      timestamp: Date.now(),
    });

    this.notifyStateChange();
  }

  public loadPersistedState(): BackgroundTaskState | null {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.storageKey());
        if (raw) {
          const parsed = JSON.parse(raw) as BackgroundTaskState;
          if (parsed && parsed.id && parsed.goal && Array.isArray(parsed.completedSteps)) {
            // Se ficou 'running' de uma sessão encerrada sem controller vivo, converte para 'paused' para retomada segura
            if (parsed.status === 'running' && !this.activeControllers.has(parsed.id)) {
              parsed.status = 'paused';
            }
            this.tasks.set(parsed.id, parsed);
            this.lastTaskId = parsed.id;
            return parsed;
          }
        }
      }
    } catch {}
    if (this.lastTaskId && this.tasks.has(this.lastTaskId) && (this.tasks.get(this.lastTaskId)?.vault_id ?? 'owner') === vaults.active.vault_id) {
      return this.tasks.get(this.lastTaskId)!;
    }
    return null;
  }

  public getLastTaskState(): BackgroundTaskState | null {
    if (this.lastTaskId && this.tasks.has(this.lastTaskId) && (this.tasks.get(this.lastTaskId)?.vault_id ?? 'owner') === vaults.active.vault_id) {
      return this.tasks.get(this.lastTaskId)!;
    }
    return this.loadPersistedState();
  }

  /**
   * Retorna tarefa recente em estado 'paused' ou 'failed' com checkpoint válido para retomada
   */
  public getRecentIncompleteTask(maxAgeMs = 60 * 60 * 1000): BackgroundTaskState | null {
    const state = this.getLastTaskState();
    if (!state) return null;
    if (state.status !== 'paused' && state.status !== 'failed') return null;
    if (Date.now() - state.updatedAt > maxAgeMs) return null;
    return state;
  }

  /**
   * Constrói bloco [TAREFA INCOMPLETA COM CHECKPOINT] para injeção no System Prompt
   */
  public buildCheckpointPromptBlock(maxAgeMs = 60 * 60 * 1000): string {
    const incomplete = this.getRecentIncompleteTask(maxAgeMs);
    if (!incomplete) return '';

    const stepsLines =
      incomplete.completedSteps.length > 0
        ? incomplete.completedSteps
            .map(
              (s, i) =>
                `  ${i + 1}. ${s.toolName}(${JSON.stringify(s.args)}) -> ${s.ok ? 'OK' : 'ERRO'}: ${s.result.slice(0, 220)}`
            )
            .join('\n')
        : '  (Nenhum passo de ferramenta concluído ainda)';

    return (
      `[TAREFA INCOMPLETA COM CHECKPOINT]:\n` +
      `Objetivo: "${incomplete.goal}"\n` +
      `Status: ${incomplete.status}${incomplete.error ? ` (motivo: ${incomplete.error})` : ''}\n` +
      `Passos já concluídos (completedSteps):\n${stepsLines}\n` +
      `INSTRUÇÃO DE RETOMADA: Quando o Senhor pedir "continue", "continuar", "retome" ou "prossiga", retome EXCLUSIVAMENTE dos passos faltantes a partir deste checkpoint, aproveitando os resultados acima sem reexecutar ferramentas já concluídas.`
    );
  }

  private appendStepAndCheckpoint(
    state: BackgroundTaskState,
    step: { toolName: string; args: Record<string, any>; result: string; ok: boolean }
  ): CompletedTaskStep {
    const entry: CompletedTaskStep = {
      stepIndex: state.completedSteps.length + 1,
      toolName: step.toolName,
      args: step.args,
      result: step.result,
      ok: step.ok,
      timestamp: Date.now(),
    };
    state.completedSteps.push(entry);
    state.updatedAt = Date.now();
    this.persistState(state);
    return entry;
  }

  private buildIterationPrompt(state: BackgroundTaskState): string {
    const completedDesc =
      state.completedSteps.length > 0
        ? state.completedSteps
            .map(
              (s, i) =>
                `Passo ${i + 1} [CONCLUÍDO - NÃO REPETIR]: ${s.toolName}(${JSON.stringify(s.args)})\nResultado: ${s.result}`
            )
            .join('\n\n')
        : 'Nenhuma ferramenta executada ainda.';

    return (
      `[MODO AGENTE EM SEGUNDO PLANO — ITERAÇÃO ${state.iteration}/${state.maxIterations}]\n` +
      `Objetivo do Senhor: "${state.goal}"\n\n` +
      `[CHECKPOINT DE PASSOS JÁ EXECUTADOS]:\n${completedDesc}\n\n` +
      `INSTRUÇÃO: Analise o objetivo e os passos já concluídos acima. ` +
      `NUNCA repita uma ferramenta com os mesmos argumentos já executados no checkpoint. ` +
      `Se ainda faltar executar uma ferramenta para concluir o objetivo, emita APENAS a próxima tag <tool name="nome">{"arg":"valor"}</tool>. ` +
      `Se todos os passos necessários já foram concluídos, entregue imediatamente a resposta final consolidada e elegante ao Senhor, sem novas tags de ferramenta.`
    );
  }

  /**
   * Cancela explicitamente uma tarefa em segundo plano (única forma de interrompê-la;
   * stopCurrent() de barge-in vocal NÃO chama este método).
   */
  public cancelTask(taskId?: string, reason = 'Cancelado explicitamente pelo Senhor'): boolean {
    const targetId = taskId || this.getActiveRunningTaskId();
    if (!targetId) return false;

    const ctrl = this.activeControllers.get(targetId);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(targetId);
    }

    const state = this.tasks.get(targetId);
    if (state && state.status === 'running') {
      state.status = 'paused';
      state.error = reason;
      state.updatedAt = Date.now();
      this.persistState(state);
    } else {
      this.notifyStateChange();
    }
    return true;
  }

  public cancelAllTasks(reason = 'Cancelado explicitamente pelo Senhor'): number {
    let count = 0;
    for (const id of Array.from(this.activeControllers.keys())) {
      if (this.cancelTask(id, reason)) count++;
    }
    return count;
  }

  public clearCheckpoint() {
    this.cancelAllTasks('Checkpoint limpo');
    this.tasks.clear();
    this.lastTaskId = null;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(this.storageKey());
      }
    } catch {}
    workingMemory.syncBackgroundTaskSummary(null);
    this.notifyStateChange();
  }

  /**
   * Inicia (ou retoma) uma tarefa multi-step em segundo plano com até 10 iterações ReAct,
   * auto-retry de LLM (até 2 tentativas com backoff de 1.5s) e checkpoint passo a passo.
   */
  public async startTask(options: StartBackgroundTaskOptions): Promise<BackgroundTaskState> {
    const maxIterations = Math.min(10, Math.max(1, options.maxIterations ?? 10));
    const maxRetries = options.maxRetries ?? 2;
    const retryDelayMs = options.retryDelayMs ?? 1500;
    const id = options.taskId || `bgtask_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const bgController = new AbortController();
    this.activeControllers.set(id, bgController);

    const state: BackgroundTaskState = {
      vault_id:vaults.active.vault_id,
      id,
      goal: options.goal,
      completedSteps: options.initialSteps ? options.initialSteps.map((s, idx) => ({ ...s, stepIndex: idx + 1 })) : [],
      status: 'running',
      iteration: 0,
      maxIterations,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.persistState(state);

    const llmGen = options.llmStepGenerator || this.defaultLlmGenerator;
    const speakFn = options.speakCallback || this.defaultSpeakCallback;
    const extractor = this.customActionExtractor || parseTaskActionTags;

    if (!llmGen) {
      this.activeControllers.delete(id);
      state.status = 'failed';
      state.error = 'Gerador LLM de segundo plano não configurado.';
      state.updatedAt = Date.now();
      this.persistState(state);
      return state;
    }

    const executedSignatures = new Set<string>(
      state.completedSteps.map((s) => stableArgsSignature(s.toolName, s.args))
    );

    try {
      for (let iter = 1; iter <= maxIterations; iter++) {
        if (bgController.signal.aborted) {
          state.status = 'paused';
          state.updatedAt = Date.now();
          this.persistState(state);
          return state;
        }

        state.iteration = iter;
        this.persistState(state);

        // Auto-retry: até 2 tentativas adicionais (total 1 + maxRetries) com backoff de 1.5s
        let rawLlmOutput = '';
        let llmSuccess = false;
        let lastLlmErr: any = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (bgController.signal.aborted) break;
          try {
            if (attempt > 0) {
              console.warn(
                `[BackgroundTaskRunner] Oscilação no LLM na tarefa ${id} (tentativa ${attempt}/${maxRetries}). Retomando do checkpoint (${state.completedSteps.length} passos salvos) após ${retryDelayMs}ms...`
              );
              await new Promise<void>((resolve) => {
                const t = setTimeout(resolve, retryDelayMs);
                bgController.signal.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(t);
                    resolve();
                  },
                  { once: true }
                );
              });
              if (bgController.signal.aborted) break;
            }

            const iterPrompt = this.buildIterationPrompt(state);
            rawLlmOutput = await llmGen(iterPrompt, state, bgController.signal);
            llmSuccess = true;
            break;
          } catch (err: any) {
            lastLlmErr = err;
          }
        }

        if (bgController.signal.aborted) {
          state.status = 'paused';
          state.updatedAt = Date.now();
          this.persistState(state);
          return state;
        }

        if (!llmSuccess) {
          state.status = 'failed';
          state.error = lastLlmErr?.message || String(lastLlmErr || 'Falha de comunicação com o modelo.');
          state.updatedAt = Date.now();
          this.persistState(state);
          return state;
        }

        const parsed = extractor(stripThinkBlocks(rawLlmOutput));
        const newActions = parsed.actions.filter(
          (act) => !executedSignatures.has(stableArgsSignature(act.toolName, act.args))
        );

        // Se não há novas ferramentas a executar, a tarefa chegou à síntese final
        if (newActions.length === 0) {
          state.finalSummary =
            parsed.cleanText.trim() ||
            (state.completedSteps.length > 0
              ? `Concluí a tarefa em segundo plano com ${state.completedSteps.length} etapa(s), senhor.`
              : 'Tarefa em segundo plano concluída, senhor.');
          state.status = 'completed';
          state.error = undefined;
          state.updatedAt = Date.now();
          this.activeControllers.delete(id);
          this.persistState(state);
          await this.emitCompletion(state, speakFn, options.silentCompletionTts);
          return state;
        }

        // Executa cada ferramenta nova e grava checkpoint imediato após CADA tool
        for (const act of newActions) {
          if (bgController.signal.aborted) {
            state.status = 'paused';
            state.updatedAt = Date.now();
            this.persistState(state);
            return state;
          }

          const sig = stableArgsSignature(act.toolName, act.args);
          if (executedSignatures.has(sig)) {
            continue;
          }

          let outcome: { ok: boolean; message: string; errorCode?: string };
          this.executingDirectStepTaskIds.add(id);
          try {
            if (options.toolExecutor) {
              outcome = await options.toolExecutor(act.toolName, act.args, bgController.signal, id);
            } else {
              const regOutcome: ToolOutcome = await toolRegistry.execute(act.toolName, act.args, {
                origin: 'model',
                currentQuery: state.goal,
                backgroundTaskId: id,
              });
              outcome = {
                ok: regOutcome.ok,
                message: regOutcome.message,
                errorCode: regOutcome.errorCode,
              };
            }
          } finally {
            this.executingDirectStepTaskIds.delete(id);
          }

          if (outcome.errorCode === 'CONFIRMATION_REQUIRED') {
            state.status = 'paused';
            state.error = outcome.message;
            state.updatedAt = Date.now();
            this.activeControllers.delete(id);
            this.persistState(state);
            return state;
          }

          executedSignatures.add(sig);
          this.appendStepAndCheckpoint(state, {
            toolName: act.toolName,
            args: act.args,
            result: outcome.message,
            ok: outcome.ok,
          });
        }
      }

      // Atingiu limite máximo de 10 iterações com passos concluídos
      state.finalSummary =
        state.finalSummary ||
        `Concluí as etapas da tarefa "${state.goal}" (${state.completedSteps.length} passo(s) executados), senhor.`;
      state.status = 'completed';
      state.updatedAt = Date.now();
      this.activeControllers.delete(id);
      this.persistState(state);
      await this.emitCompletion(state, speakFn, options.silentCompletionTts);
      return state;
    } finally {
      this.activeControllers.delete(id);
      this.executingDirectStepTaskIds.delete(id);
      this.notifyStateChange();
    }
  }

  /**
   * Retoma a tarefa pausada ou falha mais recente exatamente a partir de completedSteps,
   * sem reexecutar nenhuma ferramenta já concluída anteriormente.
   */
  public async resumeTask(
    overrides?: Partial<Omit<StartBackgroundTaskOptions, 'goal' | 'initialSteps'>> & { taskId?: string }
  ): Promise<BackgroundTaskState | null> {
    const target =
      (overrides?.taskId ? this.tasks.get(overrides.taskId) : null) ||
      this.getRecentIncompleteTask() ||
      this.loadPersistedState();

    if (!target || (target.vault_id ?? 'owner') !== vaults.active.vault_id || (target.status !== 'paused' && target.status !== 'failed')) {
      return null;
    }

    return this.startTask({
      ...overrides,
      taskId: target.id,
      goal: target.goal,
      initialSteps: [...target.completedSteps],
    });
  }

  private async emitCompletion(
    state: BackgroundTaskState,
    speakFn?: (text: string) => Promise<any>,
    silentCompletionTts?: boolean
  ) {
    if ((state.vault_id ?? 'owner') !== vaults.active.vault_id) return;
    for (const listener of this.completionListeners) {
      try {
        listener(state);
      } catch {}
    }

    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('jarvis:background-task-completed', {
            detail: state,
          })
        );
      }
    } catch {}

    if (!silentCompletionTts && speakFn && state.finalSummary) {
      try {
        await speakFn(state.finalSummary);
      } catch (err) {
        console.warn('[BackgroundTaskRunner] Aviso ao falar entrega final em 2º plano:', err);
      }
    }
  }
}

export const backgroundTaskRunner = new BackgroundTaskRunnerService();
