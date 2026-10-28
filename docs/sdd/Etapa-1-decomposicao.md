# Decomposição — Etapa 1: Segurança Urgente (H8, S1–S3, T12 parcial)

## 1. Abordagens Possíveis para a Correção de Segurança

- **Abordagem A (Correção superficial / apenas regex de remoção):**
  - Remover as strings literais dos arquivos e colocar expressões regulares fracas em `launch_app`.
  - *Prós:* Menos linhas alteradas.
  - *Contras:* Não fecha as brechas de injeção de argumentos no Windows, não restringe pastas em `read_file`/`write_file`, vulnerável a bypass.
- **Abordagem B (Defesa em Profundidade Cirúrgica):**
  - **S1 (Segredos):** Remover 100% dos tokens hardcoded (`cfut_...` e `sk-apx...`) de `main.ts` e `geminiStream.ts`. Se a variável de ambiente não estiver no `.env`, a ferramenta reporta erro claro de configuração em vez de usar chave vazada.
  - **S2 (`launch_app`):** Validação estrita por allowlist de executáveis/protocolos conhecidos (`chrome`, `calc`, `notepad`, `code`, `spotify`, `explorer`, `edge`, `cmd`, `powershell`). Rejeição imediata se houver operadores de encadeamento de shell (`&`, `|`, `;`, `>`, `<`, `$`, `\n`). Uso seguro de `shell.openPath` / execução parametrizada sem passar pelo interpretador de comandos vulnerável.
  - **S3 (Allowlist de Ferramentas e Pastas):**
    - Mapear allowlist estrita de ferramentas executáveis via tags pelo LLM.
    - Bloquear execução direta de ferramentas sensíveis (`write_file`, `purge_memory`, `extend_memory`) pelo modelo sem confirmação explícita.
    - Em `read_file` e `write_file`, proibir explicitamente acesso ao `.env`, chaves e diretórios raiz de sistema fora do workspace do usuário.
    - Em `open_browser`, validar protocolo estritamente como `http:` ou `https:`.
  - *Prós:* Elimina a superfície de ataque imediata de injeção de prompt para execução de comandos (RCE) e vazamento de credenciais locais.
  - *Contras:* Nomes de programas desconhecidos fora da allowlist precisarão ser validados ou mapeados.
- **Escolha Justificada:** **Abordagem B**. É a única que cumpre rigorosamente os critérios de aceite do SDD v2 e protege o sistema operacional do usuário.

---

## 2. Sub-tarefas Folha da Etapa 1

- [x] **1.1 Remoção Total de Segredos Hardcoded (S1 / H8):**
  - Removidos tokens literais de `electron/main.ts` (linhas 609, 708, 868).
  - Removido token literal de `src/services/geminiStream.ts` (linha 2722).
  - Fallbacks seguros implementados para erro amigável se a chave não estiver no `.env`.
- [x] **1.2 Proteção Contra Injeção em `launch_app` (S2 / H8):**
  - Adicionada validação rigorosa contra metacaracteres de shell (`&`, `|`, `;`, `>`, `<`, `$`, etc.).
  - Restrita execução à allowlist estrita de aplicativos autorizados (Chrome, Calc, Notepad, VS Code, Spotify, Explorer, CMD, PowerShell, Edge, Paint, Task Manager).
  - Removido `execCmd = start "" "${sanitized}"` e o fallback vulnerável `exec(sanitized)`.
  - Rejeição de `launch_app("calc & calc")` validada por teste automatizado.
- [x] **1.3 Proteção em `open_browser`, `read_file` e `write_file` (S3 / H8):**
  - `open_browser`: Bloqueados esquemas perigosos (`file:`, `javascript:`, `data:`, etc.), permitindo estritamente HTTP e HTTPS.
  - `read_file` e `write_file`: Bloqueado acesso e escrita a `.env`, chaves (`id_rsa`, `.pem`, `.key`), `.git` e arquivos fora da árvore do usuário/projeto.
  - `write_file`: Bloqueada extensão executável (`.exe`, `.bat`, `.cmd`, `.ps1`, etc.).
  - `extractActionTags` e `executeOsTool`: Allowlist estrita de 27 ferramentas seguras; ferramentas destrutivas (`write_file`, `purge_memory`, `extend_memory`) desarmadas de disparo autônomo via tag do modelo sem confirmação explícita.
- [x] **1.4 Validação do Portão e Registro de Evidências:**
  - Varredura de código (grep) confirmando 0 segredos literais nos fontes.
  - Testes automatizados executados com sucesso em `docs/sdd/test_stage1_security.cjs` (5/5 suítes aprovadas).
  - Compilação TypeScript limpa: `npx tsc -p tsconfig.electron.json` e `npx tsc --noEmit` sem erros.
