// Место из таблиц Postgres в прежнем формате ответа API (тип Place): фронт переходит на новый формат позже.
// Читаем только нужные языки и поля: карточка без длинного текста, lang — только этот язык и en
// Даты берём строкой ISO из SQL и передаём строкой: drizzle отключает разбор и сериализацию Date в общем клиенте postgres.js
import { sql } from '../client';
import type { Locale, Place, PlaceView } from '../../types';
import { legacyRegion } from './regions';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ALL_LOCALES = ['en', 'ru', 'he', 'ar', 'es', 'pt', 'fr', 'de', 'it', 'am'];

export interface Shape {
  view: PlaceView;
  lang?: Locale;
}

interface PlaceRow {
  id: string; number: number; slug: string; lat: number; lng: number; category: string | null;
  min_visit_minutes: number | null; best_months: number[]; admission: 'free' | 'paid' | 'unknown';
  phone: string | null; email: string | null; website: string | null; google_maps_url: string | null;
  closed_source: string | null; closed_checked_at: string | null; rating_count: number; rating_sum: number;
  updated_at: string; path: string | null; maps_name: string | null;
}
interface HoursRow { place_id: string; season: string; days: number[]; holiday_eve: boolean; opens: string; closes: string }

// В базе конец суток — 24:00; старый формат и поле type=time в админке знают только 23:59
const hhmm = (t: string) => (t.startsWith('24:') ? '23:59' : t.slice(0, 5));

/** Строки place_hours → { summer, winter, notes } как в Firestore */
function legacySchedule(rows: HoursRow[], notes: Record<string, string>) {
  if (!rows.length && !Object.keys(notes).length) return null;
  const season = (name: 'summer' | 'winter') => {
    const own = rows.filter((r) => r.season === name || r.season === 'all');
    const slot = (r?: HoursRow) => (r ? { open: hhmm(r.opens), close: hhmm(r.closes) } : { open: '', close: '' });
    const weekdays = own.find((r) => !r.holiday_eve && r.days.includes(0));
    const friday = own.find((r) => !r.holiday_eve && r.days.length === 1 && r.days[0] === 5);
    const eve = own.find((r) => r.holiday_eve);
    const out: Record<string, unknown> = { weekdaysAndSaturday: slot(weekdays), fridayAndHolidaysEve: slot(friday) };
    // Канун праздника со своими часами — как раньше, в specialDays
    if (eve && (!friday || eve.opens !== friday.opens || eve.closes !== friday.closes)) {
      out.specialDays = [{ name: 'Holiday Eves', open: hhmm(eve.opens), close: hhmm(eve.closes) }];
    }
    return out;
  };
  return { summer: season('summer'), winter: season('winter'), notes };
}

/**
 * Ссылка на поиск в Google Maps, если своей нет. По названию Google чаще открывает страницу места;
 * у точек OSM название придумал писатель пайплайна — для них координаты (то же правило в candidates.service)
 */
function mapsSearchUrl(id: string, name: string | null, lat: number, lng: number) {
  const query = id.startsWith('osm-') ? '' : name ?? '';
  return `https://www.google.com/maps/search/?api=1&query=${query ? encodeURIComponent(query) : `${lat},${lng}`}`;
}

