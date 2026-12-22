# Voz do Orb no Windows

## Onde estava o atraso

Usei a voz Microsoft Maria Desktop para sintetizar em memória a pergunta pública “Qual é a capital do Brasil?”. O WAV tem 2.856 ms, PCM mono de 16 bits a 16 kHz. O computador tem Ryzen 5 5600GT e 7.729 MiB de RAM visível. A Radeon integrada aparece no Windows. O whisper-server instalado selecionou o backend CPU Haswell e informou que não encontrou GPU compatível.

Para cada perfil usei o mesmo WAV e a mesma configuração nos dois caminhos. A rota direta faz POST no servidor local. A rota Jarvis usa `executeModeAwareStt` com `localOnly` e `LocalSttService`, sem React, IPC, microfone ou vocabulário privado. O primeiro pedido de cada rota usa um processo recém-iniciado. O segundo reutiliza o processo. O cache de arquivos do Windows pode estar quente.

| Perfil e caminho | Início até servidor pronto | Primeiro pedido | Pedido a quente | Pico do processo |
| --- | ---: | ---: | ---: | ---: |
| Original direto | 1.331 ms | 24.286 ms | 23.859 ms | 780 MiB |
| Original Jarvis | 1.295 ms | 24.041 ms | 23.520 ms | 787 MiB |
| Orb direto | 624 ms | 493 ms | 453 ms | 318 MiB |
| Orb Jarvis | 519 ms | 497 ms | 550 ms | 318 MiB |

O carregamento inclui inicialização, leitura do modelo e sondagem HTTP. A duração do pedido inclui transporte local e inferência. A conversão avulsa custou 0,4–5,9 ms e produziu bytes idênticos. Não havia fila no ensaio sequencial. No Orb, o tempo interno do POST até o resultado foi 496 e 549 ms, respectivamente. A frase final coincidiu em todas as linhas após normalização de caixa e pontuação. O pico é o PeakWorkingSet64 do whisper-server, sem Electron e demais programas.

- O original usa `ggml-large-v3-turbo-q5_0.bin`, três threads e contexto de áudio completo. Reduzir só o contexto para 192 ainda levou cerca de 11 s e a frase deixou de coincidir.
- O perfil do Orb usa `ggml-small-q5_1.bin` multilíngue já instalado, português, seis threads e contexto dimensionado pelo WAV. O servidor permanece residente. O perfil sem o prompt longo e sem forçar `-nt` foi o que funcionou com voz de fundo. As parciais usam a mesma captura, com janela móvel de até 3,2 s, a partir de 1,1 s de fala. Uma nova hipótese substitui a anterior. Só o WAV final entra no fluxo de comandos.
- O mínimo de inicialização do Small no Orb é 600 MiB livres, configurável em `LOCAL_WHISPER_ORB_MIN_FREE_RAM_MB`. Houve picos de até 352 MiB em configurações intermediárias. A proteção geral de 1.024 MiB chegou a bloquear a abertura do processo com 840 MiB livres e continua valendo para o modelo grande. A configuração do modelo geral foi preservada. O perfil específico pode ser ajustado em `LOCAL_WHISPER_ORB_MODEL_PATH` e `LOCAL_WHISPER_ORB_THREADS`. Se o Small estiver ausente, o tempo do modelo geral pode inviabilizar a prévia.
- Antes, um timeout de teste de 150 ms deixou o processo ativo. O tempo acumulado de CPU cresceu mais 4.015 ms após o retorno ao cliente. Agora há uma inferência ativa e no máximo um final pendente. Em sobreposição deliberada, a prévia extra foi descartada e o final esperou 532 ms. Com timeout de teste de 80 ms, o filho gerenciado saiu e a próxima chamada abriu outro processo e transcreveu. O limite configurado de 45.000 ms permanece. Um servidor externo tem ciclo de vida próprio.
- `failed to encode` não se reproduziu nos ensaios. A falta de memória na inicialização e a lentidão com pouca concorrência são observações separadas. O serviço identifica a mensagem do encoder no stderr, registra RAM livre sem transcrição e reinicia o filho na próxima chamada. A causa do erro histórico permanece indeterminada.

## Da fala ao primeiro áudio

Bancada com Electron oculto no Windows. Usei o mesmo WAV, uma espera temporizada de fim de turno, o serviço de STT do projeto, a pergunta sintética fixa, o modelo rápido NVIDIA `nvidia/nemotron-3.5-lightning-30b-a3b` e o TTS OpenRouter `fish-audio/s3-pro:free`. Os serviços receberam somente texto, sem histórico nem referência de voz. A resposta solicitada tinha duas frases. O teste termina quando o relógio do Web Audio avança após iniciar a fonte com ganho zero. Não mede o som nos alto-falantes nem percorre a janela completa do app.

