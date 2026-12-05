// Вишлист (сердечко) = таблица favorites
import { sql } from '../db/client';
import { loadLegacyPlaces } from '../db/legacy/read';
import { HttpError } from '../middleware/authenticate';
import { Place } from '../types';

export async function addToWishlist(userId: string, placeId: string): Promise<void> {
  const [place] = await sql`select 1 from public_places where id = ${placeId}`;
  if (!place) throw new HttpError(404, 'Place not found');
  await sql`insert into favorites (user_id, place_id) values (${userId}, ${placeId}) on conflict do nothing`;
}

export async function removeFromWishlist(userId: string, placeId: string): Promise<void> {
  await sql`delete from favorites where user_id = ${userId} and place_id = ${placeId}`;
}

export async function isInWishlist(userId: string, placeId: string): Promise<boolean> {
  const [row] = await sql`select 1 from favorites where user_id = ${userId} and place_id = ${placeId}`;
  return !!row;
}

/** Места из вишлиста карточками (без длинного текста), в порядке добавления; скрытые места не показываем */
export async function getWishlistPlaces(userId: string): Promise<Place[]> {
  const rows = await sql<{ place_id: string }[]>`
    select f.place_id from favorites f join public_places p on p.id = f.place_id
    where f.user_id = ${userId} order by f.created_at, f.place_id`;
  return loadLegacyPlaces(rows.map((r) => r.place_id), { view: 'card' });
}
