import { sql } from 'drizzle-orm';
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Точка на карте. В коде всегда { lng, lat } по имени — порядок координат больше не угадываем */
export interface LngLat {
  lng: number;
  lat: number;
}

/**
 * Разбор EWKB точки, в котором Postgres отдаёт geography/geometry.
 * Формат: порядок байт (1 = little endian), тип (с флагом SRID 0x20000000), SRID, x, y.
 */
export function parseEwkbPoint(hex: string): LngLat {
  const buf = Buffer.from(hex, 'hex');
  const le = buf[0] === 1;
  const type = le ? buf.readUInt32LE(1) : buf.readUInt32BE(1);
  let offset = 5;
  if (type & 0x20000000) offset += 4;
  const lng = le ? buf.readDoubleLE(offset) : buf.readDoubleBE(offset);
  const lat = le ? buf.readDoubleLE(offset + 8) : buf.readDoubleBE(offset + 8);
  return { lng, lat };
}

/** geography(Point, 4326): поиск рядом и расстояния в метрах без самописного гаверсинуса */
export const geographyPoint = customType<{ data: LngLat; driverData: string }>({
  dataType() {
    return 'geography(Point,4326)';
  },
  toDriver(value) {
    return `SRID=4326;POINT(${value.lng} ${value.lat})`;
  },
  fromDriver(value) {
    return parseEwkbPoint(value);
  },
});

/**
 * geography(MultiPolygon, 4326) — границы областей. В коде не разбираем: читаем через ST_AsGeoJSON,
 * пишем через ST_GeomFromGeoJSON в SQL.
 */
export const geographyMultiPolygon = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'geography(MultiPolygon,4326)';
  },
});

/** id новых таблиц: uuidv7 упорядочен по времени, индексы не фрагментируются (Postgres 18) */
export const uuidPk = () => uuid('id').primaryKey().default(sql`uuidv7()`);

export const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
/** Ставит триггер set_updated_at, default — для вставки */
export const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

/** Статус всего, что публикуется: места, коллекции, позже маршруты и комментарии */
export const CONTENT_STATUSES = ['draft', 'pending', 'published', 'rejected', 'hidden'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

/** SQL-список для check: ('a','b','c') */
export const inList = (values: readonly string[]) => sql.raw(`(${values.map((v) => `'${v}'`).join(',')})`);

/**
 * Хеш текста перевода. У строки на английском — хеш её текста; у перевода source_hash — хеш английского,
 * с которого он сделан. Не совпадают — перевод устарел.
 */
export const md5Of = (...columns: string[]) =>
  sql.raw(`md5(${columns.map((c) => `coalesce(${c}, '')`).join(` || E'\\n' || `)})`);
