// Самопроверка схемы и триггеров на живой базе: всё в одной транзакции, в конце откат — данные не остаются.
// npm run db:selftest (после db:migrate и db:seed)
import { and, eq, sql as dsql } from 'drizzle-orm';
import { db, sql } from './client';
import { places, placeSlugHistory, placeTranslations, publicPlaces, ratings, userInterests, users } from './schema';

class Rollback extends Error {}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
}

async function expectError(name: string, fn: (sp: Tx) => Promise<unknown>, tx: Tx) {
  // savepoint: ошибка не должна обрушить всю транзакцию проверки
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    check(name, false, 'ошибки не было');
  } catch (err) {
    check(name, !(err instanceof Rollback), (err as Error).message);
  }
}

async function main() {
  try {
    await db.transaction(async (tx) => {
      const areaOf = async (id: string) =>
        (await tx.execute<{ slug: string }>(dsql`select a.slug from places p join areas a on a.id = p.area_id where p.id = ${id}`))[0]?.slug;

      // Места в разных регионах: регион ставит триггер по точке
      const points: [string, number, number, string][] = [
        ['t-kotel', 35.2345, 31.7767, 'jerusalem'],
        ['t-qumran', 35.4594, 31.7431, 'judea-samaria'],
        ['t-ein-gedi', 35.3874, 31.4618, 'dead-sea'],
        ['t-bahai', 34.9877, 32.8146, 'haifa'],
        ['t-coral', 34.9178, 29.5085, 'eilat'],
        ['t-sea', 34.7640, 32.0800, 'tel-aviv'], // точка в море у тель-авивского пляжа
      ];
      for (const [id, lng, lat] of points) {
        await tx.insert(places).values({ id, slug: id, status: 'published', origin: 'team', location: { lng, lat }, category: 'historical' });
      }
      for (const [id, , , want] of points) check(`регион ${id} = ${want}`, (await areaOf(id)) === want, await areaOf(id));

      // Фильтр по группе регионов — по префиксу пути области
      const inZone = async (zone: string) => (await tx.execute<{ id: string }>(dsql`select p.id from places p join areas a on a.id = p.area_id
        where p.id like 't-%' and (a.path = ${'il/' + zone} or a.path like ${'il/' + zone + '/%'}) order by p.id`)).map((r) => r.id);
      check('группа «Хайфа и Кармель» находит место в регионе Хайфа', JSON.stringify(await inZone('haifa-carmel')) === '["t-bahai"]', await inZone('haifa-carmel'));
      check('группа «Юг» находит Эйлат', JSON.stringify(await inZone('south')) === '["t-coral"]', await inZone('south'));
      check('регион без группы ищется так же', JSON.stringify(await inZone('jerusalem')) === '["t-kotel"]', await inZone('jerusalem'));

      const [kotel] = await tx.select().from(places).where(eq(places.id, 't-kotel'));
      check('точка читается как { lng, lat }', Math.abs(kotel.location.lng - 35.2345) < 1e-9 && Math.abs(kotel.location.lat - 31.7767) < 1e-9, kotel.location);
      check('номер места выдан', typeof kotel.number === 'number' && kotel.number > 0, kotel.number);

      // Перенос точки меняет регион
      await tx.update(places).set({ location: { lng: 34.9877, lat: 32.8146 } }).where(eq(places.id, 't-kotel'));
      check('перенос точки → новый регион', (await areaOf('t-kotel')) === 'haifa', await areaOf('t-kotel'));
      await tx.update(places).set({ location: { lng: 35.2345, lat: 31.7767 } }).where(eq(places.id, 't-kotel'));

      // Категория — только тег из группы category
      await expectError('категория из чужой группы отклонена', (sp) => sp.update(places).set({ category: 'parking' }).where(eq(places.id, 't-kotel')), tx);
      await expectError('несуществующая категория отклонена', (sp) => sp.update(places).set({ category: 'nope' }).where(eq(places.id, 't-kotel')), tx);
      await expectError('месяц 13 отклонён', (sp) => sp.update(places).set({ bestMonths: [13] }).where(eq(places.id, 't-kotel')), tx);

      // Оценки: счётчики места и пользователя
      const [u1] = await tx.insert(users).values({ firebaseUid: 'selftest-1', email: 'a@test' }).returning();
      const [u2] = await tx.insert(users).values({ firebaseUid: 'selftest-2', email: 'b@test' }).returning();
      // now() в транзакции не меняется — ставим заведомо старую дату и смотрим, что оценка её не тронула
      await tx.execute(dsql`update places set updated_at = '2000-06-01T00:00:00Z' where id = 't-kotel'`);
      await tx.insert(ratings).values([{ userId: u1.id, placeId: 't-kotel', score: 8 }, { userId: u2.id, placeId: 't-kotel', score: 4 }]);
      await tx.update(ratings).set({ score: 10 }).where(and(eq(ratings.userId, u1.id), eq(ratings.placeId, 't-kotel')));
      let [p] = await tx.select().from(places).where(eq(places.id, 't-kotel'));
      check('счётчики места: 2 оценки, сумма 14', p.ratingCount === 2 && p.ratingSum === 14, [p.ratingCount, p.ratingSum]);
      let [u] = await tx.select().from(users).where(eq(users.id, u1.id));
      check('счётчики пользователя: 1 оценка, сумма 10, квадраты 100', u.ratingCount === 1 && u.ratingSum === 10 && u.ratingSumsq === 100, [u.ratingCount, u.ratingSum, u.ratingSumsq]);
      check('оценка не меняет updated_at места', p.updatedAt.getUTCFullYear() === 2000, p.updatedAt);
      await tx.delete(ratings).where(eq(ratings.userId, u2.id));
      [p] = await tx.select().from(places).where(eq(places.id, 't-kotel'));
      check('удаление оценки вычтено', p.ratingCount === 1 && p.ratingSum === 10, [p.ratingCount, p.ratingSum]);
      await expectError('оценка 11 отклонена', (sp) => sp.insert(ratings).values({ userId: u2.id, placeId: 't-kotel', score: 11 }), tx);
      await expectError('оценка несуществующему месту отклонена', (sp) => sp.insert(ratings).values({ userId: u2.id, placeId: 'no-such', score: 5 }), tx);

      // updated_at при правке содержимого. now() в транзакции не меняется — сбрасываем его вручную и смотрим, вернулся ли
      await tx.execute(dsql`update places set updated_at = '2000-06-01T00:00:00Z' where id = 't-kotel'`);
      await tx.update(places).set({ website: 'https://example.com' }).where(eq(places.id, 't-kotel'));
      [p] = await tx.select().from(places).where(eq(places.id, 't-kotel'));
      check('правка содержимого обновляет updated_at', p.updatedAt.getUTCFullYear() > 2000, p.updatedAt);

      // Старые адреса
      await tx.update(places).set({ slug: 't-kotel-new' }).where(eq(places.id, 't-kotel'));
      const hist = await tx.select().from(placeSlugHistory).where(eq(placeSlugHistory.oldSlug, 't-kotel'));
      check('смена slug пишет старый адрес', hist.length === 1 && hist[0].placeId === 't-kotel', hist);
      await tx.update(places).set({ slug: 't-kotel' }).where(eq(places.id, 't-kotel'));
      const back = await tx.select().from(placeSlugHistory).where(eq(placeSlugHistory.oldSlug, 't-kotel'));
      check('возврат к старому slug убирает его из истории', back.length === 0, back);

      // Переводы: устаревание по хешу
      await tx.insert(placeTranslations).values([
        { placeId: 't-kotel', locale: 'en', name: 'Western Wall', shortDescription: 's', description: 'd', isMachine: false },
        { placeId: 't-kotel', locale: 'ru', name: 'Стена Плача', shortDescription: 's', description: 'd' },
      ]);
      await tx.execute(dsql`update place_translations t set source_hash = en.content_hash from place_translations en
        where en.place_id = t.place_id and en.locale = 'en' and t.locale = 'ru' and t.place_id = 't-kotel'`);
      const stale = () => tx.execute<{ locale: string }>(dsql`select t.locale from place_translations t
        join place_translations en on en.place_id = t.place_id and en.locale = 'en'
        where t.place_id = 't-kotel' and t.locale <> 'en' and t.source_hash is distinct from en.content_hash`);
      check('свежий перевод не устарел', (await stale()).length === 0);
      await tx.update(placeTranslations).set({ description: 'new english text' })
        .where(and(eq(placeTranslations.placeId, 't-kotel'), eq(placeTranslations.locale, 'en')));
      check('правка английского → русский перевод устарел', (await stale()).length === 1);

      // Публичное представление: черновик и места забаненного автора не видны
      await tx.update(places).set({ status: 'draft' }).where(eq(places.id, 't-qumran'));
      await tx.update(places).set({ authorId: u2.id, origin: 'user' }).where(eq(places.id, 't-bahai'));
      await tx.update(users).set({ status: 'banned' }).where(eq(users.id, u2.id));
      const visible = (await tx.select({ id: publicPlaces.id }).from(publicPlaces)).map((r) => r.id).filter((id) => id.startsWith('t-'));
      check('черновик не виден на сайте', !visible.includes('t-qumran'), visible);
      check('место забаненного автора не видно', !visible.includes('t-bahai'), visible);
      check('опубликованное видно', visible.includes('t-kotel'), visible);
      await tx.update(users).set({ status: 'active' }).where(eq(users.id, u2.id));
      const after = (await tx.select({ id: publicPlaces.id }).from(publicPlaces)).map((r) => r.id);
      check('разбан возвращает место без правки статуса', after.includes('t-bahai'));

      // Пользователь: удалённый без uid можно, активный — нельзя
      await tx.update(users).set({ status: 'deleted', firebaseUid: null, email: null }).where(eq(users.id, u1.id));
      check('удалённый пользователь обезличен, оценки на месте', (await tx.select().from(ratings).where(eq(ratings.userId, u1.id))).length === 1);
      await expectError('активный пользователь без uid отклонён', (sp) => sp.insert(users).values({ email: 'x@test' }), tx);

      // Ответы онбординга: неизвестные «с кем» и транспорт отклоняются
      await tx.insert(userInterests).values({ userId: u2.id, companions: ['kids', 'dog'], transport: 'public' });
      check('ответы онбординга сохраняются', (await tx.select().from(userInterests).where(eq(userInterests.userId, u2.id))).length === 1);
      await expectError('неизвестный «с кем» отклонён',
        (sp) => sp.update(userInterests).set({ companions: ['alien' as 'kids'] }).where(eq(userInterests.userId, u2.id)), tx);
      await expectError('неизвестный транспорт отклонён',
        (sp) => sp.update(userInterests).set({ transport: 'horse' as 'car' }).where(eq(userInterests.userId, u2.id)), tx);

      // Поиск рядом: места в 5 км от Котеля
      const near = await tx.execute<{ id: string }>(dsql`select id from places where id like 't-%'
        and ST_DWithin(location, ST_SetSRID(ST_MakePoint(35.2345, 31.7767), 4326)::geography, 5000)`);
      check('поиск рядом по PostGIS', near.length === 1 && near[0].id === 't-kotel', near);

      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  console.log(failed ? `\nПровалено: ${failed}` : '\nВсё прошло, изменения откатены');
  if (failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
