# JARVIS Desktop

Assistente pessoal desktop em Electron, React e TypeScript para Windows, com modos **HUD** e **Orb**, transcrição local via Whisper.cpp, síntese de voz e memória seletiva por perfil.

## Configuração (`.env`)

O JARVIS carrega **exclusivamente** o arquivo `.env` localizado na raiz do projeto (tanto no processo principal do Electron quanto no Vite e nos scripts utilitários). O arquivo `.env` permanece fora do controle de versão (`.gitignore`) e nunca deve ser publicado.

### Variáveis reconhecidas (apenas nomes e finalidade)

#### Reconhecimento de voz (STT) e proteção de memória
| Variável | Finalidade |
| :--- | :--- |
| `STT_PRIMARY` | Define o motor primário de transcrição (`local` por padrão para Whisper local). |
| `LOCAL_STT_PRIORITY` | Habilita ou desabilita a inicialização e o uso prioritário do Whisper local. |
| `LOCAL_WHISPER_BIN_PATH` | Caminho do executável local `whisper-server.exe`. |
| `LOCAL_WHISPER_MODEL_PATH` | Caminho do modelo Whisper geral em disco. |
| `LOCAL_WHISPER_THREADS` | Número de threads de CPU para o perfil geral do Whisper. |
| `LOCAL_STT_MIN_FREE_RAM_MB` | Limite mínimo de RAM livre (MiB) exigido para abrir o modelo Whisper geral. |
| `LOCAL_WHISPER_ORB_MODEL_PATH` | Caminho do modelo Whisper dedicado ao Orb e ditado rápido (ex.: Small quantizado). |
| `LOCAL_WHISPER_ORB_THREADS` | Número de threads de CPU usadas pelo Whisper no perfil do Orb. |
| `LOCAL_WHISPER_ORB_MIN_FREE_RAM_MB` | Limite mínimo de RAM livre (MiB) exigido para iniciar o Whisper Small no Orb. |
| `LOCAL_WHISPER_PORT` | Porta HTTP local de loopback usada pelo `whisper-server.exe`. |
| `LOCAL_WHISPER_URL` | Endpoint HTTP explícito opcional para inferência local do Whisper. |
| `LOCAL_WHISPER_TIMEOUT_MS` | Tempo limite máximo (ms) por requisição de transcrição local. |
| `ALLOW_CLOUD_STT_FALLBACK` | Controla se falhas fora de sessão estritamente local podem recorrer à nuvem (desativado no modo local). |
| `AMBIENT_ALLOW_CLOUD_FALLBACK` | Controla se a escuta passiva pode recorrer a STT em nuvem (desativado por padrão). |
| `WAKEWORD_RAM_GUARD_PERCENT` | Percentual de uso de RAM acima do qual a escuta passiva entra em pausa automática. |
| `SPEAKER_VERIFY_THRESHOLD` | Limiar opcional de similaridade para verificação biométrica de locutor. |
| `GROQ_API_KEY` | Credencial opcional da API Groq (usada apenas quando explicitamente habilitada). |
| `GROQ_WHISPER_MODEL` | Identificador do modelo Whisper na Groq quando habilitado. |

#### Síntese de voz (TTS)
| Variável | Finalidade |
| :--- | :--- |
| `OPENROUTER_API_KEY` | Chave da OpenRouter para síntese de voz e rotas compatíveis de modelo. |
| `OPENROUTER_TTS_URL` | Endpoint HTTP de síntese de fala da OpenRouter. |
| `OPENROUTER_TTS_MODEL` | Modelo de síntese de voz utilizado na OpenRouter. |
| `OPENROUTER_TTS_FORMAT` | Formato de saída de áudio solicitado ao provedor (`pcm`, `mp3` ou `wav`). |
| `OPENROUTER_TTS_PCM_SAMPLE_RATE` | Taxa de amostragem (Hz) quando o formato de saída é PCM linear. |
| `OPENROUTER_TTS_SPEED` | Velocidade relativa da fala sintetizada. |
| `OPENROUTER_TTS_INSTRUCTIONS` | Instruções de tom, sotaque e estilo enviadas ao sintetizador. |
| `OPENROUTER_VOICE_REF_PATH` | Caminho local do áudio de referência de timbre do assistente. |
| `OPENROUTER_TTS_REF_TEXT` | Transcrição correspondente ao áudio de referência de voz. |
| `OPENROUTER_TTS_TIMEOUT_MS` | Tempo limite (ms) da síntese remota na OpenRouter. |
| `CHEAPER_INFERENCE_API_KEY` | Chave opcional de contingência para síntese/visão via Cheaper Inference. |
| `CHEAPER_TTS_ENABLED` | Ativa ou desativa a rota secundária de TTS via Cheaper Inference. |
| `CHEAPER_TTS_VOICE` | Voz padrão usada na rota secundária de TTS. |
| `PREFER_LOCAL_POCKET_TTS` | Define se o sintetizador local Pocket TTS deve ter preferência sobre o remoto. |
| `LOCAL_POCKET_TTS_EXECUTABLE` | Caminho do executável local do servidor Kyutai Pocket TTS. |
| `LOCAL_POCKET_TTS_ARGS` | Lista JSON de argumentos de linha de comando para o servidor Pocket TTS gerenciado. |
| `LOCAL_POCKET_TTS_URL` | Endpoint HTTP local do servidor Pocket TTS. |
| `LOCAL_POCKET_TTS_MODEL` | Modelo/idioma usado pelo Pocket TTS local. |
| `LOCAL_POCKET_TTS_VOICE` | Caminho opcional do áudio de referência para o Pocket TTS local. |
| `LOCAL_POCKET_TTS_TIMEOUT_MS` | Tempo limite (ms) para síntese local no Pocket TTS. |
| `ELEVENLABS_API_KEY` | Chave opcional para streaming WebSocket ElevenLabs. |
| `ELEVENLABS_VOICE_ID` | Identificador da voz na ElevenLabs. |

