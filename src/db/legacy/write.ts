// Правка места в прежнем формате (админка: PATCH /api/places/:id, создание, публикация кандидата) → таблицы.
// Разбор полей — те же функции, что при переносе из Firestore (db/import/transform.ts)
import { randomBytes } from 'node:crypto';
import type { TransactionSql } from 'postgres';
import { toSlug } from '../../utils/slug';
import { admissionOf, bestMonths, categoryOf, googleMapsUrl, hoursNotes, hoursOf, Issues, locationOf, text } from '../import/transform';

const LOCALES = ['en', 'ru', 'he', 'ar', 'es', 'pt', 'fr', 'de', 'it', 'am'];
const TEXT_FIELDS = { placeName: 'name', shortDescription: 'short_description', extendedDescription: 'description' } as const;
/** Поля, которые считаются сами или не меняются правкой — молча пропускаем */
const IGNORED = ['id', 'slug', 'number', 'region', 'averageRating', 'ratingsCount', 'ratingsSum', 'updatedAt', 'createdAt'];
const KNOWN = [...IGNORED, ...Object.keys(TEXT_FIELDS), 'coordinates', 'tags', 'religions', 'ticketPrice', 'schedule',
  'contact', 'googleMapsLink', 'minVisitTime', 'favoriteMonths', 'closure', 'photos', 'category', 'tier'];
/** Масштаб истории места (шкала пайплайна, docs/recommendations.md): S — смотровые и пикник, M — с историей, L — крупная история */
const TIERS = ['S', 'M', 'L'];

