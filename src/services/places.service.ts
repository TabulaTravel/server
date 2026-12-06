// Места из Postgres. Ответы — в прежнем формате Place (db/legacy), фильтры и сортировка — в SQL.
// Публичное чтение идёт через public_places: черновик, скрытое и места забаненного автора не попадают в выдачу
import type { Fragment } from 'postgres';
import { sql } from '../db/client';
import { loadLegacyPlace, loadLegacyPlaces, Shape } from '../db/legacy/read';
import { legacyRegionPaths } from '../db/legacy/regions';
import { newPlaceId, PlaceWriteError, writeLegacyPlace } from '../db/legacy/write';
import { MapPoint, Place, PlacesFilter, PlaceWeight } from '../types';

export { PlaceWriteError };

/** rating — лучшие по оценке (только оценённые), popular — больше всего оценок */
export type PlacesSort = 'rating' | 'popular';

/** Средняя как в ответе (округление до десятых): фильтр minRating сравнивает с тем, что видит пользователь */
const AVG = sql`round(p.rating_sum::numeric / nullif(p.rating_count, 0), 1)`;
/**
 * Оценка с учётом числа оценок — та же, что часть «оценки» в весе места (docs/recommendations.md, 1.2):
 * средняя подтягивается к нейтральной 0.5 с уверенностью n / (n + K). Одна «10» не обходит четыре «9.8»
 */
const CONFIDENT_RATING = sql`(0.5 + (p.rating_sum::real / nullif(p.rating_count, 0) / 10 - 0.5)
  * p.rating_count / (p.rating_count + (select ratings_k from place_weight_config)))`;

const and = (parts: Fragment[]) => parts.reduce((acc, part) => sql`${acc} and ${part}`, sql`true`);

/** Шаблон ILIKE: % и _ из запроса ищутся как обычные символы */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** region= — старая строка ('Northern Israel') или slug области ('north', 'golan') → пути областей */
async function regionPaths(region: string): Promise<string[]> {
  const legacy = legacyRegionPaths(region);
  if (legacy) return legacy;
  const rows = await sql<{ path: string }[]>`select path from areas where slug = ${region}`;
  return rows.map((r) => r.path);
}

/**
 * Условие where по фильтрам; p — public_places, a — область места.
 * Фрагмент postgres.js — thenable: из async-функции его отдаём в обёртке, иначе await выполнит его как запрос
 */
