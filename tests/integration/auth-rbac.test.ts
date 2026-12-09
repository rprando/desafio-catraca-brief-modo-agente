import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed, SEED_USERS } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createRequirePartnerApiKey } from '../../src/modules/auth/middleware.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
import { resetDatabase, setupTestPool } from '../helpers/db.js';

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) {
    return '';
  }
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  const sessionEntry = list.find((item) => item.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!sessionEntry) {
    return '';
  }
  return sessionEntry.split(';')[0] ?? '';
}

describe('F01 — Harness, Auth, Seed Idempotency, and RBAC', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY: 'catraca-partner-key-dev-2026',
    });
    app = await buildApp({ pool, config });
    app.get(
      '/api/partner/_test_guard',
      { preHandler: [createRequirePartnerApiKey(config.partnerApiKey)] },
      async () => ({ ok: true }),
    );
    await app.ready();
  });

  beforeEach(async () => {
    await resetDatabase(pool);
    await runSeed(pool);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('API-HEALTH-01: GET /health returns 200 with {status:"ok",db:"ok"}', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
  });

  it('CLI-HARNESS-03: runSeed is idempotent and preserves exact seed accounts', async () => {
    await runSeed(pool);
    await runSeed(pool);

    const result = await pool.query<{ email: string; role: string }>(
      'SELECT email, role FROM users ORDER BY email ASC',
    );
    expect(result.rows).toHaveLength(SEED_USERS.length);
    expect(result.rows).toEqual([
      { email: 'org.a@catraca.local', role: 'organizer' },
      { email: 'org.b@catraca.local', role: 'organizer' },
      { email: 'participante@catraca.local', role: 'participant' },
    ]);
  });

  it('UI-AUTH-01: participant can register, receives HttpOnly cookie, and cannot register as organizer', async () => {
    const pageRes = await app.inject({ method: 'GET', url: '/register' });
    expect(pageRes.statusCode).toBe(200);
    expect(pageRes.body).not.toMatch(/name=["']role["']/i);
    expect(pageRes.body).not.toMatch(/value=["']organizer["']/i);

    const registerRes = await app.inject({
      method: 'POST',
      url: '/register',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'name=Maria+Silva&email=MARIA@Example.com&password=Senha123!&role=organizer',
    });

    expect(registerRes.statusCode).toBe(302);
    expect(registerRes.headers.location).toBe('/');
    const setCookie = registerRes.headers['set-cookie'];
    const cookieList = Array.isArray(setCookie) ? setCookie : [String(setCookie)];
    const sessionCookieRaw = cookieList.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(sessionCookieRaw).toBeDefined();
    expect(sessionCookieRaw).toMatch(/HttpOnly/i);

    const dbUser = await pool.query<{ email: string; role: string; name: string }>(
      'SELECT name, email, role FROM users WHERE email = $1',
      ['maria@example.com'],
    );
    expect(dbUser.rows).toEqual([
      { name: 'Maria Silva', email: 'maria@example.com', role: 'participant' },
    ]);

    // Duplicate email returns 409 without overwriting user
    const dupRes = await app.inject({
      method: 'POST',
      url: '/register',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'name=Outro+Nome&email=maria@example.com&password=Senha456!',
    });
    expect(dupRes.statusCode).toBe(409);

    const afterDup = await pool.query<{ name: string }>(
      'SELECT name FROM users WHERE email = $1',
      ['maria@example.com'],
    );
    expect(afterDup.rows[0]?.name).toBe('Maria Silva');
  });

  it('rejects invalid registration fields with 422', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/register',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'name=&email=invalid-email&password=123',
    });
    expect(res.statusCode).toBe(422);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('UI-AUTH-02: Organizer A login grants /organizer access and wrong password returns 401 without cookie', async () => {
    const badRes = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=org.a@catraca.local&password=WrongPassword!',
    });
    expect(badRes.statusCode).toBe(401);
    expect(badRes.headers['set-cookie']).toBeUndefined();

    const okRes = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=org.a@catraca.local&password=SenhaOrgA123!',
    });
    expect(okRes.statusCode).toBe(302);
    expect(okRes.headers.location).toBe('/organizer');

    const cookieHeader = extractCookieHeader(okRes.headers['set-cookie']);
    expect(cookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);

    const orgPage = await app.inject({
      method: 'GET',
      url: '/organizer',
      headers: { cookie: cookieHeader },
    });
    expect(orgPage.statusCode).toBe(200);
    expect(orgPage.body).toContain('Área do Organizador');
    expect(orgPage.body).toContain('Organizador A');
  });

  it('UI-AUTH-03: POST /logout clears session cookie and invalidates subsequent access', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=org.b@catraca.local&password=SenhaOrgB123!',
    });
    const cookieHeader = extractCookieHeader(loginRes.headers['set-cookie']);

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/logout',
      headers: { cookie: cookieHeader },
    });
    expect(logoutRes.statusCode).toBe(302);
    expect(logoutRes.headers.location).toBe('/');
    const clearedHeader = extractCookieHeader(logoutRes.headers['set-cookie']);
    expect(clearedHeader).toBe(`${SESSION_COOKIE_NAME}=`);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/organizer',
      headers: { cookie: clearedHeader },
    });
    expect(afterLogout.statusCode).toBe(302);
    expect(afterLogout.headers.location).toBe('/login');
  });

  it('API-RBAC-01: unauthenticated visitor is blocked from /organizer without leaking data', async () => {
    const res = await app.inject({ method: 'GET', url: '/organizer' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/login');
    expect(res.body).not.toContain('Área do Organizador');
    expect(res.body).not.toContain('Organizador A');
  });

  it('API-RBAC-02: authenticated participant receives 403 on /organizer without leaking data', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=participante@catraca.local&password=SenhaPart123!',
    });
    expect(loginRes.statusCode).toBe(302);
    const cookieHeader = extractCookieHeader(loginRes.headers['set-cookie']);

    const res = await app.inject({
      method: 'GET',
      url: '/organizer',
      headers: { cookie: cookieHeader },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('Acesso negado');
    expect(res.body).toContain('Você não tem permissão para acessar esta página.');
    expect(res.body).not.toContain('Área do Organizador');
    expect(res.body).not.toContain('Gerencie seus eventos');
    expect(res.body).not.toContain('Organizador A');
  });

  it('SVC-PARTNERKEY-01: partner API key guard blocks missing/invalid key with 401 unauthorized', async () => {
    const noKey = await app.inject({ method: 'GET', url: '/api/partner/_test_guard' });
    expect(noKey.statusCode).toBe(401);
    expect(noKey.json()).toEqual({ error: 'unauthorized' });

    const wrongKey = await app.inject({
      method: 'GET',
      url: '/api/partner/_test_guard',
      headers: { 'X-Api-Key': 'bad-key' },
    });
    expect(wrongKey.statusCode).toBe(401);
    expect(wrongKey.json()).toEqual({ error: 'unauthorized' });

    const okKey = await app.inject({
      method: 'GET',
      url: '/api/partner/_test_guard',
      headers: { 'X-Api-Key': 'catraca-partner-key-dev-2026' },
    });
    expect(okKey.statusCode).toBe(200);
    expect(okKey.json()).toEqual({ ok: true });
  });
});
