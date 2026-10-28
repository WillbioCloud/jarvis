# Manual de Engenharia e Arquitetura do JARVIS (GEMINI.md)

Este documento foi elaborado para fornecer aos modelos e agentes **Google Gemini / Antigravity** uma visão técnica integral, arquitetural e comportamental da base de código do **JARVIS Desktop**.

---

## 1. Visão Geral do Projeto

O **JARVIS** é um assistente de inteligência artificial desktop pessoal de altíssima fidelidade e ultra-baixa latência, inspirado no assistente do Homem de Ferro (Tony Stark). 

Projetado para rodar nativamente no **Windows**, o assistente opera em dois modos de interface transparentes e sem bordas:
1. **Modo HUD (Spotlight / Raycast):** Janela centralizada (`780 x 530px`) com abas de conversa, grafo de memória sináptica e agenda de compromissos.
2. **Modo Orbe (3D Holográfico):** Orbe flutuante renderizado em WebGL/Three.js (`400 x 400px` isolado ou `760 x 400px` com painel de agenda aberto), livremente arrastável pela tela e responsivo à voz do usuário.

---

## 2. Stack Tecnológico

| Camada | Tecnologia | Detalhes |
| :--- | :--- | :--- |
| **Desktop Shell** | Electron 45 | Janelas transparentes (`transparent: true`, `frame: false`, `alwaysOnTop: true`), IPC seguro via `contextBridge`. |
| **Renderer UI** | React 19 + TypeScript | Interface ultra-rápida, hooks com refs de sincronização imediata para evitar closures obsoletas. |
| **Estilização** | Tailwind CSS v4 + Vanilla CSS | Design futurista Stark Industries, glassmorphism com blur 2xl e sombras de plasma ciano/dourado/esmeralda. |
| **Computação Gráfica 3D** | Three.js | Icosaedro geodésico wireframe, esfera de plasma com 8.000 partículas Fibonacci e 3 anéis giroscópicos magnéticos. |
| **Inteligência Central (LLM)** | Google Gemini (`@google/genai`) | Streaming token-a-token com `ai.models.generateContentStream`, tool calling local e fallback automático. |
| **Reconhecimento de Voz (STT)**| Cloudflare Workers AI Whisper | Endpoint `@cf/openai/whisper` com proxy no Vite e gravação direta de áudio PCM/WAV via Web Audio API. |
| **Síntese de Voz (TTS)** | ElevenLabs Streaming WebSocket | Streaming de áudio PCM 24000Hz de latência mínima sem buffer intermediário via `AudioStreamPlayer`. |
| **Persistência de Dados** | JSON Seguro (`userData`) | Compromissos e lembretes persistidos em `jarvis_reminders.json` e histórico em LocalStorage com expiração de 30 dias. |

---

## 3. Mapa da Estrutura de Arquivos

```
jarvis/
├── AGENTS.md                   # Regras críticas para agentes de IA (cores, cliques, janelas)
├── GEMINI.md                   # Este manual técnico de engenharia para o Gemini
├── package.json                # Dependências e scripts de execução (npm run dev:all)
├── vite.config.mts             # Configuração do Vite, Tailwind v4, proxy Cloudflare e defines de env
├── tsconfig.json               # TypeScript para o React / Renderer
├── tsconfig.electron.json      # TypeScript para o processo principal do Electron
├── electron/                   # Backend desktop (Node.js / Electron)
│   ├── main.ts                 # Criação de janelas, modos (HUD/Orb), atalhos globais e IPC
│   ├── preload.ts              # Ponte de APIs protegidas para o window.electronAPI
│   ├── reminders.ts            # Gerenciador de loop autônomo, arquivo JSON e notificações de agenda
│   ├── tools.ts                # Ferramentas nativas do Windows (PowerShell, foco de janelas, web)
│   └── electron.d.ts           # Declaração global TypeScript do window.electronAPI
└── src/                        # Frontend desktop (React / WebGL)
    ├── App.tsx                 # Orquestrador mestre de estado, layouts HUD/Orbe e pipelines de voz
    ├── components/
    │   ├── JarvisOrb.tsx       # Orbe 3D Three.js com partículas sonoras, anéis e drag/click seguro
    │   └── KnowledgeGraphView.tsx # Visualizador de grafo de memória neural e sinapses
    └── services/
        ├── geminiStream.ts     # Serviço principal LLM Gemini, fallbacks, system prompt e executor de tools
        ├── voiceRecorder.ts    # Captura de microfone Web Audio API com detector de silêncio e VU meter
        ├── wakeWordService.ts  # Sentinela de escuta de palavra-chave ("Jarvis") em segundo plano
        └── chatHistoryService.ts # Ciclo de memória de 30 dias com auditoria de expiração
```

---

## 4. Padrão Sagrado de Cores do Orbe (Hierarquia Visual)

O Orbe possui 4 estados operacionais estritamente diferenciados. As cores devem manter contraste imediato:

```
+-----------------------------------------------------------------------------------+
|  Estado (assistantState) | Cor Three.js | Cor Visual / Glow   | Significado       |
+--------------------------+--------------+---------------------+-------------------+
|  'listening' (Ouvindo)   |  0x00f5ff    |  #00f5ff / Ciano    | Microfone ativo   |
|  'idle' (Repouso)        |  0x1d4ed8    |  #1d4ed8 / Royal    | Espera passiva    |
|  'thinking' (Pensando)   |  0xf59e0b    |  #f59e0b / Dourado  | Gemini raciocinando|
|  'speaking' (Falando)    |  0x10b981    |  #10b981 / Esmeralda| ElevenLabs áudio  |
+-----------------------------------------------------------------------------------+
```

