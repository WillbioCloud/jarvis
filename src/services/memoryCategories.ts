import type { MemoryAtom, MemoryCategory } from './memoryCompressor';

export const categories = [
  'perfil','biometria','relacoes','preferencias','projetos','decisoes','ferramentas',
  'sistema','conhecimentos','comportamento','comercial',
] as const satisfies readonly MemoryCategory[];

const fold = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[_-]/g,' ').trim();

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
