import { useEffect, useState } from 'react';
import {
  capabilities,
  defaults,
  isLocal,
  localEmbeds,
  providers,
  resolve,
  roles,
  supports,
  warning,
  type Cap,
  type Catalog,
  type Draft,
  type EngineCommand,
  type Provider,
  type Role,
} from '../../electron/engines/schema';

const field =
  'block w-full min-w-0 mt-1 rounded-lg border border-white/15 bg-slate-950 px-2 py-1.5 text-white disabled:opacity-50';
const btn =
  'rounded-lg border border-cyan-400/30 px-2.5 py-1.5 text-cyan-100 hover:bg-cyan-400/10 disabled:opacity-50';
const card = 'rounded-xl border border-white/10 bg-slate-950/50 p-3 space-y-2';
const names = Object.keys(roles) as Role[];
const blank: Draft = { id: '', name: '', provider: 'local', base: defaults.local, model: '', caps: ['text'] };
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

import { cheaperLive, type CheaperModel } from '../../electron/engines/schema';
export function EnginePanel() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState('');
  const [testingLive, setTestingLive] = useState(false);
  const [listed, setListed] = useState<CheaperModel[]>([]);
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});
  async function run(command: EngineCommand) {
    setTestingLive(
      command.op === 'test' &&
        command.cap === 'realtime' &&
        catalog?.models.find((m) => m.id === command.id)?.provider === 'cheaper',
    );
    setBusy(true);
    setStatus(command.op === 'pull' ? 'Baixando no Ollama…' : command.op === 'read' ? '' : 'Aguarde…');
    try {
      const result = await window.electronAPI?.engineCommand?.(command);
      if (!result) throw Error();
      if (result.listed) {
        setListed(result.listed);
        const selected = result.listed.find((m) => m.id === draft?.model) || result.listed.find(cheaperLive);
        if (selected) choose(selected);
      }
      setCatalog(result.catalog);
      setStatus(
        result.error || result.message || (result.listed ? result.listed.length + ' modelos no catálogo.' : ''),
      );
      if (!result.error && command.op === 'save') setDraft(undefined);
    } catch {
      setStatus('Não consegui acessar os motores.');
    } finally {
      setTestingLive(false);
      setBusy(false);
    }
  }
  useEffect(() => {
    void run({ op: 'read' });
    return window.electronAPI?.onEnginesChanged?.(setCatalog);
  }, []);
  if (!catalog) return <p role="status">{status || 'Carregando motores…'}</p>;
  const { models, choices } = catalog;
  function assign(role: Role, value: string) {
    const next = { ...choices };
    if (value) next[role] = value;
    else delete next[role];
    try {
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
      setStatus('Desvincule primeiro a função que herda essa seleção.');
    }
  }
  const update = (patch: Partial<Draft>) => setDraft({ ...draft!, ...patch });
  function choose(m: CheaperModel) {
    const live = cheaperLive(m);
    update({
      model: m.id,
      name: !draft?.name || draft.name === draft.model ? m.id : draft.name,
      caps: live ? ['audio'] : m.tools ? ['text', 'tools'] : ['text'],
      audio: live ? ['realtime'] : undefined,
    });
  }
  const ci = draft?.provider === 'cheaper';
  const saved = models.find((m) => m.id === draft?.id);
  const live = !!choices.realtime;
  return (
    <div className="space-y-3 text-xs text-slate-300 break-words">
      <p
        role="status"
        className="sticky top-0 z-10 bg-slate-950 text-cyan-100 whitespace-pre-line empty:hidden rounded-lg p-2"
      >
        {status}
      </p>
      {testingLive && (
        <button type="button" className={btn} onClick={() => window.electronAPI?.cancelEngineLive?.()}>
          Encerrar sessão
        </button>
      )}
      {draft ? (
        <fieldset className={card} disabled={busy}>
          <h3 className="text-sm font-semibold text-white">{draft.id ? 'Editar modelo' : 'Adicionar modelo'}</h3>
          <label className="block">
            Nome
            <input className={field} value={draft.name} onChange={(e) => update({ name: e.target.value })} />
          </label>
          <label className="block">
            Provedor
            <select
              className={field}
              value={draft.provider}
              onChange={(e) => {
                const provider = e.target.value as Provider;
                setListed([]);
                update({
                  provider,
                  base: defaults[provider],
                  key: '',
                  model: '',
                  caps: ['text'],
                  audio: undefined,
                  maxSessionUsd: 0.1,
                });
              }}
            >
              {Object.entries(providers).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {ci ? (
            <div className="space-y-2">
              <button type="button" className={btn} onClick={() => run({ op: 'cheaper-list', draft })}>
                Listar modelos com a chave
              </button>
              <label className="block">
                ID do modelo
                <select
                  className={field}
                  value={draft.model}
                  onChange={(e) => {
                    const row = listed.find((m) => m.id === e.target.value);
                    if (row) choose(row);
                  }}
                >
                  <option value={listed.length ? '' : draft.model}>
                    {listed.length ? 'Escolha um modelo' : draft.model || 'Informe a chave e liste os modelos'}
                  </option>
                  {listed.map((m) => (
                    <option
                      key={m.id}
                      value={m.id}
                      disabled={!cheaperLive(m) && !m.endpoints.includes('/v1/chat/completions')}
                    >
                      {m.id} ·{' '}
                      {cheaperLive(m)
                        ? 'Tempo real'
                        : m.tools
                          ? 'Texto e ferramentas'
                          : m.endpoints.includes('/v1/chat/completions')
                            ? 'Texto'
                            : 'Indisponível'}
                    </option>
                  ))}
                </select>
              </label>
              {draft.audio?.includes('realtime') && (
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
                    O provedor reserva o limite ao conectar. A sessão termina ao esgotar o saldo reservado ou após
                    cerca de 13 minutos. Teste por texto disponível. Microfone e delegação sem protocolo
                    confirmado.
                  </p>
                </>
              )}
            </div>
          ) : (
            <label className="block">
              ID do modelo
              <input
                className={field}
                value={draft.model}
                onChange={(e) => update({ model: e.target.value.trim() })}
              />
            </label>
          )}
          <label className="block">
            URL base
            <input
              className={field}
              readOnly={ci}
              value={draft.base}
              onChange={(e) => update({ base: e.target.value, key: '' })}
            />
          </label>
          <label className="block">
            Chave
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
              Apagar chave salva. Alterar o endereço ou provedor também a remove.
            </label>
          )}
          <p>Capacidades</p>
          <div className="flex flex-wrap gap-3">
            {(Object.keys(capabilities) as Cap[]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  disabled={ci}
                  checked={draft.caps.includes(k)}
                  onChange={() => update({ caps: toggle(draft.caps, k) })}
                />{' '}
                {capabilities[k]}
              </label>
            ))}
          </div>
          {draft.caps.includes('audio') && (
            <>
              <div className="flex flex-wrap gap-2">
                {(['stt', 'tts', 'realtime'] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      disabled={ci}
                      checked={!!draft.audio?.includes(k)}
                      onChange={() => update({ audio: toggle(draft.audio || [], k) })}
                    />{' '}
                    {roles[k]}
                  </label>
                ))}
              </div>
              {draft.audio?.includes('tts') && (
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
          <p className="text-amber-200">{warning({ ...draft, hasKey: false })}</p>
          <div className="flex gap-2">
            <button type="button" className={btn} onClick={() => run({ op: 'save', draft })}>
              Salvar
            </button>
            <button type="button" className={btn} onClick={() => setDraft(undefined)}>
              Cancelar
            </button>
          </div>
        </fieldset>
      ) : (
        <>
          <fieldset className={card} disabled={busy}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Modelos por função</h3>
              <button
                className={btn}
                type="button"
                onClick={() => {
                  setListed([]);
                  setDraft(blank);
                }}
              >
                + Adicionar modelo
              </button>
            </div>
            <p>
              As seleções valem na próxima solicitação. O planejador precisa de texto e ferramentas. Configure
              também a resposta rápida ou escolha herdar.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {names.map((r) => {
                const m = resolve(catalog, r);
                return (
                  <label key={r} className="min-w-0">
                    {roles[r]}
                    <select
                      className={field}
                      value={choices[r] || ''}
                      disabled={live && (r === 'stt' || r === 'tts')}
                      onChange={(e) => assign(r, e.target.value)}
                    >
                      <option value="">
                        {r === 'embedding'
                          ? 'Apenas palavras'
                          : r === 'realtime'
                            ? 'Desligado'
                            : (choices.planner || choices.fast) && !['stt', 'tts'].includes(r)
                              ? 'Sem modelo'
                              : 'Configuração anterior'}
                      </option>
                      {(r === 'stt' || r === 'tts') && (
                        <option value="builtin">{r === 'stt' ? 'Whisper local' : 'Pocket TTS local'}</option>
                      )}
                      {models
                        .filter((x) => supports(x, r))
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name} · {isLocal(x) ? 'local' : 'API'}
                          </option>
                        ))}
                      {names
                        .filter((other) => available(catalog, r, other))
                        .map((other) => (
                          <option key={other} value={'@' + other}>
                            Herdar de {roles[other]}
                          </option>
                        ))}
                    </select>
                    {m && !isLocal(m) && <span className="text-amber-200">{warning(m)}</span>}
                  </label>
                );
              })}
            </div>
            {choices.verifier && (
              <p>
                O verificador recebe o pedido e a resposta de texto para revisão e avalia os fatos a consolidar na
                memória.
              </p>
            )}
            {live && (
              <p className="text-cyan-200">
                Tempo real substitui STT e TTS nas conversas manuais. Após a gravação, o áudio vai direto à API. O
                modo oferece conversa sem ferramentas.
              </p>
            )}
          </fieldset>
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
          <h3 className="text-sm font-semibold text-white">Catálogo</h3>
          {models.map((m) => {
            const kinds = [
              ...m.caps.filter((k) => k !== 'audio'),
              ...(m.audio || []).filter((k) => supports(m, k) || (m.provider === 'cheaper' && k === 'realtime')),
            ];
            const cap = kinds.find((k) => k === tests[m.id]) || kinds[0];
            return (
              <fieldset key={m.id} className={card} disabled={busy}>
                <h4 className="font-semibold text-white">
                  {m.name} · {providers[m.provider]}
                </h4>
                <p className="break-all">{m.base}</p>
                <p className="break-all">
                  {m.model} · {m.hasKey ? 'Com chave' : 'Sem chave'}
                </p>
                <p className={isLocal(m) ? '' : 'text-amber-200'}>{warning(m)}</p>
                {m.audio?.includes('realtime') && !supports(m, 'realtime') && (
                  <p>
                    {m.provider === 'cheaper'
                      ? 'Teste WebSocket por texto · reserva de US$ ' +
                        m.maxSessionUsd?.toFixed(2) +
                        ' por sessão. Microfone e delegação indisponíveis.'
                      : 'Tempo real indisponível. ID ou protocolo não confirmado.'}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      setListed([]);
                      setDraft({ ...m });
                    }}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      if (window.confirm('Remover ' + m.name + ' e sua chave?'))
                        void run({ op: 'remove', id: m.id });
                    }}
                  >
                    Remover
                  </button>
                  {cap && (
                    <>
                      <select
                        aria-label={'Capacidade de ' + m.name}
                        className="rounded-lg bg-slate-950"
                        value={cap}
                        onChange={(e) => setTests({ ...tests, [m.id]: e.target.value })}
                      >
                        {kinds.map((k) => (
                          <option key={k} value={k}>
                            {k in capabilities ? capabilities[k as Cap] : roles[k as Role]}
                          </option>
                        ))}
                      </select>
                      <button type="button" className={btn} onClick={() => run({ op: 'test', id: m.id, cap })}>
                        Testar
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
          })}
        </>
      )}
    </div>
  );
}
