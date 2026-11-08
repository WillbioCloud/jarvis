import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  ProjectAuditor,
  generateProjectId,
  generateStrategicProjectIntervention,
  AuditedProject,
} from '../../electron/projectAuditor';

console.log('=== TESTES UNITÁRIOS: ProjectAuditor e Gestão Estratégica (Etapa 5.6) ===\n');

const testDir = path.join(os.tmpdir(), `jarvis_auditor_test_${Date.now()}`);
fs.mkdirSync(testDir, { recursive: true });

function cleanup() {
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch {}
}

async function runTests() {
  try {
    // --- 1. Geração de IDs Determinísticos ---
    console.log('--- 1. Geração Determinística de ID de Projeto ---');
    const id1 = generateProjectId('C:\\Projetos\\Jarvis');
    const id2 = generateProjectId('C:\\Projetos\\Jarvis');
    const id3 = generateProjectId('C:\\Projetos\\OutroApp');

    assert.equal(id1, id2, 'O ID gerado para o mesmo caminho deve ser determinístico');
    assert.notEqual(id1, id3, 'Caminhos diferentes devem gerar IDs diferentes');
    assert(id1.startsWith('proj_jarvis_'), 'ID deve iniciar com prefixo proj_ + base');
    console.log('  ✅ [PASS] Geração determinística de ID validada');

    // --- 2. Scanner Local Zero-Token com Mocks ---
    console.log('\n--- 2. Scanner Local Zero-Token em Diretórios Temporários ---');
    const workspaceMock = path.join(testDir, 'workspace');
    fs.mkdirSync(workspaceMock, { recursive: true });

    // Projeto 1: Web React/TypeScript
    const projReact = path.join(workspaceMock, 'jarvis-web');
    fs.mkdirSync(projReact, { recursive: true });
    fs.writeFileSync(
      path.join(projReact, 'package.json'),
      JSON.stringify({
        name: 'jarvis-web-client',
        dependencies: { react: '^19.0.0', electron: '^45.0.0', three: '^0.160.0' },
      })
    );
    fs.writeFileSync(path.join(projReact, 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(projReact, 'App.tsx'), 'export const App = () => null;');
    fs.writeFileSync(path.join(projReact, 'index.ts'), 'console.log("init");');

    // Projeto 2: Script Python
    const projPython = path.join(workspaceMock, 'deep-analyzer');
    fs.mkdirSync(projPython, { recursive: true });
    fs.writeFileSync(path.join(projPython, 'requirements.txt'), 'numpy\npandas\ntorch');
    fs.writeFileSync(path.join(projPython, 'main.py'), 'print("deep learning")');

    // Pasta que NÃO é projeto
    const notAProject = path.join(workspaceMock, 'random_notes');
    fs.mkdirSync(notAProject, { recursive: true });
    fs.writeFileSync(path.join(notAProject, 'anotacoes.txt'), 'Apenas texto');

    const auditor = new ProjectAuditor(testDir);
    const scanResult = await auditor.scanWorkspace([workspaceMock]);

    assert.equal(scanResult.totalProjects, 2, 'Deve identificar exatamente os 2 diretórios de projeto');
    const reactAudited = scanResult.projectsFound.find((p) => p.name === 'jarvis-web-client');
    assert(reactAudited, 'Projeto React deve ser encontrado');
    assert(reactAudited.stack.includes('React'), 'Stack deve conter React');
    assert(reactAudited.stack.includes('Electron'), 'Stack deve conter Electron');
    assert(reactAudited.stack.includes('TypeScript'), 'Stack deve conter TypeScript');
    assert(reactAudited.codeFilesCount >= 2, 'Deve contabilizar arquivos de código');
    assert(reactAudited.estimatedHoursInvested >= 4, 'Horas estimadas devem ser >= 4h');
    assert(reactAudited.aiAgentAcceleratedDays >= 1, 'Dias com Agentes IA devem ser >= 1');

    const pyAudited = scanResult.projectsFound.find((p) => p.name === 'deep-analyzer');
    assert(pyAudited, 'Projeto Python deve ser encontrado');
    assert(pyAudited.stack.includes('Python'), 'Stack deve conter Python');
    console.log('  ✅ [PASS] Scanner local identificou projetos e stacks com precisão');

    // --- 3. Máquina de Estados e Atualização ---
    console.log('\n--- 3. Máquina de Estados de Projetos ---');
    const updated = auditor.updateProjectStatus(reactAudited.id, 'pronto_nao_entregue', {
      commercialBlocker: 'Insegurança quanto ao valor da proposta',
      notes: 'Testes 100% aprovados, aguarda envio.',
      nextStrategicAction: 'Enviar proposta formal com tabela de escopo.',
    });

    assert(updated, 'Projeto atualizado deve retornar objeto');
    assert.equal(updated.status, 'pronto_nao_entregue');
    assert.equal(updated.commercialBlocker, 'Insegurança quanto ao valor da proposta');
    console.log('  ✅ [PASS] Transição de estado para pronto_nao_entregue realizada');

    // --- 4. Intervenção Estratégica Autônoma ---
    console.log('\n--- 4. Formulação de Intervenções Estratégicas ---');
    const intervention = generateStrategicProjectIntervention(updated);
    assert(intervention.message.includes('pronto'), 'Intervenção deve citar que o projeto está pronto');
    assert(intervention.message.includes('Senhor'), 'Intervenção deve tratar com "Senhor"');

    const nextIntervention = auditor.getNextIntervention();
    assert(nextIntervention, 'Deve sugerir próxima intervenção prioritária');
    assert.equal(nextIntervention.project.id, reactAudited.id, 'Prioriza projetos prontos não entregues');
    console.log('  ✅ [PASS] Intervenção prioritária formulada na persona do Jarvis');

    // --- 5. Persistência Atômica e Resiliência contra Corrupção ---
    console.log('\n--- 5. Persistência Atômica e Resiliência de Arquivo ---');
    // Salva o índice
    auditor.saveIndex();
    const indexPath = auditor.getIndexPath();
    assert(fs.existsSync(indexPath), 'Arquivo de índice deve existir no disco');

    // Cria nova instância para validar recarga do disco
    const auditor2 = new ProjectAuditor(testDir);
    const reloadedProjects = auditor2.getProjects();
    assert.equal(reloadedProjects.length, 2, 'Nova instância deve carregar os 2 projetos do disco');
    const reloadedReact = auditor2.getProject(reactAudited.id);
    assert.equal(reloadedReact?.status, 'pronto_nao_entregue', 'Estado persistido deve ser preservado');

    // Simula corrupção de arquivo de índice
    fs.writeFileSync(indexPath, '{ "json_corrompido": invalido... ', 'utf-8');
    const auditor3 = new ProjectAuditor(testDir);
    assert.equal(auditor3.getProjects().length, 0, 'Índice corrompido deve iniciar vazio');

    // Verifica que o arquivo corrompido foi movido para quarentena
    const quarantined = fs.readdirSync(testDir).filter((f) => f.includes('.corrupt-'));
    assert(quarantined.length > 0, 'Arquivo corrompido deve estar na quarentena');
    console.log('  ✅ [PASS] Persistência atômica e quarentena de arquivo corrompido validadas');

    console.log('\n============================================================');
    console.log('🎉 TODOS OS TESTES DO PROJECT AUDITOR PASSARAM COM SUCESSO!');
    console.log('============================================================');
  } finally {
    cleanup();
  }
}

runTests().catch((err) => {
  console.error('❌ Falha nos testes de projectAuditor:', err);
  cleanup();
  process.exit(1);
});

