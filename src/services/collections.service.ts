// Коллекции из Postgres в прежнем формате Collection. Старый id коллекции — это её slug.
// isPublic = status 'published'; приватная — 'hidden'. Коллекция админа — редакционная, остальных — личная (owner_id)
import type { TransactionSql } from 'postgres';
import { sql } from '../db/client';
import { mediaForUrl, newPlaceId } from '../db/legacy/write';
import { Collection, CreateCollectionData, LocalizedText } from '../types';

const LOCALES = ['en', 'ru', 'he', 'ar', 'es', 'pt', 'fr', 'de', 'it', 'am'];
const ISO = (col: string) => sql.unsafe(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

interface Row {
  id: string; slug: string; status: string; cover: string | null; author_uid: string | null;
  created_at: string; updated_at: string; place_ids: string[];
  texts: { locale: string; title: string; short_description: string | null; description: string | null }[];
}

/** where-условие поверх collections c → коллекции в прежнем формате */
async function select(where: ReturnType<typeof sql>): Promise<Collection[]> {
  const rows = await sql<Row[]>`
    select c.id, c.slug, c.status, coalesce(m.source_url, m.storage_key) cover,
      (select u.firebase_uid from users u where u.id = coalesce(c.owner_id, c.created_by)) author_uid,
      ${ISO('c.created_at')} created_at, ${ISO('c.updated_at')} updated_at,
      array(select cp.place_id from collection_places cp join public_places p on p.id = cp.place_id
            where cp.collection_id = c.id order by cp.position) place_ids,
      coalesce((select json_agg(json_build_object('locale', t.locale, 'title', t.title,
        'short_description', t.short_description, 'description', t.description))
        from collection_translations t where t.collection_id = c.id), '[]') texts
    from collections c left join media m on m.id = c.cover_media_id
    where ${where}
    -- Порядок прежних id, как отдавал Firestore
    order by c.slug collate "C"`;
  return rows.map((r) => {
    const field = (key: 'title' | 'short_description' | 'description') =>
      Object.fromEntries(r.texts.filter((t) => t[key] !== null).map((t) => [t.locale, t[key]])) as LocalizedText;
    return {
      id: r.slug,
      title: field('title'),
      shortDescription: field('short_description'),
      longDescription: field('description'),
      coverPhoto: r.cover ?? '',
      // Отдельных фото у коллекций больше нет (не использовались); поле оставлено для старого фронта
      collectionPhotos: [],
      placeIds: r.place_ids,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      createdBy: r.author_uid ?? '',
      isPublic: r.status === 'published',
    };
  });
}

/** Все коллекции — для админа */
export const getAllCollections = () => select(sql`true`);

/** Публичные коллекции */
export const getPublicCollections = () => select(sql`c.status = 'published'`);

/** Коллекции пользователя (Firebase uid): его личные и созданные им редакционные */
export const getUserCollections = (uid: string) => select(sql`
  exists (select 1 from users u where u.firebase_uid = ${uid} and u.id in (c.owner_id, c.created_by))`);

/** Одна коллекция по прежнему id (slug) */
export async function getCollectionById(id: string): Promise<Collection | null> {
  return (await select(sql`c.slug = ${id}`))[0] ?? null;
}

/** Тексты, места, обложка, видимость — целиком из объекта в прежнем формате */
async function writeContent(tx: TransactionSql, id: string, data: CreateCollectionData) {
  await tx`delete from collection_translations where collection_id = ${id}`;
  const texts = LOCALES.flatMap((l) => {
    const title = data.title?.[l as keyof LocalizedText]?.trim();
    return title ? [{
      collection_id: id, locale: l, title,
      short_description: data.shortDescription?.[l as keyof LocalizedText]?.trim() || null,
      description: data.longDescription?.[l as keyof LocalizedText]?.trim() || null,
    }] : [];
  });
  if (texts.length) await tx`insert into collection_translations ${tx(texts)}`;
  // Перевод считается сделанным с нынешнего английского
  await tx`update collection_translations t set source_hash = en.content_hash from collection_translations en
    where en.collection_id = t.collection_id and en.locale = 'en' and t.locale <> 'en' and t.collection_id = ${id}`;

  await tx`delete from collection_places where collection_id = ${id}`;
  const placeIds = [...new Set(data.placeIds ?? [])];
  if (placeIds.length) {
    // Мест, которых нет, молча не добавляем (раньше id хранились как есть)
    await tx`
      insert into collection_places (collection_id, place_id, position)
      select ${id}, p.id, x.pos - 1 from unnest(${placeIds}::text[]) with ordinality x(place_id, pos)
      join places p on p.id = x.place_id`;
  }
  const cover = data.coverPhoto?.trim();
  await tx`update collections set
    cover_media_id = ${cover ? await mediaForUrl(tx, cover) : null},
    status = ${data.isPublic ? 'published' : 'hidden'}
    where id = ${id}`;
}

/** Создать коллекцию. Админ создаёт редакционную, остальные — личную */
export async function createCollection(data: CreateCollectionData, uid: string, isAdmin: boolean): Promise<Collection> {
  const slug = newPlaceId();
  await sql.begin(async (tx) => {
    const [user] = await tx<{ id: string }[]>`select id from users where firebase_uid = ${uid} and status <> 'deleted'`;
    const [row] = await tx<{ id: string }[]>`
      insert into collections ${tx({
        slug,
        kind: isAdmin ? 'editorial' : 'personal',
        status: 'hidden',
        owner_id: isAdmin ? null : user?.id ?? null,
        created_by: user?.id ?? null,
      })} returning id`;
    await writeContent(tx, row.id, data);
  });
  return (await getCollectionById(slug))!;
}

/** Изменить коллекцию: присланные поля заменяют прежние целиком (как update документа Firestore) */
export async function updateCollection(id: string, data: Partial<CreateCollectionData>): Promise<Collection | null> {
  const current = await getCollectionById(id);
  if (!current) return null;
  const merged: CreateCollectionData = {
    title: data.title ?? current.title,
    shortDescription: data.shortDescription ?? current.shortDescription,
    longDescription: data.longDescription ?? current.longDescription,
    coverPhoto: data.coverPhoto ?? current.coverPhoto,
    // Скрытые места в ответе не видны, но из коллекции не выпадают, если placeIds не прислали
    placeIds: data.placeIds ?? (await sql<{ place_id: string }[]>`
      select cp.place_id from collection_places cp join collections c on c.id = cp.collection_id
      where c.slug = ${id} order by cp.position`).map((r) => r.place_id),
    isPublic: data.isPublic ?? current.isPublic,
  };
  await sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`select id from collections where slug = ${id} for update`;
    await writeContent(tx, row.id, merged);
    await tx`update collections set updated_at = now() where id = ${row.id}`;
  });
  return getCollectionById(id);
}

export async function deleteCollection(id: string): Promise<void> {
  await sql`delete from collections where slug = ${id}`;
}

/** Кэша коллекций больше нет: читаем из Postgres */
export async function invalidateCollectionsCache(): Promise<void> {}
