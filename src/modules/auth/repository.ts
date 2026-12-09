import crypto from 'node:crypto';
import type pg from 'pg';
import type { AuthenticatedUser, UserRecord, UserRole } from './types.js';

interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: Date;
}

export class EmailAlreadyExistsError extends Error {
  constructor() {
    super('Email already registered');
    this.name = 'EmailAlreadyExistsError';
  }
}

function mapRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    createdAt: row.created_at,
  };
}

export class UserRepository {
  constructor(private readonly pool: pg.Pool) {}

  async findById(id: string): Promise<AuthenticatedUser | null> {
    const result = await this.pool.query<Omit<UserRow, 'password_hash' | 'created_at'>>(
      'SELECT id, name, email, role FROM users WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
    };
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const result = await this.pool.query<UserRow>(
      'SELECT id, name, email, password_hash, role, created_at FROM users WHERE email = $1',
      [normalized],
    );
    const row = result.rows[0];
    return row ? mapRow(row) : null;
  }

  async createParticipant(input: {
    name: string;
    email: string;
    passwordHash: string;
  }): Promise<AuthenticatedUser> {
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const normalizedEmail = input.email.trim().toLowerCase();
    try {
      const result = await this.pool.query<Omit<UserRow, 'password_hash' | 'created_at'>>(
        `
        INSERT INTO users (id, name, email, password_hash, role)
        VALUES ($1, $2, $3, $4, 'participant')
        RETURNING id, name, email, role
        `,
        [id, input.name.trim(), normalizedEmail, input.passwordHash],
      );
      const row = result.rows[0];
      if (!row) {
        throw new Error('Failed to create participant');
      }
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
      };
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: string }).code === '23505'
      ) {
        throw new EmailAlreadyExistsError();
      }
      throw err;
    }
  }
}
