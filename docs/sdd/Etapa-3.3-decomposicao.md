# Decomposição Técnica — Etapa 3.3 (Patch Curto de Rigor, Segurança e Fidelidade)

## 1. Visão Geral e Objetivos

Esta etapa implementa refinamentos cirúrgicos na memória de trabalho, segurança de sistema de arquivos e execução de processos, além de sanear as suítes de testes para eliminar asserções tautológicas, isolar testes de integração e validar o comportamento real dos componentes.

---

## 2. Itens Implementados

### 2.1 workingMemory & hasSaveIntent Refinado
- **Instrução Explícita de `useLastContent:true`:** No bloco de memória de trabalho injetado em turnos normais (`buildContextBlock`), a instrução ao modelo foi ajustada para exigir explicitamente:
  `"Para salvar este conteúdo emita save_note com useLastContent:true."`
- **Prompt Estático:** O prompt do sistema em `src/services/geminiStream.ts` exige a flag `useLastContent:true` sem ambiguidades.
- **`hasSaveIntent` Preciso:**
  - O veto global às expressões `"vou fazer"`, `"como era"` e `"qual era"` foi restringido para atuar **apenas** quando a frase **não** contiver um verbo explícito de salvamento. Frases como `"gostei, vou fazer sábado, salva isso"` agora retornam `true`.
  - Adicionado suporte a expressões frequentes: `"pode salvar"`, `"salva/guarda/anota (nas|na|no|em) (notas|nota|bloco)"`.
  - Saudações isoladas (`"salve"`) e perguntas (`"como era a receita?"`) continuam retornando `false`.

### 2.2 Raízes Permitidas Expandidas (`tools.ts`)
- Incluídos os diretórios `pictures` (Imagens/Fotos), `music` (Músicas) e `videos` (Vídeos) nas raízes autorizadas de `isPathAllowed`, na busca de arquivos de `read_file`, e na resolução de nomes de `open_folder` e `list_directory`.
- Comando vocal `"abra a pasta de imagens"` e similares funcionam de forma nativa e segura.

### 2.3 Mitigação de Forja de Origin em Shells
- `cmd`, `powershell` e `terminal` foram removidos do `EXACT_APP_MAP` até a Etapa 5.
- **Risco Mitigado:** Com `webSecurity: false`, um script no renderer poderia enviar `origin: 'user'` para `tools:execute`. Na Etapa 5, essa verificação será tratada no processo principal via diálogo nativo (`dialog.showMessageBox`).

### 2.4 Allowlist Estrita em `write_file` e Proteção Sensível por Nome Exato
- **Allowlist de Extensões:** Substituída a blocklist por uma allowlist restrita: apenas `.txt`, `.md`, `.csv` e `.json`.
- **Proteção do Projeto:** Arquivos `.json` não podem ser criados ou sobrescritos dentro da pasta do projeto (protege `package.json`, `tsconfig.json`, etc.).
- **`isSensitivePath`:** O padrão de arquivo sensível casa apenas nomes exatos (`.env`, `id_rsa`, `credentials`, `Cookies`, `Login Data`, `Local State`), eliminando o falso positivo onde nomes legítimos como `"receita de cookies.docx"` eram bloqueados.

### 2.5 `launch_app`: Resolução no Código de Saída e Timeout
- Processos iniciados com `shell: true` resolvem com base no evento `'exit'` (código de saída 0).
- Se o processo sair com código diferente de 0, a ferramenta reporta erro.
- Timeout de segurança configurado para ~1,5 s para aplicativos que permanecem em execução sem fechar o descritor de console.

### 2.6 `memoryCompressor`: Limite de Captura e Separação de Seções
- **Limite de Nome:** Captura de nome/tratamento limitada a 1–3 palavras, descartando orações subordinadas (ex: `"Meu nome é Ricardo e eu preciso de ajuda"` grava apenas `"Ricardo"`).
- **Separação de Seções no Prompt:** Fatos observados e heurísticos com TTL de 7 dias são rotulados sob a seção dedicada `[FATOS OBSERVADOS / CONTEXTO RECENTE]`, separados da `[MEMÓRIA PERMANENTE DO USUÁRIO]`.

### 2.7 Saneamento dos Testes
- **`test_stage3_1_patch.ts`:** Removidas as seções 3 e 7 (tautologias); caminhos estáticos da seção 8 substituídos por chamadas dinâmicas.
- **`test_stage3_2_patch.ts`:** Seção 2 substituída por teste do loop real de `streamQuery` com WebSocket simulado, validando que a prosa inicial sai imediatamente para o TTS antes do fechamento de tags de ação.
- **`gemini_live.test.ts`:** Chamada real de integração ao Gemini isolada em `tests/integration/gemini_live.test.ts` (fora de testes automáticos locais).
- **`test_stage3_memory.ts`:** Corrigida chamada de `save_note` para passar `useLastContent: true`.
- **`test_stage3_3_patch.ts`:** Criada suíte completa para os 7 itens da Etapa 3.3 com 38 asserções rigorosas.

---

## 3. Resumo dos Testes

| Suíte de Testes | Quantidade de Asserções | Status |
|---|---|---|
| `docs/sdd/test_stage1_security.ts` | 32 asserções | 100% aprovado |
| `docs/sdd/test_stage2_hotfix.ts` | 6 cenários estruturais | 100% aprovado |
| `docs/sdd/test_stage3_memory.ts` | 30 asserções | 100% aprovado |
| `docs/sdd/test_stage3_1_patch.ts` | 74 asserções | 100% aprovado |
| `docs/sdd/test_stage3_2_patch.ts` | 44 asserções | 100% aprovado |
| `docs/sdd/test_stage3_3_patch.ts` | 38 asserções | 100% aprovado |
| **Total Combinado** | **224+ asserções** | **100% verde** |
