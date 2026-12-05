// Рабочие данные пайплайна и журнал действий модераторов и админов
import { bigint, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, geographyPoint, updatedAt } from './common';
import { places } from './places';
import { users } from './users';

/**
 * Кандидаты пайплайна. Рабочая область, а не продуктовая сущность: этапы меняются часто, поэтому jsonb.
 * Пайплайн пишет сюда только через API бэкенда. Публикация раскладывает кандидата по таблицам мест
 */
export const placeCandidates = pgTable(
  'place_candidates',
  {
    id: text('id').primaryKey(),
    status: text('status'),
    kind: text('kind'),
    tier: text('tier'),
    batch: text('batch'),
    stage: text('stage'),
    sourceKey: text('source_key'),
    region: text('region'),
    location: geographyPoint('location'),
    name: jsonb('name'),
    sources: jsonb('sources'),
    stages: jsonb('stages'),
    website: text('website'),
    wikidata: text('wikidata'),
    closure: jsonb('closure'),
    /** Прочие поля пайплайна (confirmedBy, needsName, hasGrill…) — без схемы */
    extra: jsonb('extra'),
    publishedPlaceId: text('published_place_id').references(() => places.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('place_candidates_status_idx').on(t.status),
    index('place_candidates_published_idx').on(t.publishedPlaceId),
  ],
);

/** Кто из модераторов и админов что изменил: 'place.update', 'user.role', 'candidate.publish' … */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    /** Что изменилось */
    details: jsonb('details'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_entity_idx').on(t.entityType, t.entityId),
    index('audit_log_actor_idx').on(t.actorId, t.createdAt),
  ],
);
