# Agente do Jarvis — validação a partir de a0975d0

Branch codex/etapa-1-desktop. Sem chamadas pagas, commit ou push.

## A — sem falhas novas reproduzíveis

Antes das alterações, os 13 casos de tests/guide/agentA.cjs falharam, incluindo funções ausentes e verificações estruturais do renderer. Após as alterações, todos passaram. O agente usa a captura atual para verificar uma proposta de conclusão, inclusive sem ação inicial. Há contexto recente em memória, priorização de controles, imagem até 1920 px de largura, hover, composição e prévia no cartão. A rota e a duração das chamadas são registradas no terminal. O cartão aceita aprovação vinculada à sessão e a uma amostra verificada do proprietário. A pergunta usa a voz local do Windows. Sem identidade vocal verificada, use o cartão.

- Windows real, janela de teste local a 96 DPI, binário compilado em cache. O ponteiro entrou no botão sem clicar. Passaram captura, proteção da sobreposição, UI Automation, clique simples e duplo, Unicode, atalho, tecla e rolagem.
- Simulado ou local. Typecheck, agent:test, ui:test (26 testes após a mudança), guide:test e engines:test passaram antes e depois. Em 50 arquivos de npm test executados individualmente com rede externa bloqueada, 31 passaram e 19 falharam na base. A primeira rodada posterior teve uma falha adicional de leitura de jarvis.log no teste de observabilidade. Repetindo os 50 arquivos com APPDATA temporário por teste, voltaram os mesmos 19 arquivos e mensagens de falha da base.
- Sem teste de fala pelo microfone, síntese audível, tooltip em aplicativo externo, modelo real ou envio real nesta etapa. O teste de hover real verificou entrada do mouse. Decisões de visão, composição, sinais de autorização, recusa, eco e correção conversacional foram simulados. A priorização de um alvo visível depende também da escolha do modelo.

## B — leitura do projeto, sem falhas novas

O agente pode listar, buscar e ler código a partir da raiz do aplicativo. O leitor em electron/projectReader.ts restringe extensões e tamanho, verifica caminhos reais e recusa pastas de dependências, artefatos de compilação, arquivos ocultos, chaves, binários e links. Há limites de saída e de chamadas. A resposta vai ao chat da HUD ou a uma nota nova. Não há operação de escrita no projeto nessa ferramenta.

- Windows real. Busca em electron/desktopAgent.ts, recusa de caminhos e links e criação de uma segunda nota em armazenamento temporário. O conteúdo da primeira foi preservado. Nenhuma nota pessoal foi usada.
- Simulado. Modelo, escolha da ferramenta e geração do diagnóstico. O teste incluiu conteúdo não confiável e ocultação de segredos conhecidos. Não houve diagnóstico de ponta a ponta pela HUD com um modelo remoto. Se o senhor usar um modelo externo, ele receberá os trechos filtrados. Formatos de segredo desconhecidos podem escapar do filtro.
- Passaram typecheck, agent:test, ui:test (26), guide:test e engines:test (18 + 6). Mesmas 19 falhas em 50 arquivos.

## C — GPT Live, sem falhas novas nos testes simulados

A opção gpt-live-1 da CheaperInference usa /v1/live/sessions no processo principal. A chave permanece nele. A implementação envia session.start, áudio PCM16 a 24 kHz em session.input_audio.append e session.close. Há encerramento por inatividade, interrupção, desligamento ou erro. A transcrição de entrada segue uma vez para o mesmo agente, mesmo sem evento de delegação. A resposta do modelo não autoriza ações.

O fluxo atual é por turno. Após encerrar a gravação manual, o Jarvis envia o áudio em blocos e aguarda o fechamento da sessão para processar a resposta. Não há conversa simultânea em tempo integral. O teste de catálogo na HUD não inicia uma sessão de voz. Não ativei o serviço nem alterei a escolha de modelo do senhor.

- Simulado. Servidor WebSocket local com credencial fictícia, áudio de teste, delegação, transcrição sem delegação, cancelamento, limite e erro. No renderer, apenas a transcrição do usuário chegou ao agente, uma única vez. Sem microfone físico, chamada ao provedor, áudio real ou cobrança.
- Passaram typecheck, agent:test, ui:test (27), guide:test (8 testes Rust e verificação do guia) e engines:test (18 + 11). Mesmas 19 falhas em 50 arquivos. git diff --check passou.

O protocolo e o modelo foram consultados na [referência da CheaperInference](https://www.cheaperinference.com/api-reference) e na [página do gpt-live-1](https://www.cheaperinference.com/models/gpt-live-1). Os eventos de transcrição e delegação seguem a [referência Live](https://developers.openai.com/api/reference/resources/live/primary-websocket). Compatibilidade real com o provedor ainda não foi validada.

## Arquivos com falha na base e nas três etapas

A comparação usa os 50 arquivos do script npm test em processos separados, para continuar após a primeira falha. A rede externa foi bloqueada. As rodadas finais de A, B e C usaram APPDATA isolado. A lista de falhas foi idêntica nas três etapas e na base. Isso não significa que a suíte inteira passou.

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
