# SDD — Autonomia Cognitiva, Grafo Hierárquico, Auditoria de Projetos e Roteamento de IA (Sistema 1)

> **Documento Independente de Arquitetura (Etapa 5.6)**  
> **Escopo:** Transformação do JARVIS em um agente cognitivo autônomo capaz de:
> 1. Escolher dinamicamente o modelo ideal de IA via Sistema 1 (`selectOptimalModel` + Pinning de Saúde e Quarentena).
> 2. Aprender livremente sobre o Senhor (conhecimentos, estilo, defeitos/gargalos, bloqueios comerciais) em um Grafo Hierárquico Multi-Nível (`hierarchyPath`) e espelhar a biometria vocal.
> 3. Auditar projetos locais com custo zero de tokens (`electron/projectAuditor.ts`), entrevistando o Senhor sobre o status de entrega e calculando prazos com aceleração de Agentes IA.
> 4. Intervir proativamente como um "Intrometido Inteligente" em dúvidas, dilemas e reflexões em segundo plano, com aprendizado passivo contínuo.

---

## 1. DIAGNÓSTICO DO ESTADO ATUAL E MOTIVAÇÃO

1. **Memória Engessada por Regex (`memoryCompressor.ts`):** Anteriormente, `ingestInteraction` só gravava fatos se o Senhor pronunciasse padrões estritos de regex (`meu nome é`, `minha stack é`, `prefiro`). Diálogos ricos (ex.: técnicas de iluminação natural em pintura ou receio comercial de cobrar um cliente) eram descartados.
2. **Biometria Invisível no Grafo (`speakerAuth.ts`):** O perfil biométrico vocal é salvo em `jarvis_voiceprints.json`, mas não gerava um nó sináptico visível no `KnowledgeGraphView.tsx`.
3. **Topologia Plana de 5 Categorias (`KnowledgeGraphView.tsx`):** O grafo prendia todos os átomos em apenas 5 categorias fixas (`preferencias`, `projetos`, `decisoes`, `ferramentas`, `sistema`), impedindo ramificações hierárquicas profundas como `Senhor -> Conhecimentos -> Noções -> Artes -> Pintura -> Iluminação Natural`.
4. **Roteamento de Modelos Estático (`main.ts` / `geminiStream.ts`):** A escolha do modelo na Apinex era feita por uma lista fixa sequencial (`APINEX_FREE_MODELS`) ou por um único regex `isProgrammingIntent`, desperdiçando o potencial de especialização dos 12 modelos gratuitos sob a cota de 20M de tokens.
5. **Ausência de Auditoria de Projetos e Gestão de Entrega:** O Jarvis possui `list_directory` e `read_file`, mas não inspecionava autonomamente os projetos no `Desktop`, `Documents` e `Downloads`, não conhecia o status real de entrega de cada um e não atuava como conselheiro estratégico para cobrar prazos ou destravar vendas.
6. **Sentinela de Dúvidas Restrito (`wakeWordService.ts`):** O detector de dúvida ambiente (`evaluateAmbientDoubt`) exigia frases exatas como *"como será que"*, ignorando reflexões abertas, dilemas técnicos ou hesitações faladas em voz alta.

---

## 2. ARQUITETURA DOS 4 PILARES DE AUTONOMIA

### PILAR 1: Roteador Dinâmico de Modelos via Sistema 1 (`electron/systemOne.ts` & `electron/main.ts`)

Em vez de iterar cegamente pelo array `APINEX_FREE_MODELS`, o **Sistema 1 (`SystemOneEngine`)** inclui o método `selectOptimalModel(query: string, contextHint?: string)` que analisa a intenção em `< 5 ms` na CPU e seleciona o modelo ideal para o turno.

#### 1.1 Catálogo de Especialização de Modelos (Apinex 20M Tokens + Fallbacks):

| Perfil da Tarefa (`TaskProfile`) | Modelo Primário | Modelos de Fallback | Parâmetros Recomendados | Motivo / Especialidade |
| :--- | :--- | :--- | :--- | :--- |
| **`code_architecture`** (código, SQL, bug, arquitetura, refatoração, análise técnica) | `free/qwen-3.8-max` | `['free/deepseek-v4-pro-0813', 'free/deepseek-v4.1-flash', 'free/glm-5.3']` | `maxTokens: 4096`, `temp: 0.3` | Maior capacidade de raciocínio lógico, análise de código e estruturação técnica. |
| **`cognitive_reflection`** (planejamento, prazos, estratégia comercial, clientes, precificação, análise de hábitos/defeitos, extração de memória) | `free/deepseek-v4.1-flash` | `['free/mimo-v2.6-pro', 'free/deepseek-v4-pro-0813', 'free/glm-5.3']` | `maxTokens: 2048`, `temp: 0.5` | Excelente inferência psicológica, extração de JSON estruturado e síntese de negócios. |
| **`creative_writing`** (artes, pintura, iluminação, design, histórias, redação longa, receitas detalhadas) | `free/glm-5.3` | `['free/muse-spark-1.3', 'free/gpt-6-luna', 'free/gemini-3.8-flash']` | `maxTokens: 3072`, `temp: 0.65` | Vocabulário rico, nuances artísticas e formatação Markdown extensa. |
| **`quick_classification`** (confirmações curtas, triagem rápida) | `free/jev-1.13` | `['free/minimax-m3.1-flash', 'free/glm-5.3-flashx']` | `maxTokens: 512`, `temp: 0.2` | Decisões curtas e validações estruturadas. |
| **`fast_voice_chat`** (conversa geral de voz no Orbe, perguntas diretas, saudações) | `free/gemini-3.8-flash` | `['free/glm-5.3-flashx', 'free/glm-5.3-flash', 'free/minimax-m3.1-flash']` | `maxTokens: 1024`, `temp: 0.5` | Menor *Time-To-First-Token* (< 400ms) para manter a fluidez da ElevenLabs. |

