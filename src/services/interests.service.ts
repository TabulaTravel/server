// Онбординг рекомендаций: ответы на вопросы 1–4 и нужно ли его показывать. docs/recommendations.md, раздел 2
import { sql } from '../db/client';
import type { Companion, Transport } from '../db/schema';
import { HttpError } from '../middleware/authenticate';

export interface Interests {
  categories: string[];
  companions: Companion[];
  religions: string[];
  transport: Transport | null;
  updatedAt: string;
}

export interface InterestsState {
  /** null — вопросы 1–4 ещё не проходил и не пропускал */
  interests: Interests | null;
  onboarding: {
    /** Показывать онбординг: оценок меньше порога (соулмейтов найти не из чего) */
    needed: boolean;
    ratingCount: number;
    minRatings: number;
    /** Сколько ещё оценить, чтобы онбординг пропал */
    ratingsNeeded: number;
  };
  /** Варианты для плиток: ключи тегов (подписи и иконки — у фронта) */
  options: { categories: string[]; religions: string[] };
}

/** Религия, которая не вопрос об интересе к местам */
const NOT_A_RELIGION = ['secular'];

async function options(): Promise<InterestsState['options']> {
  const categories = await sql<{ key: string }[]>`
    select key from tags where group_key = 'category' and is_active order by sort, key`;
  // Только религии, у которых есть опубликованные места
  const religions = await sql<{ key: string }[]>`
    select t.key from tags t
    where t.group_key = 'religion' and t.is_active and t.key <> all(${NOT_A_RELIGION})
      and exists (select 1 from place_tags pt join public_places p on p.id = pt.place_id where pt.tag_key = t.key)
    order by t.sort, t.key`;
  return { categories: categories.map((r) => r.key), religions: religions.map((r) => r.key) };
}

export async function getInterests(userId: string): Promise<InterestsState> {
  const [row] = await sql<{
    rating_count: number; min_ratings: number;
    categories: string[] | null; companions: Companion[] | null; religions: string[] | null;
    transport: Transport | null; updated_at: Date | null;
  }[]>`
    select u.rating_count, c.onboarding_min_ratings min_ratings,
      i.categories, i.companions, i.religions, i.transport, i.updated_at
    from users u cross join recommendation_config c left join user_interests i on i.user_id = u.id
    where u.id = ${userId}`;
  if (!row) throw new HttpError(404, 'User not found');

  const ratingsNeeded = Math.max(0, row.min_ratings - row.rating_count);
  return {
    interests: row.updated_at
      ? {
        categories: row.categories!, companions: row.companions!, religions: row.religions!,
        transport: row.transport, updatedAt: row.updated_at.toISOString(),
      }
      : null,
    onboarding: {
      needed: ratingsNeeded > 0,
      ratingCount: row.rating_count,
      minRatings: row.min_ratings,
      ratingsNeeded,
    },
    options: await options(),
  };
}

export interface InterestsInput {
  categories?: string[];
  companions?: Companion[];
  religions?: string[];
  transport?: Transport | null;
}

/**
 * Сохранить ответы. Не присланное поле — пустое («пропустил»): онбординг и «Изменить интересы» шлют все ответы сразу.
 * Неизвестный тег категории или религии — 400
 */
export async function saveInterests(userId: string, input: InterestsInput): Promise<InterestsState> {
  const categories = [...new Set(input.categories ?? [])];
  const religions = [...new Set(input.religions ?? [])];
  const companions = [...new Set(input.companions ?? [])];

  const opts = await options();
  const badCategory = categories.find((c) => !opts.categories.includes(c));
  if (badCategory) throw new HttpError(400, `Unknown category: ${badCategory}`);
  const badReligion = religions.find((r) => !opts.religions.includes(r));
  if (badReligion) throw new HttpError(400, `Unknown religion: ${badReligion}`);

  const values = { categories, companions, religions, transport: input.transport ?? null };
  await sql`
    insert into user_interests ${sql({ user_id: userId, ...values })}
    on conflict (user_id) do update set ${sql(values)}`;
  return getInterests(userId);
}
