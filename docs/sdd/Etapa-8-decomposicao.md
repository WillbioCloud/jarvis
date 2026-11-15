# Decomposição Técnica — Etapa 8 (Inteligência de Agenda, Notas e Memória — SDD T6 com Blindagem Backend H1 a H5)

## 1. Visão Geral e Justificativa Arquitetural

A **Etapa 8** unifica a inteligência de interação em alto nível (SDD v2 §T6: Agenda, Notas e Memória) com a blindagem profunda de segurança no Processo Principal do Electron (Itens H1 a H5 da Auditoria da Etapa 5).

### Objetivos Principais:
1. **Blindagem de Segurança no Processo Principal (Backend / Main Process):**
   - Nunca confiar no renderer para checagens de segurança (`args.origin` é ignorado, sempre assumido `'model'`).
   - Bloquear ferramentas destrutivas (`write_file`, `purge_memory`, `delete_note`, `delete_reminder`, `reset_voiceprint`) sem autorização prévia por voz (token efêmero de 30s) ou diálogo nativo (`dialog.showMessageBoxSync`).
   - Proteção de segredos em produção (`window:get-config` não expõe tokens em texto claro, provendo flags booleanas seguras).
   - Blindagem total contra SSRF em `fetch_url` (rejeição de faixas privadas IPv4, IPv6, CGNAT 100.64/10, IPv4-mapped IPv6, resolução DNS assíncrona para todos os IPs e limite estrito de 3 redirecionamentos manuais).
   - Persistência atômica (`.tmp` + rename atômico) e quarentena de arquivos corrompidos para lembretes e notas, com IDs à prova de colisão e reset para `pending` em atualizações de data futura.

2. **Inteligência Conversacional de Agenda, Notas e Memória (SDD T6):**
   - Cenário Canônico de Receita/Guia: após busca de receita na sessão, comando do usuário ("gostei, vou fazer sábado") salva a nota completa em Notas Rápidas e agenda o lembrete/compromisso para o dia/horário especificado com confirmação elegante em voz única.
   - Guardião contra falsos lembretes em desabafos e relatos narrativos ("estou cansado hoje", "hoje o dia foi corrido", "fui ao médico ontem") sem agendar lembretes espúrios.
   - Parser temporal natural expandido: suporte a expressões com períodos ("às 9 da manhã", "às 9 da noite", "às 3 da tarde", "meio-dia", "meia-noite", "sexta à noite", "amanhã de manhã", "amanhã à tarde", "sábado") com fallback para 09:00 em compromissos com horário ambíguo.
   - Comandos de descarte imediato ("esquece isso", "deixa pra lá", "não precisa mais salvar") que limpam `workingMemory`, `searchScratchpad` e cancelam ações pendentes.
   - Registro de memórias perenes ("lembre que eu prefiro respostas curtas") gravadas com `pinned: true`.

---

## 2. Pilares de Engenharia e Componentes Implementados

### Pilar 1: Matriz de Risco e Enforcement no Processo Principal (`electron/toolPolicy.ts` - H1)
- Centraliza o conjunto `DESTRUCTIVE_TOOLS = ['write_file', 'purge_memory', 'delete_note', 'delete_reminder', 'reset_voiceprint']`.
- Função `authorizeDestructiveActionFromVoice(toolName, target)`: gera autorização temporal com TTL de 30 segundos consumível uma única vez.
- Função `checkDestructiveToolPermission(toolName, args, getWindow)`:
  - Ignora qualquer indicação de `origin` do renderer.
  - Verifica autorização vocal ativa. Se válida, consome o token e autoriza a execução.
  - Caso contrário, se `NODE_ENV === 'test'` e nenhum mock foi injetado via `setDialogConfirmForTesting`, permite a execução automatizada.
  - Em execução real, invoca `dialog.showMessageBoxSync` com foco na janela principal e botão padrão "Cancelar" (`defaultId: 1`, `cancelId: 1`), bloqueando ações não consentidas.

### Pilar 2: Proteção de Credenciais e Segredos (`electron/main.ts` & Preload - H2 / DIV-08)
- Em `electron/main.ts`, `window:get-config` mascara `cloudflareApiToken` e `apinexApiKey` quando `process.env.NODE_ENV !== 'test'`, retornando as flags `hasCloudflare: boolean` e `hasApinex: boolean`.
- No ambiente de testes unitários (`NODE_ENV === 'test'`), as chaves são passadas normalmente para permitir testes sem necessidade de servidores externos.
- Sincronização estrita de tipagem entre `electron/preload.ts`, `electron/electron.d.ts` e `src/types/electron.d.ts`.
- Registro formal em `docs/sdd/DIVERGENCIAS.md` (item DIV-08).

### Pilar 3: Blindagem Anti-SSRF Completa em `fetch_url` (`electron/tools.ts` - H3)
- Função `isPrivateIp(ip: string)`:
  - Valida e decodifica endereços IPv4-mapped IPv6 (`::ffff:192.168.1.1`).
  - Bloqueia loopback (`127.0.0.0/8`, `::1`), zero-network (`0.0.0.0/8`), rede local (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), ULA (`fc00::/7`) e IPv6 não especificado (`::`).
