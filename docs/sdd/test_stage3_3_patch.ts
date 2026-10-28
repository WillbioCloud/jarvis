/**
 * Suíte de Testes Automatizados — Etapa 3.3: Patch de Rigor, Segurança e Fidelidade
 * 
 * Valida:
 * 1) hasSaveIntent refinado:
 *    - "gostei, vou fazer sábado, salva isso" => true
 *    - "pode salvar nas notas" => true
 *    - "guarda isso na nota" => true
 *    - "salve" => false (saudação isolada)
 *    - "como era a receita?" => false
 * 2) buildContextBlock em turno normal sempre instrui "useLastContent:true".
 * 3) Raízes autorizadas em tools.ts incluem Pictures, Music, Videos.
 * 4) Remoção de cmd/powershell/terminal de EXACT_APP_MAP mitigando forja de origin.
 * 5) write_file com allowlist de extensões (.txt, .md, .csv, .json fora do projeto) e bloqueio de json no projeto.
 * 6) isSensitivePath com casamento exato: "receita de cookies.docx" NÃO bloqueia; "id_rsa", ".env", "credentials" bloqueiam.
 * 7) launch_app resolve no exit code 0 com timeout de segurança.
 * 8) memoryCompressor: nome limitado a 1-3 palavras (corta "... e eu preciso de ajuda");
 *    separação explícita de MEMÓRIA PERMANENTE e FATOS OBSERVADOS no prompt.
 */

import os from 'os';
import path from 'path';
import fs from 'fs';
import { workingMemory } from '../../src/services/workingMemory';
import { memoryCompressor } from '../../src/services/memoryCompressor';
import {
  isPathAllowed,
  isSensitivePath,
  open_folder,
  list_directory,
  write_file,
  launch_app,
  setSpawnImplForTesting,
} from '../../electron/tools';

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

