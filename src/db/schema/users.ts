// Пользователи, роли, премиум. Строка пользователя не удаляется никогда: удаление аккаунта её обезличивает
// (status = 'deleted'), поэтому все ссылки на users — on delete restrict. См. docs/postgres-architecture.md, 5b
import { sql } from 'drizzle-orm';
import {
  boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, inList, updatedAt, uuidPk } from './common';
import { locales } from './reference';

export const USER_STATUSES = ['active', 'banned', 'deleted'] as const;
export const USER_ROLES = ['guide', 'moderator', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const users = pgTable(
  'users',
  {
    id: uuidPk(),
    /** Связь с Firebase Auth; null у удалённых */
    firebaseUid: text('firebase_uid').unique(),
    /** Только из токена, обновляется при входе; null у удалённых */
    email: text('email'),
    emailVerified: boolean('email_verified').notNull().default(false),
    firstName: text('first_name'),
    lastName: text('last_name'),
    avatarUrl: text('avatar_url'),
    locale: text('locale').notNull().default('en').references(() => locales.code),
    colorTheme: text('color_theme', { enum: ['light', 'dark'] }).notNull().default('light'),
    status: text('status', { enum: USER_STATUSES }).notNull().default('active'),
    // Ведёт триггер по ratings: средняя и разброс оценок пользователя без пересчёта (для рекомендаций)
    ratingCount: integer('rating_count').notNull().default(0),
    ratingSum: integer('rating_sum').notNull().default(0),
    ratingSumsq: integer('rating_sumsq').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  },
  (t) => [
    check('users_color_theme_check', sql`${t.colorTheme} in ('light','dark')`),
    check('users_status_check', sql`${t.status} in ${inList(USER_STATUSES)}`),
    check('users_uid_check', sql`${t.status} = 'deleted' or ${t.firebaseUid} is not null`),
  ],
);

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id').notNull(),
    role: text('role', { enum: USER_ROLES }).notNull(),
    grantedBy: uuid('granted_by'),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.role] }),
    foreignKey({ columns: [t.userId], foreignColumns: [users.id] }).onDelete('restrict'),
    foreignKey({ columns: [t.grantedBy], foreignColumns: [users.id] }).onDelete('restrict'),
    check('user_roles_role_check', sql`${t.role} in ${inList(USER_ROLES)}`),
  ],
);

/** Премиум: с какого по какое и откуда. «Премиум сейчас» = starts_at <= now() < coalesce(ends_at, 'infinity') */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuidPk(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    plan: text('plan').notNull(),
    source: text('source', { enum: ['manual', 'store', 'web'] }).notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** null — бессрочно */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check('subscriptions_source_check', sql`${t.source} in ('manual','store','web')`),
    index('subscriptions_user_idx').on(t.userId),
  ],
);
