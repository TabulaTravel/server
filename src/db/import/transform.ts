// Преобразования полей Firestore → таблицы Postgres. Чистые функции: всё странное — в issues, а не молча.
// Правила — docs/postgres-architecture.md, раздел 6

export type Issues = string[];

export const CATEGORY_PRIORITY = ['camping', 'nationalPark', 'beach', 'historical', 'hiking', 'view'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AUDIENCES = ['adult', 'child', 'student', 'senior'] as const;
type Audience = (typeof AUDIENCES)[number];

/** Главная категория: первый тег по нынешнему порядку карты, иначе null («другое») */
export function categoryOf(tags: string[]): string | null {
  return CATEGORY_PRIORITY.find((c) => tags.includes(c)) ?? null;
}

/** favoriteMonths { January: true, … } → [1, 2, …] */
export function bestMonths(fav: unknown, issues: Issues): number[] {
  if (!fav || typeof fav !== 'object') {
    issues.push('favoriteMonths отсутствует');
    return [];
  }
  const months = MONTHS.flatMap((m, i) => ((fav as Record<string, unknown>)[m] === true ? [i + 1] : []));
  const unknown = Object.keys(fav).filter((k) => !MONTHS.includes(k));
  if (unknown.length) issues.push(`favoriteMonths: неизвестные ключи ${unknown.join(', ')}`);
  if (!months.length) issues.push('favoriteMonths: ни одного месяца');
  return months;
}

/** '₪48', '5', 48, null → число или null (неизвестно) */
function money(value: unknown, field: string, issues: Issues): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = Number(value.replace(/[₪\s,]/g, '').replace(/ILS|NIS/gi, ''));
    if (Number.isFinite(n)) return n;
  }
  issues.push(`цена ${field}: не разобрать «${String(value)}»`);
  return null;
}

export interface Admission {
  admission: 'free' | 'paid' | 'unknown';
  prices: { audience: Audience; amount: string }[];
}

/**
 * ticketPrice + тег free → admission и цены.
 * free-тег главнее; все известные цены 0 → free; null или {adult: null} → unknown (раньше это ошибочно считалось бесплатным)
 */
export function admissionOf(ticketPrice: unknown, tags: string[], issues: Issues): Admission {
  const tp = (ticketPrice && typeof ticketPrice === 'object' ? ticketPrice : {}) as Record<string, unknown>;
  const extra = Object.keys(tp).filter((k) => !(AUDIENCES as readonly string[]).includes(k));
  if (extra.length) issues.push(`ticketPrice: неизвестные поля ${extra.join(', ')}`);
  const known = AUDIENCES.flatMap((a) => {
    const n = money(tp[a], a, issues);
    return n === null ? [] : [{ audience: a, amount: n }];
  });
  if (known.some((p) => p.amount < 0)) issues.push('цена меньше нуля');
  if (tags.includes('free')) {
    if (known.some((p) => p.amount > 0)) issues.push(`тег free, но цена ${JSON.stringify(tp)}`);
    return { admission: 'free', prices: [] };
  }
  if (!known.length) return { admission: 'unknown', prices: [] };
  if (known.every((p) => p.amount === 0)) return { admission: 'free', prices: [] };
  return { admission: 'paid', prices: known.map((p) => ({ audience: p.audience, amount: p.amount.toFixed(2) })) };
}

export interface HoursRow {
  season: 'all' | 'summer' | 'winter';
  days: number[];
  holidayEve: boolean;
  opens: string;
  closes: string;
}

