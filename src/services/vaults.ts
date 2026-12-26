import { isActiveAtom, organizeAtom } from './memoryCategories';
import type { OrbNote } from './orbMemory';
import type { CompressedMemoryStore, MemoryAtom } from './memoryCompressor';

export type Kind = 'factual' | 'behavioral';
export type Vault = { vault_id: string; name: string; description: string; core_profile: string; persona?: string; orbDecisions?: OrbNote[]; consolidated?: number;
  relationship?:{from:string;to:'owner';label:string;source:'self';status:'declared'};
};
export const primary = 'owner';
const indexKey = 'jarvis.vaults.v1';
const key = (id: string) => 'jarvis.atoms.' + id;
const blank = (): CompressedMemoryStore => ({ atoms: [], episodicDigest: [] });
const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
const owner = { vault_id: primary, name: '', description: '', core_profile: '' };
const guest = { vault_id: 'guest', name: 'Visitante', description: '', core_profile: '' };
let invalidIndex = false;
let pending: Vault | undefined;
function loadIndex(): Vault[] {
  try {
    const raw = storage?.getItem(indexKey);
    if (!raw) return [owner];
    const list = JSON.parse(raw);
    if (Array.isArray(list) && list[0]?.vault_id === primary &&
      new Set(list.map(v=>v?.vault_id)).size===list.length &&
      list.every(v=>v && v.vault_id && v.vault_id!=='guest' && typeof v.vault_id==='string' && typeof v.name==='string' && typeof v.description==='string' && typeof v.core_profile==='string')) {
      if (list.length>1 && list.at(-1).pendingVoice===true) {
        const {pendingVoice,...person}=list.pop();
        pending=person;
      }
      return list;
    }
  } catch {}
  invalidIndex = true;
  return [owner];
}
const items = loadIndex();
// A reserva fica no próprio índice. Nunca participa do seletor, das contagens ou do reconhecimento.
function writeIndex(list:Vault[], reservation?:Vault) {
  if (invalidIndex || !storage) throw Error('Cadastro local indisponível.');
  const before=storage.getItem(indexKey);
  const serialized=JSON.stringify(reservation ? [...list,{...reservation,pendingVoice:true}] : list);
  storage.setItem(indexKey,serialized);
  try {
    if (storage.getItem(indexKey)!==serialized) throw Error();
  } catch {
    if (before===null) storage.removeItem(indexKey);
    else storage.setItem(indexKey,before);
    throw Error('Não foi possível confirmar o cadastro.');
  }
}
function person(name:string,description:string,id:string):Vault {
  if (invalidIndex || pending || !name.trim() || !/^[\w-]{1,128}$/.test(id) || id==='guest' ||
      items.some(v=>v.vault_id===id) || storage?.getItem(key(id))!=null) throw Error('Perfil inválido.');
  return {vault_id:id,name:name.trim().slice(0,60),description:description.trim().slice(0,900),core_profile:''};
}
const listeners = new Set<() => void>();
function finishRegistration(saved:boolean) {
  const person=pending;
  if (!person) return;
  writeIndex(saved ? [...items,person] : items);
  pending=undefined;
  if (saved) { items.push(person); vaults.registryRevision++; }
  vaults.notify();
}
export const vaults = {
  items, guest, active: items[0], source: 'Manual', revision: 0, registryRevision: 0, error: invalidIndex ? 'Índice de perfis inválido. Gravação do índice suspensa.' : '',
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  notify() { this.revision++; listeners.forEach(fn => fn()); },
  persist() {
    if (invalidIndex) { this.notify(); return; }
    try { writeIndex(items,pending); }
    catch { this.error = 'Falha ao salvar perfis. Verifique o espaço disponível.'; }
    this.notify();
  },
  profileSaved(v:Vault) {
    try {
      const list:Vault[]=JSON.parse(storage?.getItem(indexKey)||'[]');
      const disk=list.find(item=>item.vault_id===v.vault_id);
      return !!disk&&disk.name===v.name&&disk.description===v.description&&(disk.persona||'')===(v.persona||'');
    } catch {return false;}
  },
  updateActive(v:Vault) {
    if (this.active===guest || this.active.vault_id!==v.vault_id) return false;
    try { writeIndex(items.map(p=>p===this.active?v:p),pending); }
    catch { return false; }
    Object.assign(this.active,v);
    this.notify();
    return true;
  },
  create(name: string, description = '', id = crypto.randomUUID() as string) {
    if (this.active!==items[0]) throw Error('Somente o proprietário pode criar perfis.');
    const v=person(name,description,id);
    writeIndex([...items,v]);
    items.push(v);
    this.registryRevision++;
    this.notify();
    return v;
  },
  async registerVoice(name:string,relation:string|undefined, samples:ArrayBuffer[],approval:ArrayBuffer,
                      valid:()=>boolean, id:string) {
    if (this.active!==guest || !valid() || samples.length!==3 || !window.electronAPI?.enrollVault) return;
    const v=person(name,'',id);
    if (relation) v.relationship={from:id,to:primary,label:relation,source:'self',status:'declared'};
    writeIndex(items,v);
    pending=v;
    // Só o processo principal confirma a autorização e a releitura da assinatura pelo mesmo ID.
    try {
      const res=await window.electronAPI.enrollVault(id,v.name,samples,approval);
      if (!res?.success || res.vault_id!==id || res.samplesCount!==3 || !valid()) return;
      finishRegistration(true);
      return v;
    } finally {
      if (pending===v) {
        await window.electronAPI.cancelVoiceRegistration?.(id).catch(()=>false);
        finishRegistration(false);
      }
    }
  },
  async recoverRegistration() {
    if (!pending || !window.electronAPI?.voiceStatus) return;
    const status=await window.electronAPI.voiceStatus();
    finishRegistration(status.profiles.some(p=>p.id===pending?.vault_id && p.vault_id===p.id && p.role==='guest' && p.samplesCount===3));
  },
  read(id: string) {
    const data: CompressedMemoryStore = JSON.parse(storage?.getItem(key(id)) || 'null') ?? blank();
    if (!Array.isArray(data.atoms) || data.atoms.some(a => a.vault_id !== id)) throw Error('Memória incompatível');
    return data;
  },
  remove(v: Vault) {
    if (v === this.active || v.vault_id === primary || !items.includes(v)) return;
    storage?.removeItem(key(v.vault_id));
    storage?.removeItem('jarvis_background_task_state_v1.' + v.vault_id);
    items.splice(items.indexOf(v),1);
    this.registryRevision++;
    this.persist();
  },
  save(data: CompressedMemoryStore) {
    const id = this.active.vault_id;
    if (id === 'guest') return false;
    if (id !== primary) {
      try {
        if (!storage || data.atoms.some(a => a.vault_id !== id)) throw Error();
        const serialized = JSON.stringify(data);
        storage.setItem(key(id), serialized);
        if (storage.getItem(key(id)) !== serialized) throw Error();
      } catch {
        this.error = 'Falha ao gravar a memória local. Verifique o espaço disponível.';
        this.notify();
        return false;
      }
    }
    return true;
  }
};

