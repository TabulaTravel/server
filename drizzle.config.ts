import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

// Только generate: SQL миграций пишется в drizzle/ и проверяется глазами.
// drizzle-kit push на прод не применять — миграции накатывает npm run db:migrate.
// Известная ошибка drizzle-kit 0.31: свои типы он берёт в кавычки ("geography(Point,4326)") — после generate
// убрать кавычки в новом SQL. Триггеры и функции — в миграциях, созданных через generate --custom.
// Проверка после изменений: npm run db:migrate && npm run db:seed && npm run db:selftest
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  // таблицы PostGIS (spatial_ref_sys) — не наши
  extensionsFilters: ['postgis'],
  strict: true,
  verbose: true,
});
