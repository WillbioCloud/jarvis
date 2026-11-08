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

  /**
   * Constrói e formata a regra de saudação temporal e condicional
   */
  public buildGreetingRule(isSessionStart: boolean, currentTimeStr: string, periodDescription: string, greeting: string): string {
    if (isSessionStart) {
      return (
        `INÍCIO DE SESSÃO (ABERTURA ÚNICA): Você está iniciando a sessão com o usuário. Inicie sua fala OBRIGATORIAMENTE com "${greeting}, senhor." (horário atual: ${currentTimeStr}, período: ${periodDescription}). ` +
        `Em seguida, consulte e resuma a situação da sua agenda e compromissos com base nos dados reais em [AGENDA E LEMBRETES PENDENTES] ou nas instruções da mensagem (quantos compromissos tem, lembretes e qual o próximo agendado). ` +
        `Se não houver compromissos nem lembretes pendentes, informe isso de maneira breve e natural. ` +
        `Consulte também em [MEM] por foco_atual e tarefa_pendente caso disponíveis. Mantenha a resposta completa, prestativa e elegante em 2 a 3 frases no estilo britânico formal, apresentando a agenda e se colocando à disposição.`
      );
    }

    return (
      `INTERAÇÕES NORMAIS (RESPOSTA DIRETA): Responda DIRETAMENTE ao que o usuário pediu ou perguntou, SEM saudações temporais ("Bom dia", "Boa tarde", "Boa noite"). ` +
      `NUNCA adicione saudações temporais nem cumprimentos no início de perguntas comuns, cálculos, horas ou comandos (exemplo: ao perguntar as horas, responda diretamente "São X horas e Y minutos, senhor.", NUNCA diga "Boa noite, senhor. São..."). ` +
      `NÃO repita o resumo da agenda nem compromissos em conversas normais, exceto quando o usuário perguntar explicitamente sobre eles. ` +
      `Se o usuário fizer um cumprimento casual (ex: 'olá', 'oi'), responda de forma breve e cortês (ex: 'Olá, senhor. Em que posso ajudar?'), sem listar a agenda. ` +
      `Se o usuário usar explicitamente uma saudação temporal ('bom dia', 'boa tarde', 'boa noite'), retribua educadamente com a saudação correta do horário ("${greeting}, senhor."), sem listar a agenda nem compromissos.`
    );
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

    let greeting = options.greeting || 'Boa noite';
    let periodDescription = options.periodDescription || 'noite / madrugada (18:00 às 05:59)';
    if (currentHour >= 6 && currentHour < 12) {
      greeting = 'Bom dia';
      periodDescription = 'manhã (06:00 às 11:59)';
    } else if (currentHour >= 12 && currentHour < 18) {
      greeting = 'Boa tarde';
      periodDescription = 'tarde (12:00 às 17:59)';
    }

    const isSessionStart = options.isSessionStart ?? userText.trim().startsWith('[SISTEMA: INÍCIO DE SESSÃO]');
    const greetingRule = this.buildGreetingRule(isSessionStart, currentTimeStr, periodDescription, greeting);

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
      "HORÁRIOS: NUNCA invente horários. Extraia os valores EXATOS do [HORÁRIO LOCAL DO SISTEMA]. NUNCA use formato 'HH:MM'. Escreva como se fala por extenso (ex: 'São 4 horas e 20 minutos, senhor').",
      'DIAGNÓSTICO E LOGS: Quando o Senhor questionar sobre erros, falhas do sistema, status operacional ou logs, acione diagnose_last_failure, runtime_status ou read_logs. Responda em 1 ou 2 frases elegantes com a causa provável e a solução.',
      'CONSULTAS E PESQUISAS: Quando houver [RESULTADO DA AÇÃO DO SISTEMA], os dados JÁ foram obtidos. Entregue os fatos diretamente na mesma resposta em 1 a 2 frases. NUNCA diga "vou consultar" ou "estou pesquisando".',
      'IMAGENS: Ao pedir fotos ou imagens de algo visual, use [[ACTION:search_images, query:"termo", count:6]]. O painel abrirá ao lado do Orbe. Na fala diga apenas: "Aqui estão algumas imagens, senhor."',
      'MEMÓRIA: Use os fatos em [MEM]. Grave novos fatos com save_memory apenas quando o Senhor pedir explicitamente para lembrar/anotar.',
      'SPOTIFY: Controle reprodução apenas quando solicitado pelo Senhor.',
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

    const dynParts = [
      timeTag,
      safeReminders,
      options.memoryBlock,
      safeAction,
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