// SpeakerAuth returns a vault_id only on a match. "verified" specifically means owner.
export function recognizedProfile(auth?: {vault_id?:string;role?:string;verified:boolean}) {
  if (!auth?.vault_id || auth.vault_id==='guest') return;
  if (auth.vault_id===primary) return auth.verified && auth.role==='owner' ? vaults.items[0] : undefined;
  if (auth.role!=='guest' && auth.role!=='family') return;
  return vaults.items.find(v=>v.vault_id===auth.vault_id);
}

// Dados legados continuam editáveis, mas não viram instruções globais de estilo.
export function isConversationFact(a: MemoryAtom) {
  return !['tom_de_voz','lembrar_sempre_importante','regra_comportamento'].includes(a.k);
}

export function normalizeAtoms(v: Vault, atoms: MemoryAtom[]) {
  // A stale or mixed snapshot must never reassign another profile's records.
  atoms = atoms.filter(a => !a.vault_id || a.vault_id === v.vault_id);
  for (const a of atoms) {
    // Preencha lacunas de arquivos antigos sem reescrever metadados de registros existentes.
    a.c ??= organizeAtom({...a}).c;
    a.id ??= a.k;
    a.vault_id = v.vault_id;
    a.type ??= a.c === 'preferencias' || a.c === 'comportamento' || /^(pref|regra|estilo)|comportamento/i.test(a.k) ? 'behavioral' : 'factual';
    a.content ??= a.v;
    a.confidence ??= a.source === 'explicit' ? 1 : .75;
    a.created_at ??= a.t;
    a.updated_at ??= a.t;
    a.last_accessed_at ??= null;
  }
  v.core_profile = coreProfile(v,atoms);
}

