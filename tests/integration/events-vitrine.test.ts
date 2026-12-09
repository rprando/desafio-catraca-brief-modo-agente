import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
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

function futureIso(daysFromNow = 30): string {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000).toISOString();
}

function pastIso(daysAgo = 1): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

describe('F02 — Organizer Event Management, Public Vitrine & R13 Isolation', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  async function loginAs(email: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ email, password }).toString(),
    });
    expect(res.statusCode).toBe(302);
    const cookie = extractCookieHeader(res.headers['set-cookie']);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);
    return cookie;
  }

  async function createEventAs(
    cookie: string,
    overrides?: Partial<Record<string, string>>,
  ): Promise<string> {
    const payload = new URLSearchParams({
      name: 'Show E1',
      startsAt: futureIso(30),
      location: 'Bar Central',
      capacity: '2',
      price: '100.00',
      ...overrides,
    }).toString();

    const res = await app.inject({
      method: 'POST',
      url: '/organizer/events',
      headers: {
        cookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload,
    });

    expect(res.statusCode).toBe(302);
    const location = String(res.headers.location || '');
    const match = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(location);
    expect(match).not.toBeNull();
    return match![1]!;
  }

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY: 'catraca-partner-key-dev-2026',
    });
    app = await buildApp({ pool, config });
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

  it('UI-EVENT-CREATE-01: Organizer A creates valid event in draft and redirects to exclusive management URL', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie);

    const dbRow = await pool.query<{
      name: string;
      location: string;
      capacity: number;
      price_cents: number;
      status: string;
    }>('SELECT name, location, capacity, price_cents, status FROM events WHERE id = $1', [
      eventId,
    ]);
    expect(dbRow.rows).toEqual([
      {
        name: 'Show E1',
        location: 'Bar Central',
        capacity: 2,
        price_cents: 10000,
        status: 'draft',
      },
    ]);

    const manageRes = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgACookie },
    });
    expect(manageRes.statusCode).toBe(200);
    expect(manageRes.body).toContain('Show E1');
    expect(manageRes.body).toContain('Rascunho');
    expect(manageRes.body).toContain(`/organizer/events/${eventId}`);
    expect(manageRes.body).toContain('R$ 100,00');
  });

  it('UI-EVENT-CREATE-02 (R01): rejects past start date, invalid capacity, and price <= 0 without persisting', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');

    const pastRes = await app.inject({
      method: 'POST',
      url: '/organizer/events',
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name: 'Show Ontem',
        startsAt: pastIso(1),
        location: 'Bar Central',
        capacity: '10',
        price: '100.00',
      }).toString(),
    });
    expect(pastRes.statusCode).toBe(422);
    expect(pastRes.body).toContain('A data de início deve estar no futuro.');

    const invalidCapacityRes = await app.inject({
      method: 'POST',
      url: '/organizer/events',
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name: 'Show Invalido',
        startsAt: futureIso(10),
        location: 'Bar Central',
        capacity: '0',
        price: '0.00',
      }).toString(),
    });
    expect(invalidCapacityRes.statusCode).toBe(422);

    const countRes = await pool.query<{ count: string }>('SELECT COUNT(*) AS count FROM events');
    expect(Number(countRes.rows[0]?.count)).toBe(0);
  });

  it('UI-EVENT-VISIBILITY-01 & 02 (R02): draft is hidden on vitrine; published appears with price and available seats; cancelled is hidden', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie);

    // Draft must not appear on public vitrine
    const draftVitrine = await app.inject({ method: 'GET', url: '/' });
    expect(draftVitrine.statusCode).toBe(200);
    expect(draftVitrine.body).not.toContain('Show E1');
    expect(draftVitrine.body).not.toContain(eventId);

    // Publish event
    const publishRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/publish`,
      headers: { cookie: orgACookie },
    });
    expect(publishRes.statusCode).toBe(302);
    expect(publishRes.headers.location).toBe(`/organizer/events/${eventId}?published=1`);

    const statusCheck = await pool.query<{ status: string }>(
      'SELECT status FROM events WHERE id = $1',
      [eventId],
    );
    expect(statusCheck.rows[0]?.status).toBe('published');

    // Published event appears on public vitrine
    const pubVitrine = await app.inject({ method: 'GET', url: '/' });
    expect(pubVitrine.statusCode).toBe(200);
    expect(pubVitrine.body).toContain('Show E1');
    expect(pubVitrine.body).toContain('Bar Central');
    expect(pubVitrine.body).toContain('R$ 100,00');
    expect(pubVitrine.body).toContain('2 vagas disponíveis');

    // Cancelled event must be hidden from vitrine and blocked from edit/republish
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [eventId]);

    const cancelledVitrine = await app.inject({ method: 'GET', url: '/' });
    expect(cancelledVitrine.statusCode).toBe(200);
    expect(cancelledVitrine.body).not.toContain('Show E1');

    const editCancelled = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ capacity: '5', price: '200.00' }).toString(),
    });
    expect(editCancelled.statusCode).toBe(409);

    const republishCancelled = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/publish`,
      headers: { cookie: orgACookie },
    });
    expect(republishCancelled.statusCode).toBe(409);
  });

  it('UI-EVENT-EDIT-01 & 02 (R01, R03, R04): updates capacity/price, rejects past date on edit, and rejects capacity below occupied seats', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie);

    // Edit capacity to 3 and price to 150.00
    const editRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name: 'Show E1',
        startsAt: futureIso(35),
        location: 'Bar Central',
        capacity: '3',
        price: '150.00',
      }).toString(),
    });
    expect(editRes.statusCode).toBe(302);
    expect(editRes.headers.location).toBe(`/organizer/events/${eventId}?saved=1`);

    const afterEdit = await pool.query<{ capacity: number; price_cents: number }>(
      'SELECT capacity, price_cents FROM events WHERE id = $1',
      [eventId],
    );
    expect(afterEdit.rows[0]).toEqual({ capacity: 3, price_cents: 15000 });

    const pageAfterEdit = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgACookie },
    });
    expect(pageAfterEdit.statusCode).toBe(200);
    expect(pageAfterEdit.body).toContain('R$ 150,00');
    expect(pageAfterEdit.body).toContain('3');

    // UI-EVENT-EDIT-02: reject past date without changing persisted values
    const pastEditRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name: 'Show Alterado Indevidamente',
        startsAt: pastIso(2),
        location: 'Outro Lugar',
        capacity: '10',
        price: '500.00',
      }).toString(),
    });
    expect(pastEditRes.statusCode).toBe(422);
    expect(pastEditRes.body).toContain('A data de início deve estar no futuro.');

    const unchanged = await pool.query<{
      name: string;
      capacity: number;
      price_cents: number;
    }>('SELECT name, capacity, price_cents FROM events WHERE id = $1', [eventId]);
    expect(unchanged.rows[0]).toEqual({
      name: 'Show E1',
      capacity: 3,
      price_cents: 15000,
    });

    // R03 extension hook: reject reducing capacity below occupied seats (pending + confirmed)
    await pool.query(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, channel, status, unit_price_cents)
       VALUES
         ('tkt_1', $1, NULL, 'a@test.local', 'CODE0001', 'partner_api', 'confirmed', 15000),
         ('tkt_2', $1, NULL, 'b@test.local', 'CODE0002', 'partner_api', 'pending', 15000)`,
      [eventId],
    );

    const reduceTooLow = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        capacity: '1',
      }).toString(),
    });
    expect(reduceTooLow.statusCode).toBe(422);

    const reduceToOccupied = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        capacity: '2',
      }).toString(),
    });
    expect(reduceToOccupied.statusCode).toBe(302);
  });

  it('UI-ISOLATION-01 & 02 (R13): Organizer B cannot list, view, edit, or publish Organizer A events without any data leak', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');

    const eventAId = await createEventAs(orgACookie, {
      name: 'Show Secreto E1',
      location: 'Bar Secreto A',
      capacity: '479',
      price: '123.45',
    });

    // Org B list does not contain Org A's event
    const orgBList = await app.inject({
      method: 'GET',
      url: '/organizer',
      headers: { cookie: orgBCookie },
    });
    expect(orgBList.statusCode).toBe(200);
    expect(orgBList.body).not.toContain('Show Secreto E1');
    expect(orgBList.body).not.toContain('Bar Secreto A');
    expect(orgBList.body).not.toContain(eventAId);

    // Org B direct URL GET returns 403 with zero event data leaked
    const orgBDirect = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventAId}`,
      headers: { cookie: orgBCookie },
    });
    expect(orgBDirect.statusCode).toBe(403);
    expect(orgBDirect.body).not.toContain('Show Secreto E1');
    expect(orgBDirect.body).not.toContain('Bar Secreto A');
    expect(orgBDirect.body).not.toContain('123,45');
    expect(orgBDirect.body).not.toContain('479');
    expect(orgBDirect.body).not.toContain(eventAId);

    // Org B POST edit & publish blocked with 403
    const orgBEdit = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventAId}/edit`,
      headers: {
        cookie: orgBCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ name: 'Hackeado', price: '1.00' }).toString(),
    });
    expect(orgBEdit.statusCode).toBe(403);
    expect(orgBEdit.body).not.toContain('Show Secreto E1');

    const orgBPublish = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventAId}/publish`,
      headers: { cookie: orgBCookie },
    });
    expect(orgBPublish.statusCode).toBe(403);
    expect(orgBPublish.body).not.toContain('Show Secreto E1');

    // Verify Org A's event remained untouched in DB
    const dbCheck = await pool.query<{ name: string; status: string; price_cents: number }>(
      'SELECT name, status, price_cents FROM events WHERE id = $1',
      [eventAId],
    );
    expect(dbCheck.rows[0]).toEqual({
      name: 'Show Secreto E1',
      status: 'draft',
      price_cents: 12345,
    });
  });

  it('E2E-CF01-ACCESS-01 (CF-01, R13): participant and unauthenticated visitor are blocked from direct management URL with zero data leak', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, {
      name: 'Show E1 CF01',
      location: 'Palco Principal',
      capacity: '25',
      price: '199.00',
    });

    await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/publish`,
      headers: { cookie: orgACookie },
    });

    // Authenticated Participant Seed -> 403 without any event data
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const partRes = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: partCookie },
    });
    expect(partRes.statusCode).toBe(403);
    expect(partRes.body).not.toContain('Show E1 CF01');
    expect(partRes.body).not.toContain('Palco Principal');
    expect(partRes.body).not.toContain('199,00');
    expect(partRes.body).not.toContain(eventId);

    const partPostEdit = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ name: 'Tentativa' }).toString(),
    });
    expect(partPostEdit.statusCode).toBe(403);
    expect(partPostEdit.body).not.toContain('Show E1 CF01');

    // Unauthenticated visitor -> 302 /login without any event data
    const anonRes = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
    });
    expect(anonRes.statusCode).toBe(302);
    expect(anonRes.headers.location).toBe('/login');
    expect(anonRes.body).not.toContain('Show E1 CF01');
    expect(anonRes.body).not.toContain('Palco Principal');
    expect(anonRes.body).not.toContain('199,00');
    expect(anonRes.body).not.toContain(eventId);

    const anonPostCreate = await app.inject({
      method: 'POST',
      url: '/organizer/events',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        name: 'Evento Anonimo',
        startsAt: futureIso(10),
        location: 'Local',
        capacity: '5',
        price: '50.00',
      }).toString(),
    });
    expect(anonPostCreate.statusCode).toBe(302);
    expect(anonPostCreate.headers.location).toBe('/login');
  });

  it('returns 404 when organizer requests a non-existent event', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const res = await app.inject({
      method: 'GET',
      url: '/organizer/events/evt_doesnotexist',
      headers: { cookie: orgACookie },
    });
    expect(res.statusCode).toBe(404);
  });
});
