# Decomposição Técnica — Etapa 5.5 (Biometria Vocal ECAPA-TDNN & Motor Sistema 1 LAYA)

## 1. Visão Geral e Justificativa Arquitetural

A **Etapa 5.5** foi introduzida como uma ponte estratégica entre a **Etapa 5 (ToolRegistry Unificado)** e a **Etapa 6 (Persona Modular)** para resolver simultaneamente três débitos de segurança e precisão cognitiva identificados nos diagnósticos anteriores:

1. **Blindagem Contra Falsos Comandos de Áudio (D10 / Segurança Biométrica):**
   - No modelo anterior, qualquer voz captada pelo microfone (inclusive áudio de vídeos, televisão ou terceiros no ambiente) que pronunciasse comandos como *"apague a memória"* ou *"salve uma nota"* era processada indiscriminadamente pelo pipeline de voz.
   - A introdução do **Speaker Authentication (ECAPA-TDNN)** permite extrair uma impressão vocal matemática (embedding de 192 dimensões) e verificar se o locutor é o legítimo Senhor (`verified: true`), bloqueando ferramentas perigosas com erro `BIOMETRIC_MISMATCH`.

2. **Superação do Roteamento Frágil por Expressões Regulares (Diagnóstico D7):**
   - Até a Etapa 5, o roteamento local dependia de padrões estáticos em `detectLocalToolIntent`. Perguntas conceituais de programação (ex: *"o que é closure?"*, *"como funciona recursão?"*) corriam o risco de serem confundidas com buscas de fatos em tempo real ou exigir chamada desnecessária ao Gemini/Apinex.
   - O motor **Sistema 1 (LAYA)** introduz um classificador neural rápido baseado nos primitivos Jev (`Noul`, `Choice`, `Score`), operando em `< 35ms` localmente na CPU e eliminando consumo indevido de cota externa.

3. **Independência Absoluta de Python e Resiliência Offline:**
   - 100% da arquitetura roda no processo principal do Electron / Node.js em TypeScript.
   - Para garantir execução determinística e 100% verde em qualquer ambiente de CI ou máquina sem binários ONNX baixados, ambos os módulos implementam **fallback matemático/espectral de alta fidelidade em TypeScript puro**, garantindo zero falhas em testes offline.

---

## 2. Análise de Abordagens, Prós e Contras

| Critério | Abordagem A: Subprocesso Python (SpeechBrain / PyTorch) | Abordagem B: ONNX Runtime Node.js Nativo + Fallback TS Puro | Abordagem C: Apenas Regex / Heurísticas de Volume |
| :--- | :--- | :--- | :--- |
| **Latência** | Alta (> 250ms por chamada via IPC/stdio) | **Ultrabaixa (< 25ms para biometria, < 35ms para Sistema 1)** | Baixa (< 5ms), porém burra |
| **Complexidade de Deploy** | Crítica (requer Python, venv, torch, 2GB+ dependências) | **Nula (zero dependência de Python, roda em Node.js puro)** | Nula |
| **Precisão Biométrica** | Alta | **Alta (ECAPA-TDNN 192d L2 + Cosine Similarity)** | Inexistente (não distingue vozes) |
| **Resiliência Offline** | Frágil se o ambiente Python quebrar | **Máxima (fallback determinístico em TS caso .onnx ausente)** | Máxima |
| **Segurança** | Superfície ampla com scripts externos | **Isolamento total no processo Electron Main** | Vulnerável a qualquer voz |

**Decisão:** Abordagem B — `onnxruntime-node` com carregamento dinâmico e fallback em TypeScript puro.

---

## 3. Matriz de Riscos e Mitigações

1. **Risco: Ausência de Modelo ONNX em Disco durante `npm test`:**
   - *Mitigação:* `speakerAuth.ts` e `systemOne.ts` implementam fallback matemático determinístico. Se `onnxruntime-node` ou os arquivos `.onnx` não estiverem presentes em `electron/assets/models/`, os motores utilizam bancos de filtros Log-Mel espectrais e protótipos semânticos em TS puro, garantindo 100% de aprovação e execução determinística.
2. **Risco: Corrupção do Arquivo de Voiceprints (`jarvis_voiceprints.json`):**
   - *Mitigação:* Gravação atômica utilizando arquivo temporário (`.tmp`) seguido de `renameSync`. Caso ocorra corrupção no JSON, o arquivo é movido para quarentena (`jarvis_voiceprints.corrupt-<timestamp>.json`) e o sistema reinicia com base limpa, sem crash.
