import { runSeed } from '../db/seed.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';

async function start(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);

  try {
    await runMigrations(pool);
    await runSeed(pool);

    const app = await buildApp({
      pool,
      config,
      logger: process.env.NODE_ENV !== 'test',
      startWorker: true,
    });

    const shutdown = async (signal: string) => {
      app.log.info({ signal }, 'Shutting down server...');
      await app.close();
      await pool.end();
      process.exit(0);
    };

    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });

    await app.listen({ host: '0.0.0.0', port: config.port });
  } catch (err) {
    console.error('[server] Fatal startup error:', err);
    await pool.end().catch(() => undefined);
    process.exit(1);
  }
}

void start();
