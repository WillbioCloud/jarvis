const ALLOWED_ACTION_TOOLS = new Set([
  'set_mode',
  'launch_app',
  'open_browser',
  'open_folder',
  'search_web',
  'search_images',
  'search_memory',
  'save_memory',
  'set_reminder',
  'list_reminders',
  'show_reminders',
  'clear_scratchpad',
  'capture_screen',
  'get_active_window',
  'get_system_time',
  'open_memory_graph',
  'spotify_play',
  'spotify_play_playlist',
  'spotify_list_playlists',
  'spotify_control',
  'spotify_auth',
  'save_note',
  'list_notes',
  'show_notes',
]);

function isDummyValue(val?: any): boolean {
  if (val === undefined || val === null) return true;
  const str = String(val).trim();
  if (!str) return true;
  return /^(app|name|nome|valor|url|target|p|path|folderpath|f|filepath|txt|content|q|query|termo)$/i.test(str) ||
    /^https?:\/\/(url|\.\.\.)/i.test(str);
}

function hasPlaceholder(toolName: string, args: Record<string, any>): boolean {
  if (toolName === 'launch_app' && isDummyValue(args.appName || args.name)) return true;
  if (toolName === 'open_browser' && isDummyValue(args.url || args.target)) return true;
  if (toolName === 'open_folder' && isDummyValue(args.folderPath || args.path)) return true;
  if (toolName === 'search_web' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'search_memory' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'search_images' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'save_memory' && (isDummyValue(args.key || args.k) || isDummyValue(args.value || args.v))) return true;
  if (toolName === 'spotify_play' && isDummyValue(args.query || args.q)) return true;
  if (toolName === 'spotify_play_playlist' && isDummyValue(args.name || args.playlist)) return true;
  return false;
}

function parseActionTagArgs(rawArgs: string): Record<string, any> {
  const args: Record<string, any> = {};
  let i = 0;
  const len = rawArgs.length;

  while (i < len) {
    while (i < len && /[\s,]/.test(rawArgs[i])) i++;
    if (i >= len) break;

    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_]/.test(rawArgs[i])) i++;
    const key = rawArgs.slice(keyStart, i).trim();
    if (!key) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(rawArgs[i])) i++;
    if (i >= len || rawArgs[i] !== ':') {
      args[key] = true;
      continue;
    }
    i++; // consume ':'

    while (i < len && /\s/.test(rawArgs[i])) i++;
    if (i >= len) break;

    let val = '';
    const quoteChar = rawArgs[i];
    if (quoteChar === '"' || quoteChar === "'") {
      i++; // consume opening quote
      const valStart = i;
      let escaped = false;
      while (i < len) {
        const ch = rawArgs[i];
        if (escaped) {
          escaped = false;
          i++;
        } else if (ch === '\\') {
          escaped = true;
          i++;
        } else if (ch === quoteChar) {
          break;
        } else {
          i++;
        }
      }
      val = rawArgs.slice(valStart, i);
      val = val.replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      if (i < len && rawArgs[i] === quoteChar) i++; // consume closing quote
    } else {
      const valStart = i;
      while (i < len && rawArgs[i] !== ',') i++;
      val = rawArgs.slice(valStart, i).trim();
    }
    args[key] = val;
  }
  return args;
}

function safeParseJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    let inQuote = false;
    let escaped = false;
    let sanitized = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (escaped) {
        sanitized += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        sanitized += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inQuote = !inQuote;
        sanitized += ch;
        continue;
      }
      if (inQuote) {
        if (ch === '\n') {
          sanitized += '\\n';
          continue;
        }
        if (ch === '\r') {
          sanitized += '\\r';
          continue;
        }
        if (ch === '\t') {
          sanitized += '\\t';
          continue;
        }
      }
      sanitized += ch;
    }
    try {
      return JSON.parse(sanitized);
    } catch {
      return null;
    }
  }
}