type Slot = { opens: string; closes: string } | 'closed';
const ALL_DAY = ['open 24 hours', '24/7', '24 hours'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function slot(value: unknown, where: string, issues: Issues): Slot | null {
  if (!value || typeof value !== 'object') return 'closed';
  const { open, close } = value as { open?: unknown; close?: unknown };
  if ((open === null || open === undefined || open === '') && (close === null || close === undefined || close === '')) return 'closed';
  if (typeof open === 'string' && ALL_DAY.includes(open.trim().toLowerCase())) return { opens: '00:00', closes: '24:00' };
  if (typeof open === 'string' && typeof close === 'string' && HHMM.test(open) && (HHMM.test(close) || close === '24:00')) {
    return { opens: open, closes: close === '23:59' ? '24:00' : close };
  }
  issues.push(`часы ${where}: не разобрать ${JSON.stringify(value)}`);
  return null;
}

/**
 * schedule { summer, winter, notes } → строки place_hours.
 * weekdaysAndSaturday → вс–чт и сб (0–4, 6); fridayAndHolidaysEve → пятница (5) и канун праздника (строка с holiday_eve,
 * дни 0–6: канун бывает в любой день). specialDays «Holiday Eves» заменяет часы кануна. Нет строки на день — закрыто.
 * Одинаковые лето и зима → season 'all'
 */
export function hoursOf(schedule: unknown, issues: Issues): HoursRow[] {
  if (!schedule || typeof schedule !== 'object') return [];
  const s = schedule as Record<string, unknown>;
  const unknownKeys = Object.keys(s).filter((k) => !['summer', 'winter', 'notes'].includes(k));
  if (unknownKeys.length) issues.push(`schedule: неизвестные поля ${unknownKeys.join(', ')}`);

  const season = (name: 'summer' | 'winter'): HoursRow[] | null => {
    const v = s[name] as Record<string, unknown> | undefined;
    if (!v) return null;
    const rows: HoursRow[] = [];
    const add = (sl: Slot | null, days: number[], holidayEve: boolean) => {
      if (sl && sl !== 'closed') rows.push({ season: name, days, holidayEve, opens: sl.opens, closes: sl.closes });
    };
    const weekdays = slot(v.weekdaysAndSaturday, `${name}.weekdaysAndSaturday`, issues);
    const friday = slot(v.fridayAndHolidaysEve, `${name}.fridayAndHolidaysEve`, issues);
    const special = Array.isArray(v.specialDays) ? v.specialDays : [];
    const eveSpecial = special.find((d: { name?: string }) => /holiday eve/i.test(d?.name ?? ''));
    const otherSpecial = special.filter((d: unknown) => d !== eveSpecial);
    if (otherSpecial.length) issues.push(`часы ${name}: specialDays не перенесены ${JSON.stringify(otherSpecial)}`);
    add(weekdays, [0, 1, 2, 3, 4, 6], false);
    add(friday, [5], false);
    add(eveSpecial ? slot(eveSpecial, `${name}.specialDays`, issues) : friday, [0, 1, 2, 3, 4, 5, 6], true);
    const unknownSlots = Object.keys(v).filter((k) => !['weekdaysAndSaturday', 'fridayAndHolidaysEve', 'specialDays'].includes(k));
    if (unknownSlots.length) issues.push(`часы ${name}: неизвестные поля ${unknownSlots.join(', ')}`);
    return rows;
  };

  const summer = season('summer') ?? [];
  const winter = season('winter') ?? [];
  const key = (rows: HoursRow[]) => JSON.stringify(rows.map((r) => ({ ...r, season: '' })));
  if (key(summer) === key(winter)) return summer.map((r) => ({ ...r, season: 'all' }));
  return [...summer, ...winter];
}

/** schedule.notes { en: '…', … } → по языкам */
export function hoursNotes(schedule: unknown): Record<string, string> {
  const notes = (schedule as { notes?: unknown } | null)?.notes;
  if (!notes || typeof notes !== 'object') return {};
  return Object.fromEntries(Object.entries(notes).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, (v as string).trim()]));
}

/** Ссылка Google Maps: сгенерированная поиском не нужна — её строит API. Настоящая (goo.gl, g.co) — храним */
export function googleMapsUrl(link: unknown): string | null {
  if (typeof link !== 'string' || !link.trim()) return null;
  if (link.includes('/maps/search/')) return null;
  return link.trim();
}

/** [lat, lng] → { lng, lat } с проверкой, что это Израиль и окрестности */
export function locationOf(coords: unknown, issues: Issues): { lng: number; lat: number } | null {
  let lat: number | undefined, lng: number | undefined;
  if (Array.isArray(coords) && coords.length === 2) [lat, lng] = coords as number[];
  else if (coords && typeof coords === 'object') ({ lat, lng } = coords as { lat: number; lng: number });
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    issues.push(`координаты не разобрать: ${JSON.stringify(coords)}`);
    return null;
  }
  // В Израиле широта 29–34, долгота 34–36: перепутанный порядок видно сразу
  if (lat > 34 && lat < 36.5 && lng > 29 && lng < 34) {
    issues.push(`координаты в обратном порядке, исправлено: ${JSON.stringify(coords)}`);
    [lat, lng] = [lng, lat];
  }
  if (lat < 29 || lat > 34 || lng < 34 || lng > 36.5) issues.push(`координаты вне Израиля: ${lat}, ${lng}`);
  return { lng, lat };
}

const AMENITIES = ['parking', 'toilets', 'drinkingWater', 'wifi', 'cafe', 'grill'];

/** ИИ-ревью не нужно, где проверять нечего: нет сайта, цены и часов, и это вид/тропа или дикий пляж (data-pipeline #40) */
export function aiReviewOf(p: { website: string | null; admission: string; hours: number; category: string | null; tags: string[] }) {
  const nothingToCheck = !p.website && p.admission !== 'paid' && p.hours === 0;
  const wild = p.category === 'view' || p.category === 'hiking' || (p.category === 'beach' && !p.tags.some((t) => AMENITIES.includes(t)));
  return nothingToCheck && wild
    ? { aiReview: 'skip' as const, aiReviewReason: 'нет сайта, цены и часов: смотровая, тропа или дикий пляж' }
    : { aiReview: 'auto' as const, aiReviewReason: null };
}

/** Происхождение: id пайплайна (tiuli-…, osm-…) → import, случайный id Firestore → team */
export function originOf(id: string): 'import' | 'team' {
  return /^(tiuli|osm)-/.test(id) ? 'import' : 'team';
}

/** Пустая строка → null, остальное обрезано */
export const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
