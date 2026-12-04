// Накатить миграции из drizzle/. Локально: npm run db:migrate; на сервере: node dist/db/migrate.js
import path from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db, sql } from './client';

async function main() {
  await migrate(db, { migrationsFolder: path.join(__dirname, '../../drizzle') });
  console.log('Миграции применены');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
