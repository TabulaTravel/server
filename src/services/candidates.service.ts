// Кандидаты пайплайна в place_candidates. Этапы (stages) — jsonb как в Firestore; карточки модерации и публикация
// работают с документом в прежнем виде (docOf), публикация раскладывает место по таблицам через writeLegacyPlace
import { sql } from '../db/client';
import { PlaceWriteError, writeLegacyPlace } from '../db/legacy/write';
import { LOCALES, LocalizedText, Place } from '../types';

type Doc = Record<string, any>;
// Вкладки админки: «На модерации» (английский текст), «Готово к переводу» (одобрены, ждут перевода)
// и «Финальная проверка» (с переводами)
export const MODERATION_STATUSES = ['moderation', 'ready_for_translation', 'translated'] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];
// Куда можно перейти и откуда. Те же правила в tools/place-pipeline/review-server.mjs.
// Из translated место уходит публикацией: publishCandidate, статус published.
export const MODERATION_MOVES: Record<string, string[]> = {
  moderation: ['ready_for_translation'],
  ready_for_translation: ['moderation'],
  rejected_admin: ['moderation', 'ready_for_translation', 'translated'],
};

// Языки перевода: всё, кроме английского, он берётся из write и factcheck.
// Формат stages.translate.languages[lang]: { placeName, shortDescription, extendedDescription }.
const TRANSLATED_LOCALES = LOCALES.filter((l) => l !== 'en');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// season из этапа тегов: cool — октябрь–апрель, warm — май–октябрь, all — весь год
const SEASON_MONTHS: Record<string, number[]> = {
  all: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  cool: [0, 1, 2, 3, 9, 10, 11],
  warm: [4, 5, 6, 7, 8, 9],
};

/** Карточка места для вкладок модерации. Те же поля, что отдаёт локальный review-server. */
function toModerationCard(id: string, d: Doc) {
  const { value, photos, factcheck, write, tags, collections, validate, verify, territory, translate } = d.stages;
  return {
    id,
    status: d.status,
    kind: d.kind,
    tier: d.tier,
    region: d.region,
    coordinates: d.coordinates,
    placeName: write.placeName,
    shortDescription: factcheck.shortDescription,
    extendedDescription: factcheck.extendedDescription,
    photos: (photos.selected || []).map((p: any) => ({
      file: p.file,
      url: p.url,
      artist: p.artist,
      license: p.license,
      sourcePage: p.sourcePage ?? null,
    })),
    tags: tags.tags,
    minVisitTime: tags.minVisitTime,
    season: tags.season,
    religions: tags.religions ?? [],
    removeKidsFriendly: !!tags.removeKidsFriendly,
    collections: collections.suggestions,
    flags: validate.flags,
    problems: validate.problems,
    words: validate.words,
    verifyReason: verify.reason ?? null,
    pointCheck: verify.pointCheck ?? null,
    valueReason: value.reason,
    factcheckVerdict: factcheck.verdict,
    editorNotes: factcheck.editorNotes ?? '',
    territory: territory.territory,
    zone: territory.zone,
    closure: d.closure ?? null,
    website: d.website ?? null,
    googleMapsLink: googleMapsLinkOf({ ...d, id }),
    translations: translate?.languages ?? null,
    translateProblems: translate?.problems ?? [],
    sources: d.sources.map((s: any) => ({ source: s.source, url: s.url })),
  };
}

export const MODERATION_PAGE_MAX = 100;

/** Строка place_candidates → документ кандидата в прежнем виде (coordinates [lat, lng], поля extra на верхнем уровне) */
const CANDIDATE_COLUMNS = sql`
  id, status, kind, tier, batch, stage, source_key, region, name, sources, stages, website, wikidata, closure, extra,
  ST_Y(location::geometry) lat, ST_X(location::geometry) lng`;

function docOf(r: Doc): Doc {
  return {
    ...(r.extra ?? {}),
    id: r.id, status: r.status, kind: r.kind, tier: r.tier, batch: r.batch, stage: r.stage, sourceKey: r.source_key,
    region: r.region, coordinates: r.lat === null ? null : [r.lat, r.lng], name: r.name, sources: r.sources ?? [],
    stages: r.stages ?? {}, website: r.website, wikidata: r.wikidata, closure: r.closure,
  };
}

/**
 * Страница мест с данным статусом, по порядку id. after — id последнего места прошлой страницы.
 * nextCursor равен null, если дальше мест нет.
 */
