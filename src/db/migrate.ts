import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { loadConfig, resolveProjectRoot } from '../config.js';
import { createPool, withTransaction } from './pool.js';

export async function runMigrations(
  pool: pg.Pool,
  migrationsDir: string = path.join(resolveProjectRoot(), 'db', 'migrations'),
): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedResult = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations',
  );
  const appliedVersions = new Set(appliedResult.rows.map((r) => r.version));

  const entries = await fs.readdir(migrationsDir);
  const sqlFiles = entries
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const newlyApplied: string[] = [];

  for (const file of sqlFiles) {
    if (appliedVersions.has(file)) {
      continue;
    }

    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [file],
      );
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  runMigrations(pool)
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `[migrate] Applied migrations: ${applied.join(', ')}`
          : '[migrate] No pending migrations.',
      );
    })
    .catch((err) => {
      console.error('[migrate] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
