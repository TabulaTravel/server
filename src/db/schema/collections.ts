// Коллекции (редакционные подборки и личные списки) и группы коллекций на главной
import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { CONTENT_STATUSES, createdAt, inList, md5Of, updatedAt, uuidPk } from './common';
import { media } from './media';
import { places } from './places';
import { locales } from './reference';
import { users } from './users';

export const collections = pgTable(
  'collections',
  {
    id: uuidPk(),
    /** Нынешние id (beaches, Hd4Pq…) становятся slug: ссылки не ломаются */
    slug: text('slug').notNull().unique(),
    kind: text('kind', { enum: ['editorial', 'personal'] }).notNull(),
    status: text('status', { enum: CONTENT_STATUSES }).notNull(),
    /** Владелец личного списка */
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'restrict' }),
    /** Кто создал редакционную; null — сид или неизвестно */
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    coverMediaId: uuid('cover_media_id').references(() => media.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('collections_kind_check', sql`${t.kind} in ('editorial','personal')`),
    check('collections_status_check', sql`${t.status} in ${inList(CONTENT_STATUSES)}`),
    check('collections_owner_check', sql`${t.kind} = 'editorial' or ${t.ownerId} is not null`),
    index('collections_owner_idx').on(t.ownerId),
  ],
);

export const collectionTranslations = pgTable(
  'collection_translations',
  {
    collectionId: uuid('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    title: text('title').notNull(),
    shortDescription: text('short_description'),
    description: text('description'),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('title', 'short_description', 'description')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.locale] })],
);

export const collectionPlaces = pgTable(
  'collection_places',
  {
    collectionId: uuid('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.placeId] }), index('collection_places_place_idx').on(t.placeId)],
);

export const collectionGroups = pgTable(
  'collection_groups',
  {
    id: uuidPk(),
    slug: text('slug').notNull().unique(),
    status: text('status', { enum: CONTENT_STATUSES }).notNull(),
    /** Порядок на главной */
    position: smallint('position').notNull().default(0),
    coverMediaId: uuid('cover_media_id').references(() => media.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('collection_groups_status_check', sql`${t.status} in ${inList(CONTENT_STATUSES)}`)],
);

export const collectionGroupTranslations = pgTable(
  'collection_group_translations',
  {
    groupId: uuid('group_id').notNull().references(() => collectionGroups.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    title: text('title').notNull(),
    description: text('description'),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('title', 'description')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.locale] })],
);

export const collectionGroupItems = pgTable(
  'collection_group_items',
  {
    groupId: uuid('group_id').notNull().references(() => collectionGroups.id, { onDelete: 'cascade' }),
    collectionId: uuid('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.collectionId] })],
);