export async function getModerationCandidates(status: ModerationStatus, limit: number, after?: string) {
  const [rows, [{ total }]] = await Promise.all([
    sql<Doc[]>`
      select ${CANDIDATE_COLUMNS} from place_candidates
      where status = ${status} ${after ? sql`and id collate "C" > ${after}` : sql``}
      order by id collate "C" limit ${limit + 1}`,
    sql<{ total: number }[]>`select count(*)::int total from place_candidates where status = ${status}`,
  ]);
  const page = rows.slice(0, limit);
  return {
    data: page.map((r) => toModerationCard(r.id, docOf(r))),
    total,
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

/** Меняет статус кандидата. false, если текущий статус не позволяет такой переход. */
export async function moveCandidate(id: string, to: string) {
  // Проверка и запись одним запросом: одновременный переход другим админом не проскочит
  const rows = await sql`
    update place_candidates set status = ${to} where id = ${id} and status = any(${MODERATION_MOVES[to]}) returning id`;
  return rows.length > 0;
}

/** Ошибка публикации, которую стоит показать админу: нет перевода, статус уже другой и т. п. */
export class PublishError extends Error {
  constructor(message: string, public status = 409) {
    super(message);
  }
}

/**
 * Ссылка на место в Google Maps. Поиск по названию (Maps URLs API): если Google узнаёт место, открывается его страница,
 * иначе список результатов. Лучше всего узнаётся название из источника на иврите (Tiuli пишет и город: «חוף סירונית טבריה»).
 * У точек OSM без своего имени название придумал писатель («Grill area near…»), такой страницы в Google нет: остаются координаты.
 * Те же правила в tools/place-pipeline/review-server.mjs.
 */
export function googleMapsLinkOf(d: Doc) {
  const [lat, lng] = d.coordinates;
  const ownName = d.name?.he?.trim() || d.name?.en?.trim();
  const name = ownName || (d.id?.startsWith?.('osm-') ? '' : d.stages?.write?.placeName?.he || d.stages?.write?.placeName?.en);
  return name
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name)}`
    : `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

const commonsPage = (file: string) => `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/ /g, '_'))}`;

/**
 * Собирает документ места в формате коллекции places из кандидата с готовым переводом.
 * Расписания, цен и телефона пайплайн пока не собирает: они пустые, админ дополнит их на странице места.
 */
export function buildPlace(d: Doc): Omit<Place, 'id' | 'slug' | 'number'> {
  const { write, factcheck, photos, tags, translate } = d.stages;
  const languages = translate?.languages ?? {};
  const missing = TRANSLATED_LOCALES.filter((l) => {
    const t = languages[l];
    return !t?.placeName?.trim() || !t?.shortDescription?.trim() || !t?.extendedDescription?.trim();
  });
  if (missing.length) throw new PublishError(`Нет перевода: ${missing.join(', ')}`);

  const text = (en: string, field: 'placeName' | 'shortDescription' | 'extendedDescription') =>
    ({ en, ...Object.fromEntries(TRANSLATED_LOCALES.map((l) => [l, languages[l][field].trim()])) }) as LocalizedText;
  const placeName = text(write.placeName.en, 'placeName');

  const placeTags: string[] = [...new Set<string>(tags.tags)].filter((t) => !(tags.removeKidsFriendly && t === 'kidsFriendly'));
  const months = SEASON_MONTHS[tags.season] ?? SEASON_MONTHS.all;
  const [lat, lng] = d.coordinates;

  return {
    placeName,
    shortDescription: text(factcheck.shortDescription, 'shortDescription'),
    extendedDescription: text(factcheck.extendedDescription, 'extendedDescription'),
    photos: (photos.selected || []).map((p: any) => ({
      photoName: placeName.en,
      photoWay: p.url,
      author: p.artist ?? null,
      license: p.license ?? null,
      sourcePage: p.sourcePage ?? (p.file ? commonsPage(p.file) : null),
    })),
    tags: placeTags,
    religions: tags.religions ?? [],
    schedule: null,
    ticketPrice: null,
    contact: { phone: null, website: d.website ?? null },
    region: d.region,
    coordinates: [lat, lng],
    googleMapsLink: googleMapsLinkOf(d),
    minVisitTime: tags.minVisitTime,
    favoriteMonths: Object.fromEntries(MONTHS.map((m, i) => [m, months.includes(i)])),
    ...(d.closure ? { closure: d.closure } : {}),
  };
}

/**
 * Публикует кандидата: место с тем же id по таблицам, место в выбранных коллекциях,
 * кандидат получает status: published. Всё в одной транзакции.
 * collectionIds — коллекции (прежние id = slug), которые админ подтвердил из предложенных.
 */
export async function publishCandidate(id: string, collectionIds: string[]) {
  try {
    return await sql.begin(async (tx) => {
      const [row] = await tx<Doc[]>`select ${CANDIDATE_COLUMNS} from place_candidates where id = ${id} for update`;
      if (!row) throw new PublishError('Кандидат не найден', 404);
      const d = docOf(row);
      if (d.status !== 'translated') throw new PublishError(`Статус места уже ${d.status}`);
      const [existing] = await tx`select 1 from places where id = ${id}`;
      if (existing) throw new PublishError('Место с таким id уже есть');

      const suggested = new Set((d.stages.collections?.suggestions ?? []).map((s: any) => s.collectionId));
      const unknown = collectionIds.filter((c) => !suggested.has(c));
      if (unknown.length) throw new PublishError(`Эти коллекции не предлагались: ${unknown.join(', ')}`, 400);
      const found = await tx<{ id: string; slug: string }[]>`select id, slug from collections where slug = any(${collectionIds})`;
      const absent = collectionIds.filter((c) => !found.some((f) => f.slug === c));
      if (absent.length) throw new PublishError(`Коллекций нет в базе: ${absent.join(', ')}`);

      // tier пайплайна переносится на место; без него writeLegacyPlace поставит M
      const place = { ...buildPlace(d), ...(['S', 'M', 'L'].includes(d.tier) ? { tier: d.tier } : {}) };
      // id кандидата tiuli-…/osm-… — значит, место из импорта
      await writeLegacyPlace(tx, id, place, { create: true, origin: 'import' });
      for (const c of found) {
        await tx`
          insert into collection_places (collection_id, place_id, position)
          select ${c.id}, ${id}, coalesce(max(position) + 1, 0) from collection_places where collection_id = ${c.id}
          on conflict do nothing`;
      }
      await tx`
        update place_candidates set status = 'published', published_place_id = ${id},
          extra = coalesce(extra, '{}') || ${JSON.stringify({ publishedAt: new Date().toISOString(), publishedCollections: collectionIds })}::jsonb
        where id = ${id}`;
      const [{ number }] = await tx<{ number: number }[]>`select number from places where id = ${id}`;
      return { id, number, placeName: place.placeName, collections: collectionIds };
    });
  } catch (err) {
    // Занятый адрес страницы, неверные поля — показать админу как ошибку публикации
    if (err instanceof PlaceWriteError) throw new PublishError(err.message, err.status);
    throw err;
  }
}