#### Modelos de linguagem (LLM) e visão
| Variável | Finalidade |
| :--- | :--- |
| `NVIDIA_API_KEY` | Chave da API NVIDIA NIM para os modelos principais e rápidos. |
| `NVIDIA_BASE_URL` | URL base da API compatível OpenAI da NVIDIA NIM. |
| `NVIDIA_DEFAULT_MODEL` | Modelo padrão multimodal/geral na NVIDIA NIM. |
| `NVIDIA_FAST_MODEL` | Modelo de baixa latência para respostas rápidas na NVIDIA NIM. |
| `NVIDIA_HEAVY_MODEL` | Modelo de raciocínio profundo na NVIDIA NIM. |
| `NVIDIA_STRUCTURED_MODEL` | Modelo para saídas estruturadas/JSON na NVIDIA NIM. |
| `GEMINI_API_KEY` | Chave da API Google Gemini. |
| `APINEX_API_KEY` | Chave da plataforma Apinex. |
| `APINEX_BASE_URL` | URL base da API Apinex. |
| `APINEX_MODEL` | Modelo padrão de chat na Apinex. |
| `APINEX_CODE_MODEL` | Modelo voltado a código na Apinex. |
| `APINEX_CLAIM_URL` | URL opcional para lembrete diário de resgate de cota. |
| `CLOUDFLARE_API_TOKEN` | Token da API Cloudflare Workers AI. |
| `CLOUDFLARE_ACCOUNT_ID` | Identificador da conta Cloudflare. |
| `CLOUDFLARE_MODEL` | Modelo de texto usado no fallback Cloudflare Workers AI. |
| `OPENAI_API_KEY` | Chave opcional da API OpenAI. |
| `OPENAI_MODEL` | Modelo de chat usado na OpenAI. |
| `HUGGINGFACE_API_KEY` | Chave opcional da API Hugging Face. |
| `HUGGINGFACE_MODEL` | Modelo usado na rota Hugging Face. |
| `OPENROUTER_CHAT_MODEL` | Modelo opcional de chat via OpenRouter. |
| `OPENROUTER_FAST_MODEL` | Modelo rápido opcional via OpenRouter. |
| `OPENROUTER_VISION_MODEL` | Modelo opcional de fallback de visão via OpenRouter. |
| `OLLAMA_BASE_URL` | Endpoint HTTP local do Ollama para contingência offline. |
| `OLLAMA_MODEL` | Modelo local do Ollama usado em contingência offline. |

#### Pesquisa web e integrações opcionais
| Variável | Finalidade |
| :--- | :--- |
| `SEARXNG_URL` | URL da instância local do SearXNG (ex.: container Docker local). |
| `TAVILY_API_KEY` | Chave opcional para busca de imagens/apoio via Tavily. |
| `SERPER_API_KEY` | Chave opcional para pesquisa via Serper. |
| `SPOTIFY_CLIENT_ID` | Client ID opcional para integração com Spotify. |
| `SPOTIFY_CLIENT_SECRET` | Client Secret opcional para integração com Spotify. |

## Desenvolvimento e Verificação

- [Guia visual do Windows](docs/guia-visual.md) — seleção de janela, consentimento por pedido e testes locais.
- `npm run dev:all` — inicia simultaneamente o servidor Vite e o Electron usando o `.env` da raiz.
- `npm run typecheck` — valida a tipagem do frontend, do processo principal Electron e dos testes.
- `npm run build` — gera o bundle de produção do renderer e compila o Electron.
- `node tests/hud/run.mjs` — executa a suíte de janela isolada do HUD e do Orb.
