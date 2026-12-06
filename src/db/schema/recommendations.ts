// Рекомендации: ответы онбординга и настройки. Решения — docs/recommendations.md, разделы 2–4
import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAt, inList, updatedAt } from './common';
import { users } from './users';

/** С кем путешествует (вопрос 2). solo и couple буста не дают — ответ всё равно храним */
export const COMPANIONS = ['solo', 'couple', 'kids', 'dog', 'accessible'] as const;
export type Companion = (typeof COMPANIONS)[number];

/** Как передвигается (вопрос 4). car буста не даёт */
export const TRANSPORTS = ['car', 'public'] as const;
export type Transport = (typeof TRANSPORTS)[number];

/** SQL-массив text[] для check: ARRAY['a','b']::text[] */
const textArray = (values: readonly string[]) =>
  sql.raw(`ARRAY[${values.map((v) => `'${v}'`).join(',')}]::text[]`);

/**
 * Ответы онбординга на вопросы 1–4; строка появляется, когда пользователь прошёл или пропустил вопросы.
 * categories и religions — ключи тегов групп category и religion (проверяет API: массив не ссылается на tags).
 * Пустой массив — «пропустил» или «ни с какими»: буста нет в обоих случаях.
 * Удаление аккаунта удаляет строку (#39)
 */
export const userInterests = pgTable(
  'user_interests',
  {
    userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'restrict' }),
    categories: text('categories').array().notNull().default(sql`'{}'`),
    companions: text('companions').array().notNull().default(sql`'{}'`),
    religions: text('religions').array().notNull().default(sql`'{}'`),
    /** null — не ответил */
    transport: text('transport', { enum: TRANSPORTS }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('user_interests_companions_check', sql`${t.companions} <@ ${textArray(COMPANIONS)}`),
    check('user_interests_transport_check', sql`${t.transport} in ${inList(TRANSPORTS)}`),
  ],
);

/** Настройки рекомендаций (одна строка), как place_weight_config для веса */
export const recommendationConfig = pgTable(
  'recommendation_config',
  {
    id: boolean('id').primaryKey().default(true),
    /** Онбординг показывается, пока у пользователя меньше оценок (соулмейту нужно 5 общих мест, 10 — с запасом) */
    onboardingMinRatings: smallint('onboarding_min_ratings').notNull().default(10),
    /** Сколько самых посещаемых мест предлагать оценить */
    onboardingPlaces: smallint('onboarding_places').notNull().default(20),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('recommendation_config_single_row', sql`${t.id}`)],
);
