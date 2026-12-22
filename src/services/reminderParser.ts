export interface ParsedTimeResult {
  hour: number;
  minute: number;
  hasTime: boolean;
  matchedSpan?: string;
}

export interface ParsedReminderRequest {
  title: string;
  message: string;
  type: 'reminder' | 'appointment';
  hasExplicitDate: boolean;
  hasExplicitTime: boolean;
  needsTime: boolean;
  dateLabel: string;
  targetDate: { year: number; month: number; day: number } | null;
  targetTime: { hour: number; minute: number } | null;
  dueAt: number | null;
}

export interface PendingReminderDraft {
  vaultId: string;
  title: string;
  message: string;
  type: 'reminder' | 'appointment';
  dateLabel: string;
  targetDate: { year: number; month: number; day: number };
  targetTime: { hour: number; minute: number } | null;
  createdAt: number;
  lastError?: string;
}

const HOUR_WORDS: Record<string, number> = {
  zero: 0,
  uma: 1,
  um: 1,
  duas: 2,
  dois: 2,
  tres: 3,
  'três': 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  quatorze: 14,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
};

const MINUTE_WORDS: Record<string, number> = {
  ...HOUR_WORDS,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  meia: 30,
};

const WEEK_DAYS: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  'segunda-feira': 1,
  terca: 2,
  'terça': 2,
  'terça-feira': 2,
  'terca-feira': 2,
  quarta: 3,
  'quarta-feira': 3,
  quinta: 4,
  'quinta-feira': 4,
  sexta: 5,
  'sexta-feira': 5,
  sabado: 6,
  'sábado': 6,
};

function applyPeriod(hour: number, periodRaw?: string): number {
  const period = (periodRaw || '').toLowerCase().trim();
  let h = hour;
  if (period.includes('noite') || period === 'pm') {
    if (h < 12) h += 12;
  } else if (period.includes('tarde')) {
    if (h < 12 && h <= 6) h += 12;
  } else if (period.includes('manh') || period === 'am') {
    if (h === 12) h = 0;
  }
  return Math.max(0, Math.min(23, h));
}

/**
 * Extrai horário em português sem perder minutos em "às 10h30", "10 e meia", "às dez e trinta", etc.
 * Nunca casa artigo "a" isolado antes de números sem indicador de horário.
 */
