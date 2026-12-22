/**
 * Cliente do Motor Sistema 1 para o Renderer (React / geminiStream.ts)
 * Faz a ponte via IPC para o Electron Main com fallback local resiliente.
 */
import {
  SystemOneEngine,
  ToolRouteDecision,
  SystemOneNoulResult,
  SystemOneChoiceResult,
  SystemOneScoreResult,
  ModelSelectionDecision,
  AmbientInterventionDecision,
} from '../../electron/systemOne';

class SystemOneClient {
  private localFallback = new SystemOneEngine();

  public async decideRoute(query: string, context?: any): Promise<ToolRouteDecision> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.systemOneDecide) {
      try {
        return await (window as any).electronAPI.systemOneDecide(query, context);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.decideToolRoute(query, context);
  }

  public async noul(state: string, question: string, threshold?: number): Promise<SystemOneNoulResult> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.systemOneNoul) {
      try {
        return await (window as any).electronAPI.systemOneNoul(state, question, threshold);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.noul(state, question, threshold);
  }

  public async choice<T extends string>(state: string, choices: T[]): Promise<SystemOneChoiceResult<T>> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.systemOneChoice) {
      try {
        return await (window as any).electronAPI.systemOneChoice(state, choices);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.choice(state, choices);
  }

  public async score(state: string, rubric: string): Promise<SystemOneScoreResult> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.systemOneScore) {
      try {
        return await (window as any).electronAPI.systemOneScore(state, rubric);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.score(state, rubric);
  }

  public async selectModel(query: string, contextHint?: string): Promise<ModelSelectionDecision> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.selectOptimalModel) {
      try {
        return await (window as any).electronAPI.selectOptimalModel(query, contextHint);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.selectOptimalModel(query, contextHint);
  }

  public selectVisionModel() {
    return this.localFallback.selectVisionModel();
  }

  public async evaluateAmbientIntervention(transcript: string): Promise<AmbientInterventionDecision> {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.evaluateAmbientIntervention) {
      try {
        return await (window as any).electronAPI.evaluateAmbientIntervention(transcript);
      } catch (err) {
        // Fallback local
      }
    }
    return this.localFallback.evaluateAmbientIntervention(transcript);
  }
}

export const systemOneClient = new SystemOneClient();
