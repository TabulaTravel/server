// Справочники: языки, области (страна → регион → город → район), группы тегов и теги
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, foreignKey, index, pgTable, primaryKey, smallint, text, unique, uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, geographyMultiPolygon, inList, md5Of, updatedAt } from './common';
import { users } from './users';

export const locales = pgTable('locales', {
  code: text('code').primaryKey(),
  /** Название языка на нём самом: «Русский», «עברית» */
  name: text('name').notNull(),
  /** Перевод на этот язык обязателен для публикации */
  isRequired: boolean('is_required').notNull().default(false),
  sort: smallint('sort').notNull().default(0),
});

/**
 * zone — группа регионов для фильтра (Север, Центр, Юг…), своих границ не рисуем: объединение регионов.
 * Регион может лежать прямо под страной, без группы (Иерусалим, Мёртвое море, Иудея и Самария)
 */
export const AREA_KINDS = ['country', 'zone', 'region', 'city', 'district'] as const;

export const areas = pgTable(
  'areas',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    parentId: bigint('parent_id', { mode: 'number' }),
    kind: text('kind', { enum: AREA_KINDS }).notNull(),
    slug: text('slug').notNull().unique(),
    /** Цепочка slug от страны: 'il/haifa'. Ставит триггер по parent_id; фильтр «всё в регионе» — по префиксу */
    path: text('path').notNull().default(''),
    /** Границы; у страны — объединение регионов. Нужны, чтобы место само получало область по координатам */
    boundary: geographyMultiPolygon('boundary'),
    /** Часовой пояс — у страны: «открыто сейчас», календарь праздников */
    timezone: text('timezone'),
    sort: smallint('sort').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id] }).onDelete('restrict'),
    check('areas_kind_check', sql`${t.kind} in ${inList(AREA_KINDS)}`),
    check('areas_parent_check', sql`(${t.kind} = 'country') = (${t.parentId} is null)`),
    index('areas_boundary_idx').using('gist', t.boundary),
    index('areas_path_idx').using('btree', t.path.op('text_pattern_ops')),
  ],
);

export const areaTranslations = pgTable(
  'area_translations',
  {
    areaId: bigint('area_id', { mode: 'number' }).notNull().references(() => areas.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    name: text('name').notNull(),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('name')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.areaId, t.locale] })],
);

export const tagGroups = pgTable('tag_groups', {
  /** category, amenity, access, religion, designation, feature */
  key: text('key').primaryKey(),
  sort: smallint('sort').notNull().default(0),
});

export const tagGroupTranslations = pgTable(
  'tag_group_translations',
  {
    groupKey: text('group_key').notNull().references(() => tagGroups.key, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    label: text('label').notNull(),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('label')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.groupKey, t.locale] })],
);

export const tags = pgTable(
  'tags',
  {
    key: text('key').primaryKey(),
    groupKey: text('group_key').notNull().references(() => tagGroups.key),
    /** Имя иконки из набора фронта (react-icons). null — общая иконка */
    icon: text('icon'),
    /** Цвет точки на карте — для тегов группы category */
    color: text('color'),
    sort: smallint('sort').notNull().default(0),
    /** Выключенный тег не показывается и не ставится, но у мест остаётся. Удалять теги нельзя */
    isActive: boolean('is_active').notNull().default(true),
    /** Когда ставить тег: подсказка для пайплайна и ИИ-ревью */
    aiHint: text('ai_hint'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // для составного ключа places(category, 'category') → tags(key, group_key)
  (t) => [unique('tags_key_group_unique').on(t.key, t.groupKey)],
);

export const tagTranslations = pgTable(
  'tag_translations',
  {
    tagKey: text('tag_key').notNull().references(() => tags.key, { onDelete: 'cascade' }),
    locale: text('locale').notNull().references(() => locales.code),
    label: text('label').notNull(),
    description: text('description'),
    contentHash: text('content_hash').notNull().generatedAlwaysAs(md5Of('label', 'description')),
    sourceHash: text('source_hash'),
  },
  (t) => [primaryKey({ columns: [t.tagKey, t.locale] })],
);
