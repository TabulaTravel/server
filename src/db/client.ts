import 'dotenv/config';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Нужен DATABASE_URL (см. .env.example)');

/** Соединения с базой. Пул небольшой: тариф Railway и один экземпляр сервера */
export const sql = postgres(url, {
  max: Number(process.env.DB_POOL_MAX ?? 10),
  // Без шума NOTICE от create ... if not exists в миграциях
  onnotice: () => {},
});

export const db = drizzle(sql, { schema });
export type Db = typeof db;