#### 1.2 Pinning de Saúde e Quarentena:
- Se um modelo da Apinex retornar timeout (> 8s) ou HTTP 404/500, ele entra em quarentena temporária por 10 minutos (`apinexModelQuarantine`).
- O `main.ts` pula automaticamente modelos em quarentena ativa, promovendo o primeiro fallback saudável.
- Canal IPC `systemone:select-model` permite que o renderer consulte a recomendação com latência mínima.

---

### PILAR 2: Grafo Cognitivo Autônomo e Hierárquico (`memoryCompressor.ts` & `KnowledgeGraphView.tsx`)

#### 2.1 Expansão do Modelo de Dados (`MemoryAtom`)
O `MemoryAtom` em `src/services/memoryCompressor.ts` é expandido com 4 novas categorias e suporte a hierarquia de caminhos:

```typescript
export type MemoryCategory =
  | 'preferencias'
  | 'projetos'
  | 'decisoes'
  | 'ferramentas'
  | 'sistema'
  | 'conhecimentos'   // NOVO: Artes, programação, biomedicina, música, etc.
  | 'comportamento'   // NOVO: Hábitos, estilo de fala, pontos fortes e defeitos/gargalos
  | 'biometria'       // NOVO: Perfil vocal, similaridade, locutores reconhecidos
  | 'comercial';      // NOVO: Clientes, propostas, preços, receios de venda

export interface MemoryAtom {
  k: string;
  title?: string;
  v: string;
  w: number;
  t: number;
  c?: MemoryCategory;
  hierarchyPath?: string[]; // Ex: ['Senhor', 'Conhecimentos', 'Noções', 'Artes', 'Pintura']
  parentKey?: string;       // Permite encadear sub-nós no Grafo 3D/2D
  tags?: string[];
  pinned?: boolean;
  source?: 'explicit' | 'heuristic' | 'agent' | 'biometric' | 'project_auditor';
  expiresAt?: number;
}
```

#### 2.2 Espelhamento Automático da Biometria Vocal no Grafo
Sempre que `enroll_voice`, `verify_voice_status` ou `verifySpeaker` confirmar ou atualizar o perfil do Senhor, o método `syncBiometricProfileAtom` grava/atualiza automaticamente o átomo fixado:
- `k`: `"bio_perfil_vocal_senhor"`
- `title`: `"Biometria Vocal: Senhor"`
- `c`: `'biometria'`
- `hierarchyPath`: `['Senhor', 'Biometria', 'Voz Autorizada']`
- `pinned`: `true`

#### 2.3 Renderização em Árvore Ramificada no `KnowledgeGraphView.tsx`
- Suporte a 4 novas paletas de cor: `conhecimentos` (`#ec4899` - neon pink), `comportamento` (`#f43f5e` - coral/rose), `biometria` (`#14b8a6` - teal energético), `comercial` (`#eab308` - dourado solar).
- Construção de nós intermediários de hierarquia (`hierarchyPath`), encadeando nós em cadeia: `Root -> Hub Categoria -> Sub-ramo 1 -> Sub-ramo 2 -> Átomo Final`.
- Exibição de breadcrumb navegável no Drawer lateral (`hierarchyPath.join(' › ')`).

---

### PILAR 3: Auditor Autônomo de Projetos Zero-Token e Conselheiro de Entrega (`electron/projectAuditor.ts`)

#### 3.1 Scanner Local Zero-Token (`scanWorkspaceProjects`)
Varre `Desktop`, `Documents` e `Downloads` (até 2 níveis de subpastas) identificando diretórios de projetos (pastas contendo `package.json`, `.git`, `project.godot`, `pom.xml`, `.sln`, `requirements.txt`, `Cargo.toml`, etc.):
- Extrai localmente sem gastar tokens: `name`, `path`, `stack` (inferida das dependências/arquivos), `codeFilesCount`.
- Se tiver `.git`: data do 1º commit, data do último commit, total de commits, dias ativos e estimativa de horas investidas.
- **Cálculo de Aceleração com Agentes IA (`aiAgentAcceleratedDays`):** cálculo determinístico de quantos dias seriam necessários para fechar o escopo usando Agentes de IA (~30% do tempo manual gasto, mínimo de 1 a 3 dias).
- Persistência atômica (`.tmp` + `renameSync` + quarentena de corrompidos) em `userData/jarvis_projects_index.json`.

