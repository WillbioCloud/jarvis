import { assistantPersona, vocabulary } from '../services/assistantPersona';
import {hudResult} from '../services/hudResult';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CATEGORY_CONFIG } from './neuralGraphLayout';
import { categories, isActiveAtom, type MemoryVersion } from '../services/memoryCategories';
import { filterRecords } from '../services/memoryQuery';
import { useMemoryInventory } from './useMemoryInventory';
import { memoryCompressor as memory, type MemoryAtom, type MemoryCategory } from '../services/memoryCompressor';
import { coreProfile, vaults, type Kind, type Vault } from '../services/vaults';
import { routes, decision } from '../services/memoryFirst';
import { jarvisStreamService } from '../services/geminiStream';
import { VoiceRecorder } from '../services/voiceRecorder';
import { wakeWordService } from '../services/wakeWordService';
import { chatHistoryService } from '../services/chatHistoryService';
import { KnowledgeGraphView } from './KnowledgeGraphView';
import { EnginePanel } from './EnginePanel';
import { JarvisVoiceSettings } from './JarvisVoiceSettings';

const btnBase =
  'inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default max-w-full';
const btn = `${btnBase} border-cyan-500/35 bg-[#062242]/70 text-cyan-100 hover:bg-cyan-900/60 hover:border-cyan-300/70`;
const btnPrimary = btnBase + ' tool-primary';
const btnDanger = `${btnBase} border-rose-500/45 bg-rose-950/50 text-rose-100 hover:bg-rose-900/70 hover:border-rose-400`;
const btnTab = (active: boolean) =>
  `${btnBase} ${
    active
      ? 'border-cyan-300/80 bg-cyan-500/20 text-white shadow-[0_0_12px_rgba(0,202,255,0.2)]'
      : 'border-cyan-500/20 bg-transparent text-slate-300 hover:bg-cyan-950/60 hover:text-cyan-100'
  }`;
const field =
  'bg-[#021226] border border-cyan-500/30 rounded-lg px-3 py-2 text-[13px] text-[#eef6ff] placeholder:text-slate-400 focus:outline-none focus:border-cyan-300 min-w-0 max-w-full';
const card =
  'rounded-xl border border-cyan-500/25 bg-[#04172e]/85 p-3.5 min-w-0 max-w-full';


const kindLabel: Record<Kind, string> = { factual: 'Fato', behavioral: 'Preferência' };
const sourceLabel: Record<string, string> = {
  explicit: 'Manual / explícita',
  heuristic: 'Observação automática',
  agent: 'Extraída em conversa',
  biometric: 'Biometria vocal',
  project_auditor: 'Auditoria de projetos',
};
const stageLabel: Record<string, string> = {
  session_context: 'Sessão',
  recent_decisions: 'Decisões',
  profile_memory: 'Memória',
  ask_missing_personal: 'Perguntar ao usuário',
  model_knowledge: 'Modelo',
  searxng_search: 'Pesquisa na web',
};
const fmtDate = (t?: number | null) => (t ? new Date(t).toLocaleString('pt-BR') : '—');

type Tab = 'Modelos' | 'Memória' | 'Perfil' | 'Voz' | 'Grafo' | 'Avançado' | 'Novo';

