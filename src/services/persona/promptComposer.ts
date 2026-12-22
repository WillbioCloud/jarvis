import { PromptModule, PersonaOptions, PromptBudgetReport } from './types.js';
import { identityModule } from './identity.js';
import { speechStyleModule } from './speechStyle.js';
import { actionPolicyModule } from './actionPolicy.js';
import { uncertaintyPolicyModule } from './uncertaintyPolicy.js';
import { securityPolicyModule } from './securityPolicy.js';
import { notesPolicyModule } from './notesPolicy.js';
import { devModeModule } from './devMode.js';
import { limitsPolicyModule } from './limitsPolicy.js';
import { toolRegistry } from '../toolRegistry.js';
import { backgroundTaskRunner } from '../backgroundTaskRunner.js';

export class PromptComposer {
  private static instance: PromptComposer;
  private staticModules: PromptModule[] = [
    identityModule,
    securityPolicyModule,
    speechStyleModule,
    actionPolicyModule,
    uncertaintyPolicyModule,
    limitsPolicyModule,
    notesPolicyModule,
    devModeModule,
  ];

  public static getInstance(): PromptComposer {
    if (!PromptComposer.instance) {
      PromptComposer.instance = new PromptComposer();
    }
    return PromptComposer.instance;
  }

  /**
   * Retorna os módulos estáticos registrados
   */
  public getModules(): PromptModule[] {
    return [...this.staticModules];
  }

  public buildGreetingRule(isSessionStart: boolean, continuing: boolean) {
    if (isSessionStart) return 'Abertura do aplicativo. Siga apenas a preferência de início configurada e os dados fornecidos.';
    return continuing
      ? 'Conversa em andamento. Continue do ponto atual, responda diretamente e dê prioridade à correção mais recente. Se faltar contexto, peça esclarecimento.'
      : 'Responda ao pedido atual. Cumprimente naturalmente se o usuário iniciar uma conversa social.';
  }

  /**
   * Constrói o bloco de capacidades de ferramentas a partir do ToolRegistry
   */
  public buildCapabilitiesBlock(): string {
    const registryCapabilities = toolRegistry.generateCapabilitiesPrompt();
    const tagOverview =
      'FERRAMENTAS E PROTOCOLO DE AÇÃO: Você é um agente com acesso a ferramentas reais no computador do Senhor. ' +
      'Para acionar ferramentas, emita a tag no formato v2: <tool name="nome_da_ferramenta">{"chave":"valor"}</tool> ' +
      'ou no formato: [[ACTION:nome_da_ferramenta, chave:"valor"]]. ' +
      'As ferramentas só devem ser invocadas quando estritamente necessárias para atender ao pedido do Senhor. ' +
      "NUNCA use placeholders fictícios (como 'nome', 'url', 'termo'); utilize sempre dados reais da interação.";

    return `${tagOverview}\n\n${registryCapabilities}`;
  }

