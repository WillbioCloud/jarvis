import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { hudResult } from '../services/hudResult';
import { neuralStatus, resetNeuralStatus, subscribeNeural } from '../services/neuralInput';
import type {
  TtsEnvDefaults,
  TtsProfile,
  TtsProviderId,
  TtsPublicProfile,
  TtsPublicState,
} from '../../electron/jarvisTts';
import { jarvisStreamService } from '../services/geminiStream';
import { voiceChoice } from '../services/voiceChoice';

const btnBase =
  'inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default max-w-full';
const btn = `${btnBase} border-cyan-500/35 bg-[#062242]/70 text-cyan-100 hover:bg-cyan-900/60 hover:border-cyan-300/70`;
const btnPrimary = `${btnBase} border-cyan-400/80 bg-[#0058b8]/85 text-white hover:bg-[#006de0]`;
const btnDanger = `${btnBase} border-rose-500/45 bg-rose-950/50 text-rose-100 hover:bg-rose-900/70 hover:border-rose-400`;
const field =
  'bg-[#021226] border border-cyan-500/30 rounded-lg px-3 py-2 text-[13px] text-[#eef6ff] placeholder:text-slate-400 focus:outline-none focus:border-cyan-300 min-w-0 max-w-full';
const card =
  'rounded-xl border border-cyan-500/25 bg-[#04172e]/85 p-3.5 min-w-0 max-w-full';

const PROVIDER_OPTIONS: Array<{ id: TtsProviderId; label: string }> = [
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'fish_audio', label: 'Fish Audio' },
  { id: 'elevenlabs', label: 'ElevenLabs' },
  { id: 'cheaperinference', label: 'CheaperInference' },
];

const CHEAPER_VOICES = [
  { id: 'onyx', label: 'Onyx (preset)' },
  { id: 'alloy', label: 'Alloy (preset)' },
  { id: 'echo', label: 'Echo (preset)' },
  { id: 'fable', label: 'Fable (preset)' },
  { id: 'nova', label: 'Nova (preset)' },
  { id: 'shimmer', label: 'Shimmer (preset)' },
] as const;

const CHEAPER_MODELS = ['s3-pro', 'tts-1', 'tts-1-hd'] as const;

const FISH_MODELS = [
  's3-pro-free',
  's3-pro',
  's2.1-pro-free',
  's2.1-pro',
  'drama-3',
] as const;

const ELEVENLABS_MODELS = [
  'eleven_multilingual_v2',
  'eleven_turbo_v2_5',
  'eleven_flash_v2_5',
  'eleven_monolingual_v1',
] as const;

const OPENROUTER_MODELS = [
  'fish-audio/s3-pro:free',
  'fish-audio/s2.1-pro-free:free',
  'openai/gpt-4o-mini-tts',
  'openai/tts-1',
  'openai/tts-1-hd',
] as const;

const OPENROUTER_PRESET_VOICES = [
  'onyx',
  'alloy',
  'echo',
  'fable',
  'nova',
  'shimmer',
  'coral',
  'sage',
] as const;

function supportsOpenRouterCloning(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return true;
  return !m.startsWith('openai/');
}

function supportsOpenRouterSpeed(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return false;
  return !m.startsWith('fish-audio/') && !m.includes('heygen');
}

function supportsOpenRouterInstructions(model: string): boolean {
  const m = (model || '').trim().toLowerCase();
  return m !== 'openai/tts-1' && m !== 'openai/tts-1-hd';
}

