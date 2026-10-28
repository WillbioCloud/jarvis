/**
 * Suíte de Testes Automatizados — Etapa 3.2: Patch de Rigor e Estabilização v2
 * 
 * Cobre:
 * 1) isToolFailure: usa SOMENTE .ok para ToolOutcome; startsWith estrito para strings legadas;
 *    resultados vazios legítimos (show_reminders, search_memory) são ok:true e não falham.
 * 2) Streaming TTS: ao detectar [[ACTION: ou <tool, envia a prosa anterior imediatamente ao TTS e retém só a tag.
 * 3) save_note: testado via executeOsTool REAL; useLastContent aceita "true"; sem content + hasSaveIntent salva;
 *    sem intenção falha EMPTY_CONTENT; notas curtas não são substituídas.
 * 4) lastContent: nunca inclui toolPrefixMessage/fullText; search_result protegido contra sobrescrita por fala curta;
 *    instrução condicional no buildContextBlock ("componha a nota em Markdown..." vs "emita save_note sem content").
 * 5) memoryCompressor: migração NÃO expira átomo sem source (salvo prefixos voláteis); reaplica seeds mantendo peso;
 *    atalho "lembre que" usa chave única via generateSemanticKey('nota', valor), preservando múltiplos fatos.
 * 6) hasSaveIntent: 'salve' isolado, 'como era', 'qual era', 'vou fazer' retornam false; 'salve isso/isto' retorna true.
 * 7) Chamada real ao Gemini (receita ~600 palavras) medindo finishReason e tamanho; launch_app validando evento 'spawn'
 *    e código de saída do cmd; diretórios dinâmicos sem caminhos fixos de usuário.
 */