### Regras Críticas de Cores:
1. **Diferenciação Obrigatória:** `listening` **SEMPRE** é **Azul Claro Elétrico Intenso** (`0x00f5ff` / `#00f5ff`). O repouso (`idle`) é **Azul Normal / Profundo** (`0x1d4ed8`).
2. **Sem Tons Avermelhados para Escuta:** Nunca use `rose-500` para o modo de escuta. A cor vermelha é reservada a falhas críticas.
3. **Propagação de Estado no JSX:** No `src/App.tsx`, o componente `JarvisOrb` deve receber:
   ```tsx
   state={isVoiceRecording ? 'listening' : assistantState}
   ```

---

## 5. Regras Críticas de Interação e Prevenção de Bugs

### A. Prevenção do Bug de "Duplo Clique" no Orbe (`src/components/JarvisOrb.tsx`)
- **Problema Histórico:** Vincular `handleOrbClick()` ao `onPointerUp` E ao `onClick` fazia com que um clique do mouse disparasse o microfone no `pointerup` e o cancelasse 5ms depois no `click`.
- **Regra:** O arraste da janela é gerenciado exclusivamente via ponteiros (`onPointerDown`, `onPointerMove`, `onPointerUp`). O clique para alternar fala/parada deve ser executado **rigorosamente uma única vez** dentro de `onClick={handleClick}`, conferindo `if (!dragStateRef.current.moved)`.

### B. Manuseio de Janela Transparente no Windows (`electron/main.ts`)
- **Problema Histórico:** Chamar `mainWindow.setIgnoreMouseEvents(true, { forward: true })` em loops temporizados (ex: 30ms) faz com que o Windows repasse os cliques para a Área de Trabalho, travando cliques no Orbe e nos botões.
- **Regra:** Manter `mainWindow.setIgnoreMouseEvents(false)` ativo no modo Orbe e durante o manuseio da interface.

### C. Redimensionamento Dinâmico ao Abrir a Agenda
- Modo Orbe isolado: `400 x 400` pixels.
- Modo Orbe com Agenda aberta: `760 x 400` pixels (`400px` do Orbe + `360px` do painel lateral).
- O Orbe deve permanecer ancorado à direita (`justify-end`) para que a abertura da agenda à esquerda não cause saltos nem corte o canvas 3D.

---

## 6. Sistema de Lembretes vs Compromissos

A separação entre lembretes e compromissos é estrita:
- **`type: 'reminder'`**: Tarefas pontuais de curto prazo ou hábitos (ex: "beber água daqui a 20 minutos", "tomar remédio").
- **`type: 'appointment'`**: Eventos com data e horário em calendário ou compromissos externos (médico, reunião, almoço, encontro).

### Persistência:
- Arquivo: `jarvis_reminders.json` na pasta de dados do Electron (`app.getPath('userData')`).
- Sincronização em tempo real via IPC: canais `reminders:list`, `reminders:updated`, `reminders:panel-open`.

---

## 7. Ciclo de Interrupção Vocal (Barge-in) e Auto-Escuta

1. **Interrupção Imediata (Barge-in):**  
   Se o Jarvis estiver falando (`assistantState === 'speaking'`) e o usuário clicar no Orbe ou falar a palavra de ativação "Jarvis":
   - O áudio é imediatamente abortado (`jarvisStreamService.registerInterruption()`).
   - O microfone é aberto sem latência para ouvir o novo comando.
2. **Auto-Escuta após Perguntas:**  
   Se o Jarvis concluir sua fala (`onAudioEnd`) e a última frase terminar com ponto de interrogação (`?`), aguarda-se um intervalo acústico de ~600ms e o microfone reabre automaticamente (`startVoiceListeningRef.current(false)`), permitindo diálogo conversacional contínuo.

---

## 8. Ciclo de Memória Neural Autônoma (30 Dias)

- Implementado em `src/services/chatHistoryService.ts`.
- O histórico de conversas opera em um ciclo contínuo de 30 dias.
- Quando faltam 0 dias para o fim do ciclo, um banner de aviso surge no topo do HUD perguntando ao usuário se deseja estender por mais 30 dias (`handleExtendMemory`) ou realizar o purge das conversas antigas (`handlePurgeMemory`), preservando os conhecimentos essenciais no grafo.

---

## 9. Comandos de Desenvolvimento e Build

```bash
# Executar simultaneamente o Vite Dev Server e o Electron com Hot-Reload:
npm run dev:all

# Compilar o código do processo principal do Electron:
npx tsc -p tsconfig.electron.json

# Verificar tipagem do React sem gerar arquivos:
npx tsc --noEmit

# Gerar o bundle de produção do Vite:
npx vite build
```

---

## 10. Persona e Tom do JARVIS

- **Tratamento:** O JARVIS **sempre** se dirige ao usuário como **"senhor"**.
- **Tom de Voz:** Sofisticado, conciso, calmo, técnico e prestativo.
- **Frases de Efeito:** "Pois não, senhor.", "Às suas ordens, senhor.", "Compromisso agendado com sucesso, senhor.", "Sistemas operando com máxima eficiência."
- **Imersão:** Nunca quebre o personagem agindo como um chatbot genérico. O JARVIS é uma inteligência artificial de elite.

---
*Documento canônico para desenvolvimento sob o ecossistema Gemini. Mantenha estas diretrizes como base em qualquer refatoração.*