#### 3.2 Máquina de Estados de Projetos e Protocolo de Entrevista
Cada projeto auditado recebe um estado no Grafo:
- `'desconhecido'`: recém-descoberto no computador, ainda sem status de entrega.
- `'em_andamento'`: em desenvolvimento ativo.
- `'pronto_nao_entregue'`: finalizado tecnicamente, mas travado por receio de preço/venda ou falta de envio.
- `'pausado_cliente'`: cliente não respondeu / aguardando retorno.
- `'entregue'`: finalizado e entregue (arquivado na memória histórica, sem cobranças).
- `'abandonado'`: descartado conscientemente.

#### 3.3 Intervenção Estratégica Autônoma
O método `generateStrategicProjectIntervention(project)` formula a abordagem específica:
- Para projetos desconhecidos: indaga se o projeto já foi entregue ou se continua em aberto.
- Para projetos em andamento sem prazo: cita as horas investidas, compara com o tempo usando Agentes IA (`aiAgentAcceleratedDays`) e sugere uma data/hora concreta para fechamento de versão.
- Para projetos prontos não entregues ou pausados: aborda o bloqueio comercial e propõe agendar o envio imediato da proposta/demonstração.

---

### PILAR 4: Sentinela Proativo ("Intrometido Inteligente") (`wakeWordService.ts` & `electron/systemOne.ts`)

1. **Classificação Ampla de Dúvidas e Dilemas:**
   - `evaluateAmbientIntervention(transcript)` detecta não apenas perguntas explícitas, mas qualquer hesitação, dilema técnico/artístico, preocupação com cliente/prazo ou reflexão em voz alta (`shouldIntervene: true`), bem como afirmações de preferência/conhecimento ditas no ambiente (`shouldMemorizeSilently: true`).
2. **Modos de Reação:**
   - **Modo Silencioso (Aprendizado Passivo):** Afirmações sobre gostos, rotinas e preferências são ingeridas no Grafo via `memoryCompressor.ingestInteraction` sem interromper o Senhor.
   - **Modo Intervenção Proativa:** Em caso de dúvida ou dilema aberto, o cooldown é reduzido de 90s para 35s, com tamanho mínimo de 12 caracteres, permitindo intervenção assertiva e oportuna.

---

## 3. NOVAS FERRAMENTAS NO ToolRegistry

| Ferramenta | Categoria | Risco | Confirmação | Descrição |
| :--- | :--- | :--- | :--- | :--- |
| `scan_workspace_projects` | `sistema` | `read` | Não | Varre Desktop, Documents e Downloads (zero-token), sincroniza no Grafo e retorna panorama e intervenções. |
| `update_project_status` | `projetos` | `write_reversible` | Não | Atualiza o estado do projeto, grava motivos/bloqueios no Grafo e cria agendamento na agenda. |
| `inspect_project_summary` | `leitura` | `read` | Não | Consulta o dossiê consolidado de um projeto em memória (0 tokens de re-leitura). |

---

## 4. CRITÉRIOS DE ACEITE DO PORTÃO

- [x] **Roteador Sistema 1:** `systemOne.selectOptimalModel` escolhe `free/qwen-3.8-max` para código, `free/deepseek-v4.1-flash` para reflexão/extração e `free/gemini-3.8-flash` para conversa rápida.
- [x] **Grafo Vivo e Biometria:** `enroll_voice` e `verifySpeaker` geram/atualizam o nó `bio_perfil_vocal_senhor` visível no `KnowledgeGraphView`.
- [x] **Hierarquia Ramificada:** Conversas sobre temas livres (ex.: pintura, iluminação natural, bloqueio comercial) geram nós com `hierarchyPath` multi-nível renderizados como constelações ramificadas no `KnowledgeGraphView.tsx`.
- [x] **Scanner Zero-Token:** `projectAuditor.ts` mapeia projetos no Desktop/Documents/Downloads sem enviar código bruto ao LLM, persistindo o resumo no Grafo.
- [x] **Entrevista e Cálculo de Cadência:** O Jarvis identifica projetos sem status definido, formula perguntas estratégicas, registra bloqueios e propõe prazos calculados com aceleração de Agentes IA.
- [x] **Sentinela Intrometido:** `evaluateAmbientDoubt` integrado ao `systemOne` detecta dúvidas implícitas e pensamentos em voz alta fora da regex antiga.
- [x] **100% dos Testes Verdes:** `npm test` passa sem erros de tipagem e sem regressão nas suítes anteriores.