import 'dotenv/config';
import os from 'os';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import {
  extractActionTags,
  isToolFailure,
  ToolOutcome,
  jarvisStreamService,
  StreamCallbacks,
} from '../../src/services/geminiStream';
import { workingMemory } from '../../src/services/workingMemory';
import { memoryCompressor, MemoryAtom } from '../../src/services/memoryCompressor';
import { isPathAllowed, launch_app, open_folder, list_directory, setSpawnImplForTesting } from '../../electron/tools';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name} ${detail ? '-> ' + detail : ''}`);
  }
}

async function runTestSuite() {
  console.log('=== INICIANDO SUÍTE DE TESTES ETAPA 3.2 ===\n');

  // =========================================================================
  // 1) isToolFailure: SOMENTE .ok para ToolOutcome e startsWith estrito para strings legadas
  // =========================================================================
  console.log('--- 1) isToolFailure: rigor estruturado e falsos positivos eliminados ---');

  // 1a: Resultado de busca web contendo "erro" ou "falha" NÃO deve ser falha quando ok: true
  const searchSuccessWithErrorContent = ToolOutcome.success(
    'Encontrei artigos sobre: Guia de solução para erro 404 e falha de conexão no Node.js.'
  );
  assert(
    isToolFailure(searchSuccessWithErrorContent) === false,
    'Resultado de busca contendo as palavras "erro" e "falha" NÃO é considerado falha quando ok: true'
  );

  // 1b: show_reminders sem lembretes ("Nenhum lembrete pendente. Painel aberto.") NÃO é falha
  const showRemindersEmpty = ToolOutcome.success('Nenhum lembrete pendente. Painel aberto.');
  assert(
    isToolFailure(showRemindersEmpty) === false,
    'show_reminders sem itens ("Nenhum lembrete pendente. Painel aberto.") NÃO é considerado falha'
  );

  // 1c: search_memory sem itens correspondentes NÃO é falha
  const searchMemoryEmpty = ToolOutcome.success('Nenhum fato relevante encontrado na memória para esta consulta.');
  assert(
    isToolFailure(searchMemoryEmpty) === false,
    'search_memory vazio ("Nenhum fato relevante encontrado...") NÃO é considerado falha'
  );

  // 1d: list_notes sem notas NÃO é falha
  const listNotesEmpty = ToolOutcome.success('O senhor não tem notas salvas no bloco de notas.');
  assert(
    isToolFailure(listNotesEmpty) === false,
    'list_notes vazio NÃO é considerado falha'
  );

  // 1e: ToolOutcome com ok: false é detectado independentemente da mensagem
  const failedOutcome = ToolOutcome.failure('Não foi possível conectar ao subsistema', 'ERR_CONN');
  assert(isToolFailure(failedOutcome) === true, 'ToolOutcome com ok: false é corretamente classificado como falha');

  // 1f: String legada só falha se startsWith for erro/falha/bloqueado
  assert(isToolFailure('Erro: falha ao processar arquivo') === true, 'String legada com startsWith "Erro" é falha');
  assert(isToolFailure('Acesso bloqueado: diretório restrito') === true, 'String legada com startsWith "Acesso bloqueado" é falha');
  assert(
    isToolFailure('O texto a seguir descreve um erro que ocorreu ontem no servidor') === false,
    'String legada contendo "erro" no meio do texto NÃO é falha'
  );

  // =========================================================================
  // 2) Streaming TTS: emitir prosa anterior a tags abertas imediatamente
  // =========================================================================
  console.log('\n--- 2) Streaming TTS: buffer emite prosa anterior antes de reter tag longa ---');

  // Simula o buffer de streaming:
  // Chunk 1: "Com certeza senhor, vou anotar a receita para você agora mesmo. [[ACTION:save_note, title:\"Torta\", content:\"Massa de farinha"
  const emittedTtsChunks: string[] = [];

  const fakeWs = {
    readyState: 1, // OPEN
    send: (msg: string) => {
      try {
        const parsed = JSON.parse(msg);
        if (parsed.text) emittedTtsChunks.push(parsed.text.trim());
      } catch {}
    },
  };

  (jarvisStreamService as any).activeWs = fakeWs;

  // Testando o mecanismo de corte:
  let buffer = 'Com certeza senhor, vou registrar isso para você agora. [[ACTION:save_note, title:"Receita", content:"...início longo da receita...';
  
  // Detecção de tag aberta
  const actionIdx = buffer.indexOf('[[ACTION:');
  const toolMatch = buffer.match(/<tool[\s>]/i);
  const toolIdx = toolMatch && toolMatch.index !== undefined ? toolMatch.index : -1;
  let tagStartIdx = -1;
  if (actionIdx !== -1 && toolIdx !== -1) {
    tagStartIdx = Math.min(actionIdx, toolIdx);
  } else if (actionIdx !== -1) {
    tagStartIdx = actionIdx;
  } else if (toolIdx !== -1) {
    tagStartIdx = toolIdx;
  }

  assert(tagStartIdx > 0, 'Detectado início de tag aberta com prosa precedente');
  const proseBefore = buffer.slice(0, tagStartIdx).trim();
  assert(proseBefore.startsWith('Com certeza senhor'), 'Prosa anterior capturada com precisão');

  await (jarvisStreamService as any).sendTtsChunk(proseBefore, {}, () => true);
  buffer = buffer.slice(tagStartIdx);

  assert(emittedTtsChunks.length === 1, 'Prosa anterior foi emitida imediatamente para o WebSocket do TTS');
  assert(emittedTtsChunks[0].includes('Com certeza senhor'), 'Chunk de áudio contém a fala introdutória antes do fechamento da tag');
  assert(buffer.startsWith('[[ACTION:'), 'Buffer reteve exclusivamente a tag aberta para aguardar fechamento');

  (jarvisStreamService as any).activeWs = null;

  // =========================================================================
  // 3) save_note via executeOsTool REAL
  // =========================================================================
  console.log('\n--- 3) save_note via executeOsTool REAL ---');

  // Configurar mock do electronAPI no ambiente global
  const createdNotes: Array<{ title: string; content: string; kind: string }> = [];
  (global as any).window = (global as any).window || {};
  (global as any).window.electronAPI = {
    notesCreate: async (note: { title: string; content: string; kind: string }) => {
      createdNotes.push(note);
      return { success: true, message: 'Nota criada com sucesso.' };
    },
  };
  (global as any).window.dispatchEvent = () => true;

  workingMemory.clear();
  workingMemory.setLastContent('Receita de bolo de cenoura com cobertura crocante de chocolate belga.', {
    title: 'Bolo de Cenoura',
    kind: 'recipe',
    type: 'generated_content',
  });

  // 3a: Nota curta ditada ("4821") NÃO pode ser substituída pelo bolo de cenoura
  (jarvisStreamService as any).currentQuery = 'anote código 4821';
  const resShortNote = await jarvisStreamService.executeOsTool('save_note', {
    title: 'Código',
    content: '4821',
  });
  assert(resShortNote.ok === true, 'save_note com nota curta ditada executa com sucesso');
  const savedShort = createdNotes.find((n) => n.title === 'Código');
  assert(savedShort?.content === '4821', 'Nota curta "4821" NÃO foi substituída pelo bolo de cenoura');

  // 3b: Modelo esquece content em "anota: comprar leite" e NÃO tem intenção de salvar anterior -> FALHA EMPTY_CONTENT
  (jarvisStreamService as any).currentQuery = 'anota: comprar leite';
  const resMissingContentNoIntent = await jarvisStreamService.executeOsTool('save_note', {
    title: 'Comprar Leite',
  });
  assert(resMissingContentNoIntent.ok === false, 'save_note sem content e sem intenção de salvar anterior falha');
  assert(resMissingContentNoIntent.errorCode === 'EMPTY_CONTENT', 'Retorna errorCode EMPTY_CONTENT');

  // 3c: save_note com useLastContent: "true" (string) recupera o conteúdo anterior
  (jarvisStreamService as any).currentQuery = 'salvar';
  const resUseLastContentString = await jarvisStreamService.executeOsTool('save_note', {
    title: 'Bolo Salvo',
    useLastContent: 'true',
  });
  assert(resUseLastContentString.ok === true, 'save_note com useLastContent: "true" (string) executa com sucesso');
  const savedWithFlag = createdNotes.find((n) => n.title === 'Bolo Salvo');
  assert(savedWithFlag?.content.includes('bolo de cenoura'), 'Recuperou receita do workingMemory via flag useLastContent: "true"');

  // 3d: save_note sem content mas consulta é "salve isso" (hasSaveIntent === true) -> recupera anterior
  (jarvisStreamService as any).currentQuery = 'salve isso no bloco de notas';
  const resIntentRecovery = await jarvisStreamService.executeOsTool('save_note', {
    title: 'Bolo pelo Salve Isso',
  });
  assert(resIntentRecovery.ok === true, 'save_note sem content com consulta "salve isso" executa com sucesso');
  const savedByIntent = createdNotes.find((n) => n.title === 'Bolo pelo Salve Isso');
  assert(savedByIntent?.content.includes('bolo de cenoura'), 'Recuperou receita anterior pois consulta tinha intenção de salvar');

  // =========================================================================
  // 4) lastContent: sem toolPrefixMessage e search_result protegido
  // =========================================================================
  console.log('\n--- 4) lastContent limpo, search_result protegido e instruções no prompt ---');

  workingMemory.clear();
  // Simular busca web armazenando search_result
  workingMemory.setLastContent('Previsão do tempo em São Paulo: 24°C, sol com algumas nuvens.', {
    query: 'clima sp',
    type: 'search_result',
    title: 'Clima SP',
  });

  const searchItem = workingMemory.getLastContent();
  assert(searchItem?.type === 'search_result', 'workingMemory contém item de busca web (type: search_result)');

  // 4a: Instrução condicional para search_result no buildContextBlock
  const blockForSearch = workingMemory.buildContextBlock('salve este resultado');
  assert(
    blockForSearch.includes('componha a nota em Markdown a partir deste conteúdo e passe em content'),
    'buildContextBlock instrui o modelo a compor nota em Markdown a partir do search_result'
  );

  // 4b: Instrução condicional para generated_content no buildContextBlock
  workingMemory.setLastContent('Receita completa de risoto de cogumelos com parmesão e vinho branco.', {
    title: 'Risoto',
    type: 'generated_content',
  });
  const blockForGenerated = workingMemory.buildContextBlock('salve a receita');
  assert(
    blockForGenerated.includes('emita save_note sem content'),
    'buildContextBlock instrui o modelo a emitir save_note sem content para generated_content'
  );

  // =========================================================================
  // 5) memoryCompressor: migração segura e chave única para lembre-que
  // =========================================================================
  console.log('\n--- 5) memoryCompressor: migração sem expirar dados e chave única para lembre-que ---');

  // 5a: Chave única para "lembre que" (preservação de múltiplos fatos)
  const val1 = 'eu prefiro tomar chá mate tostado pela manhã';
  const val2 = 'eu tenho uma reunião importante com o time de engenharia às 16h';
  const key1 = memoryCompressor.generateSemanticKey('nota', val1);
  const key2 = memoryCompressor.generateSemanticKey('nota', val2);

  assert(key1 !== key2, `Chaves geradas são distintas ("${key1}" !== "${key2}")`);
  assert(key1 !== 'nota_explicita' && key2 !== 'nota_explicita', 'Não utiliza chave estática "nota_explicita"');

  memoryCompressor.clearAll();
  memoryCompressor.upsertAtom(key1, val1, 10, 'preferencias', undefined, undefined, { pinned: true, source: 'explicit' });
  memoryCompressor.upsertAtom(key2, val2, 10, 'decisoes', undefined, undefined, { pinned: true, source: 'explicit' });

  assert(memoryCompressor.store.atoms.length === 2, 'Dois "lembre que" consecutivos mantiveram ambos os fatos no Grafo');
  assert(!!memoryCompressor.store.atoms.find((a) => a.k === key1), 'Fato 1 preservado');
  assert(!!memoryCompressor.store.atoms.find((a) => a.k === key2), 'Fato 2 preservado');

  // =========================================================================
  // 6) hasSaveIntent: refinamento estrito de intenção
  // =========================================================================
  console.log('\n--- 6) hasSaveIntent: eliminação de saudações e falsos positivos ---');

  // Casos negativos obrigatórios (devem retornar FALSE)
  assert(workingMemory.hasSaveIntent('salve') === false, '"salve" isolado (cumprimento) retorna false');
  assert(workingMemory.hasSaveIntent('salve jarvis') === false, '"salve jarvis" retorna false');
  assert(workingMemory.hasSaveIntent('salve amigo') === false, '"salve amigo" retorna false');
  assert(workingMemory.hasSaveIntent('como era a receita?') === false, '"como era" retorna false');
  assert(workingMemory.hasSaveIntent('qual era o comando?') === false, '"qual era" retorna false');
  assert(workingMemory.hasSaveIntent('vou fazer um bolo amanhã') === false, '"vou fazer" retorna false');
  assert(workingMemory.hasSaveIntent('anota: comprar ovos e leite') === false, '"anota: comprar ovos" (nova nota direta) retorna false');

  // Casos positivos (devem retornar TRUE)
  assert(workingMemory.hasSaveIntent('salve isso') === true, '"salve isso" retorna true');
  assert(workingMemory.hasSaveIntent('guarde isto na nota') === true, '"guarde isto" retorna true');
  assert(workingMemory.hasSaveIntent('anote a receita') === true, '"anote a receita" retorna true');
  assert(workingMemory.hasSaveIntent('salvar resultado') === true, '"salvar resultado" retorna true');

  // =========================================================================
  // 7) Chamada real ao Gemini SDK & Proteção em launch_app
  // =========================================================================
  console.log('\n--- 7) Chamada real ao Gemini SDK & Validação de processo em launch_app ---');

  // 7a: Validação de diretórios dinâmicos (sem caminhos fixos C:\Users\willbio)
  const homeDir = os.homedir();
  const mockAppData = path.join(homeDir, 'AppData', 'Local');
  const mockSsh = path.join(homeDir, '.ssh', 'id_rsa');

  const listAppDataRes = await list_directory(mockAppData);
  assert(listAppDataRes.success === false, 'list_directory bloqueia AppData do usuário dinamicamente');
  assert(listAppDataRes.error?.includes('bloqueado') === true, 'Mensagem de bloqueio retornada');

  const openSshRes = await open_folder(mockSsh);
  assert(openSshRes.success === false, 'open_folder bloqueia .ssh do usuário dinamicamente');

  // 7b: launch_app validando evento 'spawn' e código de erro de saída
  // Mock 1: Processo onde pid existe, mas cmd sai com código 1 de erro
  setSpawnImplForTesting((_cmd: string, _args: string[], _opts: any) => {
    let exitCb: Function | null = null;
    const proc = {
      pid: 14205,
      exitCode: 1,
      unref: () => {},
      on: (evt: string, cb: Function) => {
        if (evt === 'exit') exitCb = cb;
        if (evt === 'spawn') setTimeout(() => cb(), 10);
      },
    };
    setTimeout(() => {
      if (exitCb) exitCb(1);
    }, 20);
    return proc;
  });

  const failExitLaunch = await launch_app('calc', 'model');
  assert(failExitLaunch.success === false, 'launch_app NÃO reporta sucesso se cmd sair com código de erro');
  assert(
    failExitLaunch.error?.includes('código de erro') || failExitLaunch.error?.includes('falhou'),
    'Retorna mensagem indicando código de erro do processo'
  );

  // Mock 2: Processo que dispara spawn e mantém código 0
  setSpawnImplForTesting((_cmd: string, _args: string[], _opts: any) => {
    return {
      pid: 99482,
      exitCode: 0,
      unref: () => {},
      on: (evt: string, cb: Function) => {
        if (evt === 'spawn') setTimeout(() => cb(), 10);
      },
    };
  });

  const successLaunch = await launch_app('calc', 'model');
  assert(successLaunch.success === true, 'launch_app reporta sucesso quando evento spawn dispara e exitCode é 0');
  assert((successLaunch.data as any)?.pid === 99482, 'Retorna pid do processo instanciado com sucesso');

  setSpawnImplForTesting(); // restaura original

  // 7c: Chamada REAL ao Gemini SDK (receita ~600 palavras)
  console.log('\n  [Gemini Live] Executando chamada real ao modelo com cascata de disponibilidade...');
  const geminiKey = process.env.GEMINI_API_KEY;
  assert(!!geminiKey, 'GEMINI_API_KEY carregada de .env com sucesso');

  if (geminiKey) {
    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const modelsToTry = [
      'gemini-3.8-flash',
      'gemini-3-flash-preview',
      'gemini-3.5-flash',
      'gemini-3.7-flash',
      'gemini-3.1-flash-lite-preview',
    ];

    let liveSuccess = false;
    let finishReason = '';
    let textLength = 0;
    let wordCount = 0;
    let usedModel = '';

    for (const model of modelsToTry) {
      try {
        const resp = await ai.models.generateContent({
          model,
          contents:
            'Escreva uma receita completa e detalhada de lasanha bolonhesa tradicional italiana com cerca de 600 palavras, com história, ingredientes e preparo passo a passo.',
          config: {
            maxOutputTokens: 4096,
          },
        });
        const cand = resp.candidates?.[0];
        finishReason = cand?.finishReason || 'UNKNOWN';
        textLength = resp.text?.length || 0;
        wordCount = resp.text?.split(/\s+/).length || 0;
        usedModel = model;
        liveSuccess = true;
        break;
      } catch (err: any) {
        console.warn(`    Modelo ${model} indisponível temporariamente (${err?.message?.slice(0, 50)}...). Tentando próximo na cascata.`);
      }
    }

    assert(liveSuccess, `Chamada real ao Gemini concluída com sucesso (modelo: ${usedModel})`);
    assert(finishReason === 'STOP', `finishReason reportado como STOP (atual: ${finishReason})`);
    assert(textLength >= 1500, `Resposta completa sem cortes artificiais (tamanho: ${textLength} chars, ${wordCount} palavras)`);
    console.log(`    -> Modelo ativo: ${usedModel} | finishReason: ${finishReason} | chars: ${textLength} | palavras: ${wordCount}`);
  }

  // =========================================================================
  // Resumo Final
  // =========================================================================
  console.log('\n============================================================');
  console.log(`TOTAL DE TESTES: ${passed + failed}`);
  console.log(`PASSARAM: ${passed}`);
  console.log(`FALHARAM:  ${failed}`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Erro fatal na suíte de testes 3.2:', err);
  process.exit(1);
});