3. **Risco: Falsos Rejeitos de Locutor Legítimo por Variação de Tom:**
   - *Mitigação:* Threshold calibrado em `0.78` de similaridade de cosseno e algoritmo de centroide dinâmico cumulativo com atualização ponderada durante novo enrollment.

---

## 4. Decomposição das 6 Sub-tarefas

### Sub-tarefa 5.5.1 — Motor de Biometria Vocal (`electron/speakerAuth.ts`)
- Implementar extração espectral (Hamming + Log-Mel 80 bandas) e geração de embedding normalizado (192 floats).
- Comparação de similaridade de cosseno: `dot(v1, v2) / (norm(v1) * norm(v2))`.
- Persistência atômica e quarentena em `userData/jarvis_voiceprints.json`.
- Métodos públicos: `enrollVoiceSample`, `verifySpeaker`, `getVoiceStatus`, `resetVoiceprints`.
- Handlers IPC em `electron/main.ts`, ponte em `electron/preload.ts` e tipagem em `src/types/electron.d.ts`.

### Sub-tarefa 5.5.2 — Motor Sistema 1 Estilo Jev (`electron/systemOne.ts` e `src/services/systemOneClient.ts`)
- Operadores tipados:
  - `noul(state, question, threshold?)`: Retorna probabilidade booleana calibrada `{ yes, no, verdict, latencyMs }`.
  - `choice(state, choices)`: Distribuição de probabilidade sobre rotas/ferramentas `{ topChoice, confidence, probabilities, latencyMs }`.
  - `score(state, rubric)`: Avaliação escalar `{ score, latencyMs }`.
- Função `decideToolRoute(query, context)` resolvendo o diagnóstico **D7**:
  - Dúvidas conceituais estáveis ("o que é closure?", "como funciona debounce?") roteiam para `'chat_llm'` com `needsWebSearch: false`.
  - Consultas em tempo real ("cotação do dólar", "notícias de inteligência artificial hoje") roteiam para `'search_web'` com `needsWebSearch: true`.
- Exposição IPC e integração ao `detectLocalToolIntent` preservando todos os fast-paths anteriores.

### Sub-tarefa 5.5.3 — Blindagem Biométrica no `ToolRegistry` e Novas Ferramentas (`src/services/toolRegistry.ts`)
- Campo `speakerVerification?: { verified: boolean; speaker?: string; score?: number; ownerEnrolled?: boolean }` no `ToolExecutionContext`.
- Se `ownerEnrolled === true` e `verified === false` para ferramentas de risco `write_destructive`, bloquear execução imediatamente com `ToolOutcome.failure(..., 'BIOMETRIC_MISMATCH')`.
- Três novas ferramentas registradas:
  - `enroll_voice`: cadastrar/atualizar voz do Senhor com o último áudio capturado.
  - `verify_voice_status`: inspecionar status e score da última fala.
  - `reset_voiceprint`: excluir biometria vocal (risco `write_destructive`, exige confirmação vocal).

### Sub-tarefa 5.5.4 — Integração no Pipeline de Voz e Observabilidade (`electron/main.ts`, `electron/log.ts`, `src/services/geminiStream.ts`)
- No handler de transcrição (`cloudflare:transcribe`), rodar verificação biométrica em paralelo e anexar metadados `{ speaker, score, verified, ownerEnrolled }`.
- Reter em memória no backend o último buffer WAV válido da sessão (`lastAudioBuffer`) para viabilizar cadastro imediato com o comando *"Jarvis, cadastre minha voz"*.
- Atualizar `runtime:status` com blocos `biometrics` e `systemOne`, e atualizar `diagnoseLastFailure` em `electron/log.ts`.

### Sub-tarefa 5.5.5 — Suítes de Testes Unitários e de Portão
- `tests/unit/speakerAuth.test.ts`: 100% de cobertura de extração, similaridade, enrollment, persistência, quarentena e rejeição de impostor.
- `tests/unit/systemOne.test.ts`: validação dos operadores `noul`, `choice`, `score`, latência `< 50ms` e resolução do diagnóstico D7.
- `docs/sdd/test_stage5_5_biometrics_system1.ts`: teste ponta a ponta do portão da Etapa 5.5.
- Atualização do script `test` em `package.json`.

### Sub-tarefa 5.5.6 — Verificação do Gate Oficial e Fechamento
- Execução completa de `npm test`.
- Gravação do log literal em `docs/sdd/logs/npm-test-stage5_5.txt`.
- Atualização de `docs/sdd/PROGRESSO.md` e `docs/sdd/DIVERGENCIAS.md`.
- Resumo executivo de até 10 linhas e parada para comando do Senhor.