export function extractTimeFromPortuguese(
  text: string,
  defaultHour = 9,
  defaultMinute = 0
): ParsedTimeResult {
  const raw = text || '';
  const lower = raw.toLowerCase();

  const meioDia = lower.match(/\b(?:(?:às|as)\s+)?meio[- ]?dia\b/i);
  if (meioDia) {
    return { hour: 12, minute: 0, hasTime: true, matchedSpan: meioDia[0] };
  }
  const meiaNoite = lower.match(/\b(?:(?:às|as)\s+)?meia[- ]?noite\b/i);
  if (meiaNoite) {
    return { hour: 0, minute: 0, hasTime: true, matchedSpan: meiaNoite[0] };
  }

  // 1. Formatos explícitos com minutos ou sufixo h/hora/horas:
  // "às 10h30", "10h30min", "às 10:30", "10:30", "às 8h", "14h", "às 14 horas"
  const compactMatch = lower.match(
    /(?:(?:às|as)\s+)?(\d{1,2})\s*(?:h(?:oras?)?\s*(\d{1,2})(?:\s*min(?:utos?)?)?|:\s*(\d{2})(?:\s*h)?|h(?:oras?)?\b)(?:\s*(da\s+manh[aã]|da\s+tarde|da\s+noite|am|pm))?/i
  );
  if (compactMatch) {
    const rawHour = parseInt(compactMatch[1], 10);
    const rawMin = parseInt(compactMatch[2] || compactMatch[3] || '0', 10);
    if (rawHour >= 0 && rawHour <= 23 && rawMin >= 0 && rawMin <= 59) {
      return {
        hour: applyPeriod(rawHour, compactMatch[4]),
        minute: rawMin,
        hasTime: true,
        matchedSpan: compactMatch[0],
      };
    }
  }

  // 2. "às 10 e 30", "às 10 e meia", "10 e meia", "às dez e trinta"
  const eMatch = lower.match(
    /(?:(?:às|as)\s+)?(\d{1,2}|zero|uma|um|duas|dois|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte)\s+e\s+(meia|\d{1,2}|dez|quinze|vinte|trinta|quarenta|cinquenta)(?:\s*(da\s+manh[aã]|da\s+tarde|da\s+noite|am|pm))?\b/i
  );
  if (eMatch) {
    const rawHour = /^\d+$/.test(eMatch[1]) ? parseInt(eMatch[1], 10) : HOUR_WORDS[eMatch[1]];
    const rawMin = /^\d+$/.test(eMatch[2]) ? parseInt(eMatch[2], 10) : MINUTE_WORDS[eMatch[2]];
    if (rawHour !== undefined && rawMin !== undefined && rawHour >= 0 && rawHour <= 23 && rawMin >= 0 && rawMin <= 59) {
      return {
        hour: applyPeriod(rawHour, eMatch[3]),
        minute: rawMin,
        hasTime: true,
        matchedSpan: eMatch[0],
      };
    }
  }

  // 3. "às 9", "as 9", "às 9 da manhã", "às 3 da tarde" (exige "às" ou "as", nunca artigo "a" solto)
  // Nota: não usar \b após vogal acentuada em JS regex ("manhã", "noite").
  const asHourMatch = lower.match(
    /(?:^|[\s,])((?:às|as)\s+(\d{1,2}|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)(?:\s*(da\s+manh[aã]|da\s+tarde|da\s+noite|am|pm))?)(?=[\s,.;!?]|$)/i
  );
  if (asHourMatch) {
    const rawHour = /^\d+$/.test(asHourMatch[2]) ? parseInt(asHourMatch[2], 10) : HOUR_WORDS[asHourMatch[2]];
    if (rawHour !== undefined && rawHour >= 0 && rawHour <= 23) {
      return {
        hour: applyPeriod(rawHour, asHourMatch[3]),
        minute: 0,
        hasTime: true,
        matchedSpan: asHourMatch[1],
      };
    }
  }

  // 4. Períodos do dia sem número exato (evita \b após ã)
  const noiteMatch = lower.match(/(?:^|[\s,])((?:à|a|de)\s+noite)(?=[\s,.;!?]|$)/i);
  if (noiteMatch) return { hour: 19, minute: 0, hasTime: true, matchedSpan: noiteMatch[1] };
  const tardeMatch = lower.match(/(?:^|[\s,])((?:à|a|de)\s+tarde)(?=[\s,.;!?]|$)/i);
  if (tardeMatch) return { hour: 14, minute: 0, hasTime: true, matchedSpan: tardeMatch[1] };
  const manhaMatch = lower.match(/(?:^|[\s,])((?:de|pela)\s+manh[aã])(?=[\s,.;!?]|$)/i);
  if (manhaMatch) return { hour: 9, minute: 0, hasTime: true, matchedSpan: manhaMatch[1] };

  return { hour: defaultHour, minute: defaultMinute, hasTime: false };
}

export function buildLocalTimestamp(
  date: { year: number; month: number; day: number },
  time: { hour: number; minute: number }
): number {
  return new Date(date.year, date.month, date.day, time.hour, time.minute, 0, 0).getTime();
}

export function formatHourMinutePt(time: { hour: number; minute: number }): string {
  if (time.minute === 0) return `${time.hour}h`;
  return `${time.hour}h${String(time.minute).padStart(2, '0')}`;
}

export function parseFlexibleDueAt(rawDueAt: unknown, now = new Date()): number | null {
  if (typeof rawDueAt === 'number') {
    return Number.isFinite(rawDueAt) && rawDueAt > 0 ? Math.round(rawDueAt) : null;
  }
  if (typeof rawDueAt === 'string') {
    const trimmed = rawDueAt.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    }
    // ISO local sem fuso ("2026-12-21T10:30:00") -> interpreta explicitamente no fuso local, nunca UTC
    const localIso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
    if (localIso) {
      const [, y, m, d, hh, mm, ss] = localIso;
      return new Date(
        Number(y),
        Number(m) - 1,
        Number(d),
        Number(hh),
        Number(mm),
        Number(ss || '0'),
        0
      ).getTime();
    }
    // ISO com Z ou offset explícito
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
      const parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) ? parsed : null;
    }
    // Expressão natural em PT-BR
    const natural = parseReminderRequest(`me lembra ${trimmed}`, now);
    if (natural?.dueAt) return natural.dueAt;
  }
  return null;
}

function removeSpanPreservingSpaces(source: string, span?: string): string {
  if (!span) return source;
  const idx = source.toLowerCase().indexOf(span.toLowerCase());
  if (idx === -1) return source;
  return `${source.slice(0, idx)} ${source.slice(idx + span.length)}`.replace(/\s+/g, ' ').trim();
}

