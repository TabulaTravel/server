import app from './app';
import { sql } from './db/client';

process.on('unhandledRejection', (reason) => {
  console.error('❌ Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('❌ Uncaught Exception:', err);
});

const PORT = Number(process.env.PORT) || 8080;

async function start() {
  // База недоступна — падаем сразу, а не на первом запросе
  await sql`select 1`;
  console.log('✅ Postgres connected');

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`   Health: http://localhost:${PORT}/api/health`);
    console.log(`   Places: http://localhost:${PORT}/api/places`);
  });
}

start();
