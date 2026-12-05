// Шаг 2 переноса: выгрузка Firestore (export-firestore.ts) → Postgres. Одна транзакция; справочники не трогает,
// перенесённые данные перед загрузкой стирает — запускать можно сколько угодно раз.
//   npx tsx src/db/import/import-firestore.ts <выгрузка.json> [--dry-run]
// Отчёт — рядом с выгрузкой: report-….md. Цель — пустой раздел «Требует внимания».
import fs from 'node:fs';
import path from 'node:path';
import { sql as dsql } from 'drizzle-orm';
import { db, sql } from '../client';
import {
  collectionGroupItems, collectionGroups, collectionGroupTranslations, collectionPlaces, collections,
  collectionTranslations, favorites, media, placeCandidates, placeHours, placeHoursNotes, placeMedia, placePrices,
  places, placeTags, placeTranslations, placeVisits, ratings, subscriptions, userRoles, users,
} from '../schema';
import { toLegacySlug, toSlug } from '../../utils/slug';
import {
  admissionOf, aiReviewOf, bestMonths, categoryOf, googleMapsUrl, hoursNotes, hoursOf, Issues, locationOf, originOf, text,
} from './transform';

type Doc = Record<string, any>;
interface Dump {
  exportedAt: string;
  places: Doc[];
  Users?: Doc[];
  collections?: Doc[];
  collectionGroups?: Doc[];
  placeCandidates?: Doc[];
  authUsers?: Doc[];
}

class DryRun extends Error {}

const LOCALES = ['en', 'ru', 'he', 'ar', 'es', 'pt', 'fr', 'de', 'it', 'am'];
const date = (v: unknown): Date | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const chunk = <T>(rows: T[], size = 1000) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