function createDraftForProvider(
  provider: TtsProviderId,
  envDefaults?: TtsEnvDefaults,
  existingId?: string,
  existingName?: string
): TtsProfile {
  const id = existingId || `tts-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

  if (provider === 'fish_audio') {
    return {
      id,
      name: existingName || 'Fish Audio — s3-pro-free',
      provider: 'fish_audio',
      model: 's3-pro-free',
      voice: envDefaults?.fishAudioVoiceId || '',
    };
  }

  if (provider === 'elevenlabs') {
    return {
      id,
      name: existingName || 'ElevenLabs — Jarvis',
      provider: 'elevenlabs',
      model: 'eleven_multilingual_v2',
      voice: envDefaults?.elevenLabsVoiceId || '',
    };
  }

  if (provider === 'cheaperinference') {
    return {
      id,
      name: existingName || 'CheaperInference — Preset',
      provider: 'cheaperinference',
      model: 's3-pro',
      voice: envDefaults?.cheaperVoice || 'onyx',
    };
  }

  const orDef = envDefaults?.openRouter;
  const orModel = orDef?.model || 'fish-audio/s3-pro:free';
  return {
    id,
    name: existingName || 'OpenRouter — Jarvis',
    provider: 'openrouter',
    model: orModel,
    voice: supportsOpenRouterCloning(orModel) ? 'clone' : 'onyx',
    openRouter: {
      endpoint: orDef?.endpoint || 'https://openrouter.ai/api/v1/audio/speech',
      format: orDef?.format || 'pcm',
      sampleRate: orDef?.sampleRate || 44100,
      speed: orDef?.speed || 1,
      instructions:
        orDef?.instructions ||
        'Fale em Português do Brasil (sotaque brasileiro natural), tom calmo e educado de mordomo.',
      voiceRefPath: orDef?.voiceRefPath || '',
      refText: orDef?.refText || '',
      timeoutMs: orDef?.timeoutMs || 15000,
    },
  };
}

function stripPublicMetadata(p: TtsPublicProfile): TtsProfile {
  const { hasSavedKey: _s, hasEnvKey: _e, credentialSource: _c, ...rest } = p;
  return {
    ...rest,
    openRouter: rest.openRouter ? { ...rest.openRouter } : undefined,
  };
}

import type { VoicePreferences, VoiceSettings } from '../../electron/voicePreferences';

function VoiceControls({busy}: {busy: boolean}) {
  const effective=useSyncExternalStore(subscribeNeural,neuralStatus);
  const [settings, setSettings] = useState<VoiceSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message,setMessage]=useState('');
  useEffect(() => {
    window.electronAPI?.voicePreferences?.().then(setSettings).catch(() => setError('Não consegui carregar as preferências de voz.'));
  }, []);
  async function save(patch: Partial<VoicePreferences>) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const next = await window.electronAPI?.saveVoicePreferences?.(patch);
      if (!next || patch.rnnoise!==undefined && next.rnnoise!==patch.rnnoise ||
          patch.requireBiometrics!==undefined && next.requireBiometrics!==patch.requireBiometrics) throw Error();
      setSettings(next);
      if (patch.rnnoise!==undefined) resetNeuralStatus();
      setMessage(hudResult(patch.rnnoise===undefined?'Preferência de voz salva.':
        next.rnnoise?'RNNoise habilitado para a próxima captura.':'RNNoise desativado para a próxima captura.'));
    } catch { setError(hudResult('Não consegui salvar. A seleção anterior continua em uso.',true)); }
    finally { setSaving(false); }
  }
  if (!settings) return <p className="text-xs text-slate-300">{error || 'Carregando preferências…'}</p>;
  return <fieldset disabled={busy || saving} className={card + ' space-y-3 text-xs text-slate-200'}>
    <label className="flex items-center gap-2 font-semibold">
      <input type="checkbox" role="switch" className="accent-cyan-400" checked={!!settings.rnnoise}
        onChange={e=>void save({rnnoise:e.target.checked})}/>
      Supressão neural de ruído (RNNoise)
    </label>
    <p role="status">{settings.rnnoise ? effective || 'Preferência ligada · aguardando captura compatível' : 'Desligado · captura nativa'}</p>
    <p className="text-slate-400">Reduz ruído localmente na transcrição e no Gemini Live. Não isola outras vozes. A próxima captura usará o filtro se a entrada for compatível. A biometria mantém o áudio nativo.</p>
    <label className="flex items-center gap-2 font-semibold">
      <input type="checkbox" role="switch" className="accent-cyan-400" checked={settings.requireBiometrics}
        onChange={e => void save({requireBiometrics:e.target.checked})} />
      Exigir biometria vocal
    </label>
    <p className="text-slate-400">Vale a partir da próxima interação. No Gemini Live, o acesso privado exige voz confirmada. No modo tradicional sem biometria, um clique no perfil do proprietário permite memória, histórico e ferramentas. A escuta ambiente e a palavra de ativação continuam restritas. Ações de risco ainda exigem confirmação.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </fieldset>;
}

type VoiceProps={busy:boolean;modelsOnly?:boolean;onModelSaved?:()=>void};
export function JarvisVoiceSettings(props:VoiceProps) {
  return <>{!props.modelsOnly && <VoiceControls busy={props.busy}/>}<VoiceProfiles {...props}/></>;
}

function VoiceProfiles({busy,modelsOnly=false,onModelSaved}:VoiceProps) {
  const runtimeVoice = useSyncExternalStore(voiceChoice.subscribe, voiceChoice.snapshot);
  const [ttsState, setTtsState] = useState<TtsPublicState | null>(null);
  const [loading, setLoading] = useState(true);

  // Preferências de roteamento ativo
  const [primaryId, setPrimaryId] = useState('');
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [fallbackId, setFallbackId] = useState<string>('');
  const [routingMsg, setRoutingMsg] = useState('');
  const [routingBusy,setRoutingBusy]=useState(false);

  // Editor de perfil isolado (não altera o perfil ativo até salvar preferência)
  const [selectedEditId, setSelectedEditId] = useState<string>('');
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [draft, setDraft] = useState<TtsProfile>(() => createDraftForProvider('openrouter'));
  const [draftKey, setDraftKey] = useState('');
  const [customModelMode, setCustomModelMode] = useState(false);
  const [editorMsg, setEditorMsg] = useState('');
  const [testingDraft, setTestingDraft] = useState(false);
  const [testOutcome, setTestOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const syncFromBackendState = (next: TtsPublicState, preferredEditId?: string) => {
    setTtsState(next);
    setPrimaryId(next.primaryProfileId);
    setFallbackEnabled(next.fallbackEnabled);
    setFallbackId(next.fallbackProfileId || '');

    const targetId =
      preferredEditId && next.profiles.some((p) => p.id === preferredEditId)
        ? preferredEditId
        : selectedEditId && next.profiles.some((p) => p.id === selectedEditId)
        ? selectedEditId
        : next.primaryProfileId;

    const targetProfile = next.profiles.find((p) => p.id === targetId) || next.profiles[0];
    if (targetProfile) {
      setSelectedEditId(targetProfile.id);
      setIsCreatingNew(false);
      setDraft(stripPublicMetadata(targetProfile));
      setDraftKey('');
      setCustomModelMode(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const res = await window.electronAPI?.ttsGetState?.();
        if (mounted && res) {
          syncFromBackendState(res);
        }
      } catch (err: any) {
        if (mounted) setRoutingMsg(err?.message || 'Não foi possível carregar as configurações de voz.');
      } finally {
        if (mounted) setLoading(false);
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, []);

  if (loading) {
    return (
      <div className={`${card} text-slate-300 text-xs`}>
        Carregando perfis de voz do Jarvis…
      </div>
    );
  }

  if (!ttsState) {
    return (
      <div className={`${card} text-amber-200 text-xs`}>
        Serviço de configuração de voz indisponível neste ambiente.
      </div>
    );
  }

  const envDefaults = ttsState.envDefaults;
  const editedPublicProfile = isCreatingNew
    ? undefined
    : ttsState.profiles.find((p) => p.id === draft.id);

  const hasEnvKeyForDraft = Boolean(envDefaults.envKeyAvailable[draft.provider]);
  const hasSavedKeyForDraft = Boolean(editedPublicProfile?.hasSavedKey);

  // Voice IDs reaproveitáveis já configurados (.env ou outro perfil salvo do mesmo provedor)
  const reusableFishVoiceId =
    envDefaults.fishAudioVoiceId ||
    ttsState.profiles.find((p) => p.provider === 'fish_audio' && p.voice.trim())?.voice ||
    '';
  const reusableElevenVoiceId =
    envDefaults.elevenLabsVoiceId ||
    ttsState.profiles.find((p) => p.provider === 'elevenlabs' && p.voice.trim())?.voice ||
    '';

  const fallbackCandidates = ttsState.profiles.filter((p) => p.id !== primaryId);

  async function handleSaveRouting(
    nextPrimary = primaryId,
    nextFallbackEnabled = fallbackEnabled,
    nextFallbackId = fallbackId
  ) {
    setRoutingMsg('');
    if (nextFallbackEnabled && (!nextFallbackId || nextFallbackId === nextPrimary)) {
      setRoutingMsg('Escolha um perfil alternativo diferente da voz principal antes de ativar o fallback.');
      return;
    }
    setRoutingBusy(true);
    const res = await window.electronAPI?.ttsSaveRouting?.({
      primaryProfileId: nextPrimary,
      fallbackEnabled: nextFallbackEnabled,
      fallbackProfileId: nextFallbackEnabled ? nextFallbackId : nextFallbackId || null,
    }).catch(()=>undefined);
    setRoutingBusy(false);
    if (!res?.success) {
      setPrimaryId(ttsState!.primaryProfileId);
      setFallbackEnabled(ttsState!.fallbackEnabled);
      setFallbackId(ttsState!.fallbackProfileId||'');
      const error=hudResult('Não foi possível salvar as preferências de voz.',true);
      setRoutingMsg(res?.error || error);
      return;
    }
    setTtsState(res.state);
    setPrimaryId(res.state.primaryProfileId);
    setFallbackEnabled(res.state.fallbackEnabled);
    setFallbackId(res.state.fallbackProfileId || '');
    setRoutingMsg(hudResult(ttsState!.fallbackEnabled===res.state.fallbackEnabled?'Preferências de voz salvas.':
      res.state.fallbackEnabled?'Fallback de voz ativado.':'Fallback de voz desativado.'));
  }

  function handleSelectProfileToEdit(id: string) {
    const found = ttsState?.profiles.find((p) => p.id === id);
    if (!found) return;
    setSelectedEditId(found.id);
    setIsCreatingNew(false);
    setDraft(stripPublicMetadata(found));
    setDraftKey('');
    setCustomModelMode(false);
    setEditorMsg('');
    setTestOutcome(null);
    setConfirmDelete(false);
  }

  function handleStartNewProfile() {
    setIsCreatingNew(true);
    setSelectedEditId('__new__');
    const fresh = createDraftForProvider('fish_audio', envDefaults);
    setDraft(fresh);
    setDraftKey('');
    setCustomModelMode(false);
    setEditorMsg('');
    setTestOutcome(null);
    setConfirmDelete(false);
  }

  function handleProviderChange(nextProvider: TtsProviderId) {
    const rebuilt = createDraftForProvider(
      nextProvider,
      envDefaults,
      draft.id,
      isCreatingNew ? undefined : draft.name
    );
    setDraft(rebuilt);
    setDraftKey('');
    setCustomModelMode(false);
    setEditorMsg('');
    setTestOutcome(null);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setEditorMsg('');
    setTestOutcome(null);
    const res = await window.electronAPI?.ttsSaveProfile?.({
      profile: draft,
      apiKey: draftKey.trim() || undefined,
    }).catch(()=>undefined);
    if (!res?.success) {
      const error=hudResult('Falha ao salvar o perfil.',true);
      setEditorMsg(res?.error || error);
      return;
    }
    setDraftKey('');
    syncFromBackendState(res.state, res.savedProfileId || draft.id);
    onModelSaved?.();
    setEditorMsg(hudResult('Perfil salvo localmente.'));
  }

  async function handleClearSavedKey() {
    if (!editedPublicProfile) return;
    setEditorMsg('');
    const res = await window.electronAPI?.ttsClearProfileKey?.(editedPublicProfile.id);
    if (res?.success) {
      syncFromBackendState(res.state, editedPublicProfile.id);
      setEditorMsg(
        hasEnvKeyForDraft
          ? 'Chave salva removida. Este perfil voltou a usar a credencial configurada no .env.'
          : 'Chave salva removida.'
      );
    }
  }

  async function handleDeleteProfile() {
    if (isCreatingNew) {
      if (ttsState) syncFromBackendState(ttsState, ttsState.primaryProfileId);
      return;
    }
    const res = await window.electronAPI?.ttsDeleteProfile?.(draft.id).catch(()=>undefined);
    setConfirmDelete(false);
    if (!res?.success) {
      const error=hudResult('Não foi possível remover o perfil.',true);
      setEditorMsg(res?.error || error);
      return;
    }
    syncFromBackendState(res.state, res.state.primaryProfileId);
    setEditorMsg(hudResult('Perfil removido.'));
  }

  async function handleTestDraftProfile() {
    if (testingDraft || busy) return;
    setTestingDraft(true);
    setTestOutcome(null);
    setEditorMsg('');
    try {
      const res = await jarvisStreamService.testDraftVoiceProfile({
        profile: draft,
        apiKey: draftKey.trim() || undefined,
      });
      if (res.success) {
        setTestOutcome({
          ok: true,
          text: `Teste reproduzido (sem alterar o perfil ativo) · Voz usada: ${res.voiceLabel}`,
        });
      } else {
        setTestOutcome({
          ok: false,
          text: `Falha no teste: ${res.error || `HTTP ${res.status}`}`,
        });
      }
    } catch (err: any) {
      setTestOutcome({
        ok: false,
        text: `Falha no teste: ${err?.message || String(err)}`,
      });
    } finally {
      setTestingDraft(false);
    }
  }

  const isFishKnownModel = (FISH_MODELS as readonly string[]).includes(draft.model);
  const isElevenKnownModel = (ELEVENLABS_MODELS as readonly string[]).includes(draft.model);
  if(modelsOnly)return <form onSubmit={handleSaveProfile} className="mt-3 space-y-3 text-xs">
    <label>Perfil de TTS<select className={field+' w-full'} value={selectedEditId} onChange={e=>syncFromBackendState(ttsState!,e.target.value)}>
      {ttsState.profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.provider}</option>)}
    </select></label>
    {draft.provider==='fish_audio'&&(              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Modelo Fish Audio</span>
                {!customModelMode && (isFishKnownModel || !draft.model) ? (
                  <select
                    aria-label="Modelo Fish Audio"
                    className={`${field} w-full`}
                    value={draft.model || 's3-pro-free'}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomModelMode(true);
                      } else {
                        setDraft({ ...draft, model: e.target.value });
                      }
                    }}
                  >
                    {FISH_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    <option value="__custom__">Outro modelo…</option>
                  </select>
                ) : (
                  <div className="flex flex-wrap gap-2 min-w-0">
                    <input
                      aria-label="Modelo Fish Audio personalizado"
                      className={`${field} flex-1 min-w-0`}
                      value={draft.model}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                      placeholder="s3-pro-free"
                    />
                    <button
                      type="button"
                      className={btn}
                      onClick={() => {
                        setCustomModelMode(false);
                        setDraft({ ...draft, model: 's3-pro-free' });
                      }}
                    >
                      Usar s3-pro-free
                    </button>
                  </div>
                )}
              </label>)}
    {draft.provider==='elevenlabs'&&(              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Modelo ElevenLabs</span>
                {!customModelMode && (isElevenKnownModel || !draft.model) ? (
                  <select
                    aria-label="Modelo ElevenLabs"
                    className={`${field} w-full`}
                    value={draft.model || 'eleven_multilingual_v2'}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomModelMode(true);
                      } else {
                        setDraft({ ...draft, model: e.target.value });
                      }
                    }}
                  >
                    {ELEVENLABS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    <option value="__custom__">Outro modelo…</option>
                  </select>
                ) : (
                  <div className="flex flex-wrap gap-2 min-w-0">
                    <input
                      aria-label="Modelo ElevenLabs personalizado"
                      className={`${field} flex-1 min-w-0`}
                      value={draft.model}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                      placeholder="eleven_multilingual_v2"
                    />
                    <button
                      type="button"
                      className={btn}
                      onClick={() => {
                        setCustomModelMode(false);
                        setDraft({ ...draft, model: 'eleven_multilingual_v2' });
                      }}
                    >
                      Lista padrão
                    </button>
                  </div>
                )}
              </label>)}
    {draft.provider==='cheaperinference'&&(              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Modelo CheaperInference</span>
                <select
                  aria-label="Modelo CheaperInference"
                  className={`${field} w-full`}
                  value={draft.model || 's3-pro'}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                >
                  {CHEAPER_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>)}
    {draft.provider==='openrouter'&&(              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Modelo OpenRouter</span>
                <input
                  list="openrouter-tts-models"
                  aria-label="Modelo OpenRouter"
                  className={`${field} w-full`}
                  required
                  value={draft.model}
                  onChange={(e) => {
                    const nextModel = e.target.value;
                    const nextCanClone = supportsOpenRouterCloning(nextModel);
                    setDraft({
                      ...draft,
                      model: nextModel,
                      voice: !nextCanClone && draft.voice === 'clone' ? 'onyx' : draft.voice,
                    });
                  }}
                  placeholder="fish-audio/s3-pro:free"
                />
                <datalist id="openrouter-tts-models">
                  {OPENROUTER_MODELS.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </label>)}
    <button className={btn} disabled={busy} type="submit">Salvar modelo do perfil</button>
    <p role="status">{editorMsg}</p>
  </form>;
  const orAdv = draft.openRouter || {};
  const orFormat = orAdv.format || 'pcm';
  const orCanClone = supportsOpenRouterCloning(draft.model);
  const orCanSpeed = supportsOpenRouterSpeed(draft.model);
  const orCanInstructions = supportsOpenRouterInstructions(draft.model);

  return (
    <div className="shrink-0 flex flex-col flex-nowrap gap-3 min-w-0 w-full">
      {/* SEÇÃO 1: VOZ PRINCIPAL E FALLBACK OPCIONAL */}
      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">Perfis de voz via API</h3>
          <span className="rounded-full border border-cyan-500/30 bg-cyan-950/60 px-2.5 py-0.5 text-[11px] text-cyan-200">
            {ttsState.fallbackEnabled ? 'Principal + 1 fallback' : 'Somente principal'}
          </span>
        </div>

        <label className="block space-y-1 min-w-0">
          <span className="text-xs font-medium text-slate-300">Voz principal via API</span>
          <select
            aria-label="Voz principal"
            className={`${field} w-full`}
            disabled={busy || routingBusy}
            value={primaryId}
            onChange={(e) => {
              const nextP = e.target.value;
              setPrimaryId(nextP);
              if (fallbackId === nextP) {
                setFallbackId('');
                setFallbackEnabled(false);
                void handleSaveRouting(nextP, false, '');
              } else if (!fallbackEnabled || fallbackId) {
                void handleSaveRouting(nextP, fallbackEnabled, fallbackId);
              }
            }}
          >
            {ttsState.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({PROVIDER_OPTIONS.find((o) => o.id === p.provider)?.label} · {p.model})
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-2 pt-1 border-t border-cyan-500/15">
          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              className="mt-1 accent-cyan-400"
              disabled={busy || routingBusy}
              checked={fallbackEnabled}
              onChange={(e) => {
                const enabled = e.target.checked;
                setFallbackEnabled(enabled);
                setRoutingMsg('');
                if (!enabled) {
                  void handleSaveRouting(primaryId, false, fallbackId);
                } else if (fallbackId && fallbackId !== primaryId) {
                  void handleSaveRouting(primaryId, true, fallbackId);
                }
              }}
            />
            <span className="text-[13px] text-slate-200 leading-snug break-words">
              Fallback opcional após falha da voz principal (ex.: HTTP 429 ou timeout — no máximo 1 tentativa)
            </span>
          </label>

          {fallbackEnabled && (
            <div className="space-y-1.5 pl-6 min-w-0">
              {fallbackCandidates.length === 0 ? (
                <p className="text-xs text-amber-200 break-words">
                  Crie um segundo perfil abaixo para poder escolher uma voz alternativa de fallback.
                </p>
              ) : (
                <label className="block space-y-1 min-w-0">
                  <span className="text-xs font-medium text-slate-300">Perfil alternativo</span>
                  <select
                    aria-label="Perfil alternativo de fallback"
                    className={`${field} w-full`}
                    disabled={busy || routingBusy}
                    value={fallbackId}
                    onChange={(e) => {
                      const nextFb = e.target.value;
                      setFallbackId(nextFb);
                      if (nextFb && nextFb !== primaryId) {
                        void handleSaveRouting(primaryId, true, nextFb);
                      }
                    }}
                  >
                    <option value="">Selecione o perfil alternativo…</option>
                    {fallbackCandidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({PROVIDER_OPTIONS.find((o) => o.id === p.provider)?.label} · {p.model} · {p.voice || 'sem voz'})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
        </div>

        {/* Indicador explícito da última voz usada ou erro */}
        {runtimeVoice.lastError && (
          <div
            role="status"
            className="rounded-lg border border-amber-400/40 bg-amber-950/35 px-3 py-2 text-xs text-amber-100 break-words"
          >
            <strong>Erro de voz:</strong> {runtimeVoice.lastError.message} — A resposta foi mantida em texto.
          </div>
        )}
        {!runtimeVoice.lastError && runtimeVoice.lastUsed && (
          <div
            role="status"
            className="rounded-lg border border-emerald-400/35 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-100 break-words"
          >
            <strong>{runtimeVoice.lastUsed.fallbackUsed ? 'Fallback usado:' : 'Voz usada:'}</strong>{' '}
            {runtimeVoice.lastUsed.profileName} ({runtimeVoice.lastUsed.voiceLabel})
            {runtimeVoice.lastUsed.fallbackUsed && runtimeVoice.lastUsed.fallbackFromLabel
              ? ` — após falha em ${runtimeVoice.lastUsed.fallbackFromLabel}`
              : ''}
          </div>
        )}
        {routingMsg && (
          <p role="status" className="text-xs text-cyan-200 break-words">
            {routingMsg}
          </p>
        )}
      </section>

      {/* SEÇÃO 2: PERFIS LOCAIS E TESTE ISOLADO */}
      <form onSubmit={handleSaveProfile} className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            {isCreatingNew ? 'Novo perfil de TTS' : 'Editar perfil de TTS'}
          </h3>
          <button
            type="button"
            className={btn}
            disabled={busy || testingDraft}
            onClick={handleStartNewProfile}
          >
            + Novo perfil
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <select
            aria-label="Perfil em edição"
            className={`${field} flex-1 min-w-0`}
            disabled={busy || testingDraft}
            value={isCreatingNew ? '__new__' : selectedEditId}
            onChange={(e) => {
              if (e.target.value === '__new__') handleStartNewProfile();
              else handleSelectProfileToEdit(e.target.value);
            }}
          >
            {ttsState.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.id === ttsState.primaryProfileId ? ' ★ Principal' : ''}
              </option>
            ))}
            {isCreatingNew && <option value="__new__">+ Novo perfil (não salvo)</option>}
          </select>
        </div>

        <p className="text-[11px] text-slate-400 break-words">
          Editar ou clicar em “Testar voz” usa apenas este rascunho e não altera a Voz principal ativa.
        </p>

        <div className="grid grid-cols-1 gap-2.5 min-w-0">
          <label className="block space-y-1 min-w-0">
            <span className="text-xs font-medium text-slate-300">Nome do perfil</span>
            <input
              className={`${field} w-full`}
              required
              maxLength={80}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Ex.: Fish Audio — Jarvis"
            />
          </label>

          <label className="block space-y-1 min-w-0">
            <span className="text-xs font-medium text-slate-300">Provedor</span>
            <select
              aria-label="Provedor de TTS"
              className={`${field} w-full`}
              value={draft.provider}
              onChange={(e) => handleProviderChange(e.target.value as TtsProviderId)}
            >
              {PROVIDER_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <p className="text-xs text-slate-300">Modelo · {draft.model} (ajuste em Modelos)</p>
          {/* CREDENCIAL / CHAVE DE API (write-only, protegida no processo principal) */}
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-medium text-slate-300">Chave de API</span>
              <span className="rounded-full border border-cyan-500/25 bg-[#021226] px-2 py-0.5 text-[11px] text-cyan-200">
                {draft.preferEnvKey && hasEnvKeyForDraft
                  ? 'Usando .env configurado'
                  : hasSavedKeyForDraft
                  ? 'Salva e protegida no Windows'
                  : hasEnvKeyForDraft
                  ? 'Usando .env configurado'
                  : 'Não configurada'}
              </span>
            </div>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Chave de API"
              className={`${field} w-full`}
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder={
                hasSavedKeyForDraft || hasEnvKeyForDraft
                  ? 'Em branco mantém a credencial já configurada'
                  : 'Cole a chave de API (ficará protegida pelo Windows)'
              }
            />
            {hasSavedKeyForDraft && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={btn} onClick={handleClearSavedKey}>
                  {hasEnvKeyForDraft ? 'Remover chave salva e usar .env' : 'Remover chave salva'}
                </button>
              </div>
            )}
          </div>

          {/* CAMPOS ESPECÍFICOS POR INTEGRAÇÃO */}

          {/* 1. FISH AUDIO: somente chave, modelo (incluindo s3-pro-free) e Voice ID */}
          {draft.provider === 'fish_audio' && (
            <>


              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-medium text-slate-300">Voice ID (reference_id)</span>
                  {reusableFishVoiceId && draft.voice !== reusableFishVoiceId && (
                    <button
                      type="button"
                      className="text-[11px] text-cyan-300 hover:text-cyan-100 underline cursor-pointer"
                      onClick={() => setDraft({ ...draft, voice: reusableFishVoiceId })}
                    >
                      Reaproveitar Voice ID configurado
                    </button>
                  )}
                </div>
                <input
                  aria-label="Voice ID Fish Audio"
                  className={`${field} w-full font-mono text-xs`}
                  required
                  value={draft.voice}
                  onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                  placeholder="ID da voz na Fish Audio"
                />
              </div>
            </>
          )}

          {/* 2. ELEVENLABS: somente chave, modelo e Voice ID */}
          {draft.provider === 'elevenlabs' && (
            <>


              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-medium text-slate-300">Voice ID</span>
                  {reusableElevenVoiceId && draft.voice !== reusableElevenVoiceId && (
                    <button
                      type="button"
                      className="text-[11px] text-cyan-300 hover:text-cyan-100 underline cursor-pointer"
                      onClick={() => setDraft({ ...draft, voice: reusableElevenVoiceId })}
                    >
                      Reaproveitar Voice ID configurado
                    </button>
                  )}
                </div>
                <input
                  aria-label="Voice ID ElevenLabs"
                  className={`${field} w-full font-mono text-xs`}
                  required
                  value={draft.voice}
                  onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                  placeholder="ID da voz na ElevenLabs"
                />
              </div>
            </>
          )}

          {/* 3. CHEAPERINFERENCE: somente vozes predefinidas suportadas, sem clonagem não confirmada */}
          {draft.provider === 'cheaperinference' && (
            <>


              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Voz suportada</span>
                <select
                  aria-label="Voz CheaperInference"
                  className={`${field} w-full`}
                  value={draft.voice || 'onyx'}
                  onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                >
                  {CHEAPER_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <span className="block text-[11px] text-slate-400 break-words">
                  Este gateway confirma apenas vozes predefinidas (sem clonagem de áudio).
                </span>
              </label>
            </>
          )}

          {/* 4. OPENROUTER: modelo, voz e seção Avançado com campos onde aplicável */}
          {draft.provider === 'openrouter' && (
            <>


              <label className="block space-y-1 min-w-0">
                <span className="text-xs font-medium text-slate-300">Voz</span>
                <select
                  aria-label="Voz OpenRouter"
                  className={`${field} w-full`}
                  value={!orCanClone && draft.voice === 'clone' ? 'onyx' : draft.voice || 'clone'}
                  onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                >
                  {orCanClone && (
                    <option value="clone">Clonagem por áudio de referência</option>
                  )}
                  {OPENROUTER_PRESET_VOICES.map((v) => (
                    <option key={v} value={v}>
                      Preset: {v}
                    </option>
                  ))}
                </select>
              </label>

              <details className="rounded-lg border border-cyan-500/20 bg-[#021226]/60 p-2.5 space-y-2.5 min-w-0">
                <summary className="cursor-pointer text-xs font-semibold text-cyan-200 select-none">
                  Avançado (OpenRouter)
                </summary>
                <div className="mt-2.5 space-y-2.5 min-w-0">
                  <label className="block space-y-1 min-w-0">
                    <span className="text-xs font-medium text-slate-300">URL do endpoint</span>
                    <input
                      aria-label="URL OpenRouter TTS"
                      className={`${field} w-full font-mono text-xs`}
                      value={orAdv.endpoint ?? 'https://openrouter.ai/api/v1/audio/speech'}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          openRouter: { ...orAdv, endpoint: e.target.value },
                        })
                      }
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
                    <label className="block space-y-1 min-w-0">
                      <span className="text-xs font-medium text-slate-300">Formato</span>
                      <select
                        aria-label="Formato de áudio OpenRouter"
                        className={`${field} w-full`}
                        value={orFormat}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            openRouter: {
                              ...orAdv,
                              format: e.target.value as 'mp3' | 'wav' | 'pcm',
                            },
                          })
                        }
                      >
                        <option value="pcm">PCM (baixa latência)</option>
                        <option value="mp3">MP3</option>
                        <option value="wav">WAV</option>
                      </select>
                    </label>

                    {orFormat === 'pcm' && (
                      <label className="block space-y-1 min-w-0">
                        <span className="text-xs font-medium text-slate-300">
                          Taxa de amostragem (Hz)
                        </span>
                        <input
                          type="number"
                          min={8000}
                          max={96000}
                          step={100}
                          aria-label="Taxa de amostragem PCM"
                          className={`${field} w-full`}
                          value={orAdv.sampleRate ?? 44100}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              openRouter: {
                                ...orAdv,
                                sampleRate: Number(e.target.value) || 44100,
                              },
                            })
                          }
                        />
                      </label>
                    )}

                    <label className="block space-y-1 min-w-0">
                      <span className="text-xs font-medium text-slate-300">Timeout (ms)</span>
                      <input
                        type="number"
                        min={1000}
                        max={60000}
                        step={500}
                        aria-label="Timeout OpenRouter em milissegundos"
                        className={`${field} w-full`}
                        value={orAdv.timeoutMs ?? 15000}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            openRouter: {
                              ...orAdv,
                              timeoutMs: Number(e.target.value) || 15000,
                            },
                          })
                        }
                      />
                    </label>

                    {orCanSpeed && (
                      <label className="block space-y-1 min-w-0">
                        <span className="text-xs font-medium text-slate-300">Velocidade</span>
                        <input
                          type="number"
                          min={0.25}
                          max={4}
                          step={0.05}
                          aria-label="Velocidade de fala OpenRouter"
                          className={`${field} w-full`}
                          value={orAdv.speed ?? 1}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              openRouter: {
                                ...orAdv,
                                speed: Number(e.target.value) || 1,
                              },
                            })
                          }
                        />
                      </label>
                    )}
                  </div>

                  {orCanInstructions && (
                    <label className="block space-y-1 min-w-0">
                      <span className="text-xs font-medium text-slate-300">Instruções</span>
                      <textarea
                        rows={2}
                        maxLength={800}
                        aria-label="Instruções de voz OpenRouter"
                        className={`${field} w-full leading-relaxed`}
                        value={orAdv.instructions ?? ''}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            openRouter: { ...orAdv, instructions: e.target.value },
                          })
                        }
                        placeholder="Ex.: Fale em Português do Brasil, tom calmo e educado de mordomo."
                      />
                    </label>
                  )}

                  {orCanClone && draft.voice === 'clone' && (
                    <div className="space-y-2 pt-1 border-t border-cyan-500/15 min-w-0">
                      <label className="block space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="text-xs font-medium text-slate-300">
                            Áudio de referência (caminho)
                          </span>
                          <span className="text-[11px] text-cyan-200">
                            {orAdv.voiceRefPath
                              ? 'Caminho personalizado'
                              : envDefaults.openRouter.voiceRefExists
                              ? 'Amostra padrão detectada'
                              : 'Amostra padrão ausente'}
                          </span>
                        </div>
                        <input
                          aria-label="Caminho do áudio de referência"
                          className={`${field} w-full font-mono text-xs`}
                          value={orAdv.voiceRefPath ?? ''}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              openRouter: { ...orAdv, voiceRefPath: e.target.value },
                            })
                          }
                          placeholder="Em branco usa a amostra de referência já configurada"
                        />
                      </label>

                      <label className="block space-y-1 min-w-0">
                        <span className="text-xs font-medium text-slate-300">
                          Texto de referência (opcional)
                        </span>
                        <textarea
                          rows={2}
                          maxLength={600}
                          aria-label="Texto de referência do áudio"
                          className={`${field} w-full leading-relaxed`}
                          value={orAdv.refText ?? ''}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              openRouter: { ...orAdv, refText: e.target.value },
                            })
                          }
                          placeholder="Transcrição exata falada no áudio de referência"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </details>
            </>
          )}
        </div>

        {/* BOTÕES DE AÇÃO DO PERFIL: SALVAR E TESTAR VOZ ISOLADO */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="submit" className={btnPrimary} disabled={busy || testingDraft}>
            {isCreatingNew ? 'Criar perfil' : 'Salvar perfil'}
          </button>

          <button
            type="button"
            className={btn}
            disabled={busy || testingDraft}
            onClick={handleTestDraftProfile}
          >
            {testingDraft ? 'Testando voz…' : 'Testar voz'}
          </button>

          {!isCreatingNew && ttsState.profiles.length > 1 && !confirmDelete && (
            <button
              type="button"
              className={btnDanger}
              disabled={busy || testingDraft}
              onClick={() => setConfirmDelete(true)}
            >
              Excluir perfil
            </button>
          )}

          {confirmDelete && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-rose-200">Remover perfil?</span>
              <button
                type="button"
                className={btnDanger}
                disabled={busy || testingDraft}
                onClick={handleDeleteProfile}
              >
                Confirmar
              </button>
              <button type="button" className={btn} onClick={() => setConfirmDelete(false)}>
                Cancelar
              </button>
            </div>
          )}
        </div>

        {testOutcome && (
          <p
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs break-words ${
              testOutcome.ok
                ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-100'
                : 'border-rose-400/45 bg-rose-950/40 text-rose-100'
            }`}
          >
            {testOutcome.text}
          </p>
        )}

        {editorMsg && (
          <p role="status" className="text-xs text-cyan-200 break-words">
            {editorMsg}
          </p>
        )}
      </form>
    </div>
  );
}
