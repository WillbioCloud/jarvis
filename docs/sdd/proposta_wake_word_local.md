# Proposta Técnica: Detecção de Wake Word Local no J.A.R.V.I.S. Desktop

**Documento de Arquitetura e Decisão Técnica**  
**Data:** 02/11/2026  
**Status:** Proposta para implementação na Etapa 7 / Rollout  
**Objetivo:** Eliminar o envio contínuo de áudio para APIs de nuvem (Cloudflare Workers AI / Groq Whisper) no modo sentinela 24/7, garantindo privacidade absoluta, consumo zero de banda em repouso e latência sub-50ms para ativação por voz ("Jarvis").

---

## 1. Motivação e Diagnóstico da Arquitetura Atual

No estado atual (Etapas 1 a 4.3), o modo sentinela opera com uma máquina de estados VAD (Voice Activity Detector) no renderer React (`wakeWordService.ts`), que monitora o microfone local e, ao detectar fala válida entre 250ms e 5500ms, despacha os buffers de áudio via IPC para transcrição em nuvem (`@cf/openai/whisper-large-v3-turbo` ou `groq/whisper-large-v3-turbo`).

### Limitações da Abordagem em Nuvem Atual:
1. **Consumo de Cota Diária e Cooldown:** Em ambientes com conversas ou ruídos de TV, transcrições em lote acumulam requisições HTTP, sujeitando o sentinela a limites de taxa (HTTP 429) ou esgotamento de neurônios da Cloudflare.
2. **Latência de Ativação:** O ciclo de ativação depende de RTT de rede + inferência do Whisper (mediana de 446ms a 815ms) antes mesmo de confirmar se a palavra dita foi "Jarvis".
3. **Privacidade Vocal:** O áudio ambiente pré-ativação trafega por provedores externos de nuvem, mesmo quando filtrado e higienizado sem retenção de texto em logs.

---

## 2. Comparativo Detalhado de Motores Locais

| Critério | **Picovoice Porcupine** | **openWakeWord** | **Vosk (Kaldi-based)** |
| :--- | :--- | :--- | :--- |
| **Licença** | Proprietária / Comercial | **Apache 2.0 (100% Open Source)** | **Apache 2.0 (100% Open Source)** |
| **Custo** | Free tier para até 3 dispositivos ativos; planos comerciais pagos por dispositivo/mês. Requer `AccessKey` online no boot. | **Totalmente Gratuito (Zero custo perpétuo)**; offline sem chave de ativação. | **Totalmente Gratuito (Zero custo perpétuo)**; offline sem chave de ativação. |
| **Acurácia no Windows** | **Excelente (98%+)**. Modelos acústicos treinados para palavras específicas com taxa de falso positivo quase nula. | **Muito Alta (95%+)**. Baseado em redes neurais profundas (TFLite / ONNX Runtime). Altamente robusto contra ruído ambiente. | **Média/Boa (88-92%)** para wake word isolado. Como é um ASR fonético completo com gramática, sofre mais com fonemas similares em TV. |
| **Consumo de Recursos** | Ultraleve: ~1-2% de 1 núcleo de CPU, ~20MB RAM. | Leve: ~3-5% CPU com ONNX Runtime (CPU), ~60MB RAM. | Moderado: ~5-10% CPU, modelo pequeno em memória (~120-250MB RAM). |
| **Treinamento de Palavra Customizada ("Jarvis")** | Feito no Picovoice Console (web); gera arquivo binário compilado `.ppn` específico para a plataforma. | Treinamento aberto com gerador sintético de áudio (Piper TTS) e fine-tuning em PyTorch; exporta direto para `.onnx` ou `.tflite`. | Define-se gramática restrita `["jarvis"]` em arquivo JSON de modelo existente (ex: `vosk-model-small-pt-0.3`). |
| **Integração no Electron / Node.js** | Pacote oficial `@picovoice/porcupine-node` com bindings pré-compilados C/C++ para Windows x64. | Via `onnxruntime-node` (suporte oficial multiplataforma de altíssimo desempenho) ou micro-serviço nativo Python/Node. | Pacote oficial `vosk` para Node.js com binários nativos para Windows. |

---

## 3. Avaliação Técnica e Recomendação Estratégica

### Opção 1: Picovoice Porcupine
- *Vantagens:* Extremamente eficiente em CPU/memória; API nativa limpa em Node.js (`@picovoice/porcupine-node`).
- *Desvantagens:* Exige conexão inicial com a internet para validar a `AccessKey` no Picovoice Cloud; licença restritiva para distribuição livre ou comercial sem plano enterprise.

