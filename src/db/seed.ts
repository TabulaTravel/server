// Справочники: языки, группы тегов, теги, страна и регионы с границами. Можно запускать повторно — всё upsert.
// Данные — db/data (теги собраны из messages фронта, регионы — tools/areas).
// Переводы, у которых source_hash пуст, считаются сделанными с текущего английского текста.
import fs from 'node:fs';
import path from 'node:path';
import { sql as dsql } from 'drizzle-orm';
import { db, sql } from './client';
import { locales, tagGroups, tagGroupTranslations, tags, tagTranslations } from './schema';

const DATA = path.join(__dirname, '../../db/data');
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')) as T;

type Labels = Record<string, string>;
interface TagsFile {
  groups: { key: string; sort: number; labels: Labels }[];
  tags: { key: string; group: string; sort: number; icon: string | null; color: string | null; aiHint: string | null; labels: Labels }[];
}
interface AreasFile {
  country: { slug: string; kind: 'country'; timezone: string; names: Labels };
  zones: { slug: string; sort: number; names: Labels; regions: string[] }[];
  features: { geometry: unknown; properties: { slug: string; kind: string; parent: string; sort: number; names: Labels } }[];
}

const rows = (labels: Labels) => Object.entries(labels).map(([locale, text]) => ({ locale, text }));

async function seedLocales() {
  const data = read<{ code: string; name: string; isRequired: boolean; sort: number }[]>('locales.json');
  await db.insert(locales).values(data).onConflictDoUpdate({
    target: locales.code,
    set: { name: dsql`excluded.name`, isRequired: dsql`excluded.is_required`, sort: dsql`excluded.sort` },
  });
  console.log(`языки: ${data.length}`);
}

async function seedTags() {
  const data = read<TagsFile>('tags.json');
  await db.transaction(async (tx) => {
    await tx.insert(tagGroups).values(data.groups.map((g) => ({ key: g.key, sort: g.sort })))
      .onConflictDoUpdate({ target: tagGroups.key, set: { sort: dsql`excluded.sort` } });
    await tx.insert(tagGroupTranslations)
      .values(data.groups.flatMap((g) => rows(g.labels).map((r) => ({ groupKey: g.key, locale: r.locale, label: r.text }))))
      .onConflictDoUpdate({ target: [tagGroupTranslations.groupKey, tagGroupTranslations.locale], set: { label: dsql`excluded.label` } });

    await tx.insert(tags)
      .values(data.tags.map((t) => ({ key: t.key, groupKey: t.group, sort: t.sort, icon: t.icon, color: t.color, aiHint: t.aiHint })))
      .onConflictDoUpdate({
        target: tags.key,
        set: {
          groupKey: dsql`excluded.group_key`, sort: dsql`excluded.sort`, icon: dsql`excluded.icon`,
          color: dsql`excluded.color`, aiHint: dsql`excluded.ai_hint`,
        },
      });
    await tx.insert(tagTranslations)
      .values(data.tags.flatMap((t) => rows(t.labels).map((r) => ({ tagKey: t.key, locale: r.locale, label: r.text }))))
      .onConflictDoUpdate({ target: [tagTranslations.tagKey, tagTranslations.locale], set: { label: dsql`excluded.label` } });
  });
  console.log(`группы тегов: ${data.groups.length}, теги: ${data.tags.length}`);
}

async function seedAreas() {
  const data = read<AreasFile>('areas-il.geojson');
  await sql.begin(async (tx) => {
    const c = data.country;
    const [country] = await tx<{ id: number }[]>`
      insert into areas (kind, slug, timezone, sort) values ('country', ${c.slug}, ${c.timezone}, 1)
      on conflict (slug) do update set timezone = excluded.timezone
      returning id`;
    const ids = new Map<string, number>([[c.slug, country.id]]);
    const names: { area_id: number; locale: string; name: string }[] = rows(c.names).map((r) => ({ area_id: country.id, locale: r.locale, name: r.text }));

    // Группы регионов для фильтра: границы — объединение регионов, ставим ниже
    for (const z of data.zones) {
      const [zone] = await tx<{ id: number }[]>`
        insert into areas (parent_id, kind, slug, sort) values (${country.id}, 'zone', ${z.slug}, ${z.sort})
        on conflict (slug) do update set parent_id = excluded.parent_id, kind = excluded.kind, sort = excluded.sort
        returning id`;
      ids.set(z.slug, zone.id);
      names.push(...rows(z.names).map((r) => ({ area_id: zone.id, locale: r.locale, name: r.text })));
    }

    for (const f of data.features) {
      const p = f.properties;
      const parentId = ids.get(p.parent);
      if (!parentId) throw new Error(`Регион ${p.slug}: нет родителя ${p.parent}`);
      // ST_MakeValid: границы после вычитания полигонов бывают с самопересечениями
      const [area] = await tx<{ id: number }[]>`
        insert into areas (parent_id, kind, slug, sort, boundary)
        values (${parentId}, ${p.kind}, ${p.slug}, ${p.sort},
          ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(f.geometry)}), 4326)), 3))::geography)
        on conflict (slug) do update set parent_id = excluded.parent_id, kind = excluded.kind, sort = excluded.sort, boundary = excluded.boundary
        returning id`;
      names.push(...rows(p.names).map((r) => ({ area_id: area.id, locale: r.locale, name: r.text })));
    }

    // Границы групп и страны — объединение их регионов
    for (const slug of [...data.zones.map((z) => z.slug), c.slug]) {
      await tx`
        update areas set boundary = (
          select ST_Multi(ST_Union(r.boundary::geometry))::geography from areas r
          where r.kind = 'region' and (r.path like ${'%/' + slug + '/%'} or r.path like ${slug + '/%'})
        ) where slug = ${slug}`;
    }

    await tx`
      insert into area_translations ${tx(names, 'area_id', 'locale', 'name')}
      on conflict (area_id, locale) do update set name = excluded.name`;
  });
  console.log(`области: страна, ${data.zones.length} групп, ${data.features.length} регионов`);
}

/** Переводы без source_hash — сделаны с нынешнего английского */
async function markTranslationsCurrent() {
  for (const [table, key] of [['tag_translations', 'tag_key'], ['tag_group_translations', 'group_key'], ['area_translations', 'area_id']] as const) {
    await sql.unsafe(`
      update ${table} t set source_hash = en.content_hash
      from ${table} en
      where en.${key} = t.${key} and en.locale = 'en' and t.locale <> 'en' and t.source_hash is null`);
  }
}

async function main() {
  await seedLocales();
  await seedTags();
  await seedAreas();
  await markTranslationsCurrent();
  console.log('Сид готов');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
