import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { hashPassword } from '../src/modules/auth/password.js';

export interface SeedUserSpec {
  id: string;
  name: string;
  email: string;
  password: string;
  role: 'organizer' | 'participant';
}

export const SEED_USERS: readonly SeedUserSpec[] = [
  {
    id: 'usr_org_a',
    name: 'Organizador A',
    email: 'org.a@catraca.local',
    password: 'SenhaOrgA123!',
    role: 'organizer',
  },
  {
    id: 'usr_org_b',
    name: 'Organizador B',
    email: 'org.b@catraca.local',
    password: 'SenhaOrgB123!',
    role: 'organizer',
  },
  {
    id: 'usr_part_seed',
    name: 'Participante Seed',
    email: 'participante@catraca.local',
    password: 'SenhaPart123!',
    role: 'participant',
  },
] as const;

export async function runSeed(pool: pg.Pool): Promise<void> {
  for (const user of SEED_USERS) {
    const normalizedEmail = user.email.trim().toLowerCase();
    const passwordHash = await hashPassword(user.password);
    await pool.query(
      `
      INSERT INTO users (id, name, email, password_hash, role)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (email) DO NOTHING
      `,
      [user.id, user.name, normalizedEmail, passwordHash, user.role],
    );
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  runSeed(pool)
    .then(() => {
      console.log('[seed] Idempotent seed completed.');
    })
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
