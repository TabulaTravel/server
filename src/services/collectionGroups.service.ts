// Группы коллекций на главной, в прежнем формате CollectionGroup. Старый id группы и коллекций — slug
import type { TransactionSql } from 'postgres';
import { sql } from '../db/client';
import { mediaForUrl, newPlaceId } from '../db/legacy/write';
import { CollectionGroup, CreateCollectionGroupData, LocalizedText } from '../types';

const LOCALES = ['en', 'ru', 'he', 'ar', 'es', 'pt', 'fr', 'de', 'it', 'am'];
const ISO = (col: string) => sql.unsafe(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

interface Row {
  slug: string; status: string; position: number; cover: string | null; created_at: string; updated_at: string;
  collection_ids: string[]; texts: { locale: string; title: string; description: string | null }[];
}

async function select(where: ReturnType<typeof sql>): Promise<CollectionGroup[]> {
  const rows = await sql<Row[]>`
    select g.slug, g.status, g.position, coalesce(m.source_url, m.storage_key) cover,
      ${ISO('g.created_at')} created_at, ${ISO('g.updated_at')} updated_at,
      array(select c.slug from collection_group_items i join collections c on c.id = i.collection_id
            where i.group_id = g.id order by i.position) collection_ids,
      coalesce((select json_agg(json_build_object('locale', t.locale, 'title', t.title, 'description', t.description))
        from collection_group_translations t where t.group_id = g.id), '[]') texts
    from collection_groups g left join media m on m.id = g.cover_media_id
    where ${where}
    order by g.position, g.slug`;
  return rows.map((r) => {
    const field = (key: 'title' | 'description') =>
      Object.fromEntries(r.texts.filter((t) => t[key] !== null).map((t) => [t.locale, t[key]])) as LocalizedText;
    return {
      id: r.slug,
      title: field('title'),
      description: field('description'),
      collectionIds: r.collection_ids,
      coverPhoto: r.cover ?? '',
      order: r.position,
      isPublic: r.status === 'published',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export const getPublicCollectionGroups = () => select(sql`g.status = 'published'`);

export const getAllCollectionGroups = () => select(sql`true`);

export async function getCollectionGroupById(id: string): Promise<CollectionGroup | null> {
  return (await select(sql`g.slug = ${id}`))[0] ?? null;
}

async function writeContent(tx: TransactionSql, id: string, data: CreateCollectionGroupData) {
  await tx`delete from collection_group_translations where group_id = ${id}`;
  const texts = LOCALES.flatMap((l) => {
    const title = data.title?.[l as keyof LocalizedText]?.trim();
    return title ? [{ group_id: id, locale: l, title, description: data.description?.[l as keyof LocalizedText]?.trim() || null }] : [];
  });
  if (texts.length) await tx`insert into collection_group_translations ${tx(texts)}`;
  await tx`update collection_group_translations t set source_hash = en.content_hash from collection_group_translations en
    where en.group_id = t.group_id and en.locale = 'en' and t.locale <> 'en' and t.group_id = ${id}`;

  await tx`delete from collection_group_items where group_id = ${id}`;
  const slugs = [...new Set(data.collectionIds ?? [])];
  if (slugs.length) {
    await tx`
      insert into collection_group_items (group_id, collection_id, position)
      select ${id}, c.id, x.pos - 1 from unnest(${slugs}::text[]) with ordinality x(slug, pos)
      join collections c on c.slug = x.slug`;
  }
  const cover = data.coverPhoto?.trim();
  await tx`update collection_groups set
    cover_media_id = ${cover ? await mediaForUrl(tx, cover) : null},
    status = ${data.isPublic ? 'published' : 'hidden'},
    position = ${Number(data.order) || 0}
    where id = ${id}`;
}

export async function createCollectionGroup(data: CreateCollectionGroupData): Promise<CollectionGroup> {
  const slug = newPlaceId();
  await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`insert into collection_groups (slug, status) values (${slug}, 'hidden') returning id`;
    await writeContent(tx, row.id, data);
  });
  return (await getCollectionGroupById(slug))!;
}

/** Присланные поля заменяют прежние целиком (как update документа Firestore) */
export async function updateCollectionGroup(
  id: string,
  data: Partial<CreateCollectionGroupData>,
): Promise<CollectionGroup | null> {
  const current = await getCollectionGroupById(id);
  if (!current) return null;
  const merged: CreateCollectionGroupData = {
    title: data.title ?? current.title,
    description: data.description ?? current.description,
    collectionIds: data.collectionIds ?? current.collectionIds,
    coverPhoto: data.coverPhoto ?? current.coverPhoto,
    order: data.order ?? current.order,
    isPublic: data.isPublic ?? current.isPublic,
  };
  await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`select id from collection_groups where slug = ${id} for update`;
    await writeContent(tx, row.id, merged);
  });
  return getCollectionGroupById(id);
}

export async function deleteCollectionGroup(id: string): Promise<void> {
  await sql`delete from collection_groups where slug = ${id}`;
}
