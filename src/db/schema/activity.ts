// Что пользователь делает с местом: оценка, «был здесь», избранное. Каждое — своя таблица «пользователь × место»
import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAt, updatedAt } from './common';
import { places } from './places';
import { users } from './users';

/** Оценка 1–10. Триггер ratings_aggregate в той же транзакции ведёт счётчики места и пользователя */
export const ratings = pgTable(
  'ratings',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    score: smallint('score').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.placeId] }),
    check('ratings_score_check', sql`${t.score} between 1 and 10`),
    index('ratings_place_idx').on(t.placeId),
  ],
);

export const VISIT_SOURCES = ['rating', 'manual', 'geo'] as const;

/** «Был здесь» — факт, а не мнение: из оценки, вручную или по геолокации */
export const placeVisits = pgTable(
  'place_visits',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    source: text('source', { enum: VISIT_SOURCES }).notNull(),
    visitedAt: timestamp('visited_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.placeId] }),
    check('place_visits_source_check', sql`${t.source} in ('rating','manual','geo')`),
  ],
);

/** Избранное (бывший вишлист) */
export const favorites = pgTable(
  'favorites',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.placeId] })],
);