export function extractActionTags(text: string): { cleanText: string; actions: Array<{ toolName: string; args: Record<string, any> }> } {
  const actions: Array<{ toolName: string; args: Record<string, any> }> = [];

  // 1. Processar protocolo v2: <tool name="xyz">{JSON}</tool>
  let workingText = text.replace(/<tool\s+name=["']([a-zA-Z0-9_]+)["']>([\s\S]*?)<\/tool>/gi, (_match, toolNameRaw, jsonBody) => {
    const toolName = (toolNameRaw || '').trim().toLowerCase();
    if (!ALLOWED_ACTION_TOOLS.has(toolName)) {
      console.warn(`[Jarvis Security] Tag <tool name="${toolNameRaw}"> rejeitada (fora da allowlist autorizada).`);
      return '';
    }
    const parsedArgs = safeParseJson(jsonBody.trim());
    if (parsedArgs && typeof parsedArgs === 'object') {
      if (!hasPlaceholder(toolName, parsedArgs)) {
        actions.push({ toolName, args: parsedArgs });
      }
    }
    return '';
  });

  // 2. Processar protocolo legado: [[ACTION:toolName, key:"value", ...]] com scanner balanceado
  let result = '';
  let i = 0;
  const len = workingText.length;

  while (i < len) {
    if (workingText.startsWith('[[ACTION:', i)) {
      const tagStart = i;
      let j = tagStart + 9;
      let inQuote = false;
      let quoteChar = '';
      let escaped = false;
      let tagEnd = -1;

      while (j < len) {
        const ch = workingText[j];
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (ch === '\\' && inQuote) {
          escaped = true;
          j++;
          continue;
        }
        if ((ch === '"' || ch === "'")) {
          if (!inQuote) {
            inQuote = true;
            quoteChar = ch;
          } else if (ch === quoteChar) {
            inQuote = false;
            quoteChar = '';
          }
          j++;
          continue;
        }
        if (!inQuote && workingText.startsWith(']]', j)) {
          tagEnd = j + 2;
          break;
        }
        j++;
      }

      if (tagEnd !== -1) {
        const inside = workingText.slice(tagStart + 9, tagEnd - 2).trim();
        const firstComma = inside.indexOf(',');
        let toolNameRaw = '';
        let rawArgs = '';
        if (firstComma !== -1) {
          toolNameRaw = inside.slice(0, firstComma).trim();
          rawArgs = inside.slice(firstComma + 1).trim();
        } else {
          toolNameRaw = inside.trim();
        }
        const toolName = toolNameRaw.toLowerCase();
        if (ALLOWED_ACTION_TOOLS.has(toolName)) {
          const args = parseActionTagArgs(rawArgs);
          if (!hasPlaceholder(toolName, args)) {
            actions.push({ toolName, args });
          }
        } else {
          console.warn(`[Jarvis Security] Tag de ferramenta '${toolNameRaw}' rejeitada (fora da allowlist autorizada).`);
        }
        i = tagEnd;
        continue;
      }
    }
    result += workingText[i];
    i++;
  }

  return { cleanText: result.trim(), actions };
}

// Test cases
console.log('--- Test 1: Recipe with Markdown Checklist [ ] and links ---');
const t1 = `Encontrei a receita, senhor. [[ACTION:save_note, title:"Bolo de Cenoura, Cobertura e Calda", content:"Ingredientes:\n- [ ] 3 cenouras\n- [ ] 4 ovos\n\nModo de preparo:\nBata tudo no liquidificador. Veja mais em [Guia](https://receitas.com/bolo).", kind:"recipe"]] Já está nas suas Notas Rápidas.`;
const r1 = extractActionTags(t1);
console.log('Clean text:', JSON.stringify(r1.cleanText));
console.log('Action count:', r1.actions.length);
console.log('Action 0 title:', r1.actions[0]?.args?.title);
console.log('Action 0 content:', r1.actions[0]?.args?.content);
console.log('Has [ ] in content:', r1.actions[0]?.args?.content.includes('- [ ] 3 cenouras'));
console.log('Has [Guia](...) in content:', r1.actions[0]?.args?.content.includes('[Guia](https://receitas.com/bolo)'));

console.log('\n--- Test 2: Protocol v2 <tool name="save_note"> ---');
const t2 = `Receita pronta. <tool name="save_note">{"title":"Torta de Maçã","content":"- [ ] 1kg maçã\n- [ ] Açúcar","kind":"recipe"}</tool> Bom apetite.`;
const r2 = extractActionTags(t2);
console.log('Clean text:', JSON.stringify(r2.cleanText));
console.log('Action 0 title:', r2.actions[0]?.args?.title);
console.log('Action 0 content:', r2.actions[0]?.args?.content);

console.log('\n--- Test 3: Adjacent tags ---');
const t3 = `Executando comandos. [[ACTION:set_mode, mode:"orb"]][[ACTION:launch_app, appName:"calc"]]`;
const r3 = extractActionTags(t3);
console.log('Clean text:', JSON.stringify(r3.cleanText));
console.log('Action count:', r3.actions.length);
