# Manual de Diretrizes e Regras Críticas do JARVIS (AGENTS.md)

Este documento é a **referência canônica e obrigatória** para qualquer Agente de IA, desenvolvedor ou colaborador que for manter ou refatorar o código do JARVIS.

Qualquer alteração que viole os padrões descritos neste arquivo causará regressões visuais, quebra de cliques, falhas no microfone ou instabilidade de posicionamento da janela no Windows. **Leia atentamente antes de modificar arquivos como `src/components/JarvisOrb.tsx`, `src/App.tsx`, `src/services/geminiStream.ts` ou `electron/main.ts`.**

---

## 1. Padrão Sagrado de Cores do Orbe 3D e HUD (Hierarquia Visual)

O Orbe possui 4 estados operacionais bem definidos e intuitivos. As cores devem possuir contraste nítido e imediato.

| Estado (`assistantState`) | Cor Exata (Hex Three.js) | Cor CSS / Glow | Descrição / Comportamento |
| :--- | :--- | :--- | :--- |
| **`listening`** *(Modo de Ouvir)* | **`0x00f5ff`** | `#00f5ff` / `border-cyan-300` / `rgba(0,245,255,0.95)` | **Azul Claro Elétrico Intenso (Vibrante / Luminoso)**. Usado sempre que o microfone estiver ativo captando voz. **NUNCA usar azul escuro ou vermelho/rose**. |
| **`idle`** *(Repouso / Normal)* | **`0x1d4ed8`** | `#1d4ed8` / `rgba(29,78,216,0.45)` | **Azul Normal / Royal (Profundo)**. Estado de espera passiva. Visivelmente muito mais escuro e sóbrio do que o modo de ouvir. |
| **`thinking`** *(Processando IA)* | **`0xf59e0b`** | `#f59e0b` / `rgba(245,158,11,0.55)` | **Dourado Holográfico / Âmbar**. Indicando rotação acelerada e raciocínio do modelo Gemini / ferramentas do sistema. |
| **`speaking`** *(Falando / TTS)* | **`0x10b981`** | `#10b981` / `rgba(16,185,129,0.55)` | **Verde Esmeralda Quântico**. Enquanto a voz da ElevenLabs estiver em streaming pelos alto-falantes. |

### Regras Obrigatórias das Cores:
1. **Diferenciação Estrita entre "Azul Claro" e "Azul Normal":**
   - O modo de repouso (`idle`) deve permanecer em **Azul Normal** (`0x1d4ed8`).
   - O modo de escuta (`listening`) deve SEMPRE acender em **Azul Claro Elétrico** (`0x00f5ff`), acompanhado do Halo pulsante em `rgba(0, 245, 255, 0.95)` e do badge superior `"OUVINDO"`.
2. **Consistência Visual no HUD:**
   - No modo Spotlight/HUD (`src/App.tsx`), o Arc Reactor e os botões de microfone devem usar a mesma paleta (`bg-cyan-400`, `shadow-[0_0_14px_#00f5ff]`).
   - **NUNCA** utilizar `rose-500` ou tons avermelhados para o estado de escuta de voz; o vermelho é restrito a erros críticos do sistema.

---

## 2. Controle de Feedback Vocal e Ciclo de Fala (Clique para Falar / Parar)

### Sincronização Obrigatória no JSX (`src/App.tsx`)
O componente `JarvisOrb` deve SEMPRE receber o estado amarrado à gravação ativa:
```tsx
<JarvisOrb 
  intensity={orbIntensity} 
  state={isVoiceRecording ? 'listening' : assistantState} 
  onClick={...}
/>
```
> **Por que isso é crítico?**  
> Se o microfone estiver ligado (`isVoiceRecording === true`), o Orbe visualmente tem que refletir `listening` (Azul Claro) mesmo antes de qualquer sincronização assíncrona do `assistantState`.

### Lógica do Clique no Orbe (`onClick`):
1. **Se `isVoiceRecording` estiver ativo:** Invoca `stopAndSendVoice()`, finalizando a gravação e enviando o áudio para o pipeline.
2. **Se o Jarvis estiver falando (`assistantState === 'speaking'`):** Invoca `jarvisStreamService.registerInterruption()`, interrompe a fala imediatamente e engaja `startVoiceListening(true)`.
3. **Se estiver em repouso (`idle`):** Invoca `startVoiceListening()`.

### Auto-Escuta após Perguntas do Jarvis:
Tanto em `runVoicePipeline` quanto em `handleSubmit`, quando o Jarvis conclui sua fala (`onAudioEnd`) no modo Orbe:
- Se a última resposta terminar com interrogação (`lastAnswer.endsWith('?')`), deve-se disparar um `setTimeout` de ~600ms para aguardar o fim do eco acústico e reabrir o microfone automaticamente (`startVoiceListeningRef.current(false)`).

---

## 3. Prevenção do Bug Crítico de "Duplo Clique" e Arraste do Orbe