/** Места по id в прежнем формате, в порядке ids. Нет такого id — пропускается */
export async function loadLegacyPlaces(ids: string[], shape: Shape = { view: 'full' }): Promise<Place[]> {
  if (!ids.length) return [];
  const locales = shape.lang ? [...new Set(['en', shape.lang])] : ALL_LOCALES;
  const full = shape.view === 'full';

  const [rows, texts, tags, prices, hours, notes, photos] = await Promise.all([
    sql<PlaceRow[]>`
      select p.id, p.number, p.slug, ST_Y(p.location::geometry) lat, ST_X(p.location::geometry) lng, p.category,
        p.min_visit_minutes, p.best_months, p.admission, p.phone, p.email, p.website, p.google_maps_url,
        p.closed_source, p.closed_checked_at::text, p.rating_count, p.rating_sum,
        to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') updated_at, a.path,
        (select coalesce(max(name) filter (where locale = 'he'), max(name) filter (where locale = 'en'))
          from place_translations where place_id = p.id) maps_name
      from places p left join areas a on a.id = p.area_id
      where p.id = any(${ids})`,
    full
      ? sql<{ place_id: string; locale: string; name: string; short_description: string; description: string }[]>`
          select place_id, locale, name, short_description, description from place_translations
          where place_id = any(${ids}) and locale = any(${locales})`
      : sql<{ place_id: string; locale: string; name: string; short_description: string; description?: string }[]>`
          select place_id, locale, name, short_description from place_translations
          where place_id = any(${ids}) and locale = any(${locales})`,
    sql<{ place_id: string; tag_key: string; group_key: string }[]>`
      select pt.place_id, pt.tag_key, t.group_key from place_tags pt join tags t on t.key = pt.tag_key
      where pt.place_id = any(${ids}) order by t.group_key, t.sort`,
    sql<{ place_id: string; audience: string; amount: string }[]>`
      select place_id, audience, amount from place_prices where place_id = any(${ids})`,
    sql<HoursRow[]>`
      select place_id, season, days, holiday_eve, opens::text, closes::text from place_hours
      where place_id = any(${ids}) order by id`,
    sql<{ place_id: string; locale: string; note: string }[]>`
      select place_id, locale, note from place_hours_notes where place_id = any(${ids})`,
    sql<{ place_id: string; url: string; caption: string | null; author: string | null; license: string | null; source_page: string | null }[]>`
      select pm.place_id, coalesce(m.source_url, m.storage_key) url, pm.caption, m.author, m.license, m.source_page
      from place_media pm join media m on m.id = pm.media_id
      where pm.place_id = any(${ids}) and m.status = 'published' order by pm.place_id, pm.position`,
  ]);

  const group = <T extends { place_id: string }>(list: T[]) => {
    const map = new Map<string, T[]>();
    for (const r of list) map.set(r.place_id, [...(map.get(r.place_id) ?? []), r]);
    return map;
  };
  const textsBy = group(texts), tagsBy = group(tags), pricesBy = group(prices), hoursBy = group(hours);
  const notesBy = group(notes), photosBy = group(photos);
  const byId = new Map(rows.map((r) => [r.id, r]));

  return ids.flatMap((id) => {
    const p = byId.get(id);
    if (!p) return [];
    const t = textsBy.get(id) ?? [];
    const localized = (field: 'name' | 'short_description' | 'description') =>
      Object.fromEntries(t.map((x) => [x.locale, x[field] as string]));
    const placeName = localized('name');
    const placeTags = (tagsBy.get(id) ?? []).filter((x) => x.group_key !== 'religion').map((x) => x.tag_key);
    if (p.admission === 'free') placeTags.push('free');
    const priceRows = pricesBy.get(id) ?? [];
    const legacy: Record<string, unknown> = {
      id,
      slug: p.slug,
      number: p.number,
      placeName,
      shortDescription: localized('short_description'),
      ...(full ? { extendedDescription: localized('description') } : {}),
      photos: (photosBy.get(id) ?? []).map((ph) => ({
        photoName: ph.caption ?? placeName.en ?? '', photoWay: ph.url, author: ph.author, license: ph.license, sourcePage: ph.source_page,
      })),
      tags: placeTags,
      religions: (tagsBy.get(id) ?? []).filter((x) => x.group_key === 'religion').map((x) => x.tag_key),
      schedule: legacySchedule(hoursBy.get(id) ?? [], Object.fromEntries((notesBy.get(id) ?? []).map((n) => [n.locale, n.note]))),
      ticketPrice: p.admission === 'paid' && priceRows.length
        ? Object.fromEntries(priceRows.map((r) => [r.audience, Number(r.amount)]))
        : null,
      contact: p.phone || p.website || p.email
        ? { phone: p.phone, website: p.website, ...(p.email ? { email: p.email } : {}) }
        : null,
      region: legacyRegion(p.path),
      coordinates: [p.lat, p.lng],
      googleMapsLink: p.google_maps_url
        ?? mapsSearchUrl(id, p.maps_name, p.lat, p.lng),
      minVisitTime: p.min_visit_minutes ?? 0,
      favoriteMonths: Object.fromEntries(MONTHS.map((m, i) => [m, p.best_months.includes(i + 1)])),
      ...(p.rating_count > 0
        ? { averageRating: Math.round((p.rating_sum / p.rating_count) * 10) / 10, ratingsCount: p.rating_count, ratingsSum: p.rating_sum }
        : {}),
      ...(p.closed_source ? { closure: { source: p.closed_source, checkedAt: p.closed_checked_at } } : {}),
      updatedAt: p.updated_at,
    };
    return [legacy as unknown as Place];
  });
}

/** Одно место; null — нет такого id */
export async function loadLegacyPlace(id: string, shape: Shape = { view: 'full' }): Promise<Place | null> {
  return (await loadLegacyPlaces([id], shape))[0] ?? null;
}
