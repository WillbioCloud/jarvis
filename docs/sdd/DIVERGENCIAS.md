# Divergências — SDD v2 vs. Código Real

Este documento registra as diferenças identificadas entre o texto da especificação (`SDD_JARVIS_AGENTE_v2.md`) e a realidade encontrada na base de código. Pela Regra 4 de trabalho do agente: **o código real vence**.

---

| # | Item no SDD v2 | Realidade no Código | Impacto / Resolução |
|---|---|---|---|
| **DIV-01** | SDD cita caminho `electron/electron.d.ts` | O arquivo de tipos globais está em `src/types/electron.d.ts` | Ajustar referências de documentação e importações; o arquivo real `src/types/electron.d.ts` é a fonte da verdade de tipagem IPC. |
| **DIV-02** | SDD cita `max_tokens: 350` em todos os provedores | Em `main.ts` e `geminiStream.ts`, Cloudflare e Apinex usam 350, mas o fallback DeepInfra em `geminiStream.ts:2342` usa `max_tokens: 220` | Agrava ainda mais o problema D2: com 220 tokens é impossível gerar qualquer documento estruturado sem corte. |
| **DIV-03** | SearXNG local em `localhost:8080` (hipótese de instabilidade) | Teste ativo em `http://localhost:8080/healthz` retornou HTTP 200 | SearXNG local está ativo e operando com sucesso no ambiente atual do Windows. |
| **DIV-04** | Formato de tags `[[ACTION:...]]` no prompt | Foi recentemente adicionada proteção determinística para horários e imagem | O roteador de intenções possui casos específicos já corrigidos, mas a cauda do array `parts` permanece vulnerável ao corte de 6000 caracteres. |
| **DIV-05** | Etapa 1 previa allowlist estática hardcoded de comandos (`start chrome`, etc.) | Na Etapa 4.4 (D7), o lançamento de apps foi migrado para um registro extensível em disco (`userData/apps.json`) com execução estrita sem shell (`shell: false`), suporte a alvos exe/lnk/uri, desativação de apps de risco por padrão (ex.: League of Legends / Riot Client), confirmação nativa no processo principal para aplicativos desabilitados ou não cadastrados, e suporte à intenção local "abra/abrir/inicie X". | Eleva drasticamente a segurança do sistema operacional eliminando qualquer shell intermediário (`cmd.exe`), bloqueia injeção de argumentos e comandos, e permite persistência customizada e segura de aplicativos autorizados pelo usuário. |
| **DIV-06** | SDD v2 previa transição direta da Etapa 5 (ToolRegistry) para a Etapa 6 (Persona Modular) | Por decisão arquitetural do Senhor, foi inserida a Etapa 5.5 (Biometria Vocal ECAPA-TDNN + Motor Sistema 1 LAYA em Node.js/Electron) antes da Etapa 6. | Resolve antecipadamente o diagnóstico D7 (substituindo regex frágil antes do LLM por classificador neural < 50ms), antecipa a blindagem vocal contra falsos disparos de áudio (D10) e adiciona bloqueio biométrico (BIOMETRIC_MISMATCH) às ferramentas destrutivas do ToolRegistry da Etapa 5 sem dependência de Python. |