async function whereOf(f: PlacesFilter): Promise<{ where: Fragment }> {
  const parts: Fragment[] = [];

  if (f.region) {
    const paths = await regionPaths(f.region);
    if (!paths.length) return { where: sql`false` };
    const prefixes = paths.map((p) => `${p}/%`);
    parts.push(sql`(a.path = any(${paths}) or a.path like any(${prefixes}))`);
  }

  if (f.tags?.length) {
    // free — не тег в базе, а admission
    const wantFree = f.tags.includes('free');
    const rest = f.tags.filter((t) => t !== 'free');
    const free = sql`p.admission = 'free'`;
    if (f.tagsMatch === 'all') {
      if (rest.length) {
        parts.push(sql`(select count(*) from place_tags t where t.place_id = p.id and t.tag_key = any(${rest})) = ${rest.length}`);
      }
      if (wantFree) parts.push(free);
    } else {
      const anyTag = sql`exists (select 1 from place_tags t where t.place_id = p.id and t.tag_key = any(${rest}))`;
      parts.push(wantFree ? sql`(${anyTag} or ${free})` : anyTag);
    }
  }

  if (f.religions?.length) {
    parts.push(sql`exists (select 1 from place_tags t where t.place_id = p.id and t.tag_key = any(${f.religions}))`);
  }
  if (f.free) parts.push(sql`p.admission = 'free'`);
  if (f.minRating !== undefined) parts.push(sql`coalesce(${AVG}, 0) >= ${f.minRating}`);
  if (f.maxVisitTime !== undefined) parts.push(sql`coalesce(p.min_visit_minutes, 0) <= ${f.maxVisitTime}`);

  const q = f.search?.trim();
  if (q) {
    const pattern = likePattern(q);
    // Название и краткий текст на любом языке или название области места и её родителей (кроме страны).
    // Подходящие области — один маленький запрос заранее: подзапрос по областям на каждое место съедал почти всё время.
    // Тексты — через in (…): Postgres ищет по trgm-индексам один раз, а не для каждого места
    const areaPaths = (await sql<{ path: string }[]>`
      select distinct up.path from areas up join area_translations atr on atr.area_id = up.id
      where up.kind <> 'country' and atr.name ilike ${pattern}`).map((r) => r.path);
    const inArea = areaPaths.length
      ? sql`or a.path = any(${areaPaths}) or a.path like any(${areaPaths.map((path) => `${path}/%`)})`
      : sql``;
    parts.push(sql`(
      p.id in (select tr.place_id from place_translations tr
        where tr.name ilike ${pattern} or tr.short_description ilike ${pattern})
      ${inArea}
    )`);
  }

  if (f.excludeIds?.length) parts.push(sql`p.id <> all(${f.excludeIds})`);
  if (f.ids) parts.push(sql`p.id = any(${f.ids})`);
  if (f.near) {
    const { lat, lng, radiusKm } = f.near;
    parts.push(sql`ST_DWithin(p.location, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, ${radiusKm * 1000})`);
  }
  return { where: and(parts) };
}

function orderOf(f: PlacesFilter, sort?: PlacesSort): Fragment {
  // При равенстве — порядок id, чтобы страницы списка не перемешивались
  const byId = sql`p.id collate "C"`;
  if (sort === 'rating') return sql`${CONFIDENT_RATING} desc, p.rating_count desc, ${byId}`;
  if (sort === 'popular') return sql`p.rating_count desc, ${AVG} desc nulls last, ${byId}`;
  if (f.ids) return sql`array_position(${f.ids}::text[], p.id)`;
  // По умолчанию — от самых весомых мест к самым лёгким (places.weight, docs/recommendations.md)
  return sql`p.weight desc, ${byId}`;
}

/** id мест по фильтрам в порядке выдачи. Мест сотни-тысячи: список id лёгкий, тексты грузятся только для страницы */
export async function findPlaceIds(filters: PlacesFilter = {}, sort?: PlacesSort): Promise<string[]> {
  const { where } = await whereOf(filters);
  const rated = sort === 'rating' ? sql`and p.rating_count > 0` : sql``;
  const rows = await sql<{ id: string }[]>`
    select p.id from public_places p left join areas a on a.id = p.area_id
    where ${where} ${rated}
    order by ${orderOf(filters, sort)}`;
  return rows.map((r) => r.id);
}

/**
 * Места, которые онбординг предлагает оценить (docs/recommendations.md, раздел 2, вопрос 5): самые посещаемые
 * (place_visits), при равенстве — по весу. Без оценённых пользователем и закрытых. search — тот же поиск, что в списке
 */
export async function findOnboardingPlaceIds(userId: string, search?: string): Promise<string[]> {
  const { where } = await whereOf({ search });
  const rows = await sql<{ id: string }[]>`
    select p.id from public_places p left join areas a on a.id = p.area_id
    where ${where} and p.closed_source is null
      and not exists (select 1 from ratings r where r.place_id = p.id and r.user_id = ${userId})
    order by (select count(*) from place_visits v where v.place_id = p.id) desc, p.weight desc, p.id collate "C"
    limit (select onboarding_places from recommendation_config)`;
  return rows.map((r) => r.id);
}

/** Места по id в прежнем формате и в порядке ids */
export const loadPlaces = (ids: string[], shape: Shape) => loadLegacyPlaces(ids, shape);

