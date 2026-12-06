// Схема PostgreSQL. Описание и решения — docs/postgres-architecture.md.
// Триггеры, функции и расширения живут в SQL-миграциях drizzle/ (drizzle-kit их не видит)
export * from './common';
export * from './reference';
export * from './users';
export * from './places';
export * from './media';
export * from './activity';
export * from './collections';
export * from './system';
export * from './views';
export * from './recommendations';