export function coreProfile(v: Vault, atoms: MemoryAtom[], now = Date.now()) {
  const rules = atoms.filter(a => isConversationFact(a) && a.type === 'behavioral' && isActiveAtom(a,now))
    .sort((a,b) => b.t-a.t).map(a => a.v);
  return ['Pessoa: ' + v.name, v.description, ...rules].filter(Boolean).join('\n').slice(0,1600);
}

export function stemPtToken(raw: string): string {
  const w = (raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/^(?:prefiro|prefere|preferencia|preferencias|favorito|favorita|favoritos|favoritas|gosto|gosta)$/.test(w)) {
    return 'prefer';
  }
  if (w.length >= 5 && w.endsWith('oes')) return w.slice(0, -3) + 'ao';
  if (w.length >= 5 && w.endsWith('aes')) return w.slice(0, -3) + 'ao';
  if (w.length >= 5 && w.endsWith('ais')) return w.slice(0, -3) + 'al';
  if (w.length >= 5 && w.endsWith('eis')) return w.slice(0, -3) + 'el';
  if (w.length >= 5 && w.endsWith('ois')) return w.slice(0, -3) + 'ol';
  if (w.length >= 4 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

const RANK_STOPWORDS = /^(?:que|meu|minha|meus|minhas|qual|quais|como|para|com|uma|por|voce|dos|das|sobre|senhor|jarvis|de|do|da|eu|em|os|as|ao|na|no|agora|esse|essa|isso|este|esta|sabe|lembra|tem|sem)$/;

function tokenizeStemmed(s: string): Set<string> {
  const matches = (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) || [];
  const out = new Set<string>();
  for (const m of matches) {
    if (m.length > 1 && !RANK_STOPWORDS.test(m)) {
      out.add(stemPtToken(m));
    }
  }
  return out;
}

export function rank(atoms: MemoryAtom[], query: string, limit = 5) {
  const qNorm = (query || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = [...tokenizeStemmed(query)];
  if (!q.length) return [];
  const now = Date.now();
  const seen = new Set<string>();
  return atoms
    .filter(a => isActiveAtom(a, now) && !seen.has(a.k) && (seen.add(a.k), true))
    .map(a => {
      const hay = [a.k, a.title, a.v, ...(a.tags || [])].join(' ');
      const tokens = tokenizeStemmed(hay);
      const hayNorm = hay.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      let score = 0;
      for (const w of q) {
        if (tokens.has(w)) score += 2;
        else if (w.length >= 3 && hayNorm.includes(w)) score += 1;
      }
      return { a, score };
    })
    .filter(r => r.score > 0)
    .sort((x, y) =>
      y.score - x.score ||
      (y.a.updated_at ?? y.a.t) - (x.a.updated_at ?? x.a.t) ||
      y.a.w - x.a.w
    )
    .slice(0, limit)
    .map(r => r.a);
}