  /**
   * Compõe o System Prompt completo com relatório detalhado de orçamento
   */
  public compose(options: PersonaOptions = {}): { prompt: string; report: PromptBudgetReport } {
    const userText = options.userText || '';
    const now = new Date();
    const currentHour = now.getHours();
    const currentTimeStr = options.currentTimeStr || now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const currentDateStr = options.currentDateStr || now.toLocaleDateString('pt-BR');

    const periodDescription = options.periodDescription || (currentHour < 6 ? 'madrugada' :
      currentHour < 12 ? 'manhã' : currentHour < 18 ? 'tarde' : 'noite');

    const isSessionStart = options.isSessionStart ?? userText.trim().startsWith('[SISTEMA: INÍCIO DE SESSÃO]');
    const greetingRule = this.buildGreetingRule(isSessionStart, Boolean(options.continuing));

    // 1. Módulos Estáticos
    const moduleBreakdown: Record<string, { chars: number; budget: number; priority: number }> = {};
    const staticRendered: string[] = [];

    for (const mod of this.staticModules) {
      const rendered = mod.render(options);
      moduleBreakdown[mod.id] = {
        chars: rendered.length,
        budget: mod.maxBudgetChars,
        priority: mod.priority,
      };
      staticRendered.push(rendered);
    }

    const staticSection = staticRendered.join('\n\n');
    const staticChars = staticSection.length;

    // 2. Módulo de Ferramentas / Capacidades
    const capabilities = options.customCapabilities || this.buildCapabilitiesBlock();
    moduleBreakdown['capabilities'] = {
      chars: capabilities.length,
      budget: 3500,
      priority: 2,
    };
    const toolsChars = capabilities.length;

    // 3. Regras Operacionais e Comportamentais
    const operationalRules = [
      greetingRule,
      'HORÁRIOS: use os valores exatos do horário local do sistema.',
      'DIAGNÓSTICO E LOGS: Quando o Senhor questionar sobre erros, falhas do sistema, status operacional ou logs, acione diagnose_last_failure, runtime_status ou read_logs. Responda em 1 ou 2 frases elegantes com a causa provável e a solução.',
      'Use list_directory para listagens e search_files para busca por nome apenas no painel local. Não use read_file para abrir um aplicativo ou localizar arquivos. run_shell_command está desativado. Nunca simule um resultado ou envio.',
      'CONSULTAS E PESQUISAS: Quando houver [RESULTADO DA AÇÃO DO SISTEMA], os dados JÁ foram obtidos. Entregue os fatos diretamente na mesma resposta em 1 a 2 frases. NUNCA diga "vou consultar" ou "estou pesquisando".',
      'IMAGENS: Ao pedir fotos ou imagens de algo visual, use [[ACTION:search_images, query:"termo", count:6]]. O painel abrirá ao lado do Orbe. Informe o resultado brevemente.',
      'MEMÓRIA: Use os fatos em [CONTEXTO DA MEMÓRIA]. Grave novos fatos com save_memory apenas quando o Senhor pedir explicitamente para lembrar/anotar.',
      'SPOTIFY: Controle reprodução apenas quando solicitado pelo Senhor.',
      options.textOnly ? '' : 'Na voz, explique o conceito sem recitar código. Ofereça salvá-lo nas Notas se for extenso.',
      options.rule ? `[REGRA DO USUÁRIO]: ${options.rule}.` : '',
    ].filter(Boolean).join(' ');

    moduleBreakdown['operational_rules'] = {
      chars: operationalRules.length,
      budget: 2000,
      priority: 2,
    };

    // 4. Módulo de Contexto Dinâmico (Truncável sob Orçamento)
    const timeTag = `[HORÁRIO LOCAL DO SISTEMA: ${currentDateStr} às ${currentTimeStr} (${periodDescription})]`;
    
    let safeReminders = '';
    if (options.remindersContext) {
      safeReminders = options.remindersContext.length > 1000 
        ? options.remindersContext.slice(0, 1000) + '... [truncado por orçamento]' 
        : options.remindersContext;
    }

    let safeAction = '';
    if (options.toolContext) {
      const maxToolCtx = 4000;
      safeAction = options.toolContext.length > maxToolCtx
        ? `[RESULTADO DA AÇÃO DO SISTEMA - USE OBRIGATORIAMENTE ESTES DADOS NA SUA RESPOSTA]: ${options.toolContext.slice(0, maxToolCtx)}... [truncado por orçamento]`
        : `[RESULTADO DA AÇÃO DO SISTEMA - USE OBRIGATORIAMENTE ESTES DADOS NA SUA RESPOSTA]: ${options.toolContext}`;
    } else if (options.sessionScratchpad && options.sessionScratchpad.length > 0) {
      const scratch = options.sessionScratchpad.join(' | ');
      safeAction = scratch.length > 2000
        ? `[PESQUISAS DA SESSÃO ATUAL]: ${scratch.slice(0, 2000)}... [truncado por orçamento]`
        : `[PESQUISAS DA SESSÃO ATUAL]: ${scratch}`;
    }

    const checkpointBlock = options.checkpointBlock ?? backgroundTaskRunner.buildCheckpointPromptBlock();

    const dynParts = [
      timeTag,
      safeReminders,
      options.knowledgeContext ? `[CONHECIMENTO TÉCNICO VERIFICADO DO SISTEMA]:\n${options.knowledgeContext}` : '',
      options.memoryBlock,
      safeAction,
      checkpointBlock,
      options.interruptionBlock,
    ].filter(Boolean);

    const dynamicSection = dynParts.join(' ');
    const dynamicChars = dynamicSection.length;
    moduleBreakdown['dynamic_context'] = {
      chars: dynamicChars,
      budget: 8000,
      priority: 3,
    };

    const finalPrompt = [
      staticSection,
      capabilities,
      operationalRules,
      dynamicSection,
    ].filter(Boolean).join('\n\n');

    const totalChars = finalPrompt.length;
    const truncated = (options.toolContext?.length ?? 0) > 4000 || (options.remindersContext?.length ?? 0) > 1000;

    const report: PromptBudgetReport = {
      totalChars,
      staticChars,
      dynamicChars,
      toolsChars,
      truncated,
      moduleBreakdown,
    };

    console.log(
      `[PromptBuilder] static=${staticChars}ch tools=${toolsChars}ch rules=${operationalRules.length}ch dynamic=${dynamicChars}ch -> total=${totalChars}ch (cortes de ferramentas: 0, prioridade_1_preservada: 100%)`
    );

    return { prompt: finalPrompt, report };
  }
}

export const promptComposer = PromptComposer.getInstance();