- Função `isPrivateHost(hostname: string)`:
  - Checa IPs literais (removendo colchetes de IPv6).
  - Bloqueia `localhost` e TLDs `.local`, `.internal`, `.lan`.
  - Resolve DNS assincronamente via `dns.promises.lookup(..., { all: true })` e avalia **todos** os endereços IP retornados. Suporte a mock via `setDnsLookupForTesting`.
- Loop de redirecionamento manual seguro com limite estrito de até 3 hops:
  - `redirect: 'manual'` em cada fetch.
  - Headers `Location` são reavaliados via `isPrivateHost` antes de cada novo salto.
  - Validação estrita de Content-Type permitido (`text/*`, `application/json`, `application/xml`).
  - Limite de leitura de payload em stream de 512 KB (`MAX_BYTES = 512 * 1024`).
  - Timeout de requisição seguro de 8000ms.

### Pilar 4: Persistência Atômica e Quarentena de Dados (`electron/reminders.ts` & `notes.ts` - H4)
- **Persistência Atômica:** gravação em arquivo temporário `.tmp` seguida de `fs.renameSync` atômico, eliminando risco de corrupção ou arquivos truncados em quedas de energia ou interrupções súbitas.
- **Quarentena de Corrupção:** caso o arquivo JSON em disco esteja corrompido ou malformado, o assistente move o arquivo para `jarvis_reminders.corrupt-<timestamp>.json` e recria a lista zerada, notificando erro sem travar a aplicação.
- **IDs à Prova de Colisão:** geração com `rem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`.
- **Deduplicação de 5 Minutos:** previne registro em duplicidade de lembretes com mesmo título em janela de 5 minutos.
- **Reset de Status em Atualização Futura:** em `reminders:update`, caso `dueAt` seja atualizado para um timestamp futuro, o status é automaticamente redefinido para `'pending'`.

### Pilar 5: Inteligência Conversacional T6 e Decisão Contextual (`src/services/geminiStream.ts` & `toolRegistry.ts`)
- **Cenário Canônico T6:** `save_and_schedule_recipe` orquestra o salvamento estruturado nas Notas Rápidas e o agendamento em calendário/agenda em uma única ação coesa.
- **Parser Temporal com Períodos:** `extractTimeFromText` e `parseNaturalDate` resolvem horários matutinos, vespertinos e noturnos ("9 da noite" -> 21:00, "3 da tarde" -> 15:00, "sexta à noite" -> 19:00).
- **Guardião Narrativo:** bloqueia falsos agendamentos em frases de desabafo ou relatos do dia a dia.
- **Comandos de Descarte:** `clear_scratchpad` limpa dados temporários e confirma a remoção sem efeitos colaterais.

---

## 3. Matriz de Riscos e Mitigações

| Risco Identificado | Impacto | Mitigação Implementada |
| :--- | :--- | :--- |
| Bypass de segurança via renderer (`args.origin = 'user'`) | Crítico | O processo principal ignora o parâmetro origin enviado pelo renderer e força validação de matriz de risco. |
| SSRF através de DNS rebinding ou redirecionamento para 127.0.0.1 | Alto | Loop manual de até 3 redirecionamentos com validação DNS assíncrona de todos os IPs retornados em cada hop. |
| Corrupção de arquivo de lembretes/notas em falha súbita | Médio | Escrita atômica via `.tmp` e quarentena segura de arquivos malformados. |
| Falso lembrete ao relatar cansaço ou reuniões já ocorridas | Baixo / Usabilidade | Guardião semântico `isNarrativeOrComplaint` desativa o disparador de lembretes para narrativas passadas. |

---

## 4. Matriz de Cobertura de Testes (T13)

| Caso de Teste | Descrição / Entrada | Comportamento Esperado |
| :--- | :--- | :--- |
| **Caso 1 e 2** | *"gostei, vou fazer sábado"* após receita na sessão | Executa `save_and_schedule_recipe`, grava nota estruturada e agenda lembrete no sábado às 09:00. |
| **Caso 4** | *"anota: código do cofre 4821"* | Roteia direto para `save_note` sem realizar pesquisa web prévia. |
| **Caso 5** | *"me lembra de ligar pro João amanhã às 9"* | Agenda lembrete para amanhã às 09:00 com tipo `reminder`. |
| **Caso 7** | *"estou cansado hoje"* / *"o dia foi corrido"* | Não aciona ferramenta de lembrete (resposta conversacional pura). |
| **Caso 11** | *"lembre que eu prefiro respostas curtas"* | Aciona `save_memory` com `pinned: true`. |
| **Caso 12** | *"esquece isso"* / *"deixa pra lá"* | Aciona `clear_scratchpad` e limpa a memória de trabalho da sessão. |
| **H1** | Permissão de ferramenta destrutiva (`delete_note`, `delete_reminder`) | Requer confirmação nativa ou token de voz efêmero de 30s. |
| **H3** | SSRF em `fetch_url` (127.0.0.2, [::1], 100.64.0.1, IPv4-mapped, DNS privado) | Rejeita requisição com erro de host privado / SSRF bloqueado. |
| **H4** | Atualização de lembrete com `dueAt` futuro | Revalida limites de título/mensagem e redefine status para `'pending'`. |
