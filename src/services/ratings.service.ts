// Оценки в таблице ratings. Счётчики места и пользователя ведёт триггер ratings_aggregate в той же транзакции,
// поэтому гонок между оценками нет и пересчитывать ничего не нужно
import { sql } from '../db/client';
import { HttpError } from '../middleware/authenticate';

export interface RatingEntry {
  placeId: string;
  rating: number;
}

export interface PlaceRatingSummary {
  averageRating: number | null;
  count: number;
}

/** Добавить или заменить оценку. Оценка — заодно отметка «был здесь» */
export async function submitRating(userId: string, placeId: string, score: number): Promise<void> {
  await sql.begin(async (tx) => {
    const [place] = await tx`select 1 from public_places where id = ${placeId}`;
    if (!place) throw new HttpError(404, 'Place not found');
    await tx`
      insert into ratings (user_id, place_id, score) values (${userId}, ${placeId}, ${score})
      on conflict (user_id, place_id) do update set score = excluded.score`;
    await tx`
      insert into place_visits (user_id, place_id, source) values (${userId}, ${placeId}, 'rating')
      on conflict do nothing`;
  });
}

/** Удалить оценку; отметка «был здесь», поставленная этой оценкой, уходит вместе с ней */
export async function deleteRating(userId: string, placeId: string): Promise<void> {
  await sql.begin(async (tx) => {
    const deleted = await tx`delete from ratings where user_id = ${userId} and place_id = ${placeId} returning 1`;
    if (deleted.length) {
      await tx`delete from place_visits where user_id = ${userId} and place_id = ${placeId} and source = 'rating'`;
    }
  });
}

/** Все оценки пользователя, старые первыми */
export async function getMyRatings(userId: string): Promise<RatingEntry[]> {
  const rows = await sql<RatingEntry[]>`
    select place_id "placeId", score::int rating from ratings where user_id = ${userId} order by created_at, place_id`;
  return [...rows];
}

/** Средняя (до десятых) и число оценок места; места нет — как раньше, пустая сводка */
export async function getRatingsByPlace(placeId: string): Promise<PlaceRatingSummary> {
  const [row] = await sql<{ rating_count: number; rating_sum: number }[]>`
    select rating_count, rating_sum from public_places where id = ${placeId}`;
  if (!row || row.rating_count === 0) return { averageRating: null, count: row?.rating_count ?? 0 };
  return { averageRating: Math.round((row.rating_sum / row.rating_count) * 10) / 10, count: row.rating_count };
}
