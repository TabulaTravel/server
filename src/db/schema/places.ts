// Места и всё, чего у места много: переводы, теги, цены, часы, старые адреса
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, foreignKey, index, integer, numeric, pgTable, primaryKey, real, smallint,
  jsonb, text, time, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { CONTENT_STATUSES, createdAt, geographyPoint, inList, md5Of, updatedAt } from './common';
import { areas, locales, tags } from './reference';
import { users } from './users';

/** Откуда место: команда, импорт пайплайном, гид, пользователь */
export const CONTENT_ORIGINS = ['team', 'import', 'guide', 'user'] as const;
export const ADMISSIONS = ['free', 'paid', 'unknown'] as const;
export const PRICE_AUDIENCES = ['adult', 'child', 'student', 'senior'] as const;
export const HOURS_SEASONS = ['all', 'summer', 'winter'] as const;

export const places = pgTable(
  'places',
  {
    /** Текущие id сохраняем: они в ссылках, у кандидатов, в коллекциях */
    id: text('id').primaryKey(),
    /** Номер места. by default, а не always: перенос вставляет нынешние номера */
    number: integer('number').notNull().unique().generatedByDefaultAsIdentity(),
    slug: text('slug').notNull().unique(),
    status: text('status', { enum: CONTENT_STATUSES }).notNull(),
    origin: text('origin', { enum: CONTENT_ORIGINS }).notNull(),
    /** Кто предложил (для user/guide); у мест команды и пайплайна — null */
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'restrict' }),
    /** Самая мелкая область, в которую попала точка. Ставит триггер places_set_area, руками не пишется */
    areaId: bigint('area_id', { mode: 'number' }).references(() => areas.id, { onDelete: 'restrict' }),
    location: geographyPoint('location').notNull(),
    /** Главная категория — цвет и иконка точки на карте. Только тег из группы category; null — «другое» */
    category: text('category'),
    categoryGroup: text('category_group').notNull().generatedAlwaysAs(sql`'category'`),
    minVisitMinutes: smallint('min_visit_minutes'),
    /** Лучшие месяцы, 1–12 */
    bestMonths: smallint('best_months').array().notNull().default(sql`'{}'`),
    admission: text('admission', { enum: ADMISSIONS }).notNull().default('unknown'),
    phone: text('phone'),
    email: text('email'),
    website: text('website'),
    /** Только если задан вручную, иначе ссылку строит API */
    googleMapsUrl: text('google_maps_url'),
    /** Не пусто — «закрыто на неопределённый срок»: откуда известно и когда проверяли */
    closedSource: text('closed_source'),
    closedCheckedAt: date('closed_checked_at'),
    /** skip — проверять нечего (гора, дикий пляж), data-pipeline #40 */
    aiReview: text('ai_review', { enum: ['auto', 'skip'] }).notNull().default('auto'),
    aiReviewReason: text('ai_review_reason'),
    /** Последняя проверка цен, часов, закрытия */
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    // Ведёт триггер по ratings — разойтись с оценками не могут
    ratingCount: integer('rating_count').notNull().default(0),
    ratingSum: integer('rating_sum').notNull().default(0),
    /** Значимость из этапа value пайплайна */
    tier: text('tier', { enum: ['S', 'M', 'L'] }),
    /** Вычисляемая ценность места (webclient #59, #62): порядок списков, вес точки. Считает задача, не триггер */
    weight: real('weight').notNull().default(0),
    /** Версия для правок: update ... where version = $прочитанная, иначе правку затёрли бы */
    version: integer('version').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: createdAt(),
    /** Меняется только при правке содержимого, не при новой оценке (lastmod в sitemap) */
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({ name: 'places_category_fk', columns: [t.category, t.categoryGroup], foreignColumns: [tags.key, tags.groupKey] }),
    check('places_status_check', sql`${t.status} in ${inList(CONTENT_STATUSES)}`),
    check('places_origin_check', sql`${t.origin} in ${inList(CONTENT_ORIGINS)}`),
    check('places_admission_check', sql`${t.admission} in ${inList(ADMISSIONS)}`),
    check('places_ai_review_check', sql`${t.aiReview} in ('auto','skip')`),
    check('places_tier_check', sql`${t.tier} in ('S','M','L')`),
    check('places_min_visit_check', sql`${t.minVisitMinutes} > 0`),
    check('places_best_months_check', sql`${t.bestMonths} <@ '{1,2,3,4,5,6,7,8,9,10,11,12}'::smallint[]`),
    check('places_rating_check', sql`${t.ratingCount} >= 0 and ${t.ratingSum} >= ${t.ratingCount}`),
    index('places_location_idx').using('gist', t.location),
    index('places_status_area_idx').on(t.status, t.areaId),
    index('places_category_idx').on(t.category),
  ],
);