async function runStage33Tests() {
  console.log('=== INICIANDO SUÍTE DE TESTES ETAPA 3.3 ===\n');

  // =========================================================================
  // 1) hasSaveIntent refinado e buildContextBlock
  // =========================================================================
  console.log('--- 1) hasSaveIntent & workingMemory ---');

  // Casos positivos obrigatórios da especificação
  assert(
    workingMemory.hasSaveIntent('gostei, vou fazer sábado, salva isso') === true,
    '"gostei, vou fazer sábado, salva isso" retorna true (sem veto indevido por "vou fazer")'
  );
  assert(
    workingMemory.hasSaveIntent('pode salvar nas notas') === true,
    '"pode salvar nas notas" retorna true'
  );
  assert(
    workingMemory.hasSaveIntent('guarda isso na nota') === true,
    '"guarda isso na nota" retorna true'
  );
  assert(
    workingMemory.hasSaveIntent('salva no bloco') === true,
    '"salva no bloco" retorna true'
  );

  // Casos negativos obrigatórios da especificação
  assert(
    workingMemory.hasSaveIntent('salve') === false,
    '"salve" isolado retorna false (saudação)'
  );
  assert(
    workingMemory.hasSaveIntent('como era a receita?') === false,
    '"como era a receita?" retorna false (pergunta sem ação de salvar)'
  );
  assert(
    workingMemory.hasSaveIntent('vou fazer amanhã') === false,
    '"vou fazer amanhã" retorna false (sem ação de salvar)'
  );

  // Bloco conciso de memória de trabalho sempre orienta useLastContent:true
  workingMemory.clear();
  workingMemory.setLastContent('Guia de migração para Tailwind CSS v4 com Vite e PostCSS.', {
    title: 'Migração Tailwind',
    kind: 'document',
  });

  const conciseBlock = workingMemory.buildContextBlock('qual o horário atual?');
  assert(
    conciseBlock.includes('Para salvar este conteúdo emita save_note com useLastContent:true.'),
    'Bloco conciso instrui explicitamente emitir save_note com useLastContent:true'
  );

  // =========================================================================
  // 2) Raízes autorizadas: Pictures, Music e Videos em tools.ts
  // =========================================================================
  console.log('\n--- 2) Raízes autorizadas (Pictures, Music, Videos) ---');

  const openPicturesRes = await open_folder('imagens');
  // Se a pasta existir no Windows do usuário, success é true; se não existir, erro é 'não existe', nunca 'bloqueado'
  assert(
    !openPicturesRes.error?.includes('bloqueado'),
    '"open_folder(\'imagens\')" NÃO é bloqueado por restrição de segurança'
  );

  const openMusicRes = await open_folder('músicas');
  assert(
    !openMusicRes.error?.includes('bloqueado'),
    '"open_folder(\'músicas\')" NÃO é bloqueado por restrição de segurança'
  );

  const openVideosRes = await open_folder('vídeos');
  assert(
    !openVideosRes.error?.includes('bloqueado'),
    '"open_folder(\'vídeos\')" NÃO é bloqueado por restrição de segurança'
  );

  // =========================================================================
  // 3) Remoção de shells de EXACT_APP_MAP
  // =========================================================================
  console.log('\n--- 3) Mitigação de forja de origin em shells ---');

  const launchCmd = await launch_app('cmd', 'user');
  assert(launchCmd.success === false, 'launch_app(\'cmd\', \'user\') é rejeitado por segurança');
  assert(launchCmd.error?.includes('não permitido'), 'Retorna erro de aplicativo não permitido');

  const launchPowershell = await launch_app('powershell', 'user');
  assert(launchPowershell.success === false, 'launch_app(\'powershell\', \'user\') é rejeitado por segurança');

  const launchTerminal = await launch_app('terminal', 'user');
  assert(launchTerminal.success === false, 'launch_app(\'terminal\', \'user\') é rejeitado por segurança');

  // =========================================================================
  // 4) write_file com allowlist de extensões e bloqueio de json no projeto
  // =========================================================================
  console.log('\n--- 4) write_file com allowlist estrita ---');

  // Extensões proibidas (.mjs, .py, .sh, .exe)
  const failExtMjs = await write_file('script.mjs', 'console.log("hack");');
  assert(failExtMjs.success === false, 'write_file rejeita .mjs');
  assert(failExtMjs.error?.includes('não permitida'), 'Informa que extensão não é permitida');

  const failExtPy = await write_file('script.py', 'print("hack")');
  assert(failExtPy.success === false, 'write_file rejeita .py');

  const failExtSh = await write_file('script.sh', '#!/bin/bash');
  assert(failExtSh.success === false, 'write_file rejeita .sh');

  // Bloqueio de .json na pasta do projeto
  const failJsonProject = await write_file('package.json', '{"name": "corrupted"}');
  assert(failJsonProject.success === false, 'write_file bloqueia criação de .json na pasta do projeto');
  assert(failJsonProject.error?.includes('dentro da pasta do projeto'), 'Informa restrição de .json no projeto');

  // Gravação permitida de .txt / .md
  const mockDesktop = path.join(os.homedir(), 'Desktop', 'jarvis_test_stage33.txt');
  const successTxt = await write_file(mockDesktop, 'Teste de escrita segura Jarvis.');
  assert(successTxt.success === true, 'write_file grava com sucesso arquivo .txt');
  try {
    if (fs.existsSync(mockDesktop)) fs.unlinkSync(mockDesktop);
  } catch {}

  // =========================================================================
  // 5) isSensitivePath com correspondência exata de nomes
  // =========================================================================
  console.log('\n--- 5) isSensitivePath e falso positivo de cookies eliminado ---');

  // Arquivo legítimo com "cookies" no nome NÃO deve ser bloqueado
  assert(
    isSensitivePath('C:\\Users\\usuario\\Documents\\receita de cookies.docx') === false,
    '"receita de cookies.docx" NÃO é considerado sensível'
  );
  assert(
    isSensitivePath('C:\\Users\\usuario\\Desktop\\fotos_de_cookies.jpg') === false,
    '"fotos_de_cookies.jpg" NÃO é considerado sensível'
  );

  // Arquivos estritamente sensíveis continuam bloqueados
  assert(isSensitivePath('C:\\Users\\usuario\\.env') === true, '".env" é considerado sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\.env.local') === true, '".env.local" é considerado sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\.ssh\\id_rsa') === true, '"id_rsa" é considerado sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\.ssh\\id_ed25519') === true, '"id_ed25519" é considerado sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies') === true, 'Arquivo exato "Cookies" é sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\credentials.json') === true, '"credentials.json" é considerado sensível');
  assert(isSensitivePath('C:\\Users\\usuario\\credentials') === true, '"credentials" sem extensão é sensível');

  // =========================================================================
  // 6) launch_app: resolução no evento exit e timeout seguro
  // =========================================================================
  console.log('\n--- 6) launch_app: exit code e timeout ---');

  // Simula processo cujo exitCode sai com código de erro após delay
  setSpawnImplForTesting((_cmd: string, _args: string[], _opts: any) => {
    let exitCb: Function | null = null;
    return {
      pid: 19999,
      exitCode: 1,
      unref: () => {},
      on: (evt: string, cb: Function) => {
        if (evt === 'exit') exitCb = cb;
        if (evt === 'spawn') setTimeout(() => cb(), 10);
      },
    };
  });

  const launchErrorExit = await launch_app('calc', 'model');
  assert(launchErrorExit.success === false, 'launch_app rejeita quando exitCode é 1');
  assert(launchErrorExit.error?.includes('código de saída 1') || launchErrorExit.error?.includes('código de erro 1'), 'Retorna mensagem de código de saída com erro');

  setSpawnImplForTesting(); // restaura original

  // =========================================================================
  // 7) memoryCompressor: nome limitado a 1-3 palavras e separação no prompt
  // =========================================================================
  console.log('\n--- 7) memoryCompressor: limite de nome e separação de seções ---');

  memoryCompressor.clearAll();
  // "Meu nome é Ricardo e eu preciso de ajuda"
  memoryCompressor.ingestInteraction('Meu nome é Ricardo e eu preciso de ajuda', 'Com certeza senhor, como posso ajudar?');
  const nomeAtom = memoryCompressor.store.atoms.find((a) => a.k === 'user_nome');
  assert(nomeAtom !== undefined, 'user_nome capturado');
  assert(nomeAtom?.v === 'Ricardo', `Nome capturado estritamente como "Ricardo" (atual: "${nomeAtom?.v}") sem vazar a frase inteira`);

  // Adiciona heurística temporária (foco de trabalho)
  memoryCompressor.ingestInteraction('Estou trabalhando no frontend do sistema', 'Excelente foco, senhor.');

  const promptBlock = memoryCompressor.buildCompressedContextBlock('como posso otimizar o código?');
  assert(
    promptBlock.includes('[MEMÓRIA PERMANENTE DO USUÁRIO]:'),
    'Bloco contém seção dedicada [MEMÓRIA PERMANENTE DO USUÁRIO]'
  );
  assert(
    promptBlock.includes('[FATOS OBSERVADOS / CONTEXTO RECENTE]:'),
    'Bloco contém seção dedicada [FATOS OBSERVADOS / CONTEXTO RECENTE] para heurísticas'
  );
  assert(
    !promptBlock.includes('[MEMÓRIA PERMANENTE DO USUÁRIO]:\n- [Projetos] foco_'),
    'Heurísticas de foco NÃO estão rotuladas sob [MEMÓRIA PERMANENTE DO USUÁRIO]'
  );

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

runStage33Tests().catch((err) => {
  console.error('Erro fatal na suíte 3.3:', err);
  process.exit(1);
});
