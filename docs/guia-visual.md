# Guia visual no Windows

O senhor pode abrir **HUD → Ferramentas → Guia visual**. Escolha uma janela e o modelo visual, escreva a pergunta e marque **Habilitar visão remota só para este pedido**. Trocar a janela ou o modelo limpa a autorização. Selecione **Localizar** e traga a janela escolhida para frente em até 10 segundos. Mantenha o alvo visível. O painel flutuante pode ser arrastado pela barra de título antes da consulta.

A autorização vale para um único envio da pergunta e de uma imagem da janela ao provedor exibido no Guia. Trocar a janela ou o modelo exige nova autorização. A imagem pode conter informações pessoais. **Parar**, Esc no painel, minimizar ou fechar cancelam a espera e removem a seta. O cancelamento não recolhe dados já transmitidos. O guia não envia áudio, títulos de outras janelas, ferramentas ou histórico. A imagem fica em memória. Não há gravação de vídeo, captura periódica, movimentação do cursor ou execução de ações.

## Fluxo e limites

- O painel local usa um preload separado. O HUD só pode abrir o painel. A ferramenta antiga `capture_screen` recusa capturas do desktop. A pergunta do guia não entra no chat, no ditado, na memória ou na sessão de voz.
- O componente Rust enumera janelas sem miniaturas. Confere HWND, processo, thread, título e foco antes de chamar [PrintWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow) uma vez. A área inclui a moldura da janela. Uma falha, imagem uniforme, área acima de 12 milhões de pixels ou PNG maior que 8 MB encerra o pedido. Aplicativos com renderização acelerada podem devolver conteúdo parcial, mesmo que a API indique sucesso.
- Cada abertura começa com CheaperInference / DeepSeek V4.1 Flash 1214 (`deepseek-v4.1-flash-1214`). O processo principal usa a configuração existente `CHEAPER_INFERENCE_API_KEY`. As opções manuais da NVIDIA usam `NVIDIA_API_KEY` e incluem Super VL (`nvidia/nemotron-3.5-super-vl-120b-a12b`) e Nemotron 3 Nano Omni Reasoning (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`).
- Cada consulta usa exclusivamente o modelo escolhido, sem reenvio ou troca automática de provedor. Texto visível é dado não confiável. Só uma caixa válida, com tipo compatível, pode gerar a seta. O painel usa mensagens locais para ausência ou ambiguidade.
- O diagnóstico inclui `model`, `httpStatus`, `sendToHttpMs` e `sendToArrowMs`. O tempo até a seta fica nulo se ela não aparecer. HTTP 513 indica falha HTTP. Uma posição inválida recebe `invalid_position`. Para medir erro de localização em uma posição válida, o teste compara a ponta da seta com os limites do menu Arquivo informados pelo Windows.
- O modelo fornece uma caixa de 0 a 1000 em cada eixo. O guia projeta o centro nos pixels físicos do retângulo e aplica [screenToDipPoint](https://www.electronjs.org/docs/latest/api/screen#screenscreentodippointpoint-windows-linux) uma vez. O Electron posiciona a ponta da seta em uma janela transparente, sem foco, que deixa passar os cliques. Duração máxima de 3,2 s.
- A validação de foco, posição, tamanho, DPI e identidade se repete antes do envio e antes da indicação. [WinEvents](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook) invalidam o pedido em alterações sinalizadas de conteúdo, rolagem ou seleção. O ponto final também precisa pertencer à janela. Aplicativos que redesenham pixels sem emitir eventos, como alguns jogos, vídeos e telas em canvas, podem mudar sem detecção. Não há segundo print para comparar pixels.
- O tempo limite do pedido é 35 s, incluindo a espera pelo foco. A captura termina antes da consulta. O processo Rust permanece apenas para verificar a validade da janela e é encerrado junto com a indicação.

## Referências consultadas

- openSkydive, [Apache 2.0](https://github.com/ThinkFlowLab/openSkydive/blob/HEAD/LICENSE). [Janela e metadados](https://github.com/ThinkFlowLab/openSkydive/blob/HEAD/bridge/openskydive_bridge/window_frames.py), [transformação das coordenadas](https://github.com/ThinkFlowLab/openSkydive/blob/HEAD/bridge/openskydive_bridge/pointer.py) e [indicadores](https://github.com/ThinkFlowLab/openSkydive/blob/HEAD/src-tauri/src/ring.rs).
- DeskDive, [MIT](https://github.com/lymvista/DeskDive/blob/HEAD/LICENSE-MIT) ou [Apache 2.0](https://github.com/lymvista/DeskDive/blob/HEAD/LICENSE-APACHE). [Seleção por HWND](https://github.com/lymvista/DeskDive/blob/HEAD/src/desktop/win32/focus.rs), [captura GDI do desktop e DPI](https://github.com/lymvista/DeskDive/blob/HEAD/src/desktop/win32/gdi.rs) e [camadas Win32 sem ativação](https://github.com/lymvista/DeskDive/blob/HEAD/src/overlay/win32.rs).

A consulta foi somente de leitura. O Jarvis implementa o próprio fluxo e não incorpora código ou módulos de controle desses projetos.

## Verificação local

Em Windows com Rust, ferramentas de compilação MSVC e dependências do Jarvis, `npm run guide:build` gera o executável. O build e `dev:all` incluem essa etapa. Com dependências do Cargo em cache e Node 26, `npm run guide:test` roda os testes Rust e compila os testes TypeScript. Na execução dos cenários simulados o Node bloqueia rede, processos filhos e escrita em disco.

`node tests/hud/run.mjs --guide-only` verifica o modelo exibido no Guia e em **Configurações → Avançado → Modelos por função**, a troca de modelo e a renovação da autorização em janelas ocultas, sem capturar janelas reais.

### Reprodução no Windows com Bloco de Notas vazio

Em Windows 11, a pergunta “Onde fica o botão de fechar?” reproduziu o cancelamento original. O foco já havia sido aceito e `PrintWindow` havia produzido a imagem. Ao processar os eventos em `after_capture`, o Rust recebeu `EVENT_OBJECT_NAMECHANGE` (32780, objeto de janela 0, filho 0) no próprio HWND. A validação original tratou a notificação como mudança sem conferir o título. O pedido terminou antes da transmissão.

Uma leitura local confirmou que o título se repetia sem alteração. O filtro ignora apenas essa combinação quando a leitura do título tem sucesso e coincide exatamente com o título selecionado. Renomeação de controles, título diferente, leitura indisponível, mudança de posição, foco, escala, tamanho ou identidade continuam invalidando o pedido. Uma segunda falha classificava “botão de fechar” como `unspecified_close` e recusava até uma resposta `window_close` válida. O guia agora aceita esse tipo para a pergunta e continua recusando alvos ambíguos e respostas de fechamento de aba.

O comando interativo `npm run guide:test:windows` é separado das suítes sem desktop. Requer a sessão Windows desbloqueada, .NET Framework com UI Automation, Rust e as dependências do projeto. Abre o painel real do Guia em Electron isolado e procura uma nova janela vazia do Bloco de Notas. O teste exige um único documento vazio e localiza o botão de título pela acessibilidade. Ativa Localizar dentro do renderer e troca o foco pelo Windows, sem mover o mouse ou clicar no alvo. Não carrega o restante do Jarvis. A API é substituída em memória, sem acesso à NVIDIA. Não use o teclado ou troque o foco durante essa execução. O teste não fecha documentos.

| Cenário real com inferência simulada | Resultado |
| --- | --- |
| Janela parada | Seta visível, ponta dentro do botão a 1,12 px do centro, foco mantido no Bloco de Notas |
| Troca para o Guia durante a espera | Primeiro evento invalidante 32779 (`EVENT_OBJECT_LOCATIONCHANGE`) na janela raiz, seguida da confirmação do Guia em primeiro plano por `GetForegroundWindow`. Resposta tardia descartada |
| Parar durante a espera | `stopped`, sem seta tardia |
| Remoção da seleção durante a espera | `target_changed`, sem seta tardia |

A posição de referência veio do retângulo do botão informado pelo Windows. A medida usa a posição da janela Electron visível e a transformação da ponta do SVG, sem fotografar a tela. O modelo simulado usa esse retângulo para devolver uma caixa normalizada. A medida avalia captura, projeção e exibição, sem medir reconhecimento visual.

**NVIDIA real, uma tentativa separada.** Após autorização manual no Guia, a captura da janela vazia passou pela validação e a API devolveu HTTP 503 durante a inferência. Não houve posição do modelo nem seta remota. Não houve reenvio. O diagnóstico inicial classificava respostas HTTP sem sucesso como `api_rejected`. Agora erros 5xx recebem `api_unavailable`.

O registro `[Guide]` inclui etapa, motivo, evento nativo quando disponível e estado do envio. `not_sent` e `mock_not_sent` indicam ausência de envio. `attempted_unconfirmed` indica que o pedido começou, sem confirmação de recebimento. `http_NNN` indica o status retornado pela API, sem garantir que o modelo tenha processado a imagem. A captura inválida, a falha de rede, a recusa HTTP, a indisponibilidade do serviço e a posição inválida têm diagnósticos distintos. Não são registrados conteúdo do modelo, imagem, pergunta, título, identificador da janela ou chave.

### Resultados com imagens sintéticas

Quatro PNGs com dois alvos conhecidos foram gerados em memória. Janelas restauradas em origens físicas (83, 111), (432, 176), (−2130, 203) e (2280, 320) usaram respectivamente 100%, 125%, 150% e 200%. As respostas simuladas indicaram o X da janela do Chrome e o X da aba do ChatGPT em caixas diferentes. O teste verifica a projeção dessas caixas até a ponta da seta. Não mede o reconhecimento do modelo.

| Cenário | Dentro do alvo | Mediana do pedido à seta | P95 | Erro máximo |
| --- | ---: | ---: | ---: | ---: |
| Guia | 40/40 | 47,38 ms | 54,60 ms | 1,42 px |
| Guia com Orb ativo | 40/40 | 47,40 ms | 47,82 ms | 1,42 px |

O relógio inclui 45 ms de espera artificial e termina na exibição simulada. Exclui espera pelo foco, captura real, criação de janela nativa, rede e inferência. Erro mediano após arredondamento de tela de 0,56 px. Nenhum print transmitido e nenhum evento de teclado ou mouse.

- Passaram os três testes Rust, a validação das quatro bordas, as verificações de consentimento, janela inacessível, troca de janela, mudanças de foco, tamanho, conteúdo, posição e escala, quatro pontos de cancelamento, alvos ausentes, ambíguos e inválidos. O teste de IPC simulou Electron, processo filho e API, inclusive pedido duplicado e remoção da seta.
- O controlador real do Orb processou callbacks com sinal PCM sintético e gravador simulado. Nos dois cenários de áudio houve 40 amostras. O atraso P95 além do intervalo de 40 ms foi 7,84 ms sem guia e 7,74 ms com guia. Não houve interrupção observada nessa bancada. Nenhum microfone ou alto-falante real foi usado.
- Passaram `typecheck`, build do renderer e do Electron, Rust release, Clippy, `orbContinuousSession`, `orbContext`, `orbTail`, `orbTvAndEchoGate`, `selectiveMemoryFirst` e `toolRegistry`. O teste isolado `orbLatency.test.ts` falhou duas vezes na linha 137. Esperava uma interrupção do TTS e observou zero, sem carregar o guia. O fluxo de voz foi mantido.
- Esses números sintéticos não incluem o teste interativo do Windows descrito acima.