export const placeTranslations = pgTable(
  'place_translations',
  {
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    name: text('name').notNull(),
    shortDescription: text('short_description').notNull(),
    description: text('description').notNull(),
    /** Переведено машиной, человек не проверял */
    isMachine: boolean('is_machine').notNull().default(true),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('name', 'short_description', 'description')),
    /** content_hash английской строки, с которой сделан перевод; у 'en' — null. Не совпадает — перевод устарел */
    sourceHash: text('source_hash'),
  },
  (t) => [
    primaryKey({ columns: [t.placeId, t.locale] }),
    index('place_translations_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
    index('place_translations_short_trgm_idx').using('gin', t.shortDescription.op('gin_trgm_ops')),
  ],
);

export const placeTags = pgTable(
  'place_tags',
  {
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    tagKey: text('tag_key').notNull().references(() => tags.key, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.placeId, t.tagKey] }), index('place_tags_tag_idx').on(t.tagKey, t.placeId)],
);

/** Цены — только у мест с admission = 'paid' */
export const placePrices = pgTable(
  'place_prices',
  {
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    audience: text('audience', { enum: PRICE_AUDIENCES }).notNull(),
    amount: numeric('amount', { precision: 8, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('ILS'),
  },
  (t) => [
    primaryKey({ columns: [t.placeId, t.audience] }),
    check('place_prices_audience_check', sql`${t.audience} in ${inList(PRICE_AUDIENCES)}`),
    check('place_prices_amount_check', sql`${t.amount} >= 0`),
    check('place_prices_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * Часы работы: строка = сезон × дни недели × время. closes < opens — работает после полуночи.
 * holiday_eve — строка для кануна праздника (календарь праздников — server #57)
 */
export const placeHours = pgTable(
  'place_hours',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    season: text('season', { enum: HOURS_SEASONS }).notNull().default('all'),
    /** Дни недели 0–6 (вс–сб) */
    days: smallint('days').array().notNull(),
    holidayEve: boolean('holiday_eve').notNull().default(false),
    opens: time('opens').notNull(),
    closes: time('closes').notNull(),
  },
  (t) => [
    check('place_hours_season_check', sql`${t.season} in ${inList(HOURS_SEASONS)}`),
    check('place_hours_days_check', sql`cardinality(${t.days}) > 0 and ${t.days} <@ '{0,1,2,3,4,5,6}'::smallint[]`),
    index('place_hours_place_idx').on(t.placeId),
  ],
);

export const placeHoursNotes = pgTable(
  'place_hours_notes',
  {
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    note: text('note').notNull(),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('note')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.placeId, t.locale] })],
);

/** Старые адреса страниц → 301 на нынешний. Пишет триггер при смене slug */
export const placeSlugHistory = pgTable('place_slug_history', {
  oldSlug: text('old_slug').primaryKey(),
  placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

/**
 * Коэффициенты веса места (одна строка). Вес считает SQL-функция compute_place_weight (drizzle/0006),
 * правка строки пересчитывает вес всех мест. Формула — docs/recommendations.md, раздел 1
 */
export const placeWeightConfig = pgTable(
  'place_weight_config',
  {
    id: boolean('id').primaryKey().default(true),
    shareCategory: real('share_category').notNull().default(0.3),
    shareRatings: real('share_ratings').notNull().default(0.3),
    shareTier: real('share_tier').notNull().default(0.25),
    sharePhotos: real('share_photos').notNull().default(0.15),
    /** Уверенность в оценках: n / (n + K) */
    ratingsK: real('ratings_k').notNull().default(3),
    /** Балл категории или тега (unesco) 0..1; место берёт максимум по своим */
    categoryScores: jsonb('category_scores')
      .$type<Record<string, number>>()
      .notNull()
      .default({ nationalPark: 1, unesco: 1, historical: 0.8, beach: 0.6, view: 0.6, hiking: 0.5, camping: 0.4 }),
    tierScores: jsonb('tier_scores').$type<Record<string, number>>().notNull().default({ S: 0.3, M: 0.6, L: 1 }),
    /** tier пайплайна — масштаб истории места: S смотровые, пикник, кемпинг; M место с историей; L крупная история */
    /** Пустой tier считается таким */
    tierDefault: text('tier_default').notNull().default('M'),
    /** С этого числа фото — 1.0, меньше (но не 0) — 0.5 */
    photosFull: smallint('photos_full').notNull().default(3),
    updatedAt: updatedAt(),
  },
  (t) => [check('place_weight_config_single_row', sql`${t.id}`)],
);
