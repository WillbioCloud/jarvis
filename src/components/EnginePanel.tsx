import { Trash2, Pencil, CheckCircle2, CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  capabilities,
  audioLabels,
  classifyAudio,
  geminiProtocol, geminiTransport,
  routerProtocol,
  routerSocket,
  isRouter,
  isInworldStt, isInworldTts, paidInworld, systemVoice,
  connectionId,
  providerName,
  type Engine,
  isLocal,
  localEmbeds,
  resolve,
  roles,
  searchAdapter, searchChoice, searchEngines, resolveSearch,
  supports,
  warning,
  type Cap,
  type Catalog,
  type Draft,
  type EngineCommand,
  type Role,
} from '../../electron/engines/schema';

import { ProviderDirectory, field, btn } from './ProviderDirectory';
const card = 'rounded-xl border border-white/10 bg-slate-950/50 p-3 space-y-2';
const names = Object.keys(roles) as Role[];
const available = (c: Catalog, r: Role, other: Role) => {
  if (other === r || !c.choices[other]) return false;
  try {
    return !!resolve({ ...c, choices: { ...c.choices, [r]: '@' + other } }, r);
  } catch {
    return false;
  }
};
function toggle<T>(list: T[], v: T) {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function previousModels() {
  try {
    const {
      router: planner,
      fast,
      heavy,
      consolidator,
    } = JSON.parse(localStorage.getItem('jarvis.models') || '{}');
    return { planner, fast, heavy, consolidator };
  } catch {
    return {};
  }
}
export function EnginePanel({
  advanced = false,
  profileVersion = 0,
  profiles = [{ vault_id:'owner', name:'Proprietário' }],
  children,
}: {
  advanced?: boolean;
  profileVersion?: number;
  profiles?: { vault_id:string; name:string }[];
  children?: React.ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [searchProfile, setSearchProfile] = useState('owner');
  const [system, setSystem] =
    useState<Awaited<ReturnType<NonNullable<NonNullable<typeof window.electronAPI>['engineDefaults']>>>>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState('');
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState('');
  const [websocketId, setWebsocketId] = useState('');
  const [testingLive, setTestingLive] = useState(false);
  const [page, setPage] = useState('Provedores');
  const [focusModel, setFocusModel] = useState('');
  const activeRow = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (focusModel && !draft) activeRow.current?.scrollIntoView({ block: 'center' });
  }, [focusModel, draft]);
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});
  useEffect(() => {
    if (advanced || !status || failed || busy || detail) return;
    const timer = setTimeout(() => setStatus(''), 3500);
    return () => clearTimeout(timer);
  }, [advanced, status, failed, busy, detail]);
  async function run(command: EngineCommand) {
    setTestingLive(
      command.op === 'test' &&
        command.cap === 'realtime' &&
        catalog?.models.find((m) => m.id === command.id)?.provider === 'cheaper',
    );
    setBusy(true);
    setFailed(false);
    setDetail('');
    const tested = command.op === 'test' ? catalog?.models.find((m) => m.id === command.id) : undefined;
    setStatus(
      command.op === 'test'
        ? 'Testando modelo…'
        : command.op === 'assign'
          ? 'Salvando escolha…'
          : command.op === 'pull'
            ? 'Baixando no Ollama…'
            : ['read', 'migrate'].includes(command.op)
              ? ''
              : 'Aguarde…',
    );
    try {
      const result = await window.electronAPI?.engineCommand?.(command);
      if (!result) throw Error();
      setCatalog(result.catalog);
      setFailed(!!result.error);
      const changed =
        command.op === 'assign' ? names.find((r) => catalog?.choices[r] !== command.choices[r]) : undefined;
      if (tested) setDetail(providerName(result.catalog, tested) + ' · ' + tested.model);
      const message =
        command.op === 'migrate'
          ? ''
          : changed
            ? roles[changed] + ' · Escolha salva'
            : command.op === 'save'
              ? command.draft.id
                ? 'Modelo atualizado'
                : 'Modelo adicionado'
              : command.op === 'remove'
                ? 'Modelo removido'
                : result.message;
      setStatus(result.error || message || '');
      if (!result.error && command.op === 'save') {
        setSearch('');
        setFocusModel(command.draft.id || result.catalog.models.at(-1)?.id || '');
        setDraft(undefined);
      }
    } catch {
      setFailed(true);
      setStatus('Não consegui acessar os motores.');
    } finally {
      setTestingLive(false);
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!advanced)
      void window.electronAPI
        ?.engineDefaults?.()
        .then(setSystem)
        .catch(() => {});
  }, [advanced, profileVersion]);
  useEffect(() => {
    void run(advanced ? { op: 'read' } : { op: 'migrate', previous: previousModels() });
    return window.electronAPI?.onEnginesChanged?.(setCatalog);
  }, []);
  if (!catalog) return <p role="status">{status || 'Carregando modelos…'}</p>;
  const { models, choices } = catalog;
  const profile = profiles.some(v => v.vault_id === searchProfile) ? searchProfile : 'owner';
  const searchId = searchChoice(catalog, profile) || '';
  const engine = resolveSearch(catalog, profile);
  const searchOptions = [...searchEngines, ...models.filter(m => m.caps.includes('search'))];
  function selectSearch(id: string) {
    const selected = searchOptions.find(m => m.id === id);
    if (selected && !isLocal(selected) && !window.confirm(
      'Enviar as consultas deste perfil para ' + selected.base + '? O serviço pode cobrar pelo uso.'
    )) return;
    void run({ op: 'assign-search', profile, id });
  }
  function assign(role: Role, value: string) {
    const next = { ...choices };
    if (value) next[role] = value;
    else delete next[role];
    try {
      if (role==='stt'||role==='tts') {
        const selected=resolve({...catalog!,choices:next},role);
        if (selected && paidInworld(selected) && !window.confirm(warning(selected)+' Ativar '+selected.model+'?')) return;
      }
      const m = resolve({ ...catalog!, choices: next }, 'embedding');
      let approve: string | undefined;
      if (m && !isLocal(m) && m.id !== resolve(catalog!, 'embedding')?.id) {
        if (
          !window.confirm(
            warning(m) +
              '\n\nAutoriza enviar consultas e memórias do perfil para ' +
              m.base +
              ' usando ' +
              m.model +
              '?',
          )
        )
          return;
        approve = m.id;
      }
      void run({ op: 'assign', choices: next, approve });
    } catch {
      setFailed(true);
      setDetail('');
      setStatus('Desvincule primeiro a função que herda essa seleção.');
    }
  }
  const update = (patch: Partial<Draft>) => setDraft({ ...draft!, ...patch });
  const ci = draft?.provider === 'cheaper';
  const protocol = draft && routerProtocol(draft);
  const googleLive = draft && geminiProtocol(draft);
  const saved = models.find((m) => m.id === draft?.id);
  const connection = catalog.connections?.find((p) => draft && connectionId(p) === connectionId(draft));
  const live = !!choices.realtime;
  const configured = !!(choices.planner || choices.fast || choices.heavy);
  const liveModel = resolve(catalog, 'realtime');
  const unavailableLive = models.filter((m) => m.audio?.includes('realtime') && !supports(m, 'realtime'));
  const websocketModels = unavailableLive.filter((m) => m.provider === 'cheaper');
  const websocketModel = websocketModels.find((m) => m.id === websocketId);
  const paidRoles = names.filter((r) => {
    const m = resolve(catalog, r);
    return m && !isLocal(m) && !m.model.endsWith(':free') && !(live && (r === 'tts' || r === 'stt'));
  });

  function voiceLabel(role: 'stt' | 'tts') {
    if (role === 'tts')
      return choices.tts === 'builtin' ? 'Local · Pocket TTS' : system?.profiles || 'Perfil de voz';
    if (choices.stt === 'groq') return system?.groq || 'Groq';
    if (choices.stt === 'cloudflare') return 'Cloudflare · whisper-large-v3-turbo';
    return 'Local · Whisper';
  }
  function current(role: Role) {
    if (role === 'search') return 'SearXNG local';
    if (role === 'decision') return 'Desligado';
    if (role === 'embedding') return 'Apenas palavras';
    if (role === 'realtime' || role === 'verifier') return 'Desligado';
    if (configured) return 'Sem modelo';
    const old = catalog?.previous?.[role];
    if (old)
      return (old.startsWith('nim:') ? 'NVIDIA' : 'OpenRouter') + ' · ' + old.replace(/^(nim|openrouter):/, '');
    return system?.[role] || 'Sem modelo';
  }
  function editModel(d: Draft) {
    setDraft(classifyAudio(d));
    setStatus('');
  }
  const filtered = models.filter((m) =>
    [m.name, m.model, providerName(catalog, m), ...m.caps.map((k) => capabilities[k]),
      ...(m.audio || []).map(k => audioLabels[k]), (routerProtocol(m) || geminiProtocol(m)) && 'WebSocket streaming']
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const renderModel = (m: Engine) => {
    const pending = routerProtocol(m);
    const google = geminiProtocol(m);
    const provider = catalog.connections?.find((p) => connectionId(p) === connectionId(m));
    const kinds = pending ? [] : [
      ...m.caps.filter((k) => k !== 'audio' && k !== 'decision' && k !== 'search'),
      ...(m.audio || []).filter((k) => supports(m, k) || (m.provider === 'cheaper' && k === 'realtime')),
    ];
    const cap = kinds.find((k) => k === tests[m.id]) || kinds[0];
    return (
      <fieldset
        key={m.id}
        ref={m.id === focusModel ? activeRow : null}
        className={card + ' min-w-0 ' + (m.id === focusModel ? 'ring-1 ring-cyan-400/40' : '')}
        disabled={busy}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1 items-start">
          <div>
            <h4 className="font-semibold text-white break-all">{m.name}</h4>
            {m.caps.includes('decision') && <p>{capabilities.decision}</p>}
            {m.caps.includes('search') && <p className="text-cyan-200">Pesquisa na web · {searchAdapter(m) || 'integração pendente'}</p>}
            {m.model !== m.name && <p className="text-slate-400 break-all">{m.model}</p>}
            <p className="text-slate-400">
              {page === 'Salvos' && providerName(catalog, m) + ' · '}
              {m.hasKey
                ? 'Chave própria'
                : provider?.hasKey || provider?.environment
                  ? 'Chave do provedor'
                  : isLocal(m)
                    ? 'Local'
                    : 'Sem chave'}
            </p>
          </div>
          <button
            type="button"
            className="p-2 hover:text-cyan-200"
            title="Editar modelo"
            aria-label={'Editar ' + m.name}
            onClick={() => editModel(m)}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            className="p-2 hover:text-amber-200"
            title="Remover modelo"
            aria-label={'Remover ' + m.name}
            onClick={() => {
              if (window.confirm('Remover ' + m.name + (m.hasKey ? ' e sua chave própria?' : '?')))
                void run({ op: 'remove', id: m.id });
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>
        {!isLocal(m) && (
          <p className="text-amber-200 text-[11px]">
            {(m.model.endsWith(':free') || (m.provider==='cheaper' && supports(m,'realtime'))) ? warning(m) : 'API sujeita a cobrança e limites.'}
          </p>
        )}
        {google && <p className="text-cyan-200">{geminiTransport(google)}</p>}
        {pending && <p className="text-amber-200">
          {classifyAudio(m).audio?.map(k => audioLabels[k]).join(' · ')} · WebSocket · streaming · {paidInworld(m) ? warning(m) : isInworldStt(m)
            ? 'Disponível para STT · oferta gratuita anunciada até 31/12/2026, sujeita a acesso e limites.'
            : isInworldTts(m) ? systemVoice(m.voice) ? 'TTS · pt-BR · '+m.voice : 'Edite o modelo e informe a voz de sistema Inworld para liberar TTS.'
            : 'integração pendente'}
        </p>}
        {!pending && m.audio?.includes('realtime') && !supports(m, 'realtime') && (
          <p>
            {m.provider === 'cheaper'
              ? 'Teste WebSocket por texto · reserva de US$ ' +
                m.maxSessionUsd?.toFixed(2) +
                ' por sessão. Microfone e delegação indisponíveis.'
              : 'Tempo real indisponível. ID ou protocolo não confirmado.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {cap && (
            <>
              <select
                aria-label={'Capacidade de ' + m.name}
                className="rounded-lg border border-white/15 px-1 py-1.5 bg-slate-950 max-w-full min-w-0"
                value={cap}
                onChange={(e) => setTests({ ...tests, [m.id]: e.target.value })}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {k in capabilities ? capabilities[k as Cap] : roles[k as Role]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={btn}
                onClick={() => {
                  if (
                    isLocal(m) || (m.provider==='cheaper' && supports(m,'realtime')) ||
                    window.confirm(
                      'Testar ' + m.model + ' em ' + m.base + '? O provedor pode cobrar por esta solicitação.',
                    )
                  )
                    void run({ op: 'test', id: m.id, cap });
                }}
              >
                {m.provider==='cheaper' && supports(m,'realtime')?'Verificar catálogo (sem sessão)':'Testar modelo'}
              </button>
            </>
          )}
          {m.provider === 'ollama' && Object.values(localEmbeds).includes(m.model) && (
            <button type="button" className={btn} onClick={() => run({ op: 'pull', id: m.id })}>
              Baixar no Ollama
            </button>
          )}
        </div>
      </fieldset>
    );
  };
  if (advanced)
    return (
      <div className="text-xs text-slate-300 space-y-2">
        {status && (
          <p role="status" className="whitespace-pre-line">
            {status}
          </p>
        )}
        <div className={card}>
          <h3 className="text-sm font-semibold text-white">Comparação em português</h3>
          <p>
            Baixe os dois modelos locais pelo catálogo. O Nemotron local é uma quantização da comunidade. O teste
            usa frases de exemplo e estima a RAM dos modelos na CPU. Não altera a seleção.
          </p>
          <button type="button" disabled={busy} className={btn} onClick={() => run({ op: 'compare' })}>
            Comparar locais
          </button>
          <p className="text-amber-200">
            O endpoint gratuito tem limites e o provedor registra o conteúdo. A comparação externa usa apenas
            exemplos sintéticos. Ao trocar o modelo, o índice é recriado. Se ele falhar ou demorar, a busca
            continua por palavras.
          </p>
          <button type="button" disabled={busy} className={btn} onClick={() => run({ op: 'compatibility' })}>
            Comparar vetores Nemotron local e gratuito
          </button>
        </div>
      </div>
    );
  return (
    <div className="space-y-3 text-xs text-slate-300 break-words">
      {status && (
        <div
          role="status"
          style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr) auto' }}
          className={
            'sticky top-0 z-10 gap-2 items-center rounded-lg px-2 py-1.5 bg-slate-950 border ' +
            (failed ? 'text-amber-200 border-amber-300/25' : 'text-cyan-100 border-cyan-400/20')
          }
        >
          {busy ? (
            <LoaderCircle size={15} className="animate-spin" />
          ) : failed ? (
            <CircleAlert size={15} />
          ) : (
            <CheckCircle2 size={15} />
          )}
          <div className="min-w-0">
            {status}
            {detail && (
              <details>
                <summary className="text-slate-400 cursor-pointer">Detalhes</summary>
                <span className="break-all">{detail}</span>
              </details>
            )}
          </div>
          {!busy && (
            <button
              type="button"
              className="p-1 hover:text-white"
              aria-label="Dispensar aviso"
              onClick={() => setStatus('')}
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}
      {testingLive && (
        <button type="button" className={btn} onClick={() => window.electronAPI?.cancelEngineLive?.()}>
          Encerrar sessão
        </button>
      )}
      {!draft && (
        <nav
          style={{ display: 'grid' }}
          className="grid-cols-3 rounded-lg bg-slate-950/70 p-1 gap-1"
          aria-label="Modelos"
        >
          {['Provedores', 'Salvos', 'Por função'].map((n) => (
            <button
              type="button"
              key={n}
              disabled={busy}
              className={
                page === n
                  ? 'rounded-md py-2 bg-cyan-400/15 text-cyan-100 font-semibold'
                  : 'rounded-md py-2 text-slate-300 hover:bg-white/5'
              }
              aria-pressed={page === n}
              onClick={() => {
                setStatus('');
                setPage(n);
              }}
            >
              {n}
              {n === 'Salvos' ? ' (' + models.length + ')' : ''}
            </button>
          ))}
        </nav>
      )}
      {page === 'Provedores' && (
        <div hidden={!!draft}>
          <ProviderDirectory
            catalog={catalog}
            clearStatus={() => setStatus('')}
            refresh={setCatalog}
            busy={busy}
            edit={editModel}
            saved={renderModel}
          />
        </div>
      )}
      {draft ? (
        <fieldset className={card + ' min-w-0'} disabled={busy}>
          <h3 className="text-sm font-semibold text-white">{draft.id ? 'Editar modelo' : 'Adicionar modelo'}</h3>
          <p className="text-cyan-200 break-all">
            {connection?.name} · {draft.base}
          </p>
          <label className="block">
            Nome
            <input
              autoFocus
              maxLength={100}
              className={field}
              value={draft.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <label className="block">
            ID do modelo
            <input
              className={field}
              readOnly={ci}
              value={draft.model}
              onChange={(e) => setDraft(classifyAudio({
                ...draft, model: e.target.value.trim(), audioProtocol: undefined,
                ...((routerProtocol({...draft,model:e.target.value.trim(),audioProtocol:undefined})==='inworld_tts') !==
                  (protocol==='inworld_tts') ? {voice:undefined} : {}),
                ...(protocol || googleLive ? {caps: ['text'] as Cap[], audio: undefined} : {}),
              }))}
            />
          </label>
          {ci && draft.audio?.includes('realtime') && (
            <>
              <label className="block">
                Limite por sessão em USD
                <input
                  className={field}
                  type="number"
                  min="0.01"
                  max="25"
                  step="0.01"
                  value={draft.maxSessionUsd ?? 0.1}
                  onChange={(e) => update({ maxSessionUsd: Number(e.target.value) })}
                />
              </label>
              <p>
                {draft.model==='gpt-live-1' ? 'Microfone com cobrança por tempo de voz. A reserva é feita ao conectar. Testar consulta apenas o catálogo.' : <>O provedor reserva o limite ao conectar. A sessão termina ao esgotar o saldo reservado ou após
                cerca de 13 minutos. Teste por texto disponível. Microfone e delegação sem protocolo confirmado.</>}
              </p>
            </>
          )}
          <details open={!!saved?.hasKey}>
            <summary className="cursor-pointer text-cyan-200">
              {saved?.hasKey
                ? 'Chave própria salva'
                : connection?.hasKey || connection?.environment
                  ? 'Usando a chave do provedor'
                  : 'Chave própria opcional'}
            </summary>
            <label className="block">
              Chave apenas para este modelo
              <input
                type="password"
                autoComplete="new-password"
                className={field}
                value={draft.key || ''}
                placeholder={
                  saved?.hasKey && saved.base === draft.base ? 'Protegida · em branco para manter' : 'Chave da API'
                }
                onChange={(e) => update({ key: e.target.value, clearKey: false })}
              />
            </label>
            {saved?.hasKey && (
              <label className="block">
                <input
                  type="checkbox"
                  checked={!!draft.clearKey}
                  onChange={(e) => update({ clearKey: e.target.checked, key: '' })}
                />{' '}
                Remover chave própria e usar a do provedor, se houver.
              </label>
            )}
          </details>
          {!protocol && !googleLive && <p>Para o planejador, marque Texto e Ferramentas. Para APIs de decisão estruturada, marque apenas Decisão.</p>}
          {!draft.caps.length && (
            <p className="text-amber-200">Selecione pelo menos uma capacidade para salvar.</p>
          )}
          {!protocol && <div className="flex flex-wrap gap-3">
            {(Object.keys(capabilities) as Cap[]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={ci || !!googleLive || draft.provider === 'search' ||
                    (k !== 'decision' && draft.caps.includes('decision')) || (k !== 'search' && draft.caps.includes('search'))}
                  checked={draft.caps.includes(k)}
                  onChange={(e) =>
                    update({ caps: (k === 'decision' || k === 'search') && e.target.checked ? [k] : toggle(draft.caps, k) })
                  }
                />{' '}
                {capabilities[k]}
              </label>
            ))}
          </div>}
          {draft.caps.includes('search') && <p className="text-cyan-200">
            {searchAdapter({...draft, hasKey:false}) ? 'Serviço compatível. Selecione em Por função.' :
              'Integração pendente. Use searxng no servidor local ou cadastre uma API de pesquisa compatível.'}
          </p>}
          {draft.caps.includes('audio') && (
            <>
              <p className="font-semibold text-white">Modalidade de áudio</p>
              {googleLive ? (
                <div className="space-y-1">
                  <p className="text-cyan-200">{geminiTransport(googleLive)}</p>
                  {googleLive==='gemini_live' && <div className="flex gap-4">
                    <label><input type="checkbox" checked disabled /> Tempo real</label>
                    <label><input type="checkbox" checked disabled /> Streaming</label>
                  </div>}
                </div>
              ) : protocol ? <p className="text-cyan-200">{draft.audio?.map(k => audioLabels[k]).join(' · ')}</p> :
              <div className="grid gap-2">
                {(['stt', 'tts', 'realtime'] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      disabled={ci}
                      checked={!!draft.audio?.includes(k)}
                      onChange={() => update({ audio: toggle(draft.audio || [], k) })}
                    />{' '}
                    {ci ? roles[k] : audioLabels[k]}
                  </label>
                ))}
              </div>}
              {protocol ? (
                <div className="rounded-lg border border-cyan-400/20 p-2 space-y-1">
                  <p>Protocolo · WebSocket · {protocol}</p>
                  <p>Streaming · <code>{routerSocket}</code></p>
                  <p className="text-amber-200">{paidInworld(draft) ? 'Modelo pago · uso sujeito a cobrança.' : isInworldStt(draft)
                    ? 'Disponível em Por função → STT. Oferta gratuita anunciada até 31/12/2026. Requer acesso pela chave. Sem troca automática para a versão paga.'
                    : isInworldTts(draft) ? 'TTS · português brasileiro. Oferta gratuita anunciada até 31/12/2026, sujeita a limites. Sem troca automática para a versão paga.'
                    : 'integração pendente · Pode salvar. Teste e uso ficam indisponíveis. As funções atuais permanecem ativas.'}</p>
                </div>
              ) : isRouter(draft) && <p>Protocolo · {draft.audio?.includes('realtime') ? 'Conversa não confirmada neste ID' : 'HTTP · áudio por requisição'}</p>}
              {isInworldTts(draft) && (
                <label className="block">
                  Voz de sistema Inworld · português (Brasil)
                  <input className={field} value={draft.voice || ''} maxLength={80}
                    placeholder="voiceId da biblioteca Inworld" onChange={e=>update({voice:e.target.value})}/>
                  <span className="text-xs text-slate-300">Use o ID de uma voz de sistema do catálogo Inworld.
                    IDs do Fish Audio e clones não são compatíveis. A disponibilidade depende do provedor.</span>
                  {!systemVoice(draft.voice) && <p className="text-amber-200">Informe uma voz válida para liberar a seleção em TTS.</p>}
                </label>
              )}
              {!protocol && draft.audio?.includes('tts') && (
                <label className="block">
                  Voz opcional
                  <input
                    className={field}
                    value={draft.voice || ''}
                    onChange={(e) => update({ voice: e.target.value })}
                  />
                </label>
              )}
            </>
          )}
          {draft.caps.includes('text') && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))] gap-2">
              <label>
                Contexto informado (tokens)
                <input
                  type="number"
                  min="1"
                  className={field}
                  placeholder="Não informado"
                  value={draft.contextWindow ?? ''}
                  onChange={(e) => update({ contextWindow: e.target.value ? Number(e.target.value) : undefined })}
                />
              </label>
              <label>
                Limite de saída (tokens)
                <input
                  type="number"
                  min="1"
                  className={field}
                  placeholder="Padrão da função"
                  value={draft.maxOutput ?? ''}
                  onChange={(e) => update({ maxOutput: e.target.value ? Number(e.target.value) : undefined })}
                />
              </label>
            </div>
          )}
          <p className="text-amber-200">{warning({ ...draft, hasKey: false })}</p>
          <div className="flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={!draft.model || !draft.caps.length}
              onClick={() =>
                run({ op: 'save', draft: { ...draft, name: draft.name.trim() || draft.model.slice(0, 100) } })
              }
            >
              Salvar
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => {
                setDraft(undefined);
                setStatus('');
              }}
            >
              Cancelar
            </button>
          </div>
        </fieldset>
      ) : page === 'Por função' ? (
        <>
          <fieldset className={card} disabled={busy}>
            <h3 className="text-sm font-semibold text-white">Modelos por função</h3>
            <p>
              Cada escolha é salva automaticamente e vale na próxima solicitação. O planejador precisa de texto e
              ferramentas.
            </p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-2">
              {names.map((r) => {
                if (r === 'search') return (
                  <div key={r} className="min-w-0 space-y-1">
                    <label className="block">
                      <span className="flex justify-between gap-1">
                        {roles.search}
                        <small className={searchId ? 'text-cyan-200' : 'text-slate-400'}>{searchId ? 'Salvo' : 'Padrão'}</small>
                      </span>
                      <select className={field} value={searchId} onChange={e => selectSearch(e.target.value)}>
                        <option value="">Padrão · SearXNG local</option>
                        <option value="off">Desligado</option>
                        {searchOptions.map(x => {
                          const adapter = searchAdapter(x);
                          const missing = adapter && adapter !== 'searxng' && !x.hasKey &&
                            !catalog.searchAvailable?.[adapter] && !catalog.connections?.some(p =>
                              connectionId(p) === connectionId(x) && p.hasKey);
                          return <option key={x.id} value={x.id} disabled={!adapter || !!missing}>
                            {x.name} · {isLocal(x) ? 'Local' : 'API externa'}
                            {!adapter ? ' · integração pendente' : missing ? ' · sem chave' : ''}
                          </option>;
                        })}
                      </select>
                    </label>
                    <label className="block text-slate-400">
                      Perfil da pesquisa
                      <select className={field} value={profile} onChange={e => setSearchProfile(e.target.value)}>
                        {profiles.map(v => <option key={v.vault_id} value={v.vault_id}>{v.name}</option>)}
                      </select>
                    </label>
                    <small className="block text-slate-400">HUD e voz usam o mesmo serviço. Sem troca automática.</small>
                    {engine && !isLocal(engine) && <small className="block text-amber-200">{warning(engine)}</small>}
                  </div>
                );
                const m = resolve(catalog, r);
                return (
                  <label key={r} className="min-w-0">
                    <span className="flex items-center justify-between gap-1">
                      {roles[r]}
                      <small className={choices[r] ? 'text-cyan-200' : 'text-slate-400'}>
                        {choices[r] ? 'Salvo' : catalog.previous?.[r] ? 'Migrado' : 'Padrão'}
                      </small>
                    </span>
                    <select
                      className={field}
                      value={choices[r] || (r === 'stt' ? 'builtin' : r === 'tts' ? 'profiles' : '')}
                      disabled={live && (r === 'stt' || r === 'tts')}
                      onChange={(e) => assign(r, e.target.value)}
                    >
                      {r === 'stt' ? (
                        <>
                          <option value="builtin">Local · Whisper</option>
                          <option value="groq" disabled={!system?.available.groq}>
                            {system?.groq || 'Groq'}
                          </option>
                          <option value="cloudflare" disabled={!system?.available.cloudflare}>
                            Cloudflare · whisper-large-v3-turbo
                          </option>
                        </>
                      ) : r === 'tts' ? (
                        <>
                          <option value="builtin">Local · Pocket TTS</option>
                          <option value="profiles">{system?.profiles || 'Perfil de voz'}</option>
                        </>
                      ) : (
                        <option value="">{current(r)}</option>
                      )}
                      {models
                        .filter((x) => supports(x, r))
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {paidInworld(x) ? 'Pago · ' : ''}{x.name} · {providerName(catalog, x)}
                            {x.model !== x.name ? ' · ' + x.model : ''}
                          </option>
                        ))}
                      {r === 'realtime' && unavailableLive.length > 0 && (
                        <optgroup label="Indisponíveis para microfone">
                          {unavailableLive.map((x) => (
                            <option key={x.id} value={x.id} disabled>
                              {x.model} · {providerName(catalog, x)} · indisponível
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {names
                        .filter((other) => available(catalog, r, other))
                        .map((other) => (
                          <option key={other} value={'@' + other}>
                            Herdar de {roles[other]}
                          </option>
                        ))}
                    </select>
                    <small className="block break-all text-slate-400">
                      {liveModel && (r === 'stt' || r === 'tts')
                        ? 'Tempo real · ' + providerName(catalog, liveModel) + ' · ' + liveModel.model
                        : m
                          ? providerName(catalog, m) + ' · ' + m.model
                          : r === 'stt' || r === 'tts'
                            ? voiceLabel(r)
                            : current(r)}
                    </small>
                    {m && (paidInworld(m)||m.model.endsWith(':free')) && <span className="text-amber-200">{warning(m)}</span>}
                    {r === 'realtime' && unavailableLive.length > 0 && (
                      <span className="block text-slate-300">Há modelos sem suporte confirmado ao microfone.</span>
                    )}
                      {r === 'decision' && (
                        <span className="block text-slate-300">
                          Opcional · NVIDIA NIM com Decisão. Envia o pedido de texto para classificação.
                          Requer acesso a /systemone e pode gerar custos.
                        </span>
                      )}
                  </label>
                );
              })}
            </div>
            {websocketModels.length > 0 && (
              <div className="space-y-1 border-t border-white/10 pt-2">
                <label className="block">
                  Tempo real · CheaperInference
                  <select
                    className={field}
                    value={websocketModel?.id || ''}
                    onChange={(e) => setWebsocketId(e.target.value)}
                  >
                    <option value="">Escolha para teste por texto</option>
                    {websocketModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.model}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-slate-400">A seleção não abre sessão nem substitui o microfone.</p>
                {websocketModel && (
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Testar ' +
                            websocketModel.model +
                            '? A sessão reserva até US$ ' +
                            (websocketModel.maxSessionUsd ?? 0.1).toFixed(2) +
                            ' e pode consumir créditos.',
                        )
                      )
                        void run({ op: 'test', id: websocketModel.id, cap: 'realtime' });
                    }}
                  >
                    Testar WebSocket · até US$ {(websocketModel.maxSessionUsd ?? 0.1).toFixed(2)}
                  </button>
                )}
              </div>
            )}
            {unavailableLive.length > 0 && (
              <details className="text-slate-300">
                <summary className="cursor-pointer text-cyan-200">
                  Por que alguns modelos de tempo real estão indisponíveis?
                </summary>
                {unavailableLive.map((m) => (
                  <p key={m.id} className="mt-1 break-words">
                    {m.model} · {providerName(catalog, m)}.{' '}
                    {m.provider === 'cheaper'
                      ? 'Teste com entrada de texto em Salvos. O formato de envio de áudio e a delegação ao Jarvis não foram confirmados.'
                      : 'Protocolo ou ID sem suporte para esta conexão.'}
                  </p>
                ))}
              </details>
            )}
            {paidRoles.length > 0 && (
              <p className="text-amber-200 text-[11px]">
                APIs com possíveis custos e limites · {paidRoles.map((r) => roles[r]).join(', ')}.
              </p>
            )}
            {!live &&
              ((choices.stt && choices.stt !== 'builtin' && !resolve(catalog, 'stt')) ||
                (choices.tts === 'profiles' && !resolve(catalog, 'tts'))) && (
                <p className="text-amber-200 text-[11px]">
                  Provedores de voz podem cobrar pelo uso e aplicar limites.
                </p>
              )}
            {choices.verifier && <p>O verificador recebe o pedido e a resposta. Se pedir revisão, o Jarvis tenta corrigir e verificar uma vez. Isso pode gerar duas chamadas extras.</p>}
            {live && (
              <p className="text-cyan-200">
                {liveModel?.provider==='gemini' ? 'Gemini Live no orbe envia áudio contínuo ao Google e pode gerar cobrança. Com captura automática ligada, os nomes de aplicativos e títulos de janelas também serão enviados ao Google como vocabulário. O agente usa as permissões de captura próprias. A sessão de voz pode receber resumos das ações, observações e consultas solicitadas ao perfil ou ao projeto. As imagens não são encaminhadas à sessão de voz. Clique no microfone do orbe para encerrar.' : liveModel?.provider==='cheaper' ? 'GPT Live usa uma sessão paga por fala. O áudio gravado vai à CheaperInference e a transcrição segue ao agente configurado. A sessão fecha ao ficar ociosa ou ao parar.' : <>Tempo real substitui STT e TTS nas conversas manuais. Após a gravação, o áudio vai direto à API. O
                modo oferece conversa sem ferramentas.</>}
              </p>
            )}
          </fieldset>

          {children}
        </>
      ) : page === 'Salvos' ? (
        <section className="space-y-2" aria-label="Modelos salvos">
          <input
            type="search"
            aria-label="Buscar modelos"
            className={field}
            placeholder="Buscar nome, ID ou provedor"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {filtered.map(renderModel)}
          {!filtered.length && <p>Nenhum modelo encontrado.</p>}
        </section>
      ) : null}
    </div>
  );
}
