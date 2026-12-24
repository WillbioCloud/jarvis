import {
  capabilities,
  connectionId,
  connections,
  providers,
  roles,
  type Catalog,
  type Engine,
  type EngineCommand,
  type EngineResult,
  type Role,
} from './schema';

// Only project protocol metadata. Never log IPC payloads, names supplied by users,
// URLs, headers, prompts, generated text, test responses or raw provider errors.
function identifier(value: unknown) {
  return typeof value === 'string' &&
    /^[\w./:+@-]{1,240}$/.test(value) &&
    !/(?:^|\/)(?:sk-|nvapi-|AIza|ci_live_|gsk_|Bearer|eyJ)|[a-z0-9_]{48,}/i.test(value)
    ? value
    : '—';
}
function target(p?: Pick<Engine, 'base' | 'provider'> & { model?: string }) {
  if (!p) return '';
  const label =
    connections.find((c) => connectionId(c) === connectionId(p))?.name ||
    (Object.hasOwn(providers, p.provider) ? providers[p.provider] + ' personalizado' : 'Provedor');
  return label + (p.model ? ' · ' + identifier(p.model) : '');
}
let sequence = 0;
export function traceEngine(action: string, model?: Engine) {
  const id = ++sequence;
  const start = Date.now();
  const label = [action, target(model)].filter(Boolean).join(' · ');
  const print = (state: string, detail = '') => {
    const line =
      '[Motores ' +
      new Date().toLocaleTimeString('pt-BR', { hour12: false }) +
      ' #' +
      id +
      '] ' +
      state +
      ' · ' +
      label +
      (detail ? ' · ' + detail.replace(/[\r\n\t]/g, ' ').slice(0, 240) : '') +
      (state === 'INÍCIO' ? '' : ' · ' + (Date.now() - start) + ' ms');
    if (state === 'FALHA') console.warn(line);
    else console.info(line);
  };
  print('INÍCIO');
  return (failure?: string, detail?: string) => print(failure ? 'FALHA' : 'OK', failure || detail);
}

export function traceCommand(c: Catalog, cmd: EngineCommand) {
  const model = 'id' in cmd ? c.models.find((m) => m.id === cmd.id) : undefined;
  let label: string;
  switch (cmd.op) {
    case 'read':
      return;
    case 'assign-search':
      label = 'Selecionar · Pesquisa na web';
      break;
    case 'migrate':
      if (c.migrated) return;
      label = 'Migrar escolhas';
      break;
    case 'assign': {
      const choice = (role: Role, id?: string) => {
        if (!id) return 'padrão';
        if (id.startsWith('@')) return 'herdar de ' + (roles[id.slice(1) as Role] || '—');
        const item = c.models.find((m) => m.id === id);
        if (item) return target(item);
        if (id === 'profiles') return 'perfis de voz';
        if (id === 'builtin') return role === 'stt' ? 'Whisper local' : 'Pocket TTS';
        return id === 'groq' ? 'Groq' : id === 'cloudflare' ? 'Cloudflare' : 'indisponível';
      };
      const edits = (Object.keys(roles) as Role[]).filter((r) => cmd.choices[r] !== c.choices[r]);
      if (!edits.length) return;
      label =
        'Selecionar · ' +
        edits
          .map((r) => roles[r] + ' · ' + choice(r, c.choices[r]) + ' → ' + choice(r, cmd.choices[r]))
          .join(' | ');
      break;
    }
    case 'save':
      label = (cmd.draft.id ? 'Editar' : 'Adicionar') + ' modelo · ' + target(cmd.draft);
      break;
    case 'test': {
      const cap = cmd.cap;
      label =
        'Testar · ' +
        (cap && Object.hasOwn(capabilities, cap)
          ? capabilities[cap as keyof typeof capabilities]
          : cap === 'tts' || cap === 'stt' || cap === 'realtime'
            ? roles[cap]
            : 'modelo');
      break;
    }
    case 'remove':
      label = 'Remover modelo';
      break;
    case 'pull':
      label = 'Baixar modelo';
      break;
    case 'compare':
      label = 'Comparar embeddings locais';
      break;
    case 'compatibility':
      label = 'Comparar vetores';
      break;
    case 'cheaper-list':
      label = 'Catálogo CheaperInference';
      break;
    case 'save-connection':
    case 'remove-connection':
    case 'check-connection':
    case 'discover':
      label =
        {
          'save-connection': 'Salvar provedor',
          'remove-connection': 'Remover provedor',
          'check-connection': 'Testar conexão',
          discover: 'Buscar modelos',
        }[cmd.op] +
        ' · ' +
        target(cmd.connection);
      break;
    default:
      return;
  }
  const done = traceEngine(label, model);
  return (r: EngineResult) => {
    const count = r.found?.length ?? r.listed?.length;
    done(
      r.error,
      cmd.op === 'check-connection'
        ? 'catálogo acessível'
        : count !== undefined
          ? count + ' modelos'
          : r.catalog.revision !== c.revision
            ? 'revisão ' + r.catalog.revision
            : undefined,
    );
  };
}

export async function traceVoiceProfile<T extends { success: boolean }>(
  action: string,
  model: unknown,
  run: () => T | Promise<T>,
) {
  const done = traceEngine('TTS · ' + action + (model ? ' · ' + identifier(model) : ''));
  try {
    const result = await run();
    done(result.success ? undefined : 'Operação recusada');
    return result;
  } catch (error) {
    done('Falha no perfil');
    throw error;
  }
}
