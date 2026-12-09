import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
import { PaymentWorker } from '../../src/modules/gateway/worker.js';
import { TicketRepository } from '../../src/modules/tickets/repository.js';
import { resetDatabase, setupTestPool } from '../helpers/db.js';

const PARTNER_API_KEY = 'catraca-partner-key-dev-2026';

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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  fn: () => Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 40,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) {
      return;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Condition was not met within ${timeoutMs}ms`);
}

describe('F04 — Partner API (Fixed Contract, Error Precedence & Cross-Channel Integration)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let ticketRepo: TicketRepository;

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
    publish = true,
  ): Promise<string> {
    const payload = new URLSearchParams({
      name: 'Jazz no Porão',
      startsAt: futureIso(30),
      location: 'Porão Central',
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
    const eventId = match![1]!;

    if (publish) {
      const pubRes = await app.inject({
        method: 'POST',
        url: `/organizer/events/${eventId}/publish`,
        headers: { cookie },
      });
      expect(pubRes.statusCode).toBe(302);
    }

    return eventId;
  }

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY,
      GATEWAY_FAST_MIN_MS: '60',
      GATEWAY_FAST_MAX_MS: '90',
      GATEWAY_SLOW_MIN_MS: '180',
      GATEWAY_SLOW_MAX_MS: '220',
    });

    app = await buildApp({
      pool,
      config,
      startWorker: false,
    });
    await app.ready();

    ticketRepo = new TicketRepository(pool);
  });

  beforeEach(async () => {
    await resetDatabase(pool);
    await runSeed(pool);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('API-PARTNER-AUTH-01 (CF-04): returns 401 unauthorized across all 3 routes when X-Api-Key is missing or invalid, before any body/event validation', async () => {
    const requests = [
      { method: 'GET' as const, url: '/api/partner/events' },
      {
        method: 'POST' as const,
        url: '/api/partner/events/inexistente/purchases',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ cardNumber: '123' }),
      },
      {
        method: 'POST' as const,
        url: '/api/partner/events/inexistente/purchases',
        headers: { 'content-type': 'application/json' },
        payload: '{malformed-json',
      },
      {
        method: 'POST' as const,
        url: '/api/partner/events/inexistente/purchases',
        headers: { 'content-type': 'text/plain' },
        payload: 'not json at all',
      },
      { method: 'GET' as const, url: '/api/partner/tickets/inexistente' },
    ];

    for (const req of requests) {
      const noKeyRes = await app.inject(req);
      expect(noKeyRes.statusCode).toBe(401);
      expect(noKeyRes.json()).toEqual({ error: 'unauthorized' });

      const wrongKeyRes = await app.inject({
        ...req,
        headers: {
          ...(req.headers ?? {}),
          'x-api-key': 'chave-invalida',
        },
      });
      expect(wrongKeyRes.statusCode).toBe(401);
      expect(wrongKeyRes.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('API-PARTNER-EVENTS-01 (R02, R05, CF-05): lists only published (non-draft, non-cancelled) events with exact contract fields', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');

    const draftId = await createEventAs(
      orgACookie,
      { name: 'Evento Rascunho', capacity: '2', price: '100.00' },
      false,
    );
    const cancelledId = await createEventAs(
      orgACookie,
      { name: 'Evento Cancelado', capacity: '5', price: '50.00' },
      true,
    );
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [cancelledId]);

    const beforePublish = await app.inject({
      method: 'GET',
      url: '/api/partner/events',
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(beforePublish.statusCode).toBe(200);
    expect(beforePublish.json()).toEqual([]);

    // Publish the draft event
    const pubRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${draftId}/publish`,
      headers: { cookie: orgACookie },
    });
    expect(pubRes.statusCode).toBe(302);

    const afterPublish = await app.inject({
      method: 'GET',
      url: '/api/partner/events',
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(afterPublish.statusCode).toBe(200);
    const events = afterPublish.json() as Array<Record<string, unknown>>;
    expect(events).toHaveLength(1);

    const event = events[0]!;
    expect(Object.keys(event).sort()).toEqual([
      'availableSeats',
      'id',
      'name',
      'priceCents',
      'startsAt',
    ]);
    expect(event.id).toBe(draftId);
    expect(event.name).toBe('Evento Rascunho');
    expect(typeof event.startsAt).toBe('string');
    expect(Number.isNaN(Date.parse(String(event.startsAt)))).toBe(false);
    expect(event.priceCents).toBe(10000);
    expect(event.availableSeats).toBe(2);
  });

  it('API-PARTNER-PURCHASE-01 (R06, R08): valid purchase returns immediate 202 pending, reserves seat, and settles to confirmed', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(
      orgACookie,
      { name: 'Show Parceiro', capacity: '2', price: '125.50' },
      true,
    );

    const worker = new PaymentWorker(pool, { pollIntervalMs: 30 });
    worker.start();

    try {
      const startedAt = Date.now();
      const buyRes = await app.inject({
        method: 'POST',
        url: `/api/partner/events/${eventId}/purchases`,
        headers: {
          'x-api-key': PARTNER_API_KEY,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({
          buyerEmail: 'Ana@Example.com',
          cardNumber: '4000000000000001',
        }),
      });
      const elapsedMs = Date.now() - startedAt;

      expect(buyRes.statusCode).toBe(202);
      expect(elapsedMs).toBeLessThan(1000);
      const body = buyRes.json() as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'status', 'ticketId']);
      expect(typeof body.ticketId).toBe('string');
      expect(String(body.code)).toMatch(/^[A-Z0-9]{8}$/);
      expect(body.status).toBe('pending');

      const ticketId = String(body.ticketId);

      // Verify DB persistence: partner_api channel, null user_id, price snapshot
      const dbTicket = await ticketRepo.findById(ticketId);
      expect(dbTicket).not.toBeNull();
      expect(dbTicket?.channel).toBe('partner_api');
      expect(dbTicket?.userId).toBeNull();
      expect(dbTicket?.buyerEmail).toBe('ana@example.com');
      expect(dbTicket?.unitPriceCents).toBe(12550);

      // Seat immediately reserved in GET /api/partner/events
      const eventsRes = await app.inject({
        method: 'GET',
        url: '/api/partner/events',
        headers: { 'x-api-key': PARTNER_API_KEY },
      });
      const listed = eventsRes.json() as Array<{ id: string; availableSeats: number }>;
      expect(listed.find((e) => e.id === eventId)?.availableSeats).toBe(1);

      // Settles to confirmed via PaymentWorker
      await waitForCondition(async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/partner/tickets/${ticketId}`,
          headers: { 'x-api-key': PARTNER_API_KEY },
        });
        return res.statusCode === 200 && res.json().status === 'confirmed';
      });

      const finalTicketRes = await app.inject({
        method: 'GET',
        url: `/api/partner/tickets/${ticketId}`,
        headers: { 'x-api-key': PARTNER_API_KEY },
      });
      expect(finalTicketRes.statusCode).toBe(200);
      expect(finalTicketRes.json()).toEqual({
        ticketId,
        code: body.code,
        eventId,
        status: 'confirmed',
        checkedIn: false,
      });
    } finally {
      await worker.stop();
    }
  });

  it('API-PARTNER-PURCHASE-02 (CF-05): enforces strict error precedence 422 invalid_request -> 404 event_not_available -> 409 sold_out', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const draftId = await createEventAs(orgACookie, { name: 'Draft', capacity: '2' }, false);
    const cancelledId = await createEventAs(orgACookie, { name: 'Cancelled', capacity: '2' }, true);
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [cancelledId]);
    const soldOutId = await createEventAs(orgACookie, { name: 'Cap 1', capacity: '1' }, true);

    // Exhaust the single seat on soldOutId
    const firstBuy = await app.inject({
      method: 'POST',
      url: `/api/partner/events/${soldOutId}/purchases`,
      headers: {
        'x-api-key': PARTNER_API_KEY,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        buyerEmail: 'first@example.com',
        cardNumber: '4000000000000001',
      }),
    });
    expect(firstBuy.statusCode).toBe(202);

    // 1. 422 invalid_request takes precedence EVEN when eventId does not exist
    const invalidCases: Array<{
      headers?: Record<string, string>;
      payload?: string;
    }> = [
      // Malformed JSON
      { headers: { 'content-type': 'application/json' }, payload: '{invalid-json' },
      // Empty JSON body
      { headers: { 'content-type': 'application/json' }, payload: '' },
      // Non-object JSON
      { headers: { 'content-type': 'application/json' }, payload: '[]' },
      { headers: { 'content-type': 'application/json' }, payload: 'null' },
      // Unsupported / missing Content-Type
      {
        headers: { 'content-type': 'text/plain' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com', cardNumber: '4000000000000001' }),
      },
      {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'buyerEmail=ana@example.com&cardNumber=4000000000000001',
      },
      { headers: {}, payload: undefined },
      // Missing fields
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com' }),
      },
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ cardNumber: '4000000000000001' }),
      },
      // Invalid email
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'invalido', cardNumber: '4000000000000001' }),
      },
      // Invalid cardNumber (short, letters, spaces, numeric type)
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com', cardNumber: '123' }),
      },
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com', cardNumber: '400000000000000a' }),
      },
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com', cardNumber: '4000 0000 0000 0001' }),
      },
      {
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ buyerEmail: 'ana@example.com', cardNumber: 4000000000000001 }),
      },
    ];

    for (const invalidCase of invalidCases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/partner/events/evt_inexistente/purchases',
        headers: {
          'x-api-key': PARTNER_API_KEY,
          ...(invalidCase.headers ?? {}),
        },
        payload: invalidCase.payload,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }

    // 2. 404 event_not_available for non-existent, draft, and cancelled events with valid body
    const validBody = JSON.stringify({
      buyerEmail: 'ana@example.com',
      cardNumber: '4000000000000001',
    });

    for (const unavailableId of ['evt_inexistente', draftId, cancelledId]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/partner/events/${unavailableId}/purchases`,
        headers: {
          'x-api-key': PARTNER_API_KEY,
          'content-type': 'application/json',
        },
        payload: validBody,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'event_not_available' });
    }

    // 3. 409 sold_out for published event with 0 available seats
    const soldOutRes = await app.inject({
      method: 'POST',
      url: `/api/partner/events/${soldOutId}/purchases`,
      headers: {
        'x-api-key': PARTNER_API_KEY,
        'content-type': 'application/json',
      },
      payload: validBody,
    });
    expect(soldOutRes.statusCode).toBe(409);
    expect(soldOutRes.json()).toEqual({ error: 'sold_out' });
  });

  it('API-PARTNER-TICKET-01 & API-PARTNER-TICKET-02 (R09, CF-06): looks up tickets from both vitrine and partner_api channels, and returns 404 ticket_not_found when missing', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(orgACookie, { name: 'Cross Channel', capacity: '5' }, true);

    // Ticket 1 via vitrine
    const vitrineBuy = await app.inject({
      method: 'POST',
      url: `/events/${eventId}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
    });
    expect(vitrineBuy.statusCode).toBe(302);
    const vitrineTickets = await ticketRepo.listByEventId(eventId);
    expect(vitrineTickets).toHaveLength(1);
    const vitrineTicket = vitrineTickets[0]!;
    expect(vitrineTicket.channel).toBe('vitrine');

    // Ticket 2 via partner API
    const partnerBuy = await app.inject({
      method: 'POST',
      url: `/api/partner/events/${eventId}/purchases`,
      headers: {
        'x-api-key': PARTNER_API_KEY,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        buyerEmail: 'partner@example.com',
        cardNumber: '4000000000000001',
      }),
    });
    expect(partnerBuy.statusCode).toBe(202);
    const partnerBody = partnerBuy.json() as { ticketId: string; code: string };

    // Lookup vitrine ticket via Partner API
    const vitrineLookup = await app.inject({
      method: 'GET',
      url: `/api/partner/tickets/${vitrineTicket.id}`,
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(vitrineLookup.statusCode).toBe(200);
    expect(Object.keys(vitrineLookup.json()).sort()).toEqual([
      'checkedIn',
      'code',
      'eventId',
      'status',
      'ticketId',
    ]);
    expect(vitrineLookup.json()).toEqual({
      ticketId: vitrineTicket.id,
      code: vitrineTicket.code,
      eventId,
      status: 'pending',
      checkedIn: false,
    });

    // Lookup partner ticket via Partner API
    const partnerLookup = await app.inject({
      method: 'GET',
      url: `/api/partner/tickets/${partnerBody.ticketId}`,
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(partnerLookup.statusCode).toBe(200);
    expect(partnerLookup.json()).toEqual({
      ticketId: partnerBody.ticketId,
      code: partnerBody.code,
      eventId,
      status: 'pending',
      checkedIn: false,
    });

    // Non-existent ticket -> 404 ticket_not_found
    const missingLookup = await app.inject({
      method: 'GET',
      url: '/api/partner/tickets/tkt_inexistente',
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(missingLookup.statusCode).toBe(404);
    expect(missingLookup.json()).toEqual({ error: 'ticket_not_found' });
  });

  it('E2E-CF06-CROSSCHANNEL-01 (CF-06): shares capacity between vitrine and API and releases seat after slow decline (0004)', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(orgACookie, { name: 'Evento Compartilhado', capacity: '2' }, true);

    const worker = new PaymentWorker(pool, { pollIntervalMs: 30 });
    worker.start();

    try {
      // 1st seat bought via vitrine and confirmed
      const vitrineBuy = await app.inject({
        method: 'POST',
        url: `/events/${eventId}/purchase`,
        headers: {
          cookie: partCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
      });
      expect(vitrineBuy.statusCode).toBe(302);

      await waitForCondition(async () => {
        const tickets = await ticketRepo.listByEventId(eventId);
        return tickets.length === 1 && tickets[0]!.status === 'confirmed';
      });

      // Pause worker to deterministically observe pending state on slow card 0004
      await worker.stop();

      const slowBuy = await app.inject({
        method: 'POST',
        url: `/api/partner/events/${eventId}/purchases`,
        headers: {
          'x-api-key': PARTNER_API_KEY,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({
          buyerEmail: 'lento@example.com',
          cardNumber: '4000000000000004',
        }),
      });
      expect(slowBuy.statusCode).toBe(202);
      const slowTicketId = (slowBuy.json() as { ticketId: string }).ticketId;

      // While pending: availableSeats === 0, API returns 409 sold_out, vitrine shows "Ingressos esgotados"
      const extraApiRes = await app.inject({
        method: 'POST',
        url: `/api/partner/events/${eventId}/purchases`,
        headers: {
          'x-api-key': PARTNER_API_KEY,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({
          buyerEmail: 'extra@example.com',
          cardNumber: '4000000000000001',
        }),
      });
      expect(extraApiRes.statusCode).toBe(409);
      expect(extraApiRes.json()).toEqual({ error: 'sold_out' });

      const vitrineSoldOut = await app.inject({
        method: 'GET',
        url: '/',
        headers: { cookie: partCookie },
      });
      expect(vitrineSoldOut.statusCode).toBe(200);
      expect(vitrineSoldOut.body).toContain('Ingressos esgotados');

      // Resume worker -> slow card 0004 settles to declined and frees the seat
      worker.start();

      await waitForCondition(async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/partner/tickets/${slowTicketId}`,
          headers: { 'x-api-key': PARTNER_API_KEY },
        });
        return res.statusCode === 200 && res.json().status === 'declined';
      });

      const eventsAfterDecline = await app.inject({
        method: 'GET',
        url: '/api/partner/events',
        headers: { 'x-api-key': PARTNER_API_KEY },
      });
      const listAfter = eventsAfterDecline.json() as Array<{ id: string; availableSeats: number }>;
      expect(listAfter.find((e) => e.id === eventId)?.availableSeats).toBe(1);

      const vitrineAfterDecline = await app.inject({
        method: 'GET',
        url: '/',
        headers: { cookie: partCookie },
      });
      expect(vitrineAfterDecline.statusCode).toBe(200);
      expect(vitrineAfterDecline.body).not.toContain('Ingressos esgotados');
    } finally {
      await worker.stop();
    }
  });
});
