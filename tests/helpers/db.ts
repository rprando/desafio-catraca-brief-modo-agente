import pg from 'pg';
import { runMigrations } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';

export function getTestDatabaseUrl(): string {
  const dbPort = process.env.DB_PORT || '5439';
  return (
    process.env.TEST_DATABASE_URL ||
    `postgresql://catraca:catraca@127.0.0.1:${dbPort}/catraca_test`
  );
}

export async function ensureTestDatabase(databaseUrl: string): Promise<void> {
  const parsed = new URL(databaseUrl);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`Invalid test database name: ${dbName}`);
  }

  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/postgres';

  const adminClient = new pg.Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  try {
    const exists = await adminClient.query<{ one: number }>(
      'SELECT 1 AS one FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (exists.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await adminClient.end();
  }
}

export async function setupTestPool(): Promise<pg.Pool> {
  const databaseUrl = getTestDatabaseUrl();
  await ensureTestDatabase(databaseUrl);
  const pool = createPool(databaseUrl);
  await runMigrations(pool);
  return pool;
}

export async function resetDatabase(pool: pg.Pool): Promise<void> {
  await pool.query('TRUNCATE TABLE payment_jobs, tickets, events, users RESTART IDENTITY CASCADE');
}
