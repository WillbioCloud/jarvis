import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Plus, Search, Check, LoaderCircle } from 'lucide-react';
import {
  capabilities,
  audioLabels,
  geminiProtocol, geminiTransport,
  isRouter,
  isInworldStt, isInworldTts,
  connections,
  connectionId,
  defaults,
  providers,
  type Catalog,
  type Connection,
  type ConnectionDraft,
  type Discovery,
  type Draft,
  type Engine,
  type Provider,
} from '../../electron/engines/schema';

export const field =
  'block w-full min-w-0 mt-1 rounded-lg border border-white/15 bg-slate-950 px-2 py-1.5 text-white disabled:opacity-50 focus:border-cyan-400';
export const btn =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-400/30 px-2.5 py-1.5 text-cyan-100 hover:bg-cyan-400/10 disabled:opacity-50 transition-colors';
const primary = btn + ' tool-primary font-medium';
const isLocal = (p: Connection) => p.provider === 'local' || p.provider === 'ollama';
const match = (q: string, ...fields: (string | undefined)[]) =>
  q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => fields.join(' ').toLowerCase().includes(word));
const tokenCount = (n: number) => n.toLocaleString('pt-BR');
type Props = {
  catalog: Catalog;
  refresh: (c: Catalog) => void;
  clearStatus: () => void;
  edit: (d: Draft) => void;
  saved: (m: Engine) => ReactNode;
  busy: boolean;
};
export function ProviderDirectory({ catalog, refresh, clearStatus, edit, saved, busy }: Props) {
  const list = catalog.connections || connections;
  const [selected, select] = useState('');
  const [query, search] = useState('');
  const [draft, setDraft] = useState<ConnectionDraft>();
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();
  const [rows, setRows] = useState<Discovery[]>();
  const [filter, setFilter] = useState('');
  const [owner, setOwner] = useState('');
  const owners = Array.from(new Set(rows?.flatMap((m) => (m.owner ? [m.owner] : [])))).sort((a, b) =>
    a.localeCompare(b),
  );
  const [cap, capability] = useState('');
  const [hideSaved, setHide] = useState(false);
  const [size, setSize] = useState(20);
  const current = list.find((p) => connectionId(p) === selected);
  const custom = !connections.some((p) => connectionId(p) === selected);
  const mine = (id: string) => catalog.models.filter((m) => connectionId(m) === id);
  const models = mine(selected);
  const ids = new Set(models.map((m) => m.model));
  const shown = list.filter((p) =>
    match(query, p.name, p.base, ...mine(connectionId(p)).flatMap((m) => [m.name, m.model])),
  );
  const resultsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (rows) resultsRef.current?.scrollIntoView({ block: 'nearest' });
  }, [rows]);
  const resetResults = () => {
    setRows(undefined);
    setFilter('');
    capability('');
    setOwner('');
    setHide(false);
    setSize(20);
    setNotice(undefined);
  };
  function open(p?: Connection) {
    clearStatus();
    resetResults();
    select(p ? connectionId(p) : '');
    setDraft(p);
  }
  function update(patch: Partial<ConnectionDraft>) {
    clearStatus();
    resetResults();
    setDraft({ ...draft!, ...patch });
  }
  const dirty = !current || !!draft?.key?.trim() || draft?.clearKey || current.name !== draft?.name;
  async function execute(op: 'discover' | 'check-connection' | 'save-connection' | 'remove-connection') {
    if (!draft || pending) return;
    clearStatus();
    if (!current && op === 'save-connection' && URL.canParse(draft.base)) {
      const base = new URL(draft.base.trim()).href.replace(/\/+$/, '');
      const existing = list.find((p) => p.provider === draft.provider && p.base === base);
      if (existing) {
        setNotice({
          error: true,
          text:
            'Este endereço já está em ' +
            existing.name +
            '. Abra esse provedor para trocar a chave ou adicionar um modelo.',
        });
        return;
      }
    }
    setPending(op);
    setNotice(undefined);
    if (op === 'discover') resetResults();
    try {
      const result = await window.electronAPI?.engineCommand?.({ op, connection: draft });
      if (!result || result.error) {
        setNotice({ error: true, text: result?.error || 'O Jarvis não conseguiu acessar o provedor.' });
        return;
      }
      refresh(result.catalog);
      if (op === 'remove-connection') {
        open();
        return;
      }
      if (op === 'save-connection') {
        const base = new URL(draft.base.trim()).href.replace(/\/+$/, '');
        const fresh = result.catalog.connections?.find((p) => p.provider === draft.provider && p.base === base);
        if (fresh) {
          select(connectionId(fresh));
          setDraft(fresh);
        }
        setNotice({ text: 'Provedor salvo.' });
      } else if (op === 'check-connection') {
        setNotice({
          text: 'Catálogo acessível. Alguns são públicos. Para confirmar a chave, teste um modelo salvo.',
        });
      } else {
        const found = result.found || [];
        setRows(found);
        if (isRouter(draft) && !found.some(m => m.audioProtocol)) {
          setNotice({ text: 'Nenhum modelo de streaming retornado. O catálogo Realtime depende da chave. Use “Adicionar por ID” para cadastrar um modelo Inworld.' });
        }
      }
    } catch {
      setNotice({ error: true, text: 'Falha ao consultar o provedor.' });
    } finally {
      setPending('');
    }
  }
  function add(row?: Discovery) {
    if (!current) return;
    setNotice(undefined);
    edit({
      id: '',
      provider: current.provider,
      base: current.base,
      name: row?.name || '',
      model: row?.id || '',
      caps: current.provider === 'search' ? ['search'] : row?.caps ?? ['text'],
      audio: row?.audio,
      audioProtocol: row?.audioProtocol,
      contextWindow: row?.contextWindow,
      maxOutput: row?.maxOutput,
    });
  }
  const results =
    rows?.filter(
      (m) =>
        (!hideSaved || !ids.has(m.id)) &&
        (!owner || m.owner === owner) &&
        match(filter, m.id, m.name, m.owner) &&
        (!cap ||
          (cap === 'streaming' ? !!m.audioProtocol
            : cap === 'realtime' || cap === 'stt' || cap === 'tts'
            ? m.audio?.includes(cap)
            : cap === 'unknown'
              ? !m.caps.length
              : m.caps.some((k) => k === cap))),
    ) || [];
  if (!draft)
    return (
      <section aria-label="Provedores" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Conexões</h3>
          <button
            type="button"
            className={primary}
            onClick={() => setDraft({ name: '', provider: 'openai', base: '' })}
          >
            <Plus size={14} />
            Adicionar provedor
          </button>
        </div>
        <div className="relative">
          <input
            type="search"
            aria-label="Buscar provedor ou modelo salvo"
            placeholder="Buscar provedor ou modelo salvo"
            className={field}
            style={{ paddingLeft: 31 }}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <Search className="absolute left-2 top-2 text-slate-400 pointer-events-none" size={15} />
        </div>
        <div className="provider-list overflow-hidden">
          {shown.map((p) => {
            const local = isLocal(p),
              id = connectionId(p),
              count = mine(id).length,
              icon = local ? 'dns' : p.hasKey ? 'key' : p.environment ? 'cloud_done' : 'cloud_off';
            return (
              <button
                key={id}
                type="button"
                onClick={() => open(p)}
                className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-2.5 items-center px-3 py-2.5 text-left transition-colors hover:bg-cyan-400/10 focus-visible:bg-cyan-400/10"
              >
                <span className="material-symbols-outlined" style={{fontSize:18}} aria-hidden="true">{icon}</span>
                <span className="min-w-0">
                  <strong className="block text-[13px] font-medium text-white truncate">{p.name}</strong>
                  <span className="block text-[11px] truncate text-slate-400">
                    {local
                      ? new URL(p.base).host
                      : p.hasKey
                        ? 'Chave salva'
                        : p.environment
                          ? 'Chave do ambiente'
                          : 'Sem chave compartilhada'}
                  </span>
                </span>
                <span className="text-slate-300 tabular-nums">
                  {count ? count + (count === 1 ? ' modelo' : ' modelos') : 'Configurar'}
                </span>
                <ChevronRight size={15} className="text-slate-400" />
              </button>
            );
          })}
          {!shown.length && <p className="p-3">Nenhum provedor encontrado.</p>}
        </div>
      </section>
    );
  return (
    <fieldset disabled={busy || !!pending} className="min-w-0 space-y-3">
      <button
        type="button"
        className="inline-flex items-center gap-1 hover:text-white text-cyan-200"
        onClick={() => open()}
      >
        <ArrowLeft size={14} />
        Todos os provedores
      </button>
      <section className="space-y-2 rounded-xl border border-white/10 bg-slate-950/50 p-3">
        <h3 className="text-sm text-white font-semibold">{current?.name || 'Novo provedor'}</h3>
        {custom && (
          <label className="block">
            Nome do provedor
            <input className={field} value={draft.name} onChange={(e) => update({ name: e.target.value })} />
          </label>
        )}
        {!current ? (
          <>
            <label className="block">
              Protocolo
              <select
                className={field}
                value={draft.provider}
                onChange={(e) => {
                  const provider = e.target.value as Provider;
                  update({ provider, base: provider === 'openai' ? '' : defaults[provider], key: '' });
                }}
              >
                {Object.entries(providers)
                  .filter(([p]) => p !== 'cheaper')
                  .map(([p, n]) => (
                    <option key={p} value={p}>
                      {n}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block">
              URL base
              <input
                className={field}
                placeholder="https://servidor/v1"
                value={draft.base}
                onChange={(e) => update({ base: e.target.value, key: '' })}
              />
            </label>
          </>
        ) : (
          <p className="break-all text-slate-400">{current.base}</p>
        )}
        <label className="block">
          Chave da API {isLocal(draft) && '· opcional'}
          <input
            className={field}
            type="password"
            autoComplete="new-password"
            value={draft.key || ''}
            onChange={(e) => update({ key: e.target.value, clearKey: false })}
            placeholder={
              draft.clearKey
                ? 'Chave será removida'
                : current?.hasKey
                  ? 'Protegida · digite para substituir'
                  : current?.environment
                    ? 'Usando a chave do ambiente'
                    : 'Compartilhada pelos modelos deste provedor'
            }
          />
        </label>
        {current?.hasKey && (
          <label className="block">
            <input
              type="checkbox"
              checked={!!draft.clearKey}
              onChange={(e) => update({ clearKey: e.target.checked, key: '' })}
            />{' '}
            Remover chave compartilhada{current.environment ? ' e voltar à chave do ambiente' : ''}
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          {dirty && (
            <button type="button" className={primary} onClick={() => execute('save-connection')}>
              Salvar provedor
            </button>
          )}
          {draft.provider !== 'search' && <><button type="button" className={btn} onClick={() => execute('check-connection')}>
            Testar conexão
          </button>
          <button type="button" className={primary} onClick={() => execute('discover')}>
            Buscar modelos
          </button></>}
          {current && custom && !models.length && (
            <button
              type="button"
              className={btn}
              onClick={() => {
                if (window.confirm('Excluir provedor e sua chave compartilhada?'))
                  void execute('remove-connection');
              }}
            >
              Excluir provedor
            </button>
          )}
        </div>
        {draft.provider === 'search' ? <p>Adicione por ID. Use tavily em https://api.tavily.com ou serper em https://google.serper.dev. Outros serviços ficam pendentes.</p> : <p className="text-[11px] text-slate-400">
          Conexão e busca consultam só a lista.{' '}
          {isLocal(draft) ? 'Servidor local.' : 'Testar um modelo pode consumir créditos.'}
        </p>}
        {pending && (
          <p role="status" className="inline-flex items-center gap-2 text-cyan-200">
            <LoaderCircle size={14} className="animate-spin" />
            Aguarde…
          </p>
        )}
        {notice && (
          <p role="status" className={notice.error ? 'text-amber-200' : 'text-cyan-200'}>
            {notice.text}
          </p>
        )}
      </section>
      {rows && (
        <section ref={resultsRef} className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-white font-semibold">
              Disponíveis · {results.length} de {rows.length}
            </h4>
            <button type="button" className="text-cyan-200" onClick={resetResults}>
              Fechar lista
            </button>
          </div>
          {dirty && <p className="text-amber-200">Salve o provedor para adicionar modelos.</p>}
          <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))]">
            <input
              type="search"
              className={field}
              placeholder="Nome, ID ou autor"
              aria-label="Buscar no provedor"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setSize(20);
              }}
            />
            {owners.length > 0 && (
              <select
                className={field}
                aria-label="Filtrar por autor"
                value={owner}
                onChange={(e) => {
                  setOwner(e.target.value);
                  setSize(20);
                }}
              >
                <option value="">Todos os autores</option>
                {owners.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
            {rows.some((r) => r.caps.length > 0) && (
              <select
                className={field}
                aria-label="Filtrar por capacidade"
                value={cap}
                onChange={(e) => {
                  capability(e.target.value);
                  setSize(20);
                }}
              >
                <option value="">Todas as capacidades</option>
                {(['stt','tts','realtime'] as const).map(k => rows.some(m => m.audio?.includes(k)) &&
                  <option key={k} value={k}>{k === 'realtime' && draft.provider === 'cheaper' ? 'Tempo real · WebSocket' : audioLabels[k]}</option>)}
                {rows.some(m => m.audioProtocol) && <option value="streaming">Streaming · WebSocket</option>}
                {Object.entries(capabilities).map(([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ))}
                <option value="unknown">Não informadas</option>
              </select>
            )}
          </div>
          <label className="block">
            <input type="checkbox" checked={hideSaved} onChange={(e) => setHide(e.target.checked)} /> Ocultar já
            adicionados
          </label>
          <div className="divide-y divide-white/10">
            {results.slice(0, size).map((m) => {
              const google=geminiProtocol({provider:draft.provider,model:m.id,audioProtocol:m.audioProtocol});
              return (
              <div key={m.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2 items-center">
                <div className="min-w-0 break-all">
                  <strong className="text-white font-medium">{m.name}</strong>
                  {m.name !== m.id && <p className="text-slate-400">{m.id}</p>}
                  <p className="text-slate-300 text-[11px]">
                    {google ? geminiTransport(google) : draft.provider === 'cheaper' && m.audio?.includes('realtime')
                      ? 'Tempo real · WebSocket'
                      : m.audio?.length
                      ? m.audio.map(k => audioLabels[k]).join(' · ')
                      : m.caps.map((c) => capabilities[c]).join(' · ') || 'Capacidades não informadas'}
                    {!google && m.audioProtocol && (isInworldStt({ ...draft, ...m, model:m.id })
                      ? ' · WebSocket · streaming · disponível para STT'
                      : isInworldTts({...draft,...m,model:m.id}) ? ' · WebSocket · TTS · configure uma voz Inworld'
                      : ' · WebSocket · streaming · integração pendente')}
                    {m.contextWindow ? ' · Contexto ' + tokenCount(m.contextWindow) : ''}
                    {m.maxOutput ? ' · Saída ' + tokenCount(m.maxOutput) : ''}
                  </p>
                </div>
                {ids.has(m.id) ? (
                  <span className="inline-flex gap-1 text-cyan-200">
                    <Check size={14} />
                    Salvo
                  </span>
                ) : m.unavailable ? (
                  <span>Indisponível</span>
                ) : (
                  <button
                    className={btn}
                    type="button"
                    disabled={!!dirty}
                    aria-label={'Adicionar ' + m.id}
                    onClick={() => add(m)}
                  >
                    Adicionar
                  </button>
                )}
              </div>
            );})}
            {!results.length && (
              <p className="py-2">
                {rows.length ? 'Nenhum resultado com esses filtros.' : 'O provedor retornou uma lista vazia.'}
              </p>
            )}
          </div>
          {results.length > size && (
            <button type="button" className={btn} onClick={() => setSize(size + 20)}>
              Mostrar mais
            </button>
          )}
        </section>
      )}
      {current && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-white font-semibold">Salvos ({models.length})</h4>
            {current.provider !== 'cheaper' && (
              <button type="button" className={btn} disabled={!!dirty} onClick={() => add()}>
                <Plus size={14} />
                Adicionar por ID
              </button>
            )}
          </div>
          {models.slice().reverse().map(saved)}
        </section>
      )}
    </fieldset>
  );
}