export function isNarrativeOrComplaint(raw: string): boolean {
  return (
    /\b(?:estou|t[oô]|estava|estive|fiquei)\s+(?:cansad[oa]|exausto|exausta|ocupad[oa]|atarefad[oa]|estressad[oa]|doente)\b/i.test(raw) ||
    /\b(?:o\s+dia\s+foi|hoje\s+foi|foi\s+um\s+dia)\s+(?:corrid[oa]|puxad[oa]|dif[ií]cil|cansativ[oa]|long[oa])\b/i.test(raw) ||
    /\b(?:j[aá]\s+(?:fiz|fui|participei|tive|conclu[ií])|fui\s+(?:ao?|na?)|tive\s+(?:uma?\s+)?(?:reuni[aã]o|consulta|compromisso)|ontem|passad[oa])\b/i.test(raw)
  );
}

/**
 * Interpreta pedido de lembrete preservando assunto e dia sem truncar nada após "amanhã".
 * Quando o usuário informa data sem hora (ex.: "me lembra amanhã de falar com as pizzarias"),
 * retorna `needsTime: true` e `dueAt: null` para perguntar apenas o horário.
 */
export function parseReminderRequest(text: string, now = new Date()): ParsedReminderRequest | null {
  const raw = (text || '').trim();
  if (!raw || isNarrativeOrComplaint(raw)) return null;

  const isMatch =
    /(?:crie|criar|cria|agende|agendar|agenda|marque|marcar|marca|coloque|colocar|coloca|salve|salvar|salva|anote|anotar|anota|guarde|guardar|guarda|adicione|adicionar|adiciona|insira|inserir|insere|registre|registrar|registra|cadastre|cadastrar|cadastra|programe|programar|programa)\s+(?:um\s+|uma\s+|na\s+|no\s+|aí\s+|isso\s+)?(?:lembrete|compromisso|agenda|encontro|reuni[aã]o|consulta|evento|m[eé]dico|dentista|aula|prova)|(?:me\s+lembr[eaio]|lembre-me|lembrar?|me\s+avis[ae]|avise-me|quero\s+ser\s+lembrado|preciso\s+lembrar|preciso\s+que\s+voc[eê]\s+me\s+lembre)|(?:tenho|terei|marcaram?|agendaram?|preciso\s+ir)\s+(?:uma?\s+)?(?:reuni[aã]o|consulta|compromisso|encontro|evento|m[eé]dico|dentista|aula|prova)/i.test(raw);

  if (!isMatch) return null;

  const isAppointment =
    /(?:compromisso|reuni[aã]o|consulta|encontro|evento|m[eé]dico|dentista|aula|prova|viagem|entrevista|cirurgia)/i.test(raw);
  const type: 'reminder' | 'appointment' = isAppointment ? 'appointment' : 'reminder';

  const timeParsed = extractTimeFromPortuguese(raw, 9, 0);
  let targetDate: { year: number; month: number; day: number } | null = null;
  let hasExplicitDate = false;
  let dateLabel = 'amanhã';
  let dateSpanToRemove = '';
  let relativeDueAt: number | null = null;

  // 1. Padrões relativos ("daqui a 15 minutos", "em 2 horas", "em 3 dias")
  const relMatch = raw.match(
    /(?:daqui\s+a|daqui|em|dentro\s+de)\s+(\d+|um|uma|dois|duas|tr[êe]s|quatro|cinco|dez|quinze|vinte|trinta)\s*(segundos?|minutos?|horas?|dias?)/i
  );
  if (relMatch) {
    const wordMap: Record<string, number> = {
      um: 1, uma: 1, dois: 2, duas: 2, 'três': 3, tres: 3, quatro: 4, cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30,
    };
    const qtyRaw = relMatch[1].toLowerCase();
    const qty = parseInt(qtyRaw, 10) || wordMap[qtyRaw] || 1;
    const unit = relMatch[2].toLowerCase();
    dateSpanToRemove = relMatch[0];
    hasExplicitDate = true;
    if (unit.startsWith('segundo')) {
      relativeDueAt = now.getTime() + qty * 1000;
      dateLabel = `daqui a ${qty}s`;
    } else if (unit.startsWith('minuto')) {
      relativeDueAt = now.getTime() + qty * 60000;
      dateLabel = `daqui a ${qty} min`;
    } else if (unit.startsWith('hora')) {
      relativeDueAt = now.getTime() + qty * 3600000;
      dateLabel = `daqui a ${qty}h`;
    } else if (unit.startsWith('dia')) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + qty);
      targetDate = { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
      dateLabel = `em ${qty} dia(s)`;
    }
  }

  // 2. "depois de amanhã" / "amanhã" (sem \b final pois \w em JS é ASCII e não inclui "ã")
  if (!targetDate && relativeDueAt === null) {
    const afterTomorrow = raw.match(/(?:^|[\s,])(depois\s+de\s+amanh[aã])(?=[\s,.;!?]|$)/i);
    const tomorrow = !afterTomorrow ? raw.match(/(?:^|[\s,])(amanh[aã])(?=[\s,.;!?]|$)/i) : null;
    if (afterTomorrow) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
      targetDate = { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
      hasExplicitDate = true;
      dateLabel = 'depois de amanhã';
      dateSpanToRemove = afterTomorrow[1];
    } else if (tomorrow) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      targetDate = { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
      hasExplicitDate = true;
      dateLabel = 'amanhã';
      dateSpanToRemove = tomorrow[1];
    }
  }

  // 3. "hoje"
  if (!targetDate && relativeDueAt === null) {
    const today = raw.match(/\bhoje\b/i);
    if (today) {
      targetDate = { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
      hasExplicitDate = true;
      dateLabel = 'hoje';
      dateSpanToRemove = today[0];
    }
  }

  // 4. "dia 25" / "dia 25/12"
  if (!targetDate && relativeDueAt === null) {
    const dayMatch = raw.match(/\bdia\s+(\d{1,2})(?:\/(\d{1,2}))?\b/i);
    if (dayMatch) {
      const dayNum = parseInt(dayMatch[1], 10);
      const monthNum = dayMatch[2] ? parseInt(dayMatch[2], 10) - 1 : now.getMonth();
      const d = new Date(now.getFullYear(), monthNum, dayNum);
      if (d.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() && !dayMatch[2]) {
        d.setMonth(d.getMonth() + 1);
      }
      targetDate = { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
      hasExplicitDate = true;
      dateLabel = dayMatch[2] ? `dia ${dayMatch[1]}/${dayMatch[2]}` : `dia ${dayMatch[1]}`;
      dateSpanToRemove = dayMatch[0];
    }
  }

  // 5. Dias da semana (sem \b após vogal acentuada em JS regex)
  if (!targetDate && relativeDueAt === null) {
    const wdMatch = raw.match(
      /(?:^|[\s,])((?:(?:na|no|pr[oó]xima|pr[oó]ximo)\s+)?(domingo|segunda(?:-feira)?|ter[cç]a(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|s[aá]bado))(?=[\s,.;!?]|$)/i
    );
    if (wdMatch) {
      const key = wdMatch[2].toLowerCase();
      const targetDay = WEEK_DAYS[key];
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let diff = (targetDay - d.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      d.setDate(d.getDate() + diff);
      targetDate = { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
      hasExplicitDate = true;
      dateLabel = wdMatch[2].toLowerCase();
      dateSpanToRemove = wdMatch[1];
    }
  }

  // Limpa apenas o prefixo de comando e os trechos temporais casados (sem apagar o assunto depois de "amanhã"!)
  let cleaned = raw;
  cleaned = cleaned.replace(/^(?:(?:oi|ol[aá]|ok|por\s+favor|jarvis)[,\s]+)+/i, '');
  cleaned = cleaned.replace(
    /^(?:crie|criar|cria|agende|agendar|agenda|marque|marcar|marca|coloque|colocar|coloca|salve|salvar|salva|anote|anotar|anota|guarde|guardar|guarda|adicione|adicionar|adiciona|insira|inserir|insere|registre|registrar|registra|cadastre|cadastrar|cadastra|programe|programar|programa)\s+(?:um\s+|uma\s+|na\s+|no\s+|aí\s+|isso\s+)?(?:lembrete|compromisso|agenda|encontro|reuni[aã]o|consulta|evento|m[eé]dico|dentista|aula|prova)?\s*/i,
    ''
  );
  cleaned = cleaned.replace(
    /^(?:me\s+lembr[eaio]|lembre-me|lembrar?|me\s+avis[ae]|avise-me|quero\s+ser\s+lembrado|preciso\s+lembrar|preciso\s+que\s+voc[eê]\s+me\s+lembre)\s*/i,
    ''
  );
  cleaned = removeSpanPreservingSpaces(cleaned, dateSpanToRemove);
  cleaned = removeSpanPreservingSpaces(cleaned, timeParsed.matchedSpan);
  // Remove preposições soltas deixadas pela remoção do trecho temporal
  cleaned = cleaned
    .replace(/\b(?:para|pro|pra)\s+$/i, '')
    .replace(/^(?:de|para|que|sobre|da|do)\s+/i, '')
    .replace(/\s+(?:de|para|em|a|no|na|da|do)\s*$/i, '')
    .replace(/\s*,\s*/g, ' ')
    .replace(/[.,;!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 3) {
    const quoted = raw.match(/["']([^"']{3,})["']/);
    if (quoted) cleaned = quoted[1].trim();
  }
  if (!cleaned || cleaned.length < 3) {
    cleaned = type === 'appointment' ? 'Compromisso agendado' : 'Lembrete';
  }

  const title = cleaned.length > 45 ? cleaned.slice(0, 42).trim() + '...' : cleaned;

  const hasExplicitTime = relativeDueAt !== null || timeParsed.hasTime;
  const needsTime = hasExplicitDate && !hasExplicitTime && relativeDueAt === null;

  let dueAt: number | null = null;
  let targetTime: { hour: number; minute: number } | null = null;
  if (relativeDueAt !== null) {
    dueAt = relativeDueAt;
    const rd = new Date(relativeDueAt);
    targetDate = { year: rd.getFullYear(), month: rd.getMonth(), day: rd.getDate() };
    targetTime = { hour: rd.getHours(), minute: rd.getMinutes() };
  } else if (targetDate && timeParsed.hasTime) {
    targetTime = { hour: timeParsed.hour, minute: timeParsed.minute };
    dueAt = buildLocalTimestamp(targetDate, targetTime);
  } else if (!hasExplicitDate && timeParsed.hasTime) {
    const todayTs = buildLocalTimestamp(
      { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() },
      { hour: timeParsed.hour, minute: timeParsed.minute }
    );
    const chosen = todayTs > now.getTime()
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
      : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    targetDate = { year: chosen.getFullYear(), month: chosen.getMonth(), day: chosen.getDate() };
    targetTime = { hour: timeParsed.hour, minute: timeParsed.minute };
    dateLabel = todayTs > now.getTime() ? 'hoje' : 'amanhã';
    dueAt = buildLocalTimestamp(targetDate, targetTime);
  }

  return {
    title,
    message: cleaned,
    type,
    hasExplicitDate,
    hasExplicitTime,
    needsTime,
    dateLabel,
    targetDate,
    targetTime,
    dueAt,
  };
}

export type PendingReminderReply =
  | { kind: 'cancel' }
  | { kind: 'ask_other_time' }
  | { kind: 'retry_save'; targetTime: { hour: number; minute: number }; dueAt: number }
  | { kind: 'set_time'; targetTime: { hour: number; minute: number }; dueAt: number }
  | { kind: 'unrelated' };

/**
 * Interpreta o complemento em outro turno para um lembrete pendente
 * (ex.: "às 10h30", "8h", "12h", "14h", "Outro horário", "tentar de novo", "cancela").
 */
export function parsePendingReminderReply(
  replyText: string,
  draft: PendingReminderDraft,
  _now = new Date()
): PendingReminderReply {
  const raw = (replyText || '').trim();
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (!raw) return { kind: 'unrelated' };

  if (/\b(?:cancela|cancelar|esquece|deixa pra la|nao precisa mais)\b/.test(norm)) {
    return { kind: 'cancel' };
  }

  if (/^outro\s+horario\b/.test(norm)) {
    return { kind: 'ask_other_time' };
  }

  if (
    draft.targetTime &&
    /\b(?:tenta|tentar|tente|salva|salvar|salve|retoma|retomar|repete|repetir|de novo|novamente|agora sim|pode salvar)\b/.test(norm)
  ) {
    return {
      kind: 'retry_save',
      targetTime: draft.targetTime,
      dueAt: buildLocalTimestamp(draft.targetDate, draft.targetTime),
    };
  }

  // Aceita resposta curta só com horário ("às 10h30", "10h30", "10:30", "8h", "12h", "14h", "às 14 horas")
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length <= 7) {
    const t = extractTimeFromPortuguese(raw, 9, 0);
    if (t.hasTime) {
      const targetTime = { hour: t.hour, minute: t.minute };
      return {
        kind: 'set_time',
        targetTime,
        dueAt: buildLocalTimestamp(draft.targetDate, targetTime),
      };
    }
  }

  return { kind: 'unrelated' };
}