/** Точки для карты: id, [lng, lat] и теги (по ним фронт выбирает цвет и размер точки) */
export async function getMapPoints(filters: PlacesFilter = {}): Promise<MapPoint[]> {
  const { where } = await whereOf(filters);
  const rows = await sql<{ id: string; lng: number; lat: number; tags: string[]; weight: number }[]>`
    select p.id, p.weight, ST_X(p.location::geometry) lng, ST_Y(p.location::geometry) lat,
      array(select t.tag_key from place_tags t join tags g on g.key = t.tag_key
            where t.place_id = p.id and g.group_key <> 'religion' order by g.group_key, g.sort)
        || case when p.admission = 'free' then array['free'] else array[]::text[] end tags
    from public_places p left join areas a on a.id = p.area_id
    where ${where}
    order by ${orderOf(filters)}`;
  return rows.map((r) => ({ id: r.id, lngLat: [r.lng, r.lat], tags: r.tags, weight: r.weight }));
}

/** Теги, которые можно поставить месту (подсказки в редакторе): справочник без религий и free */
export async function getAllTags(): Promise<string[]> {
  const rows = await sql<{ key: string }[]>`select key from tags where group_key <> 'religion' order by key`;
  return [...rows.map((r) => r.key), 'free'].sort();
}

/** id, slug и updatedAt опубликованных мест — для generateStaticParams и sitemap */
export async function getPlaceSlugs(): Promise<{ id: string; slug: string; updatedAt: string }[]> {
  const rows = await sql<{ id: string; slug: string; updatedAt: string }[]>`
    select id, slug, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') "updatedAt"
    from public_places order by id collate "C"`;
  return [...rows];
}

/** Место по slug; старый slug (после переименования или пробелы → дефисы) тоже находит — фронт редиректит на place.slug */
export async function getPlaceBySlug(slug: string, shape: Shape): Promise<Place | null> {
  const s = slug.toLowerCase();
  const [row] = await sql<{ id: string }[]>`
    select p.id from public_places p where p.slug = ${s}
    union all
    select h.place_id from place_slug_history h join public_places p on p.id = h.place_id where h.old_slug = ${s}
    limit 1`;
  return row ? loadLegacyPlace(row.id, shape) : null;
}

/** Опубликованное место по id; null — нет или скрыто */
export async function getPlaceById(id: string, shape: Shape = { view: 'full' }): Promise<Place | null> {
  const [row] = await sql`select 1 from public_places where id = ${id}`;
  return row ? loadLegacyPlace(id, shape) : null;
}

/** Создать место (админка). Ошибка во входе — PlaceWriteError */
export async function createPlace(fields: Record<string, unknown>): Promise<Place> {
  const id = newPlaceId();
  await sql.begin((tx) => writeLegacyPlace(tx, id, fields, { create: true }));
  return (await loadLegacyPlace(id))!;
}

/** Изменить поля места (админка). Нет места — PlaceWriteError 404 */
export async function updatePlace(id: string, fields: Record<string, unknown>): Promise<Place> {
  await sql.begin((tx) => writeLegacyPlace(tx, id, fields, { create: false }));
  return (await loadLegacyPlace(id))!;
}

/** Разбор веса места по частям (place_weight_parts в базе); null — места нет */
export async function getPlaceWeight(id: string): Promise<PlaceWeight | null> {
  const [row] = await sql<{ parts: PlaceWeight | null }[]>`select place_weight_parts(${id}) parts`;
  return row?.parts ?? null;
}

/**
 * Убрать место из выдачи. Строка остаётся скрытой: оценки и посещения нужны рекомендациям,
 * а адрес страницы не займёт другое место по ошибке. false — места нет
 */
export async function deletePlace(id: string): Promise<boolean> {
  const rows = await sql`update places set status = 'hidden' where id = ${id} and status <> 'hidden' returning id`;
  return rows.length > 0;
}