### Opção 2: Vosk (Kaldi / Gramática Restrita)
- *Vantagens:* 100% open source e offline; modelo em português (`vosk-model-small-pt-0.3`) disponível.
- *Desvantagens:* Footprint de memória significativamente maior (~150MB); maior latência de decodificação fonética do que um modelo discriminativo especializado em wake word; maior taxa de falsos positivos em áudio contínuo.

### Opção 3: openWakeWord via ONNX Runtime (VENCEDOR RECOMENDADO ⭐)
- *Por que é a escolha ideal para o JARVIS?*
  1. **100% Gratuito e Licença Apache 2.0:** Sem chaves de API, sem limites de dispositivos, sem risco de expiração de token ou cobranças futuras.
  2. **Arquitetura Moderna:** Roda diretamente via `onnxruntime-node` (o mesmo runtime otimizado mantido pela Microsoft), suportando aceleração vetorial AVX2 no Windows sem necessitar compilar addons nativos C++ complexos.
  3. **Modelo Dedicado "Jarvis":** O ecossistema openWakeWord já possui modelos pré-treinados para "Jarvis" e "Hey Jarvis" treinados em centenas de milhares de variações acústicas sintéticas com augmentação de ruído.
  4. **Latência Inaudível:** Cada janela de predição (80ms de áudio) é inferida em menos de **3ms** em CPUs modernas, emitindo a probabilidade de ativação quase instantaneamente.

---

## 4. Roteiro Passo a Passo de Integração (Para a Etapa 7)

### Fase 1: Dependências e Asset Local
1. Instalar o runtime oficial de inferência ONNX no projeto:
   ```bash
   npm install onnxruntime-node
   ```
2. Baixar os modelos oficiais otimizados em `electron/assets/models/`:
   - `melspectrogram.onnx` (Conversor de áudio bruto 16kHz PCM para espectrograma mel)
   - `embedding_model.onnx` (Extrator de embeddings acústicos)
   - `jarvis.onnx` (Classificador binário da wake word "Jarvis")

### Fase 2: Módulo de Inferência Local no Processo Principal (`electron/wakeWordEngine.ts`)
1. Implementar o worker local que consome chunks de áudio PCM de 16kHz (1280 amostras = 80ms):
   ```typescript
   import * as ort from 'onnxruntime-node';

   export class LocalWakeWordEngine {
     private session: ort.InferenceSession | null = null;
     private threshold = 0.65; // Limiar calibrado contra falsos positivos

     public async init(modelPath: string): Promise<void> {
       this.session = await ort.InferenceSession.create(modelPath, {
         executionProviders: ['cpu'],
         graphOptimizationLevel: 'all',
       });
     }

     public async processChunk(pcm16k: Float32Array): Promise<boolean> {
       // Executa inferência em lote contínuo; retorna true quando a probabilidade ultrapassa o limiar
       ...
     }
   }
   ```

### Fase 3: Pipeline de Áudio Desacoplado no Renderer
1. O microfone em segundo plano no `wakeWordService.ts` passa a alimentar um ring buffer local leve via Web Audio API.
2. Em vez de enviar WAVs inteiros para transcrição na nuvem, envia streams compactos de PCM para o `LocalWakeWordEngine` via canal IPC de alta performance (`ipcRenderer.send('wakeword:audio-chunk')`).
3. Quando o classificador local atinge `confidence >= 0.70`, o evento `wakeword:detected` é disparado nativamente:
   - O orbe acende imediatamente em **Azul Claro Elétrico** (`0x00f5ff` - `listening`).
   - O pipeline de escuta ativa (Groq/Cloudflare) é engajado **apenas a partir deste instante** para transcrever o comando subsequente do usuário.

### Fase 4: Métricas Esperadas de Melhoria
- **Latência de Acionamento:** Redução de ~600ms (nuvem) para **< 30ms** (local).
- **Consumo de Cota Externa:** Redução de 100% no uso de STT em segundo plano (Groq e Cloudflare consumidos apenas durante comandos intencionais).
- **Privacidade do Usuário:** Nenhum som capturado antes do usuário dizer "Jarvis" sai da máquina local.

---

*Proposta registrada formalmente em `docs/sdd/proposta_wake_word_local.md`. Nenhuma dependência foi instalada antecipadamente, preservando a estabilidade da Etapa 4.3.*