| Medida | Original | Orb ajustado |
| --- | ---: | ---: |
| Primeira parcial desde o início do WAV | indisponível | 1.546 ms |
| Espera desde o fim do WAV | 1.159 ms | 963 ms |
| STT final | 25.719 ms | 458 ms |
| Pedido ao roteador | 1.437 ms | 1.292 ms |
| Pedido ao modelo até texto útil | 5.926 ms | 527 ms |
| Texto útil até disparar síntese | 0 ms | 14 ms |
| TTS até receber áudio | 1.722 ms | 868 ms |
| Decodificação e início do player | 104 ms | 24 ms |
| **Fim do WAV até áudio** | **36.067 ms** | **4.146 ms** |

São amostras individuais. A bancada fixou o modelo rápido e cronometrou o pedido de classificação separadamente. No app, o roteamento existente continua escolhendo o modelo. Apenas na resposta de voz rápida desse modelo NVIDIA, o pedido usa `enable_thinking: false`. A síntese começou em 541 ms, antes da geração completa em 646 ms. Uma rodada intermediária com streaming e raciocínio padrão levou 10.147 ms no total. A rede, o prompt real, o provedor e a amostra de voz configurada podem alterar bastante os tempos. A contribuição de cada ajuste não foi isolada estatisticamente.

## Validação

- No Web Audio, alimentei o gravador real com uma fonte sintética em primeiro plano e outra voz em loop a volume baixo para representar uma TV. Em uma rodada final, houve um início de fala, três parciais, uma confirmação correta e zero tracks ativas após desligar. A primeira parcial em 1.620 ms errou uma palavra incompleta e a segunda a corrigiu. O silêncio até a confirmação foi de 729 ms.
- Os testes automatizados cobrem pausa de 1.120 ms após preposição, cancelamento de turnos, correção durante reprodução simulada, rejeição após timeout, envio por texto e abertura antiga do microfone resolvendo depois da nova. Na versão desse ensaio o histórico usava três falas e ampliava para nove. A nova separação de canais está descrita em [HUD.md](HUD.md).
- O teste de escuta ambiente espera 20 s de buffer e o código existente usa 33 s. O teste de memória e roteamento espera outra frase para o perfil biométrico sem cadastro. Essas duas verificações continuam falhando e estão fora do fluxo manual do Orb.
- Falta testar fala espontânea, nomes próprios, TV real, retorno acústico dos alto-falantes e liberação do dispositivo físico no Windows. Comandos mais curtos que o tempo da primeira prévia podem mostrar somente o texto final. O filtro de eco e os limiares de volume não garantem distinguir outra pessoa falando perto do microfone.

Para repetir a comparação local e os testes de concorrência, use a raiz do projeto no Windows com a voz Maria instalada.

```powershell
npx tsx scripts/bench-voice.cjs --baseline
npx tsx scripts/bench-voice.cjs --stress
npx tsx tests/unit/orbLatency.test.ts
npx tsx tests/unit/orbContinuousSession.test.ts
```

A telemetria local do Orb indica primeira parcial, silêncio, STT, preparação, primeiro texto útil, tempo até a frase, síntese com reprodução e total. A bancada de provedores foi executada separadamente. O script acima usa apenas o servidor Whisper em loopback.

## Comparação após separar o chat e o Orb

Bancada Windows com cópia do código anterior à mudança. Mesmo WAV sintético de 2.856 ms, servidor local aquecido, pedido parcial no instante 1.100 ms e pausa fixa de 960 ms. O STT final foi executado antes de injetar a transcrição confirmada no serviço do Orb. Para isolar os dados do perfil, foi usada uma pergunta pública fixa no modelo rápido NVIDIA e uma frase pública fixa na síntese OpenRouter, sem referência de voz. O áudio foi decodificado em uma janela Electron oculta com ganho zero. A medida termina com o avanço do relógio de áudio. Não inclui roteador remoto, VAD real, microfone nem alto-falantes físicos.

| Par | Versão | Primeira parcial desde o início | Início do áudio desde o fim |
| --- | --- | ---: | ---: |
| 1 | Anterior | 1.490 ms | 3.298 ms |
| 1 | Atual | 1.481 ms | 2.810 ms |
| 2 | Anterior | 1.514 ms | 2.713 ms |
| 2 | Atual | 1.478 ms | 2.738 ms |

A tabela inclui apenas pares completos. Duas tentativas consecutivas não produziram medidas. A repetição com intervalo de um segundo entre processos completou o segundo par. A amostra é pequena e inclui variação de rede. Não compare diretamente com a tabela histórica, que cronometrou o roteador separadamente.
