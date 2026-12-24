import type { MemoryAtom, MemoryCategory } from './memoryCompressor';

export const categories = [
  'perfil','biometria','relacoes','preferencias','projetos','decisoes','ferramentas',
  'sistema','conhecimentos','comportamento','comercial',
] as const satisfies readonly MemoryCategory[];

export const categoryLabels: Record<MemoryCategory,string> = {
  perfil:'Perfil do usuário', relacoes:'Relações', preferencias:'Preferências', projetos:'Projetos',
  decisoes:'Decisões', ferramentas:'Ferramentas', sistema:'Sistema', conhecimentos:'Conhecimentos',
  comportamento:'Comportamento', biometria:'Biometria', comercial:'Comercial',
};

// O grafo e as contagens usam o mesmo recorte, sem alterar os registros originais.
export function memoryInventory(source: MemoryAtom[], vaultId: string, now = Date.now()) {
  const atoms = source.filter(a => (!a.vault_id || a.vault_id === vaultId) && (!a.expiresAt || a.expiresAt > now))
    .map(a => organizeAtom({...a}));
  const groups = new Map<MemoryCategory, MemoryAtom[]>(categories.map(c => [c, []]));
  for (const atom of atoms) groups.get(atom.c!)!.push(atom);
  return {atoms, groups};
}

const fold = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[_-]/g,' ').trim();

export function greetingPreference(value: string) {
  const text = fold(value.replace(/saúde/gi,''));
  return /\b(?:saudacao|saudacoes|saudar|saude|sauda|cumpriment[ae]|cumprimentar|boas vindas)\b/.test(text) ||
    (/\b(?:abrir|iniciar|inicio|ligar|primeiro contato|primeira mensagem)\b/.test(text) &&
      /\b(?:diga|dizer|fale|ola|bom dia|boa tarde|boa noite)\b/.test(text));
}

export function behavioralPreference(value: string) {
  return greetingPreference(value) ||
    (/\b(?:jervis|jorvis)\b/i.test(value) && /\bjarvis\b/i.test(value)) ||
    /\b(?:respond[ae]r?|respostas?|me chame|me trate|fale comigo|tom de voz|linguagem|formalidade|estilo de escrita|em portugues|seja (?:direto|breve|formal|informal)|use (?:sempre )?(?:listas|topicos|frases|exemplos))\b/.test(fold(value));
}

export function personalCategory(key:string, value='', title=''): MemoryCategory | undefined {
  const id = fold(key), text = fold(value), label = fold(title);
  if (/^rel (family|guest)\b/.test(id) || /^(?:meu|minha) (?:mae|pai|irmao|irma|filho|filha|esposa|marido|amigo|amiga)\b/.test(text)) return 'relacoes';
  if (/^(?:tom de voz|voz do jarvis)$/.test(id)) return 'preferencias';
  if (/^bio (?:perfil vocal|hipotese vozes|facial|rosto|voz)\b/.test(id) ||
      /\b(?:biometria (?:vocal|facial)|assinatura vocal|reconhecimento facial|impressao vocal|perfil vocal)\b/.test(id+' '+label+' '+text)) return 'biometria';
  const field = /^(?:(?:user|usuario|perfil|pref|preferencias|dados pessoais|meu|minha) )?(?:nome(?: completo)?|cidade|endereco|nascimento|data (?:de )?nascimento|aniversario|idade|altura|peso|calcado|numero do calcado|profissao|telefone|email|naturalidade)(?: (?:do usuario|do senhor|pessoal))?$/;
  if (field.test(id) || field.test(label) ||
      /^(?:nome|data de nascimento|idade|altura|peso|calcado|cidade|profissao) (?:do usuario|do senhor|pessoal|completo|usuario|user)\b/.test(id) ||
      /^(?:nome completo|data de nascimento|idade|altura|peso|calcado|cidade|profissao)\s*[:=]/.test(text) ||
      /^(?:(?:o )?(?:usuario|senhor) (?:calca|pesa|mede|nasceu|mora|tem \d+ anos)|(?:eu )?(?:me chamo|moro em|nasci em|calco \d|peso \d|tenho \d+ anos)|(?:meu nome|minha altura|minha idade|minha cidade|meu peso|minha profissao|meu aniversario|minha data de nascimento) (?:e|:))\b/.test(text)) return 'perfil';
}

// Canonicalize legacy labels, retaining original metadata for a reversible migration.
export function organizeAtom(a:MemoryAtom) {
  const original = a.c;
  const label = fold(original || '');
  const known = categories.find(c=>c===label);
  let category = known || (label==='perfil do usuario' ? 'perfil' : 'sistema');
  if (!a.categorySelected && (!known || ['sistema','preferencias','biometria','conhecimentos'].includes(category))) {
    category = personalCategory(a.k,a.v,a.title) || category;
  }
  if (category === 'biometria' && a.source!=='biometric' &&
      !/\b(?:bio|biometria|biometrico|biometrica|voz|vozes|vocal|locutor|rosto|face|facial)\b/.test(fold([a.k,a.title,a.v].join(' ')))) {
    category = personalCategory(a.k,a.v,a.title) || 'conhecimentos';
  }
  if (category !== original) {
    if(original) a.previousCategory ??= original;
    a.c = category;
  }
  if (category==='perfil' || category==='relacoes') {
    if(a.type==='behavioral' && !a.categorySelected) {
      a.previousType ??= a.type;
      a.type='factual';
    }
  }
  if (!a.parentKey || a.parentKey.startsWith('cat_')) {
    if (a.parentKey && a.parentKey!=='cat_'+category) a.previousParentKey ??= a.parentKey;
    if (a.parentKey || ['perfil','relacoes','biometria'].includes(category)) a.parentKey='cat_'+category;
  }
  return a;
}
