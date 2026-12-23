# Jarvis — prova do agente de desktop com Nano Omni

Branch `codex/etapa-1-desktop`.

## Passo 1 — bloqueado antes do Chrome

Três requisições reais à NVIDIA com nvidia/nemotron-3-nano-omni-30b-a3b-reasoning. Entrada sintética de 256 × 256 pixels azuis e ferramenta report_color. Nenhuma decisão simulada. As três retornaram HTTP 503 com “content safety screening is temporarily unavailable”. Não houve chamada de ferramenta, evidência de cota esgotada ou confirmação de incompatibilidade. Nenhuma captura do desktop enviada. Chrome, nova aba e Instagram não testados.

## Passos 2 a 4 — não iniciados

Dependem da aprovação do passo anterior. Motor antigo mantido. Nenhum modelo local ou serviço pago acionado.

## Passo 1 — nova prova com OpenRouter e CheaperInference

O OpenRouter retornou HTTP 429 por limite diário do Nano Omni gratuito. O DeepSeek deepseek-v4.1-flash-1214 identificou a cor da imagem com uma ferramenta real. O script temporário teve um erro de importação antes das tentativas, corrigido sem chamada à API.

Chrome real no Windows, perfil descartável aberto pelo teste. Cada ação foi escolhida pelo DeepSeek via CheaperInference. O teste apenas restringiu as ações à janela e ao destino autorizados.

1. Roteamento sem decisão válida, saída de 160 tokens. Aumentado o orçamento remoto para 1024.
2. Ctrl+T executado. A conferência do campo focado falhou na digitação. Ajustadas a orientação de foco e a validação do editor.
3. Ctrl+T, Ctrl+L, URL e Enter executados. Sem confirmação do título do Instagram. A janela mudou durante a revalidação antes de outro Ctrl+L e o componente nativo encerrou com changed.

Resultado final sem aprovação. Soma de usage.cost das chamadas da CheaperInference, incluindo a prova inicial, US$ 0,000591. Nenhuma quarta tentativa. A correção posterior descarta a captura desatualizada e reobserva a mesma janela, com limite de duas falhas. Compilação nativa e npm run agent:test passaram. A mudança durante captura foi simulada nesse teste local e ainda precisa de validação real. Passos 2 a 4 suspensos. Coarena não localizada nas conexões do Jarvis.

## Passo 1 — aprovado com GPT-6.2 Sol da Coarena

O catálogo autenticado informou preço zero para entrada e saída de gpt-6-2-sol. A prova de imagem e ferramenta retornou blue. No Windows real, o teste abriu o Chrome em perfil temporário e o modelo escolheu desktop, Ctrl+T, Ctrl+L, texto do endereço, Enter e verify. O teste detectou Instagram no título após a navegação e o agente concluiu na primeira tentativa (~19 s). Nenhuma decisão simulada, nenhum login. O resultado confirma o motor diretamente, sem passar pela HUD. O custo individual não foi informado pela API.

## Passo 2 — HUD real do Windows com GPT-6.2 Sol

Conferidas na HUD e no catálogo persistido as escolhas de planejador e visão. O catálogo autenticado da Coarena informou entrada e saída a zero. Nenhuma decisão simulada. Os comandos entraram no campo Mensagem da HUD real, com o Chrome temporário em foco anterior.

- Nova aba e Instagram passaram. A UI Automation confirmou a aba inicial preservada e a aba do Instagram em primeiro plano.
- Restauração passou. Após fechar apenas a aba de teste, o título mudou para a página local. O comando pela HUD restaurou o Instagram.
- Configurações e Sistema passaram. Conferidos os controles Tela, Som, Energia e Armazenamento.
- O teste do perfil pessoal ficou inicialmente bloqueado pela revisão automática da transmissão de capturas.

### Resultado final do passo 2

Após autorização para enviar à Coarena as capturas e controles do perfil, o Chrome abriu Ricardo Macedo, mas o Jarvis informou falta de progresso. Dois perfis tinham o mesmo nome curto. A correção rejeita nomes ambíguos e verifica uma janela nova, o diretório do último perfil usado e o botão da barra do navegador fora do documento. A repetição passou no Windows real usando a HUD em uma instância de teste separada, com o agente atualizado, a conexão cadastrada e o Sol decidindo. Memória, lembretes e configuração geral não foram registrados nessa instância. O teste cobriu a abertura do perfil em janela nova. A instância original permaneceu aberta.

- Reais: quatro cenários da HUD com o Sol, clique e clique duplo, rolagem, entrada Unicode, teclas, captura e controles UI Automation. O novo binário foi compilado e validado em diretório separado porque o executável padrão estava em uso.
- Locais ou simulados: typecheck, agent:test, ui:test (25), engines:test (24), guide:test (incluindo 8 testes Rust) passaram. A captura ativa ficou em agent.rs. O teste do guia agora verifica movimento e restauração do cursor nativo e ausência da janela de seta.
- npm test parou em autonomousMemoryAndRouting.test.ts:73. A hierarquia de voz esperada diverge da hierarquia do perfil ativo. Execução individual dos 50 arquivos com rede externa bloqueada: 31 passaram, 19 falharam. Os 19 também falharam com fontes do HEAD 936fb3f, 17 com as mesmas mensagens. As etapas 9 e 13 falharam em pontos diferentes na cópia isolada (criação de pasta e ausência da amostra de voz). Não foi confirmada a mesma causa nessas duas.
- Decisão: o passo 2 não foi aprovado na suíte geral. Motor antigo preservado. Passos 3 e 4 não iniciados. Sem chamadas pagas, commit ou push nesta rodada.

### Arquivos com falhas na execução individual

- tests/unit/autonomousMemoryAndRouting.test.ts
- tests/unit/orbLatency.test.ts
- tests/unit/programmingRouting.test.ts
- tests/unit/sentinelVad.test.ts
- docs/sdd/test_stage1_security.ts
- docs/sdd/test_stage3_1_patch.ts
- docs/sdd/test_stage3_3_patch.ts
- docs/sdd/test_stage5_registry.ts
- docs/sdd/test_stage5_6_autonomy_projects.ts
- docs/sdd/test_stage7_agent_loop.ts
- docs/sdd/test_stage9_knowledge_search_and_tactile.ts
- docs/sdd/test_stage10_refactor_and_offline_survival.ts
- docs/sdd/test_stage11_hydrogen_tts_and_background_runner.ts
- docs/sdd/test_stage12_nvidia_nim_migration.ts
- docs/sdd/test_stage13_parakeet_stt_and_openrouter_tts.ts
- docs/sdd/test_stage14_continuous_listening_and_social.ts
- docs/sdd/test_stage14_6_identity_audio_graph.ts
- docs/sdd/test_stage14_8_natural_listening_and_selection_vision.ts
- docs/sdd/test_stage15_hologram_engine_and_stage.ts