function VoiceCard({ v, busy, onSaved }: { onSaved?: () => void; v: Vault; busy: boolean }) {
  const [saved, setSaved] = useState(0);
  const samples = useRef<ArrayBuffer[]>([]);
  const [count, setCount] = useState(0);
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('');
  const recorder = useRef(new VoiceRecorder());
  const alive = useRef(true);
  const paused = useRef(false);
  const capturing = useRef(false);
  const saving = useRef(false);

  function discard() {
    for (const wav of samples.current) new Uint8Array(wav).fill(0);
    samples.current = [];
    if (paused.current) wakeWordService.endEnrollment();
    paused.current = false;
    if (alive.current) setCount(0);
  }

  function refresh() {
    window.electronAPI
      ?.voiceStatus?.()
      .then((s) => {
        const p = s.profiles.find((item) => item.vault_id === v.vault_id);
        setSaved(p?.samplesCount ?? 0);
        setStatus(
          p
            ? `Assinatura salva (${p.samplesCount} frases incorporadas)`
            : 'Nenhuma assinatura de voz salva neste perfil'
        );
      })
      .catch(() => setStatus('Biometria vocal indisponível no momento'));
  }

  useEffect(() => {
    alive.current = true;
    refresh();
    const r = recorder.current;
    return () => {
      alive.current = false;
      if (saving.current) void window.electronAPI?.cancelVoiceRegistration?.(v.vault_id).catch(()=>false);
      r.cancel();
      r.lastWavBuffer = null;
      discard();
    };
  }, [v]);

  async function record() {
    if (capturing.current) return;
    if (wakeWordService.manualSessionActive) {
      return setMessage('Encerre a escuta ou o ditado antes de gravar o perfil.');
    }
    capturing.current = true;
    if (!paused.current) wakeWordService.beginEnrollment();
    paused.current = true;
    setRecording(true);
    setMessage('Ouvindo… diga uma frase de 3 a 5 segundos.');
    const r = recorder.current;
    let finishing = false;

    async function finish() {
      if (!capturing.current || finishing) return;
      finishing = true;
      try {
        await r.stop();
        const wav = r.lastWavBuffer;
        r.lastWavBuffer = null;
        if (!alive.current) return;
        if (!wav || r.speechMs < 1000 || wav.byteLength < 32044 || wav.byteLength > 960044) {
          if (wav) new Uint8Array(wav).fill(0);
          setMessage('Frase não aceita. Fale por 3 a 5 segundos e faça uma pausa.');
          return;
        }
        samples.current.push(wav);
        setCount(samples.current.length);
        if (samples.current.length < 3) {
          setMessage('Frase capturada. Grave a próxima quando estiver pronto.');
          return;
        }
        setMessage('Salvando assinatura vocal…');
        saving.current=true;
        const res = await window.electronAPI?.enrollVault?.(v.vault_id, v.name, samples.current);
        if (!alive.current) return;
        if (!res?.success || res.vault_id!==v.vault_id || res.samplesCount!==3) {
          return setMessage((res?.error || 'Cadastro indisponível.') + ' Grave três novas frases.');
        }
        setSaved(res.samplesCount ?? 3);
        setMessage('Assinatura vocal salva em disco. Os áudios foram descartados.');
        if (v.vault_id === 'owner') onSaved?.();
        refresh();
      } catch {
        setMessage('Não foi possível confirmar a assinatura vocal.');
      } finally {
        saving.current=false;
        if (samples.current.length === 3) discard();
        capturing.current = false;
        setRecording(false);
      }
    }

    const ok = await r.start({ purpose:'enrollment',onSilenceDetected: finish, onNoSpeech: finish }).catch(() => false);
    if (!alive.current) r.cancel();
    else if (!ok) {
      if (!samples.current.length) discard();
      capturing.current = false;
      setRecording(false);
      setMessage('Microfone indisponível.');
    }
  }

  return (
    <section className={`${card} space-y-2.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">Reconhecimento de voz</h3>
        <span className="rounded-full border border-cyan-500/30 bg-cyan-950/60 px-2.5 py-0.5 text-xs text-cyan-200">
          {saved > 0 ? 'Ativo' : `${count}/3 frases`}
        </span>
      </div>
      <p className="text-[13px] leading-relaxed text-slate-300 break-words">{status}</p>
      {(!saved || paused.current) && (
        <p aria-live="polite" className="text-xs text-slate-400 break-words">
          {paused.current ? 'Escuta do Jarvis pausada · ' : ''}
          {count}/3 frases capturadas neste lote. A terceira conclui o cadastro.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={busy || recording || !!saved || !v.name || !vaults.profileSaved(v)} onClick={record}>
          {recording
            ? count === 3
              ? 'Salvando…'
              : 'Gravando…'
            : count === 2
            ? 'Gravar 3ª frase'
            : count === 1
            ? 'Gravar 2ª frase'
            : saved
             ? 'Voz cadastrada'
            : 'Gravar 1ª frase'}
        </button>
        {paused.current && (
          <button
            type="button"
            className={btn}
            disabled={recording}
            onClick={() => {
              discard();
              setMessage('Cadastro cancelado. Áudios descartados.');
            }}
          >
            Cancelar
          </button>
        )}
      </div>
      {message && (
        <p role="status" className="text-[13px] text-cyan-200 break-words">
          {message}
        </p>
      )}
    </section>
  );
}

export function VaultPanel({
  busy,
  busyReason,
  onClose,
  setup,
  initialTab,
  onSaved,
}: {
  setup?: boolean;
  initialTab?: Tab;
  onSaved?: () => void;
  busy: boolean;
  busyReason?: string;
  onClose: () => void;
}) {
  useSyncExternalStore(vaults.subscribe, () => vaults.revision);
  const v = vaults.active;
  const [page, setPage] = useState<Tab>(initialTab || (setup ? 'Perfil' : 'Modelos'));
  useEffect(() => {
    if (initialTab) setPage(initialTab);
  }, [initialTab]);
  const [profileVersion,setProfileVersion]=useState(0);
  const panelRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(panelRef.current)panelRef.current.scrollTop=0;},[page]);
  const [q, setQuery] = useState('');
  const [filter, setFilter] = useState<'' | Kind | 'history'>('');
  const [creatingMemory, setCreatingMemory] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | ''>('');
  const [newCategory, setNewCategory] = useState<MemoryCategory | ''>('');
  const [newKind, setNewKind] = useState<Kind>('factual');
  const [confirmDeleteVault, setConfirmDeleteVault] = useState(false);

  const [autoCapture,setAutoCapture]=useState(false);
  const [hudPrints, setHudPrints] = useState(true);
  const [printsBusy, setPrintsBusy] = useState(true);
  const [printsError, setPrintsError] = useState(false);
  const [captureError,setCaptureError]=useState(false);
  useEffect(()=>{
    window.electronAPI?.desktopCaptureSetting?.().then(setAutoCapture).catch(()=>setCaptureError(true));
    let active = true;
    window.electronAPI?.hudPrintSetting?.()
      .then(visible => { if (active) setHudPrints(visible); })
      .catch(() => { if (active) setPrintsError(true); })
      .finally(() => { if (active) setPrintsBusy(false); });
    return () => { active = false; };
  },[]);
  const [guideModel, setGuideModel] = useState<{ provider: string; model: string } | null>(null);
  const [diagnosis, setDiagnosis] = useState('');
  const [liveTranscript,setLiveTranscript] = useState(false);
  const [voiceDebug,setVoiceDebug] = useState(false);
  const [savingDiagnostic,setSavingDiagnostic]=useState(false);
  async function changeDiagnostic(live:boolean,enabled:boolean) {
    setSavingDiagnostic(true);
    try {
      const apply=live?window.electronAPI?.liveTranscript:window.electronAPI?.orbDiagnostics;
      const actual=await apply?.(enabled);
      if (actual!==enabled) throw Error();
      if (live) setLiveTranscript(actual);
      else setVoiceDebug(actual);
      const label=live?'Transcrição Live '+(actual?'ativada':'desativada'):'Diagnóstico do Orb '+(actual?'ativado':'desativado');
      setDiagnosis(hudResult(label+' nesta sessão.'));
    } catch {
      setDiagnosis(hudResult(live?'Não foi possível alterar a transcrição do Gemini Live.':
        'Não foi possível confirmar o modo de diagnóstico.',true));
    } finally {setSavingDiagnostic(false)}
  }
  useEffect(()=>{
    window.electronAPI?.liveTranscript?.().then(setLiveTranscript).catch(()=>setLiveTranscript(false));
    window.electronAPI?.orbDiagnostics?.().then(setVoiceDebug).catch(()=>setVoiceDebug(false));
  },[]);
  const [msg, setMsg] = useState('');
  const [profileDirty,setProfileDirty] = useState(false);

  useEffect(() => {
    if (page !== 'Avançado') return;
    let active = true;
    const refresh = () => {
      window.electronAPI
        ?.getWindowGuideModel?.()
        .then((info) => {
          if (active) setGuideModel(info ?? null);
        })
        .catch(() => {
          if (active) setGuideModel(null);
        });
    };
    refresh();
    const unsubscribe = window.electronAPI?.onWindowGuideModelChange?.((info) => {
      if (active) setGuideModel(info);
    });
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener('focus', refresh);
    };
  }, [page]);

  const snapshot=useMemoryInventory();
  const voiceRestricted=vaults.source==='Voz' && v!==vaults.items[0];
  const {atoms,history,version}=snapshot;
  const activeCore=coreProfile(v,atoms,version.asOf);
  const creatingVersion=useRef(version);
  const behavioralCount = atoms.filter(a=>a.type==='behavioral').length;
  const factualCount = atoms.length - behavioralCount;
  const kb = page==='Avançado' ? new Blob([JSON.stringify({ v, ...memory.getStore() })]).size / 1024 : 0;
  const auditEntries = jarvisStreamService.getConsultationAuditLog().filter(e=>e.vaultId===version.auditId).slice(-5).reverse();
  const records=filter==='history'?history:atoms;
  const filteredAtoms = page!=='Memória' ? [] : filterRecords(records,q)
    .filter(a=>(!categoryFilter || a.c===categoryFilter) &&
      (!filter || filter==='history' || (a.type||'factual')===filter))
    .sort((a, b) => (b.updated_at ?? b.t) - (a.updated_at ?? a.t));

  function changeVault(next: Vault) {
    jarvisStreamService.activateVault(next);
    setQuery('');
    setFilter('');
    setCategoryFilter('');
    setNewCategory('');
    setMsg('');
    setCreatingMemory(false);
    setConfirmDeleteVault(false);
    setPage('Memória');
  }

  async function removeVault() {
    if (voiceRestricted) return;
    const result = await window.electronAPI?.voiceReset?.(v.vault_id).catch(() => null);
    if (vaults.active!==v || !memory.current(version)) return;
    if (!result?.success) {
      setConfirmDeleteVault(false);
      return setMsg('Não foi possível remover a assinatura de voz deste perfil.');
    }
    changeVault(vaults.items[0]);
    chatHistoryService.forget(v.vault_id);
    vaults.remove(v);
  }

  async function handleCreateMemory(e: React.FormEvent) {
    e.preventDefault();
    const clean = newContent.trim();
    if (!clean) return;
    const inferred = memory.inferCategory(clean);
    const category = newCategory || (newKind==='behavioral' ? 'preferencias' : inferred==='sistema' ? 'conhecimentos' : inferred);
    const prefix = category==='preferencias' ? 'pref' : 'fato';
    const key = `${memory.generateSemanticKey(prefix, clean)}_${Date.now().toString(36).slice(-4)}`;
    const saved = await memory.mutate(creatingVersion.current,{
      action:'create',key,value:clean,category,type:newKind,weight:newKind==='behavioral'?10:8,
      title:memory.generateTitle(clean),
    });
    if (v !== vaults.active) return;
    if (!saved) return setMsg('Não foi possível salvar a memória.');
    setNewContent('');
    setCreatingMemory(false);
    setCategoryFilter('');
    setFilter('');
    setNewCategory('');
    setMsg('Memória adicionada.');
  }

  if (page === 'Grafo') {
    return <KnowledgeGraphView key={v.vault_id} onClose={() => setPage('Memória')} />;
  }

  return (
    <div ref={panelRef} className="hud-memory no-drag flex flex-col flex-nowrap h-full gap-3 px-3.5 py-3 text-[13px] text-slate-200 bg-transparent overflow-y-auto overflow-x-hidden min-w-0 w-full">
      {/* Cabeçalho compacto com seletor de perfil e abas legíveis */}
      <div className="shrink-0 flex flex-col flex-nowrap gap-2 border-b border-cyan-500/20 pb-2.5 min-w-0 w-full">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <select
            aria-label="Vault ativo"
            className={`${field} py-1.5 flex-1 min-w-0`}
            disabled={busy || !memory.isLoaded || voiceRestricted}
            value={v.vault_id}
            onChange={(e) =>
              changeVault(vaults.items.find((x) => x.vault_id === e.target.value) || vaults.guest)
            }
          >
            {(voiceRestricted ? [v] : [...vaults.items, vaults.guest]).map((x) => (
              <option key={x.vault_id} value={x.vault_id}>
                {x.name || 'Proprietário'}{!voiceRestricted && vaults.items.filter(p=>p.name===x.name).length>1?' · '+x.vault_id.slice(-6):''}
              </option>
            ))}
          </select>
          <span className="rounded-full border border-cyan-500/30 bg-cyan-950/60 px-2 py-0.5 text-[11px] font-medium text-cyan-200">
            {vaults.source}
          </span>
          <button
            type="button"
            className={btn}
            disabled={busy || v !== vaults.items[0]}
            onClick={() => {
              setPage('Novo');
              setMsg('');
              setConfirmDeleteVault(false);
            }}
          >
            + Perfil
          </button>
          <button
            type="button"
            className={`${btn} px-2.5`}
            aria-label="Fechar configurações"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <nav aria-label="Seções de configurações" className="flex flex-wrap gap-1 min-w-0 [&>button]:px-2">
          {(['Modelos','Voz','Memória','Avançado'] as Tab[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={page===t||t==='Memória'&&(page==='Perfil'||page==='Novo')} className={btnTab(page===t||t==='Memória'&&(page==='Perfil'||page==='Novo'))}
              onClick={() => {
                setPage(t);
                setMsg('');
                setConfirmDeleteVault(false);
              }}
            >
              {t}
            </button>
          ))}
        </nav>
      </div>

      {v === vaults.guest && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-950/35 px-3 py-2 text-[13px] text-amber-100 break-words">
          Modo visitante temporário: conversas e memórias não são gravadas em disco.
        </div>
      )}
      {busy && busyReason && <p role="status">{busyReason}</p>}
      {voiceRestricted && <p>Para trocar de perfil, fale com o Jarvis usando uma voz cadastrada.</p>}

      {(msg || vaults.error) && (
        <p
          role="status"
          className="rounded-lg border border-amber-400/35 bg-amber-950/30 px-3 py-2 text-[13px] text-amber-100 break-words"
        >
          {vaults.error || msg}
        </p>
      )}

      {(page==='Memória'||page==='Perfil'||page==='Novo')&&<div className="flex flex-wrap gap-2">
        <button className={btnTab(page==='Memória')} onClick={()=>setPage('Memória')}>Lista</button>
        <button className={btn} onClick={()=>setPage('Grafo')}>Grafo</button>
        <button className={btnTab(page==='Perfil')} onClick={()=>{if(page!=='Perfil'){setProfileDirty(false);setPage('Perfil');}}}>Perfil e contexto pessoal</button>
      </div>}
      {/* Aba Memória: leitura prioritária, busca clara, filtros e cards */}
      {page === 'Memória' && (
        <div className="shrink-0 flex flex-col flex-nowrap gap-3 min-w-0 w-full">
          <div className={`${card} flex flex-wrap items-center justify-between gap-2`}>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white break-words">
                {snapshot.total} {snapshot.total===1?'memória ativa':'memórias ativas'} · {snapshot.historical} arquivadas
              </p>
              <p className="text-xs text-slate-300 mt-0.5 break-words">
                {factualCount} {factualCount === 1 ? 'fato' : 'fatos'} · {behavioralCount}{' '}
                {behavioralCount === 1 ? 'preferência' : 'preferências'}
              </p>
            </div>
            <button
              type="button"
              className={btnPrimary}
              disabled={v===vaults.guest || busy || !memory.isLoaded}
              onClick={() => {
                setCreatingMemory((prev) => !prev);
                creatingVersion.current=version;
                setMsg('');
              }}
            >
              {creatingMemory ? 'Fechar' : '+ Nova memória'}
            </button>
          </div>

          {creatingMemory && (
            <form onSubmit={handleCreateMemory} className={`${card} space-y-2.5`}>
              <label className="block text-xs font-medium text-cyan-200">
                O que o Jarvis deve lembrar?
              </label>
              <textarea
                className={`${field} w-full leading-relaxed`}
                rows={3}
                maxLength={400}
                placeholder="Ex.: Prefiro chá de hortelã sem açúcar."
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Tipo da memória"
                  className={field}
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as Kind)}
                >
                  <option value="factual">Fato</option>
                  <option value="behavioral">Preferência</option>
                </select>
                <select className={field} aria-label="Categoria da memória" value={newCategory}
                  onChange={e=>setNewCategory(e.target.value as MemoryCategory|'')}>
                  <option value="">Categoria automática</option>
                  {categories.map(c=><option key={c} value={c}>{CATEGORY_CONFIG[c].label}</option>)}
                </select>
                <div className="flex-1" />
                <button
                  type="button"
                  className={btn}
                  onClick={() => {
                    setCreatingMemory(false);
                    setNewContent('');
                  }}
                >
                  Cancelar
                </button>
                <button type="submit" className={btnPrimary} disabled={!newContent.trim()}>
                  Salvar
                </button>
              </div>
            </form>
          )}

          {/* Busca e filtros fáceis de achar */}
          <div className="flex flex-col flex-nowrap gap-2 min-w-0 w-full">
            <div className="flex flex-wrap gap-2 items-center min-w-0">
              <input
                className={`${field} flex-1 min-w-0`}
                placeholder="Buscar na memória…"
                aria-label="Buscar na memória"
                value={q}
                onChange={(e) => setQuery(e.target.value)}
              />
              {q && (
                <button type="button" className={btn} onClick={() => setQuery('')}>
                  Limpar
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar memórias">
              <select className={field} aria-label="Filtrar por categoria" value={categoryFilter}
                onChange={e=>setCategoryFilter(e.target.value as MemoryCategory|'')}>
                <option value="">Todas as categorias</option>
                {categories.map(c=><option key={c} value={c}>{CATEGORY_CONFIG[c].label}</option>)}
              </select>
              {([
                ['', 'Todas'],
                ['factual', 'Fatos'],
                ['behavioral', 'Preferências'],
                ...(history.length || filter==='history' ? [['history','Arquivadas']] : []),
              ] as Array<[typeof filter, string]>).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={filter === val}
                  className={btnTab(filter === val)}
                  onClick={() => setFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {!records.length && (
            <div className={`${card} text-center text-slate-300 py-6`}>
              <p className="text-sm font-medium text-slate-200">Nenhuma memória registrada ainda.</p>
              <p className="text-xs text-slate-400 mt-1">
                Use “+ Nova memória” para adicionar fatos ou preferências deste perfil.
              </p>
            </div>
          )}

          {records.length > 0 && filteredAtoms.length === 0 && (
            <div className={`${card} text-slate-300 text-center py-5`}>
              Nenhum registro corresponde ao filtro atual.
            </div>
          )}

          <div className="flex flex-col flex-nowrap gap-2.5 min-w-0 w-full">
            {filteredAtoms.map((a) => (
              <MemoryRecordCard key={JSON.stringify([version.profile,version.session,a.id,a.t])} a={a} version={version} />
            ))}
          </div>
        </div>
      )}

      {/* Aba Perfil e criação de Novo Perfil */}
      {(page === 'Novo' || (page === 'Perfil' && v !== vaults.guest)) && (
        <form
          key={page + v.vault_id}
          onInput={()=>{setProfileDirty(true);setMsg('');}}
          className={`${card} space-y-3`}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const name = String(f.get('name')).trim();
            const description = String(f.get('description')).trim();
            if (!name) return;
            if (page === 'Novo') {
              if (v!==vaults.items[0] || f.get('consent')!=='on') return;
              try { changeVault(vaults.create(name, description)); }
              catch { setMsg('Não foi possível confirmar o cadastro local.'); return; }
              setPage('Perfil');
            } else {
              const saved=memory.commitProfile({
                name,
                description,
                persona: String(f.get('persona') || '').trim(),
              });
              setProfileDirty(!saved);
              setMsg(saved
                ? 'Perfil e contexto pessoal salvos neste dispositivo.'
                : 'Não consegui confirmar a gravação do perfil neste dispositivo.');
            }
          }}
        >
          <h3 className="text-sm font-semibold text-white">
            {page === 'Novo' ? 'Criar novo perfil' : 'Identidade e estilo'}
          </h3>
          {setup && page === 'Perfil' && v.vault_id === 'owner' && (
            <p className="text-[13px] leading-relaxed text-cyan-100 break-words">
              Salve seu nome. Para ativar o reconhecimento local, grave três frases na aba Voz.
            </p>
          )}
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Nome</span>
            <input
              className={`${field} w-full`}
              name="name"
              placeholder="Nome da pessoa"
              required
              maxLength={60}
              defaultValue={page === 'Perfil' ? v.name : ''}
            />
          </label>
          {page === 'Perfil' && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">
                Estilo de resposta / Persona
              </span>
              <textarea
                name="persona"
                className={`${field} w-full leading-relaxed`}
                rows={3}
                maxLength={1500}
                defaultValue={v.persona || ''}
                placeholder="Idioma, tom, formalidade e preferências de fala"
              />
            </label>
          )}
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">
              Contexto sobre você (opcional)
            </span>
            <textarea
              name="description"
              className={`${field} w-full leading-relaxed`}
              rows={2}
              placeholder="Informações breves úteis para personalizar as respostas"
              maxLength={900}
              defaultValue={page === 'Perfil' ? v.description : ''}
            />
          </label>
          {page==='Novo' && <label className="block text-sm">
            <input name="consent" type="checkbox" required disabled={v!==vaults.items[0]}/> A pessoa consentiu e eu, proprietário, autorizo o cadastro local.
          </label>}
          {page==='Perfil' && v.relationship && <p>Relação declarada pela pessoa com o proprietário — {v.relationship.label} (não confirmada).</p>}
          <div className="flex flex-wrap gap-2 items-center">
            <button
              type="submit"
              disabled={busy || !memory.isLoaded || (page==='Novo' && v!==vaults.items[0])}
              className={btnPrimary}
            >
              {page === 'Novo' ? 'Criar perfil' : 'Salvar alterações'}
            </button>
            {page==='Perfil' && (profileDirty
              ? <span className="text-xs text-amber-200">Alterações não salvas</span>
              : vaults.profileSaved(v) && <span className="text-xs text-cyan-200">Perfil gravado neste dispositivo</span> )}
            {page === 'Perfil' && !voiceRestricted && v.vault_id !== 'owner' && !confirmDeleteVault && (
              <button
                type="button"
                disabled={busy}
                className={btnDanger}
                onClick={() => setConfirmDeleteVault(true)}
              >
                Excluir perfil
              </button>
            )}
            {page === 'Perfil' && !voiceRestricted && v.vault_id !== 'owner' && confirmDeleteVault && (
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-xs text-rose-200 break-words">
                  Excluir {v.name} e suas memórias?
                </span>
                <button type="button" className={btnDanger} disabled={busy} onClick={removeVault}>
                  Confirmar
                </button>
                <button
                  type="button"
                  className={btn}
                  onClick={() => setConfirmDeleteVault(false)}
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
          {page === 'Perfil' && (
            <details className="border-t border-cyan-500/20 pt-2 text-xs text-slate-300">
              <summary className="cursor-pointer font-medium text-cyan-200 hover:text-cyan-100">
                Ver persona ativa e vocabulário recente
              </summary>
              <div className="mt-2 space-y-2 break-words whitespace-pre-wrap">
                <p>{assistantPersona()}</p>
                <p className="text-slate-400">
                  Vocabulário recente: {vocabulary().join(', ') || 'Sem termos recorrentes ainda'}
                </p>
                {activeCore && <p className="text-slate-400">{activeCore}</p>}
              </div>
            </details>
          )}
        </form>
      )}

      {page === 'Perfil' && v === vaults.guest && (
        <div className={`${card} text-slate-300`}>
          Visitantes não possuem assinatura vocal nem edição de perfil permanente.
        </div>
      )}

      {page === 'Voz' && v !== vaults.guest && (
        <VoiceCard onSaved={onSaved} key={v.vault_id} v={v} busy={busy} />
      )}

      {/* Aba Voz do Jarvis: perfis de TTS, Voz principal, Fallback opcional e Testar voz */}
      {page === 'Voz' && <>
        <JarvisVoiceSettings busy={busy} />
        {window.electronAPI?.orbDiagnostics && <section className={card}>
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="checkbox" className="mt-1 accent-cyan-400" checked={voiceDebug}
              disabled={savingDiagnostic} onChange={e=>void changeDiagnostic(false,e.target.checked)}/>
            <span>Diagnóstico do orbe no terminal
              <small className="block text-slate-400">Inclui tempos, frase final e resposta. Dados sensíveis detectados são ocultados. Revise antes de compartilhar. Desliga ao reiniciar.</small>
            </span>
          </label>
          {window.electronAPI.liveTranscript && <label className="mt-3 flex items-start gap-2 cursor-pointer">
            <input type="checkbox" className="mt-1 accent-cyan-400" checked={liveTranscript}
              disabled={savingDiagnostic || (!voiceDebug && !liveTranscript)}
              onChange={e=>void changeDiagnostic(true,e.target.checked)}/>
            <span>Transcrever respostas do Gemini Live no terminal
              <small className="block text-slate-400">Requer diagnóstico. Vale a partir da próxima sessão e pode gerar consumo adicional. Revise o texto antes de compartilhar. Desliga ao reiniciar.</small>
            </span>
          </label>}
        </section>}
          <section className={`${card} space-y-2`}>
            <h3 className="text-sm font-semibold text-white">Diagnóstico de voz local</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btn}
                disabled={diagnosis === 'Verificando…'}
                onClick={async () => {
                  setDiagnosis('Verificando…');
                  try {
                    setDiagnosis(
                      (await window.electronAPI?.checkWhisper?.()) ||
                        'Reinicie o Jarvis para atualizar.'
                    );
                  } catch (err) {
                    setDiagnosis(String(err));
                  }
                }}
              >
                Verificar e iniciar Whisper
              </button>
              {diagnosis && (
                <span className="text-xs text-cyan-200 break-words">{diagnosis}</span>
              )}
            </div>
          </section>
      </>}
      {page==='Modelos' && (v.vault_id==='owner'?<>
        <EnginePanel profileVersion={profileVersion} profiles={vaults.items}>
        <details className={card}><summary className="cursor-pointer">Modelos dos perfis de TTS</summary>
          <JarvisVoiceSettings busy={busy} modelsOnly onModelSaved={()=>setProfileVersion(n=>n+1)}/>
        </details></EnginePanel>
      </>:<p>Somente o proprietário pode configurar os modelos.</p>)}
      {page === 'Avançado' && (
        <div className="shrink-0 flex flex-col flex-nowrap gap-3 min-w-0 w-full">
          <section className={`${card} space-y-2`}>
            <h3 className="text-sm font-semibold text-white">Armazenamento e consolidação</h3>
            <div className="grid grid-cols-1 gap-1.5 text-[13px] text-slate-300">
              <p className="break-words">
                Uso estimado: <strong className="text-white">{kb.toFixed(1)} KB</strong> · Perfil{' '}
                ~{Math.ceil(activeCore.length / 4)} tokens
              </p>
              <p className="break-words">Última consolidação: {fmtDate(v.consolidated)}</p>
              {decision.vault === v.vault_id && (
                <p className="break-words">
                  Última rota:{' '}
                  <span className="rounded bg-cyan-950 px-1.5 py-0.5 text-cyan-200 border border-cyan-500/30">
                    {routes[decision.route]}
                  </span>{' '}
                  {decision.status ? `· ${decision.status}` : ''}
                  {decision.reason ? ` — ${decision.reason}` : ''}
                </p>
              )}
            </div>
          </section>

          <section className={`${card} space-y-2`}>
            <h3 className="text-sm font-semibold text-white">Etapas de consulta recentes</h3>
            {auditEntries.length === 0 ? (
              <p className="text-xs text-slate-400">
                Nenhuma consulta registrada nesta sessão ainda.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-300">
                {auditEntries.map((entry) => (
                  <li
                    key={`${entry.turnId}-${entry.timestamp}`}
                    className="rounded-lg border border-cyan-500/15 bg-[#021226]/70 px-2.5 py-1.5 break-words"
                  >
                    <span className="text-cyan-200 font-medium">
                      #{entry.turnId} {entry.channel.toUpperCase()}
                    </span>{' '}
                    · {entry.stages.map((s) => stageLabel[s] || s).join(' → ')} ·{' '}
                    {entry.counts.memoryHits}/{entry.counts.totalAtoms} registros
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={`${card} space-y-2.5`}>
            <h3 className="text-sm font-semibold text-white">Captura automática</h3>
            {window.electronAPI?.desktopCaptureSetting && (
              <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
                <input type="checkbox" className="mt-0.5 accent-cyan-400" checked={autoCapture}
                  onChange={async e=>{
                    try{
                      setAutoCapture(await window.electronAPI!.desktopCaptureSetting!(e.target.checked));
                      setCaptureError(false);
                    }catch{setCaptureError(true);}
                  }}/>
                <span>Permitir captura automática da janela alvo
                  <small className="block text-slate-400">Se o controle não for encontrado, a imagem da janela será enviada ao provedor de visão sem nova pergunta.</small>
                  {captureError && <small role="alert">Não consegui confirmar a preferência.</small>}
                </span>
              </label>
            )}
            {window.electronAPI?.hudPrintSetting && (
              <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
                <input type="checkbox" className="mt-0.5 accent-cyan-400" checked={hudPrints}
                  disabled={printsBusy} onChange={async event => {
                    const save = window.electronAPI?.hudPrintSetting;
                    if (!save) return;
                    setPrintsBusy(true);
                    try {
                      setHudPrints(await save(event.target.checked));
                      setPrintsError(false);
                    } catch {
                      setPrintsError(true);
                    } finally {
                      setPrintsBusy(false);
                    }
                  }}/>
                <span>Mostrar o HUD em prints
                  <small className="block text-slate-400">Durante tarefas do agente, o HUD fica fora das capturas. O orbe e o cartão de confirmação ficam sempre ocultos nos prints.</small>
                  {printsError && <small role="alert">Não consegui confirmar a preferência de prints.</small>}
                </span>
              </label>
            )}
            {guideModel && (
              <p className="text-xs text-cyan-200 break-words">
                Visão do Guia Visual · Em uso: {guideModel.provider} / {guideModel.model}
              </p>
            )}

          </section>

          {v.vault_id==='owner'&&<EnginePanel advanced/>}
        </div>
      )}
    </div>
  );
}

function MemoryRecordCard({ a,version }: { a: MemoryAtom;version:MemoryVersion }) {
  const editingVersion=useRef(version);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [content, setContent] = useState(a.v);
  const [type, setType] = useState<Kind>(a.type || 'factual');
  const [category,setCategory] = useState<MemoryCategory>(a.c || 'conhecimentos');
  const displayType: Kind = a.type || 'factual';

  async function handleSave() {
    const clean = content.trim();
    if (!clean) return;
    if (await memory.mutate(editingVersion.current,{action:'edit',id:a.id??a.k,value:clean,
      type,category})) setEditing(false);
  }

  return (
    <article className={`${card} space-y-2.5`}>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {editing ? (
          <select
            aria-label="Tipo do registro"
            className={`${field} py-1`}
            value={type}
            onChange={(e) => setType(e.target.value as Kind)}
          >
            <option value="factual">Fato</option>
            <option value="behavioral">Preferência</option>
          </select>
        ) : (
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
              displayType === 'behavioral'
                ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-100'
                : 'border-slate-500/40 bg-slate-800/70 text-slate-200'
            }`}
          >
            {kindLabel[displayType]}
          </span>
        )}
        {editing ? <select className={field} aria-label="Categoria do registro" value={category}
          onChange={e=>setCategory(e.target.value as MemoryCategory)}>
          {categories.map(c=><option key={c} value={c}>{CATEGORY_CONFIG[c].label}</option>)}
        </select> : <span className="text-xs text-slate-300">{CATEGORY_CONFIG[a.c||'sistema']?.label}</span>}
        {!isActiveAtom(a) && <span className="text-xs text-slate-400">Arquivada</span>}
        {a.pinned && !editing && (
          <span className="rounded-full border border-emerald-400/35 bg-emerald-950/50 px-2 py-0.5 text-[11px] text-emerald-200">
            Fixada
          </span>
        )}
        <div className="flex-1 min-w-0" />
        {!editing && !confirmDelete && (
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className={btn}
              disabled={!isActiveAtom(a) || a.source==='biometric' || a.c==='biometria'}
              onClick={() => {
                editingVersion.current=version;
                setContent(a.v);
                setType(a.type || 'factual');
                setCategory(a.c||'conhecimentos');
                setEditing(true);
              }}
            >
              Editar
            </button>
            <button
              type="button"
              className={btnDanger}
              onClick={() => { editingVersion.current=version; setConfirmDelete(true); }}
            >
              Excluir
            </button>
          </div>
        )}
        {editing && (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btnPrimary} onClick={handleSave}>
              Salvar
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => {
                setContent(a.v);
                setType(a.type || 'factual');
                setEditing(false);
              }}
            >
              Cancelar
            </button>
          </div>
        )}
        {confirmDelete && !editing && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-rose-200">Remover?</span>
            <button
              type="button"
              className={btnDanger}
              onClick={() => memory.mutate(editingVersion.current,{action:'delete',id:a.id??a.k})}
            >
              Confirmar
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => setConfirmDelete(false)}
            >
              Cancelar
            </button>
          </div>
        )}
      </div>

      {editing ? (
        <textarea
          aria-label="Texto da memória"
          className={`${field} w-full leading-relaxed`}
          rows={3}
          value={content}
          maxLength={400}
          onChange={(e) => setContent(e.target.value)}
        />
      ) : (
        <p className="text-sm leading-relaxed text-[#eef6ff] break-words [overflow-wrap:anywhere]">
          {a.v}
        </p>
      )}

      <details className="border-t border-cyan-500/15 pt-1.5 text-xs text-slate-400">
        <summary className="cursor-pointer select-none hover:text-cyan-200">
          Ver detalhes técnicos
        </summary>
        <div className="mt-1.5 space-y-1 break-words [overflow-wrap:anywhere]">
          <p>
            Origem: {sourceLabel[a.source || ''] || a.source || '—'} · Confiança:{' '}
            {Math.round((a.confidence ?? 0) * 100)}% · Peso: {a.w ?? '—'}
          </p>
          <p>Chave: {a.k}</p>
          <p>
            Criado em: {fmtDate(a.created_at)} · Atualizado em: {fmtDate(a.updated_at ?? a.t)}
          </p>
          <p>Último acesso: {fmtDate(a.last_accessed_at)}</p>
        </div>
      </details>
    </article>
  );
}
