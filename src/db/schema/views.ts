// Публичное чтение — только через представления: черновик или скрытое не утечёт из-за забытого where.
// Бан автора не меняет статус его контента — скрытость по бану вычисляется здесь (раздел 3.7 плана)
import { and, eq, sql } from 'drizzle-orm';
import { pgView } from 'drizzle-orm/pg-core';
import { places } from './places';

export const publicPlaces = pgView('public_places').as((qb) =>
  qb
    .select()
    .from(places)
    .where(
      and(
        eq(places.status, 'published'),
        sql`not exists (select 1 from users u where u.id = ${places.authorId} and u.status = 'banned')`,
      ),
    ),
);