async function main() {
  const file = process.argv[2];
  const dryRun = process.argv.includes('--dry-run');
  if (!file) throw new Error('Укажите файл выгрузки: npx tsx src/db/import/import-firestore.ts <файл> [--dry-run]');
  const dump = JSON.parse(fs.readFileSync(file, 'utf8')) as Dump;

  const issues = new Map<string, Issues>(); // «где» → что не так
  const note = (where: string, list: Issues) => list.length && issues.set(where, [...(issues.get(where) ?? []), ...list]);
  const stats: string[] = [];
  const t0 = Date.now();

  try {
    await db.transaction(async (tx) => {
      // Стереть перенесённое прошлым запуском. Порядок — от зависимых к главным; справочники остаются
      for (const t of ['ratings', 'place_visits', 'favorites', 'collection_group_items', 'collection_group_translations',
        'collection_groups', 'collection_places', 'collection_translations', 'collections', 'place_media', 'media',
        'place_candidates', 'place_slug_history', 'places', 'subscriptions', 'user_roles', 'audit_log', 'users']) {
        await tx.execute(dsql.raw(`delete from ${t}`));
      }

      // ── Пользователи: аккаунты Auth + профили Users ─────────────────────────────
      const auth = new Map((dump.authUsers ?? []).map((u) => [u.uid as string, u]));
      const profiles = new Map((dump.Users ?? []).map((u) => [u.id as string, u]));
      const uids = [...new Set([...auth.keys(), ...profiles.keys()])];
      const userId = new Map<string, string>();
      /** Аккаунт удалён в Firebase Auth, а оценки в профиле остались: оценки не удаляем, пользователь — обезличенный (раздел 5b) */
      const deletedUids = new Set<string>();
      let emptyOrphans = 0;
      for (const uid of uids) {
        const a = auth.get(uid), p = profiles.get(uid) ?? {};
        if (!a) {
          if (!(Array.isArray(p.ratings) && p.ratings.length)) { emptyOrphans++; continue; }
          const [row] = await tx.insert(users).values({
            firebaseUid: null, status: 'deleted', createdAt: date(p.joinDate) ?? new Date(),
          }).returning({ id: users.id });
          userId.set(uid, row.id);
          deletedUids.add(uid);
          continue;
        }
        const lang = LOCALES.includes(p.language) ? p.language : 'en';
        const [row] = await tx.insert(users).values({
          firebaseUid: uid,
          email: a.email ?? text(p.email),
          emailVerified: Boolean(a.emailVerified),
          firstName: text(p.name),
          lastName: text(p.surname),
          avatarUrl: text(p.profilePicture) ?? text(a.photoURL),
          locale: lang,
          colorTheme: p.colorTheme === 'dark' ? 'dark' : 'light',
          createdAt: date(p.joinDate) ?? date(a.createdAt) ?? new Date(),
          lastSeenAt: date(a.lastSignInAt),
        }).returning({ id: users.id });
        userId.set(uid, row.id);
        if (a.customClaims?.role === 'admin') await tx.insert(userRoles).values({ userId: row.id, role: 'admin' });
        if (p.role && p.role !== 'user' && a.customClaims?.role !== p.role) {
          note(`пользователь ${a.email ?? uid}`, [`role в профиле «${p.role}», в claim «${a.customClaims?.role ?? '—'}»: перенесён claim`]);
        }
        if (p.premiumStatus === true) {
          await tx.insert(subscriptions).values({ userId: row.id, plan: 'premium', source: 'manual', startsAt: date(p.joinDate) ?? new Date() });
        }
      }
      stats.push(`пользователи: ${userId.size - deletedUids.size} (админов ${[...auth.values()].filter((a) => a.customClaims?.role === 'admin').length}); `
        + `удалённых с оценками: ${deletedUids.size} — обезличены, оценки сохранены; пустых профилей без аккаунта пропущено: ${emptyOrphans}`);

      // ── Кандидаты пайплайна: tier для мест ───────────────────────────────────────
      const candidates = dump.placeCandidates ?? [];
      const tierOf = new Map(candidates.filter((c) => ['S', 'M', 'L'].includes(c.tier)).map((c) => [c.id as string, c.tier as 'S' | 'M' | 'L']));

      // ── Места ────────────────────────────────────────────────────────────────────
      const knownTags = new Set((await tx.execute<{ key: string }>(dsql`select key from tags`)).map((r) => r.key));
      const placeIds = new Set<string>();
      const mediaByUrl = new Map<string, string>();
      const mediaRows: (typeof media.$inferInsert & { url: string })[] = [];
      const placeMediaRows: { placeId: string; url: string; position: number; caption: string | null }[] = [];
      const placeRows: (typeof places.$inferInsert)[] = [];
      const translationRows: (typeof placeTranslations.$inferInsert)[] = [];
      const tagRows: (typeof placeTags.$inferInsert)[] = [];
      const priceRows: (typeof placePrices.$inferInsert)[] = [];
      const hoursRows: (typeof placeHours.$inferInsert)[] = [];
      const noteRows: (typeof placeHoursNotes.$inferInsert)[] = [];
      const legacySlugs: { oldSlug: string; placeId: string }[] = [];
      const oldAggregates = new Map<string, { count: number; sum: number }>();
      const slugs = new Set<string>();

      const addMedia = (url: string, fields: Partial<typeof media.$inferInsert>) => {
        if (!mediaByUrl.has(url)) {
          mediaByUrl.set(url, url);
          mediaRows.push({ url, sourceUrl: url, ...fields });
        }
      };

      for (const p of dump.places) {
        const list: Issues = [];
        const where = `место ${p.placeName?.en ?? '?'} (${p.id})`;
        const location = locationOf(p.coordinates, list);
        if (!location) { note(where, [...list, 'не перенесено']); continue; }

        let tags: string[] = Array.isArray(p.tags) ? p.tags : [];
        if (!tags.length && p.parameters && typeof p.parameters === 'object') {
          tags = Object.entries(p.parameters).filter(([, v]) => v === true).map(([k]) => k);
          list.push('теги взяты из старого parameters');
        }
        const religions: string[] = Array.isArray(p.religions) ? p.religions : [];
        const unknown = [...tags, ...religions].filter((t) => t !== 'free' && !knownTags.has(t));
        if (unknown.length) list.push(`теги не из справочника, пропущены: ${unknown.join(', ')}`);
        if (!tags.length) list.push('нет тегов');

        const { admission, prices } = admissionOf(p.ticketPrice, tags, list);
        const hours = hoursOf(p.schedule, list);
        const category = categoryOf(tags);
        const contact = (p.contact ?? {}) as Doc;
        const website = text(contact.website);
        const slug = toSlug(p.placeName?.en ?? '');
        if (!slug) { note(where, [...list, 'нет английского названия — slug не построить, не перенесено']); continue; }
        if (slugs.has(slug)) { note(where, [...list, `slug «${slug}» уже занят другим местом — не перенесено`]); continue; }
        slugs.add(slug);
        const legacy = toLegacySlug(p.placeName.en);
        if (legacy !== slug) legacySlugs.push({ oldSlug: legacy, placeId: p.id });

        const minVisit = typeof p.minVisitTime === 'number' && p.minVisitTime > 0 ? Math.round(p.minVisitTime) : null;
        if (p.minVisitTime !== undefined && minVisit === null) list.push(`minVisitTime = ${JSON.stringify(p.minVisitTime)} → неизвестно`);
        const closure = p.closure as Doc | null | undefined;

        placeRows.push({
          id: p.id,
          number: p.number,
          slug,
          status: 'published',
          origin: originOf(p.id),
          location,
          category,
          minVisitMinutes: minVisit,
          bestMonths: bestMonths(p.favoriteMonths, list),
          admission,
          phone: text(contact.phone),
          email: text(contact.email),
          website,
          googleMapsUrl: googleMapsUrl(p.googleMapsLink),
          closedSource: closure ? text(closure.source) : null,
          closedCheckedAt: closure ? text(closure.checkedAt) : null,
          ...aiReviewOf({ website, admission, hours: hours.length, category, tags }),
          tier: tierOf.get(p.id) ?? null,
          publishedAt: date(p.publishedAt) ?? date(p.createdAt),
          createdAt: date(p.createdAt) ?? undefined,
          updatedAt: date(p.updatedAt) ?? undefined,
        });
        placeIds.add(p.id);
        if (typeof p.number !== 'number') list.push('нет номера');
        if (p.ratingsCount || p.ratingsSum) oldAggregates.set(p.id, { count: p.ratingsCount ?? 0, sum: p.ratingsSum ?? 0 });

        const missing = LOCALES.filter((l) => !text(p.placeName?.[l]) || !text(p.shortDescription?.[l]) || !text(p.extendedDescription?.[l]));
        if (missing.length) list.push(`нет перевода: ${missing.join(', ')}`);
        for (const l of LOCALES) {
          const name = text(p.placeName?.[l]), short = text(p.shortDescription?.[l]), long = text(p.extendedDescription?.[l]);
          if (name && short && long) translationRows.push({ placeId: p.id, locale: l, name, shortDescription: short, description: long, isMachine: l !== 'en' });
        }
        for (const t of new Set([...tags, ...religions])) if (knownTags.has(t)) tagRows.push({ placeId: p.id, tagKey: t });
        priceRows.push(...prices.map((pr) => ({ placeId: p.id, audience: pr.audience, amount: pr.amount })));
        hoursRows.push(...hours.map((h) => ({ placeId: p.id, ...h })));
        for (const [l, n] of Object.entries(hoursNotes(p.schedule))) {
          if (LOCALES.includes(l)) noteRows.push({ placeId: p.id, locale: l, note: n });
        }

        (Array.isArray(p.photos) ? p.photos : []).forEach((ph: Doc, i: number) => {
          const url = text(ph.photoWay);
          if (!url) { list.push(`фото ${i + 1} без ссылки`); return; }
          addMedia(url, { author: text(ph.author), license: text(ph.license), sourcePage: text(ph.sourcePage) });
          placeMediaRows.push({ placeId: p.id, url, position: i, caption: text(ph.photoName) });
        });
        if (!p.photos?.length) list.push('нет фото');
        note(where, list);
      }

      // ── Коллекции и группы: обложки тоже в media ─────────────────────────────────
      for (const c of [...(dump.collections ?? []), ...(dump.collectionGroups ?? [])]) {
        const url = text(c.coverPhoto);
        if (url) addMedia(url, {});
      }

      for (const part of chunk(mediaRows)) {
        const inserted = await tx.insert(media).values(part.map(({ url: _url, ...m }) => m)).returning({ id: media.id, sourceUrl: media.sourceUrl });
        for (const m of inserted) mediaByUrl.set(m.sourceUrl!, m.id);
      }
      for (const part of chunk(placeRows, 300)) await tx.insert(places).values(part);
      for (const part of chunk(translationRows, 500)) await tx.insert(placeTranslations).values(part);
      for (const part of chunk(tagRows)) await tx.insert(placeTags).values(part);
      for (const part of chunk(priceRows)) if (part.length) await tx.insert(placePrices).values(part);
      for (const part of chunk(hoursRows)) if (part.length) await tx.insert(placeHours).values(part);
      for (const part of chunk(noteRows)) if (part.length) await tx.insert(placeHoursNotes).values(part);
      const pm = placeMediaRows.map((r) => ({ placeId: r.placeId, mediaId: mediaByUrl.get(r.url)!, position: r.position, caption: r.caption }));
      // Повтор ссылки внутри места: остаётся первая копия (её позиция и подпись)
      const pmSeen = new Set<string>();
      const pmUnique = pm.filter((r) => { const k = `${r.placeId}|${r.mediaId}`; return !pmSeen.has(k) && !!pmSeen.add(k); });
      if (pmUnique.length < pm.length) stats.push(`фото: ${pm.length - pmUnique.length} повторов внутри одного места убрано`);
      for (const part of chunk(pmUnique)) await tx.insert(placeMedia).values(part);
      // Старые адреса (пробелы → дефисы), если не заняты действующими
      const legacyFree = [...new Map(legacySlugs.filter((l) => !slugs.has(l.oldSlug)).map((l) => [l.oldSlug, l])).values()];
      for (const part of chunk(legacyFree)) if (part.length) await tx.execute(dsql`insert into place_slug_history (old_slug, place_id) select * from jsonb_to_recordset(${JSON.stringify(part.map((l) => ({ old_slug: l.oldSlug, place_id: l.placeId })))}::jsonb) as x(old_slug text, place_id text) on conflict do nothing`);
      await tx.execute(dsql`select setval('places_number_seq', (select coalesce(max(number), 1) from places))`);
      // Переводы считаются сделанными с нынешнего английского
      await tx.execute(dsql`update place_translations t set source_hash = en.content_hash from place_translations en
        where en.place_id = t.place_id and en.locale = 'en' and t.locale <> 'en'`);
      await tx.execute(dsql`update place_hours_notes t set source_hash = en.content_hash from place_hours_notes en
        where en.place_id = t.place_id and en.locale = 'en' and t.locale <> 'en'`);
      stats.push(`места: ${placeRows.length} из ${dump.places.length}; переводы: ${translationRows.length}; теги: ${tagRows.length}; цены: ${priceRows.length}; строки часов: ${hoursRows.length}; фото: ${mediaRows.length} уникальных на ${pm.length} привязок; старые адреса: ${legacyFree.length}`);

      // ── Оценки, посещения, избранное — из профилей ───────────────────────────────
      let ratingCount = 0, favCount = 0;
      for (const [uid, p] of profiles) {
        const uidRow = userId.get(uid);
        if (!uidRow) continue;
        const list: Issues = [];
        const seen = new Set<string>();
        for (const r of Array.isArray(p.ratings) ? p.ratings : []) {
          const score = Number(r.rating);
          if (!placeIds.has(r.placeId)) { list.push(`оценка месту ${r.placeId}, которого нет — пропущена`); continue; }
          if (!Number.isInteger(score) || score < 1 || score > 10) { list.push(`оценка ${JSON.stringify(r.rating)} месту ${r.placeId} вне 1–10 — пропущена`); continue; }
          if (seen.has(r.placeId)) { list.push(`две оценки месту ${r.placeId} — оставлена последняя`); await tx.delete(ratings).where(dsql`user_id = ${uidRow} and place_id = ${r.placeId}`); ratingCount--; }
          seen.add(r.placeId);
          const at = date(r.updatedAt) ?? date(r.createdAt) ?? date(r.date) ?? undefined;
          await tx.insert(ratings).values({ userId: uidRow, placeId: r.placeId, score, createdAt: at, updatedAt: at });
          await tx.insert(placeVisits).values({ userId: uidRow, placeId: r.placeId, source: 'rating', visitedAt: at }).onConflictDoNothing();
          ratingCount++;
        }
        // Избранное удалённого — личное и никому не нужно; оценки остаются
        const wish = deletedUids.has(uid) ? [] : [...new Set((Array.isArray(p.wishlist) ? p.wishlist : []) as string[])];
        const gone = wish.filter((id) => !placeIds.has(id));
        if (gone.length) list.push(`избранное: ${gone.length} несуществующих мест отброшено`);
        const fav = wish.filter((id) => placeIds.has(id)).map((placeId) => ({ userId: uidRow, placeId }));
        if (fav.length) await tx.insert(favorites).values(fav);
        favCount += fav.length;
        note(`пользователь ${auth.get(uid)?.email ?? uid}`, list);
      }
      stats.push(`оценки: ${ratingCount}; избранное: ${favCount}`);

      // Счётчики мест пересчитаны триггером — сравнить с тем, что лежало в Firestore
      const fresh = new Map((await tx.execute<{ id: string; c: number; s: number }>(dsql`select id, rating_count c, rating_sum s from places where rating_count > 0`)).map((r) => [r.id, r]));
      const drift = [...new Set([...oldAggregates.keys(), ...fresh.keys()])].filter((id) => {
        const o = oldAggregates.get(id) ?? { count: 0, sum: 0 }, n = fresh.get(id) ?? { c: 0, s: 0 };
        return o.count !== Number(n.c) || o.sum !== Number(n.s);
      });
      stats.push(`счётчики оценок: у ${drift.length} мест в Firestore были не такие, как по самим оценкам — пересчитаны`);

      // ── Коллекции ───────────────────────────────────────────────────────────────
      const collectionId = new Map<string, string>();
      for (const c of dump.collections ?? []) {
        const list: Issues = [];
        const [row] = await tx.insert(collections).values({
          slug: c.id, kind: 'editorial', status: c.isPublic === false ? 'hidden' : 'published',
          createdBy: userId.get(c.createdBy) ?? null,
          coverMediaId: text(c.coverPhoto) ? mediaByUrl.get(text(c.coverPhoto)!) : null,
          createdAt: date(c.createdAt) ?? undefined, updatedAt: date(c.updatedAt) ?? undefined,
        }).returning({ id: collections.id });
        collectionId.set(c.id, row.id);
        const tr = LOCALES.flatMap((l) => {
          const title = text(c.title?.[l]);
          return title ? [{ collectionId: row.id, locale: l, title, shortDescription: text(c.shortDescription?.[l]), description: text(c.longDescription?.[l]) }] : [];
        });
        const noTitle = LOCALES.filter((l) => !text(c.title?.[l]));
        if (noTitle.length) list.push(`нет названия: ${noTitle.join(', ')}`);
        if (tr.length) await tx.insert(collectionTranslations).values(tr);
        const ids = [...new Set((c.placeIds ?? []) as string[])];
        const gone = ids.filter((id) => !placeIds.has(id));
        if (gone.length) list.push(`места, которых нет: ${gone.join(', ')}`);
        const cp = ids.filter((id) => placeIds.has(id)).map((placeId, position) => ({ collectionId: row.id, placeId, position }));
        if (cp.length) await tx.insert(collectionPlaces).values(cp);
        if (c.collectionPhotos?.length) list.push(`collectionPhotos (${c.collectionPhotos.length}) не перенесены`);
        note(`коллекция ${c.id}`, list);
      }
      await tx.execute(dsql`update collection_translations t set source_hash = en.content_hash from collection_translations en
        where en.collection_id = t.collection_id and en.locale = 'en' and t.locale <> 'en'`);

      for (const g of dump.collectionGroups ?? []) {
        const list: Issues = [];
        const [row] = await tx.insert(collectionGroups).values({
          slug: g.id, status: g.isPublic === false ? 'hidden' : 'published', position: Number(g.order) || 0,
          coverMediaId: text(g.coverPhoto) ? mediaByUrl.get(text(g.coverPhoto)!) : null,
          createdAt: date(g.createdAt) ?? undefined, updatedAt: date(g.updatedAt) ?? undefined,
        }).returning({ id: collectionGroups.id });
        const tr = LOCALES.flatMap((l) => {
          const title = text(g.title?.[l]);
          return title ? [{ groupId: row.id, locale: l, title, description: text(g.description?.[l]) }] : [];
        });
        if (tr.length) await tx.insert(collectionGroupTranslations).values(tr);
        const ids = [...new Set((g.collectionIds ?? []) as string[])];
        const gone = ids.filter((id) => !collectionId.has(id));
        if (gone.length) list.push(`коллекции, которых нет: ${gone.join(', ')}`);
        const items = ids.filter((id) => collectionId.has(id)).map((id, position) => ({ groupId: row.id, collectionId: collectionId.get(id)!, position }));
        if (items.length) await tx.insert(collectionGroupItems).values(items);
        note(`группа коллекций ${g.id}`, list);
      }
      await tx.execute(dsql`update collection_group_translations t set source_hash = en.content_hash from collection_group_translations en
        where en.group_id = t.group_id and en.locale = 'en' and t.locale <> 'en'`);
      stats.push(`коллекции: ${dump.collections?.length ?? 0}; группы: ${dump.collectionGroups?.length ?? 0}`);

      // ── Кандидаты как есть ───────────────────────────────────────────────────────
      const KNOWN = ['id', 'status', 'kind', 'tier', 'batch', 'stage', 'sourceKey', 'region', 'coordinates', 'name', 'sources', 'stages', 'website', 'wikidata', 'closure', 'createdAt', 'updatedAt'];
      const candRows = candidates.map((c) => {
        const list: Issues = [];
        const loc = c.coordinates ? locationOf(c.coordinates, list) : null;
        note(`кандидат ${c.id}`, list.filter((i) => !i.startsWith('координаты вне Израиля')));
        const extra = Object.fromEntries(Object.entries(c).filter(([k]) => !KNOWN.includes(k)));
        return {
          id: c.id, status: text(c.status), kind: text(c.kind), tier: text(c.tier), batch: text(c.batch), stage: text(c.stage),
          sourceKey: text(c.sourceKey), region: text(c.region), location: loc, name: c.name ?? null, sources: c.sources ?? null,
          stages: c.stages ?? null, website: text(c.website), wikidata: text(c.wikidata), closure: c.closure ?? null,
          extra: Object.keys(extra).length ? extra : null,
          publishedPlaceId: placeIds.has(c.id) ? c.id : null,
          createdAt: date(c.createdAt) ?? undefined, updatedAt: date(c.updatedAt) ?? undefined,
        };
      });
      for (const part of chunk(candRows, 500)) await tx.insert(placeCandidates).values(part);
      stats.push(`кандидаты: ${candRows.length} (из них опубликовано: ${candRows.filter((c) => c.publishedPlaceId).length})`);

      // ── Итоговые проверки ────────────────────────────────────────────────────────
      const [chk] = await tx.execute<Record<string, number>>(dsql`select
        (select count(*) from places where area_id is null) no_area,
        (select count(*) from places p join areas a on a.id = p.area_id where a.kind <> 'region') not_region,
        (select count(*) from places p where (select count(*) from place_translations t where t.place_id = p.id) < 10) few_translations,
        (select count(*) from places where category is null) no_category,
        (select count(*) from places where ai_review = 'skip') ai_skip,
        (select count(*) from places where tier is null) no_tier`);
      stats.push(`без региона: ${chk.no_area}; в области не уровня региона: ${chk.not_region}; меньше 10 переводов: ${chk.few_translations}; без категории («другое»): ${chk.no_category}; ИИ-ревью skip: ${chk.ai_skip}; без tier: ${chk.no_tier}`);
      const byTop = await tx.execute<{ top: string; n: number }>(dsql`select split_part(a.path, '/', 2) top, count(*) n
        from places p join areas a on a.id = p.area_id group by 1 order by 2 desc`);
      stats.push(`по пунктам фильтра: ${byTop.map((r) => `${r.top} ${r.n}`).join(', ')}`);

      if (dryRun) throw new DryRun();
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  }

  // ── Отчёт ──────────────────────────────────────────────────────────────────────
  // Качество данных — не мешает переносу, правится в админке; остальное — ошибки переноса
  const QUALITY = [/^нет фото$/, /^нет тегов$/, /^favoriteMonths: ни одного месяца$/, /^minVisitTime = 0 → неизвестно$/];
  const isQuality = (i: string) => QUALITY.some((re) => re.test(i));
  const section = (keep: (i: string) => boolean) => [...issues]
    .map(([where, list]) => [where, list.filter(keep)] as const)
    .filter(([, list]) => list.length)
    .sort(([a], [b]) => a.localeCompare(b));
  const blocking = section((i) => !isQuality(i));
  const quality = section(isQuality);
  const qualityCounts = new Map<string, number>();
  for (const [, list] of quality) for (const i of list) qualityCounts.set(i, (qualityCounts.get(i) ?? 0) + 1);
  const lines = [
    `# Перенос из Firestore: отчёт`, '',
    `Выгрузка: \`${path.basename(file)}\` от ${dump.exportedAt}. Запуск ${new Date().toISOString()}, ${((Date.now() - t0) / 1000).toFixed(1)} с${dryRun ? ', **пробный — откатен**' : ''}.`, '',
    '## Итог', '', ...stats.map((s) => `- ${s}`), '',
    `## Требует внимания: ошибки переноса (${blocking.length})`, '',
    ...(blocking.length ? blocking.flatMap(([where, list]) => [`- **${where}**`, ...list.map((i) => `  - ${i}`)]) : ['Нет.']), '',
    `## Качество данных — не мешает переносу (${quality.length})`, '',
    ...[...qualityCounts].map(([i, n]) => `- ${i}: ${n}`), '',
    ...quality.flatMap(([where, list]) => [`- ${where}: ${list.join('; ')}`]),
  ];
  const report = path.join(path.dirname(file), `report-${path.basename(file, '.json')}.md`);
  fs.writeFileSync(report, lines.join('\n') + '\n');
  console.log(stats.join('\n'));
  console.log(`Ошибки переноса: ${blocking.length}; качество данных: ${quality.length}. Отчёт: ${report}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
