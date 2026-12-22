# HUD do JARVIS

## Chat, anexos e voz

A janela abre centralizada em 1562 × 768, limitada pela área útil do monitor. HUD e Orb são modos da mesma janela. A troca de modo ou foco preserva a sessão contínua. Para encerrá-la, clique novamente no microfone do Orb ou use Esc nele.

O microfone do HUD dita no campo editável. O gravador de uma fala entrega o WAV ao Whisper local, sem biometria, vocabulário de outros turnos ou fallback para nuvem. Parar ou fazer uma pausa termina o ditado. Cancelar, ocultar, trocar de modo ou de perfil descarta resultados atrasados. A palavra de ativação fica suspensa durante o ditado. Com a sessão do Orb ativa, o HUD informa quem está usando o dispositivo.

O clipe aceita PNG, JPEG e WebP até 10 MB e TXT, MD, JSON, CSV e LOG em UTF-8 até 24 mil caracteres. A escolha é local. Enviar ou pressionar Enter envia uma imagem JPEG de até 1280 × 720 ou o texto do arquivo ao modelo remoto. A rota de visão usa Cheaper Inference e a alternativa de visão configurada do OpenRouter. Texto usa a rota de chat pesada configurada. Em caso de erro de leitura, o rascunho continua no campo. Anexos são dados e não acionam ferramentas nem alteram a persona. O histórico guarda nome e mensagem, sem o arquivo bruto.

Com a voz desligada, a resposta fica no chat. Com a voz ativa, o mesmo envio produz uma resposta falada pelo Orb. Nenhum rascunho, histórico do chat ou texto falado é copiado entre as interfaces. A análise do arquivo segue o contexto recente do canal de destino. Para outra análise dos pixels ou do arquivo bruto, anexe novamente.

## Persona e memória

Em Configurações, Perfil, edite a persona. A formalidade também pode ser ajustada por solicitação direta no perfil proprietário. A voz exige confirmação biométrica para alterar o perfil. O estilo de síntese depende do suporte do TTS. As regras de segurança permanecem separadas.

A janela do Orb contém quatro pares curtos. O resumo local extrai afirmações explícitas em português, limita-se a 12 itens e recupera até três pela coincidência de assunto ou tipo de consulta. Formulações ambíguas podem exigir esclarecimento. O desligamento limpa os turnos e o resumo temporário. Para persistir uma decisão no perfil proprietário, peça explicitamente, por exemplo “Guarde que decidimos usar PostgreSQL”. Para substituir uma decisão permanente também depois de reiniciar, peça para guardar a correção. O visitante não grava decisões em disco.

## Palco

O HUD consome as coordenadas compiladas por `hologramEngine.subscribe` enquanto permanece no modo HUD. Só desenha pontos numéricos com limites de tamanho e posição. A formação dura até 950 ms e o quadro final é estático. O modo externo `stage` e as ferramentas que solicitam o Orb mantêm seu comportamento. Uma imagem HTTPS no histórico pode ser aberta no palco. A seção Arquivos também abre imagens e vídeos locais em elementos de mídia sem enviar o arquivo ao chat.

## Verificação local

Execute `node tests/hud/run.mjs` na raiz. O teste abre uma janela Electron isolada, bloqueia rede e microfone, monta o aplicativo com respostas de teste e usa o preload e os controles de janela reais. A bancada verifica tamanho, troca de modo, ocultação, envio, anexos, ditado e exclusão mútua com gravação e provedores simulados. O teste de parciais do HUD exercita somente o hook isolado. As capturas ficam em `node_modules/.cache/jarvis-hud-test/`. A entrada de teste não faz parte do build do aplicativo.