### Histórico da Causa Raiz do Bug:
Em versões anteriores, `handleOrbClick()` foi colocado tanto no `onPointerUp` quanto no `onClick` do contêiner do Orbe.  
Nos navegadores e no Electron, um clique de mouse dispara a seguinte sequência:
1. `pointerdown`
2. `pointerup` (onde o 1º `handleOrbClick()` abria o microfone e definia `isVoiceRecording = true`)
3. `click` (disparado imediatamente depois, onde o 2º `handleOrbClick()` lia `isVoiceRecording === true` e **fechava o microfone 5 milissegundos depois**!)

O resultado era que o Orbe piscava por 1 frame em azul claro e voltava imediatamente para o azul normal de repouso, parecendo que o clique não funcionava.

### A Estrutura Definitiva e Intocável em `src/components/JarvisOrb.tsx`:
```tsx
const dragStateRef = useRef<{ 
  dragging: boolean; 
  startX: number; 
  startY: number; 
  originX: number; 
  originY: number; 
  moved: boolean 
}>({
  dragging: false,
  startX: 0,
  startY: 0,
  originX: 0,
  originY: 0,
  moved: false,
});

const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
  e.currentTarget.setPointerCapture(e.pointerId);
  window.electronAPI?.setDragging?.(true);
  dragStateRef.current = {
    dragging: true,
    startX: e.screenX,
    startY: e.screenY,
    originX: e.screenX,
    originY: e.screenY,
    moved: false,
  };
};

const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
  if (!dragStateRef.current.dragging) return;
  const totalDist = Math.hypot(e.screenX - dragStateRef.current.originX, e.screenY - dragStateRef.current.originY);
  if (totalDist > 6) {
    dragStateRef.current.moved = true;
    const dx = e.screenX - dragStateRef.current.startX;
    const dy = e.screenY - dragStateRef.current.startY;
    dragStateRef.current.startX = e.screenX;
    dragStateRef.current.startY = e.screenY;
    window.electronAPI?.moveWindowBy(dx, dy);
  }
};

const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
  if (!dragStateRef.current.dragging) return;
  try {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  } catch {}
  window.electronAPI?.setDragging?.(false);
  dragStateRef.current.dragging = false;
  // ATENÇÃO: NUNCA chamar handleOrbClick() aqui!
};

const handleClick = () => {
  // Se o orbe foi arrastado mais de 6 pixels, descarta o clique para não acionar a fala
  if (dragStateRef.current.moved) {
    dragStateRef.current.moved = false;
    return;
  }
  handleOrbClick(); // Executado rigorosamente UMA ÚNICA VEZ por clique real
};
```

---

## 4. Cuidados com a Janela do Electron (`electron/main.ts`) no Windows

1. **`setIgnoreMouseEvents`:**
   - **NÃO crie loops/intervalos periódicos (ex: 30ms) chamando `mainWindow.setIgnoreMouseEvents(true, { forward: true })`.**
   - No Windows, isso faz com que o sistema operacional encaminhe cliques da janela transparente para a Área de Trabalho, inutilizando cliques e arrastes no Orbe e no painel lateral.
   - Mantenha `mainWindow.setIgnoreMouseEvents(false)` ativo no modo Orbe e durante o manuseio da janela.
2. **Redimensionamento da Janela ao Abrir/Fechar Agenda:**
   - Modo Orbe isolado: `400 x 400` pixels.
   - Modo Orbe com Agenda aberta: `(400 + 360) x 400 = 760 x 400` pixels, garantindo que o Orbe permaneça visível à direita ou esquerda e não seja cortado da tela.
   - Modo HUD: `780 x 530` pixels centralizado.

---

## 5. Sistema de Lembretes vs Compromissos (`electron/reminders.ts` & `src/services/geminiStream.ts`)

1. **Separação Rigorosa de Tipos:**
   - Tarefas com data/hora em horário comercial ou eventos marcados (médico, reunião, encontro) devem ter `type: 'appointment'`.
   - Lembretes rápidos ou de hábitos (beber água, tomar remédio daqui a 5 minutos) devem ter `type: 'reminder'`.
2. **Persistência em Disco:**
   - Armazenados em arquivo JSON seguro (`jarvis_reminders.json` no diretório `userData`).
   - O React em `src/App.tsx` sincroniza esses dados via `listReminders()` e assina o listener `onRemindersUpdated()`. **Nunca remova essas assinaturas do `useEffect`.**
3. **Abertura do Painel Lateral via Tag:**
   - Quando o usuário pede para ver a agenda ("quais meus lembretes", "abra a agenda"), o LLM deve emitir a tag `[[ACTION:show_reminders]]` ou a ferramenta `show_reminders`, que aciona `window.electronAPI.openRemindersPanel()`.

---

## 6. Personalidade e Comunicação

O JARVIS é um mordomo e assistente de altíssima fidelidade tecnológica, inspirado na IA de Tony Stark:
- Trate sempre o usuário como **"senhor"**.
- Mantenha tom sofisticado, calmo, preciso e solícito ("Pois não, senhor", "Como desejar, senhor", "Compromisso registrado com sucesso, senhor").
- Nunca use respostas infantis ou que quebrem a imersão de um assistente de inteligência artificial de elite.

---
*Documento registrado na raiz do projeto. Qualquer agente deve consultar e seguir integralmente estas diretrizes.*
