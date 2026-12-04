// Фото и аудио: одна таблица на места, коллекции, позже маршруты. Автор и лицензия хранятся один раз
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { CONTENT_STATUSES, createdAt, inList, uuidPk } from './common';
import { places } from './places';
import { users } from './users';

export const STORAGE_STATUSES = ['external', 'copied', 'broken'] as const;

export const media = pgTable(
  'media',
  {
    id: uuidPk(),
    kind: text('kind', { enum: ['photo', 'audio'] }).notNull().default('photo'),
    /** Откуда взято (Commons, israel-in-photos). Пока файл не скопирован к себе — показываем по нему */
    sourceUrl: text('source_url'),
    /** Путь в нашем хранилище (server #51); пусто, пока файл не перенесён */
    storageKey: text('storage_key').unique(),
    /** external — показываем source_url; copied — из хранилища; broken — исходник умер, копии нет */
    storageStatus: text('storage_status', { enum: STORAGE_STATUSES }).notNull().default('external'),
    mime: text('mime'),
    sizeBytes: integer('size_bytes'),
    /** Заполняется при копировании, ловит дубли */
    sha256: text('sha256'),
    author: text('author'),
    license: text('license'),
    sourcePage: text('source_page'),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'restrict' }),
    width: integer('width'),
    height: integer('height'),
    durationSec: integer('duration_sec'),
    status: text('status', { enum: CONTENT_STATUSES }).notNull().default('published'),
    createdAt: createdAt(),
  },
  (t) => [
    check('media_kind_check', sql`${t.kind} in ('photo','audio')`),
    check('media_storage_status_check', sql`${t.storageStatus} in ${inList(STORAGE_STATUSES)}`),
    check('media_status_check', sql`${t.status} in ${inList(CONTENT_STATUSES)}`),
    check('media_location_check', sql`${t.sourceUrl} is not null or ${t.storageKey} is not null`),
    check('media_copied_check', sql`${t.storageStatus} <> 'copied' or ${t.storageKey} is not null`),
    index('media_source_url_idx').on(t.sourceUrl),
  ],
);

/** Фото места по порядку */
export const placeMedia = pgTable(
  'place_media',
  {
    placeId: text('place_id').notNull().references(() => places.id, { onDelete: 'cascade' }),
    mediaId: uuid('media_id').notNull().references(() => media.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    /** Подпись фото у этого места (сейчас на английском, как было в Firestore) */
    caption: text('caption'),
  },
  (t) => [primaryKey({ columns: [t.placeId, t.mediaId] }), index('place_media_order_idx').on(t.placeId, t.position)],
);