/** Ошибка во входных данных: текст для админа и HTTP-статус */
export class PlaceWriteError extends Error {
  /** Текст безопасен для ответа (errorHandler) */
  readonly expose = true;
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Fields = Record<string, any>;

/**
 * Записывает поля места. create — новое место (нужны английское название и координаты).
 * Всё в переданной транзакции; ошибка во входе — PlaceWriteError, и транзакция откатывается целиком
 */
export async function writeLegacyPlace(tx: TransactionSql, id: string, f: Fields, opts: { create: boolean; origin?: 'team' | 'import' }) {
  const unknown = Object.keys(f).filter((k) => !KNOWN.includes(k));
  if (unknown.length) throw new PlaceWriteError(`Неизвестные поля: ${unknown.join(', ')}`);
  const issues: Issues = [];

  if (opts.create) {
    const name = text(f.placeName?.en);
    if (!name) throw new PlaceWriteError('Нужно английское название placeName.en');
    const location = locationOf(f.coordinates, issues);
    if (!location) throw new PlaceWriteError(issues.join('; '));
    const slug = toSlug(name);
    if (!slug) throw new PlaceWriteError('Из английского названия не получается адрес страницы');
    await assertSlugFree(tx, slug, id);
    await tx`
      insert into places (id, slug, status, origin, location, published_at)
      values (${id}, ${slug}, 'published', ${opts.origin ?? 'team'},
        ST_SetSRID(ST_MakePoint(${location.lng}, ${location.lat}), 4326)::geography, now())`;
  } else {
    const [exists] = await tx`select 1 from places where id = ${id} for update`;
    if (!exists) throw new PlaceWriteError('Place not found', 404);
    if (f.coordinates !== undefined) {
      const location = locationOf(f.coordinates, issues);
      if (!location) throw new PlaceWriteError(issues.join('; '));
      await tx`update places set location = ST_SetSRID(ST_MakePoint(${location.lng}, ${location.lat}), 4326)::geography where id = ${id}`;
    }
  }

  // ── Тексты по языкам ────────────────────────────────────────────────────────────
  const edited = new Set<string>();
  for (const [field, column] of Object.entries(TEXT_FIELDS)) {
    const value = f[field];
    if (value === undefined) continue;
    if (!value || typeof value !== 'object') throw new PlaceWriteError(`${field}: нужен объект { язык: текст }`);
    for (const [locale, v] of Object.entries(value)) {
      if (!LOCALES.includes(locale)) throw new PlaceWriteError(`${field}: неизвестный язык ${locale}`);
      if (v !== null && typeof v !== 'string') throw new PlaceWriteError(`${field}.${locale}: нужна строка`);
      const s = typeof v === 'string' ? v.trim() : '';
      await tx`
        insert into place_translations (place_id, locale, name, short_description, description, is_machine)
        values (${id}, ${locale}, '', '', '', false)
        on conflict (place_id, locale) do nothing`;
      // Админка присылает поле на всех языках, даже если правили один: правкой считаем только изменившийся текст
      const changed = await tx`
        update place_translations set ${tx({ [column]: s, is_machine: false })}
        where place_id = ${id} and locale = ${locale} and ${tx(column)} is distinct from ${s} returning 1`;
      if (changed.length) edited.add(locale);
    }
  }
  if (edited.size) {
    // Язык, который правили руками, сделан с нынешнего английского. Правка английского делает остальные устаревшими
    await tx`
      update place_translations t set source_hash = en.content_hash from place_translations en
      where t.place_id = ${id} and en.place_id = ${id} and en.locale = 'en' and t.locale <> 'en' and t.locale = any(${[...edited]})`;
    if (edited.has('en')) {
      const [{ name }] = await tx<{ name: string }[]>`select name from place_translations where place_id = ${id} and locale = 'en'`;
      const slug = toSlug(name);
      if (!slug) throw new PlaceWriteError('Из английского названия не получается адрес страницы');
      await assertSlugFree(tx, slug, id);
      await tx`update places set slug = ${slug} where id = ${id} and slug <> ${slug}`;
    }
  }

  // ── Теги, религии, вход и цены ─────────────────────────────────────────────────
  const known = new Map((await tx<{ key: string; group_key: string }[]>`select key, group_key from tags`).map((t) => [t.key, t.group_key]));
  const [current] = await tx<{ admission: string; category: string | null }[]>`select admission, category from places where id = ${id}`;
  let tags: string[] | undefined;
  if (f.tags !== undefined) {
    if (!Array.isArray(f.tags)) throw new PlaceWriteError('tags: нужен массив');
    tags = [...new Set(f.tags.map(String))];
    const bad = tags.filter((t) => t !== 'free' && (!known.has(t) || known.get(t) === 'religion'));
    if (bad.length) throw new PlaceWriteError(`Теги не из справочника: ${bad.join(', ')}`);
    await tx`delete from place_tags pt using tags t where pt.place_id = ${id} and t.key = pt.tag_key and t.group_key <> 'religion'`;
    const rows = tags.filter((t) => t !== 'free').map((tag_key) => ({ place_id: id, tag_key }));
    if (rows.length) await tx`insert into place_tags ${tx(rows)}`;
    // Категория: ручной выбор сохраняется, пока его тег на месте; иначе — по нынешнему порядку карты
    const keep = current.category && tags.includes(current.category);
    if (!keep) await tx`update places set category = ${categoryOf(tags)} where id = ${id}`;
  }
  if (f.religions !== undefined) {
    if (!Array.isArray(f.religions)) throw new PlaceWriteError('religions: нужен массив');
    const religions = [...new Set(f.religions.map(String))];
    const bad = religions.filter((r) => known.get(r) !== 'religion');
    if (bad.length) throw new PlaceWriteError(`Неизвестные религии: ${bad.join(', ')}`);
    await tx`delete from place_tags pt using tags t where pt.place_id = ${id} and t.key = pt.tag_key and t.group_key = 'religion'`;
    if (religions.length) await tx`insert into place_tags ${tx(religions.map((tag_key) => ({ place_id: id, tag_key })))}`;
  }
  if (f.category !== undefined) {
    if (f.category !== null && known.get(f.category) !== 'category') throw new PlaceWriteError(`Категория не из группы category: ${f.category}`);
    await tx`update places set category = ${f.category} where id = ${id}`;
  }

  if (f.ticketPrice !== undefined || tags !== undefined) {
    const free = tags ? tags.includes('free') : current.admission === 'free';
    if (f.ticketPrice !== undefined) {
      const priceIssues: Issues = [];
      const { admission, prices } = admissionOf(f.ticketPrice, free ? ['free'] : [], priceIssues);
      if (priceIssues.length) throw new PlaceWriteError(priceIssues.join('; '));
      await tx`delete from place_prices where place_id = ${id}`;
      if (prices.length) await tx`insert into place_prices ${tx(prices.map((p) => ({ place_id: id, audience: p.audience, amount: p.amount })))}`;
      await tx`update places set admission = ${admission} where id = ${id}`;
    } else if (free) {
      await tx`delete from place_prices where place_id = ${id}`;
      await tx`update places set admission = 'free' where id = ${id}`;
    } else if (current.admission === 'free') {
      // Сняли тег free: вход неизвестен, пока не указали цену
      await tx`update places set admission = 'unknown' where id = ${id}`;
    }
  }

  // ── Часы ────────────────────────────────────────────────────────────────────────
  if (f.schedule !== undefined) {
    const hourIssues: Issues = [];
    const rows = hoursOf(f.schedule, hourIssues);
    if (hourIssues.length) throw new PlaceWriteError(hourIssues.join('; '));
    await tx`delete from place_hours where place_id = ${id}`;
    if (rows.length) {
      await tx`insert into place_hours ${tx(rows.map((r) => ({ place_id: id, season: r.season, days: r.days, holiday_eve: r.holidayEve, opens: r.opens, closes: r.closes })))}`;
    }
    const notes = Object.entries(hoursNotes(f.schedule)).filter(([l]) => LOCALES.includes(l));
    await tx`delete from place_hours_notes where place_id = ${id}`;
    if (notes.length) {
      await tx`insert into place_hours_notes ${tx(notes.map(([locale, note]) => ({ place_id: id, locale, note })))}`;
      await tx`update place_hours_notes t set source_hash = en.content_hash from place_hours_notes en
        where t.place_id = ${id} and en.place_id = ${id} and en.locale = 'en' and t.locale <> 'en'`;
    }
  }

  // ── Простые поля ────────────────────────────────────────────────────────────────
  const set: Record<string, unknown> = {};
  if (f.contact !== undefined) {
    const c = (f.contact ?? {}) as Fields;
    for (const key of ['phone', 'email', 'website'] as const) if (key in c || f.contact === null) set[key] = text(c[key]);
  }
  if (f.googleMapsLink !== undefined) set.google_maps_url = googleMapsUrl(f.googleMapsLink);
  if (f.minVisitTime !== undefined) {
    const n = Number(f.minVisitTime);
    set.min_visit_minutes = Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  if (f.favoriteMonths !== undefined) set.best_months = bestMonths(f.favoriteMonths, []);
  if (f.closure !== undefined) {
    set.closed_source = f.closure ? text(f.closure.source) : null;
    set.closed_checked_at = f.closure ? text(f.closure.checkedAt) : null;
  }
  if (f.tier !== undefined) {
    if (!TIERS.includes(f.tier)) throw new PlaceWriteError('tier: нужно S, M или L');
    set.tier = f.tier;
  } else if (opts.create) {
    set.tier = 'M'; // не выбрано — среднее
  }
  if (Object.keys(set).length) await tx`update places set ${tx(set)} where id = ${id}`;

  // ── Фото: одна строка media на ссылку, порядок — порядок массива ─────────────────
  if (f.photos !== undefined) {
    if (!Array.isArray(f.photos)) throw new PlaceWriteError('photos: нужен массив');
    await tx`delete from place_media where place_id = ${id}`;
    const seen = new Set<string>();
    for (const [position, ph] of f.photos.entries()) {
      const url = text(ph?.photoWay);
      if (!url) throw new PlaceWriteError(`photos[${position}]: нет ссылки photoWay`);
      if (seen.has(url)) continue;
      seen.add(url);
      const mediaId = await mediaForUrl(tx, url, { author: text(ph.author), license: text(ph.license), source_page: text(ph.sourcePage) });
      await tx`insert into place_media (place_id, media_id, position, caption)
        values (${id}, ${mediaId}, ${position}, ${text(ph.photoName)})`;
    }
  }

  if (opts.create) {
    const [{ category }] = await tx<{ category: string | null }[]>`select category from places where id = ${id}`;
    if (!category && tags) await tx`update places set category = ${categoryOf(tags)} where id = ${id}`;
  } else {
    await tx`update places set version = version + 1 where id = ${id}`;
  }
}

async function assertSlugFree(tx: TransactionSql, slug: string, id: string) {
  const [twin] = await tx<{ id: string }[]>`select id from places where slug = ${slug} and id <> ${id}`;
  if (twin) throw new PlaceWriteError(`Адрес /places/${slug} уже занят местом ${twin.id}: поменяйте английское название`, 409);
}

/** id нового места как у Firestore: 20 букв и цифр */
export function newPlaceId(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(randomBytes(20), (b) => abc[b % abc.length]).join('');
}

/**
 * Строка media для ссылки: одна на ссылку, переиспользуется местами и обложками коллекций.
 * Пришедшие автор, лицензия и страница источника дополняют уже записанные
 */
export async function mediaForUrl(
  tx: TransactionSql, url: string, meta: { author?: string | null; license?: string | null; source_page?: string | null } = {},
): Promise<string> {
  const known = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null && v !== undefined));
  const [m] = await tx<{ id: string }[]>`select id from media where source_url = ${url} order by created_at limit 1`;
  if (m) {
    if (Object.keys(known).length) await tx`update media set ${tx(known)} where id = ${m.id}`;
    return m.id;
  }
  const [created] = await tx<{ id: string }[]>`insert into media ${tx({ source_url: url, ...known })} returning id`;
  return created.id;
}
