import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
import { EventRepository } from '../../src/modules/events/repository.js';
import { SimulatedPaymentGateway } from '../../src/modules/gateway/simulator.js';
import { PaymentWorker } from '../../src/modules/gateway/worker.js';
import { TicketRepository } from '../../src/modules/tickets/repository.js';
import {
  EventNotAvailableError,
  InvalidRequestError,
  PurchaseService,
  SoldOutError,
} from '../../src/modules/tickets/service.js';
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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  fn: () => Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 50,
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

describe('F03 — Seat Engine, Async Gateway, Vitrine Purchase, My Tickets & R03 Capacity', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let eventRepo: EventRepository;
  let ticketRepo: TicketRepository;
  let purchaseService: PurchaseService;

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
      name: 'Show F03',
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
      PARTNER_API_KEY: 'catraca-partner-key-dev-2026',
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

    eventRepo = new EventRepository(pool);
    ticketRepo = new TicketRepository(pool);
    const gateway = new SimulatedPaymentGateway({
      fastMinMs: config.gatewayFastMinMs,
      fastMaxMs: config.gatewayFastMaxMs,
      slowMinMs: config.gatewaySlowMinMs,
      slowMaxMs: config.gatewaySlowMaxMs,
    });
    purchaseService = new PurchaseService(pool, eventRepo, ticketRepo, gateway);
  });

  beforeEach(async () => {
    await resetDatabase(pool);
    await runSeed(pool);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('SVC-PURCHASE-01: rejects card numbers outside 16 digits without inserting tickets or reducing availability', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, { capacity: '2' }, true);

    for (const invalidCard of ['123', '400000000000000a', '4000 0000 0000 0001', '']) {
      await expect(
        purchaseService.purchaseTicket({
          eventId,
          buyerEmail: 'participante@catraca.local',
          cardNumber: invalidCard,
          channel: 'vitrine',
        }),
      ).rejects.toBeInstanceOf(InvalidRequestError);
    }

    const event = await eventRepo.findByIdWithAvailability(eventId);
    expect(event?.occupiedSeats).toBe(0);
    expect(event?.availableSeats).toBe(2);

    const tickets = await ticketRepo.listByEventId(eventId);
    expect(tickets).toHaveLength(0);
  });

  it('SVC-PURCHASE-02 (R07): prevents overselling under concurrent purchase calls (10 calls on cap 3 and 30 calls on cap 5)', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');

    // Scenario 1: 10 simultaneous purchases on capacity 3
    const eventCap3 = await createEventAs(orgACookie, { name: 'Cap 3', capacity: '3' }, true);
    const results10 = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        purchaseService.purchaseTicket({
          eventId: eventCap3,
          buyerEmail: `buyer${i}@test.local`,
          cardNumber: '4000000000000001',
          channel: 'partner_api',
        }),
      ),
    );

    const fulfilled10 = results10.filter((r) => r.status === 'fulfilled');
    const rejected10 = results10.filter((r) => r.status === 'rejected');
    expect(fulfilled10).toHaveLength(3);
    expect(rejected10).toHaveLength(7);
    for (const rej of rejected10) {
      expect((rej as PromiseRejectedResult).reason).toBeInstanceOf(SoldOutError);
    }

    const occupiedCap3 = await ticketRepo.countOccupiedSeats(eventCap3);
    expect(occupiedCap3).toBe(3);

    // Scenario 2: 30 simultaneous purchases on capacity 5
    const eventCap5 = await createEventAs(orgACookie, { name: 'Cap 5', capacity: '5' }, true);
    const results30 = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        purchaseService.purchaseTicket({
          eventId: eventCap5,
          buyerEmail: `burst${i}@test.local`,
          cardNumber: '4000000000000001',
          channel: 'partner_api',
        }),
      ),
    );

    const fulfilled30 = results30.filter((r) => r.status === 'fulfilled');
    const rejected30 = results30.filter((r) => r.status === 'rejected');
    expect(fulfilled30).toHaveLength(5);
    expect(rejected30).toHaveLength(25);
    for (const rej of rejected30) {
      expect((rej as PromiseRejectedResult).reason).toBeInstanceOf(SoldOutError);
    }
    expect(await ticketRepo.countOccupiedSeats(eventCap5)).toBe(5);
  });

  it('SVC-CF03-DRAFT-01: rejects purchase for draft, cancelled, and non-existent events', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const draftEventId = await createEventAs(orgACookie, { name: 'Rascunho' }, false);

    await expect(
      purchaseService.purchaseTicket({
        eventId: draftEventId,
        buyerEmail: 'participante@catraca.local',
        cardNumber: '4000000000000001',
        channel: 'vitrine',
      }),
    ).rejects.toBeInstanceOf(EventNotAvailableError);

    const cancelledEventId = await createEventAs(orgACookie, { name: 'Cancelado' }, true);
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [cancelledEventId]);

    await expect(
      purchaseService.purchaseTicket({
        eventId: cancelledEventId,
        buyerEmail: 'participante@catraca.local',
        cardNumber: '4000000000000001',
        channel: 'vitrine',
      }),
    ).rejects.toBeInstanceOf(EventNotAvailableError);

    await expect(
      purchaseService.purchaseTicket({
        eventId: 'evt_inexistente',
        buyerEmail: 'participante@catraca.local',
        cardNumber: '4000000000000001',
        channel: 'vitrine',
      }),
    ).rejects.toBeInstanceOf(EventNotAvailableError);

    const count = await pool.query<{ count: string }>('SELECT COUNT(*) AS count FROM tickets');
    expect(Number(count.rows[0]?.count)).toBe(0);
  });

  it('SVC-PRICE-SNAPSHOT-01 (R03, CF-03): preserves unit_price_cents of earlier tickets after event price change', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(
      orgACookie,
      { name: 'Show Preco', capacity: '5', price: '100.00' },
      true,
    );

    const first = await purchaseService.purchaseTicket({
      eventId,
      buyerEmail: 'first@test.local',
      cardNumber: '4000000000000001',
      channel: 'vitrine',
    });

    // Organizer changes price to R$ 150,00
    const editRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ price: '150.00' }).toString(),
    });
    expect(editRes.statusCode).toBe(302);

    const second = await purchaseService.purchaseTicket({
      eventId,
      buyerEmail: 'second@test.local',
      cardNumber: '4000000000000001',
      channel: 'vitrine',
    });

    const firstRecord = await ticketRepo.findById(first.ticketId);
    const secondRecord = await ticketRepo.findById(second.ticketId);
    expect(firstRecord?.unitPriceCents).toBe(10000);
    expect(secondRecord?.unitPriceCents).toBe(15000);
  });

  it('UI-PURCHASE-01 & WRK-GATEWAY-01: vitrine purchase responds immediately as pending, settles to confirmed, and displays in Meus ingressos', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(
      orgACookie,
      { name: 'Show Confirmado', capacity: '2', price: '100.00' },
      true,
    );

    const worker = new PaymentWorker(pool, { pollIntervalMs: 30 });
    worker.start();

    try {
      const startedAt = Date.now();
      const buyRes = await app.inject({
        method: 'POST',
        url: `/events/${eventId}/purchase`,
        headers: {
          cookie: partCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
      });
      const elapsedMs = Date.now() - startedAt;

      expect(buyRes.statusCode).toBe(302);
      expect(buyRes.headers.location).toBe('/my-tickets?purchased=1');
      expect(elapsedMs).toBeLessThan(1000);

      // Immediately occupies seat and appears as pending in Meus ingressos
      const pendingPage = await app.inject({
        method: 'GET',
        url: '/my-tickets',
        headers: { cookie: partCookie },
      });
      expect(pendingPage.statusCode).toBe(200);
      expect(pendingPage.body).toContain('Show Confirmado');
      expect(pendingPage.body).toContain('pendente');

      const tickets = await ticketRepo.listByEventId(eventId);
      expect(tickets).toHaveLength(1);
      const ticket = tickets[0]!;
      expect(ticket.code).toMatch(/^[A-Z0-9]{8}$/);
      expect(pendingPage.body).toContain(ticket.code);

      const eventBeforeSettle = await eventRepo.findByIdWithAvailability(eventId);
      expect(eventBeforeSettle?.availableSeats).toBe(1);

      // Wait for PaymentWorker to settle pending -> confirmed
      await waitForCondition(async () => {
        const refreshed = await ticketRepo.findById(ticket.id);
        return refreshed?.status === 'confirmed';
      });

      const confirmedPage = await app.inject({
        method: 'GET',
        url: '/my-tickets',
        headers: { cookie: partCookie },
      });
      expect(confirmedPage.statusCode).toBe(200);
      expect(confirmedPage.body).toContain('Show Confirmado');
      expect(confirmedPage.body).toContain('confirmado');
      expect(confirmedPage.body).toContain(ticket.code);

      const eventAfterSettle = await eventRepo.findByIdWithAvailability(eventId);
      expect(eventAfterSettle?.availableSeats).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  it('WRK-GATEWAY-02 (R05, R08): declined cards (0002, 0004, other endings) occupy seat while pending and release seat on decline', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(
      orgACookie,
      { name: 'Show Recusa', capacity: '1', price: '80.00' },
      true,
    );

    const worker = new PaymentWorker(pool, { pollIntervalMs: 30 });

    try {
      for (const cardNumber of ['4000000000000002', '4000000000000004', '4000000000009999']) {
        // Pause worker before purchase so we deterministically observe availableSeats = 0 while pending
        await worker.stop();

        const buyRes = await app.inject({
          method: 'POST',
          url: `/events/${eventId}/purchase`,
          headers: {
            cookie: partCookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          payload: new URLSearchParams({ cardNumber }).toString(),
        });
        expect(buyRes.statusCode).toBe(302);

        const duringPending = await eventRepo.findByIdWithAvailability(eventId);
        expect(duringPending?.availableSeats).toBe(0);

        const vitrineWhilePending = await app.inject({ method: 'GET', url: '/' });
        expect(vitrineWhilePending.body).toContain('Ingressos esgotados');

        worker.start();

        await waitForCondition(async () => {
          const ev = await eventRepo.findByIdWithAvailability(eventId);
          return ev?.availableSeats === 1;
        });

        const myTicketsRes = await app.inject({
          method: 'GET',
          url: '/my-tickets',
          headers: { cookie: partCookie },
        });
        expect(myTicketsRes.body).toContain('recusado');
      }
    } finally {
      await worker.stop();
    }
  });

  it('R11 worker immunity: PaymentWorker ignores pending tickets when event is already cancelled', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, { name: 'Show Cancelado R11', capacity: '2' }, true);

    const purchased = await purchaseService.purchaseTicket({
      eventId,
      buyerEmail: 'participante@catraca.local',
      cardNumber: '4000000000000003',
      channel: 'vitrine',
    });

    // Simulate event cancellation before late gateway approval arrives
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [eventId]);
    await pool.query(`UPDATE tickets SET status = 'cancelled' WHERE id = $1`, [purchased.ticketId]);
    // Make job due immediately
    await pool.query(
      `UPDATE payment_jobs SET process_after = NOW() - INTERVAL '1 second' WHERE ticket_id = $1`,
      [purchased.ticketId],
    );

    const worker = new PaymentWorker(pool, { pollIntervalMs: 30 });
    const processed = await worker.processDueJobs();
    expect(processed).toBe(1);

    const ticketAfter = await ticketRepo.findById(purchased.ticketId);
    expect(ticketAfter?.status).toBe('cancelled');

    const jobAfter = await pool.query<{ processed_at: Date | null }>(
      'SELECT processed_at FROM payment_jobs WHERE ticket_id = $1',
      [purchased.ticketId],
    );
    expect(jobAfter.rows[0]?.processed_at).not.toBeNull();
  });

  it('UI-PURCHASE-02 & UI-SOLDOUT-01: invalid card returns 422; sold out event shows Ingressos esgotados and rejects extra purchase with 409', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(orgACookie, { name: 'Show Lotado', capacity: '1' }, true);

    // Invalid card rejected before creating ticket
    const invalidRes = await app.inject({
      method: 'POST',
      url: `/events/${eventId}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '12345' }).toString(),
    });
    expect(invalidRes.statusCode).toBe(422);
    expect(invalidRes.body).toContain('16 dígitos');
    expect(await ticketRepo.listByEventId(eventId)).toHaveLength(0);

    // Buy the only available seat
    const okRes = await app.inject({
      method: 'POST',
      url: `/events/${eventId}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
    });
    expect(okRes.statusCode).toBe(302);

    // Vitrine must display literally "Ingressos esgotados" and hide purchase form
    const vitrineRes = await app.inject({
      method: 'GET',
      url: '/',
      headers: { cookie: partCookie },
    });
    expect(vitrineRes.statusCode).toBe(200);
    expect(vitrineRes.body).toContain('Ingressos esgotados');
    expect(vitrineRes.body).not.toContain(`/events/${eventId}/purchase`);

    // Direct POST when sold out returns 409 with literal "Ingressos esgotados"
    const extraRes = await app.inject({
      method: 'POST',
      url: `/events/${eventId}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
    });
    expect(extraRes.statusCode).toBe(409);
    expect(extraRes.body).toContain('Ingressos esgotados');
    expect(await ticketRepo.listByEventId(eventId)).toHaveLength(1);
  });

  it('UI-CAPACITY-01 (R03, CF-03): rejects reducing capacity below occupied seats (pending + confirmed) and accepts increase', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const eventId = await createEventAs(orgACookie, { name: 'Show Lotacao', capacity: '2' }, true);

    // Buy 2 tickets (occupying all 2 seats)
    for (let i = 0; i < 2; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: `/events/${eventId}/purchase`,
        headers: {
          cookie: partCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
      });
      expect(res.statusCode).toBe(302);
    }

    // Attempt to reduce capacity from 2 to 1 -> rejected with 422
    const reduceRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ capacity: '1' }).toString(),
    });
    expect(reduceRes.statusCode).toBe(422);
    expect(reduceRes.body).toContain('vagas ocupadas (2)');

    const afterReject = await eventRepo.findByIdWithAvailability(eventId);
    expect(afterReject?.capacity).toBe(2);
    expect(afterReject?.availableSeats).toBe(0);

    // Increase capacity from 2 to 3 -> accepted and availableSeats becomes 1
    const increaseRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ capacity: '3' }).toString(),
    });
    expect(increaseRes.statusCode).toBe(302);

    const afterIncrease = await eventRepo.findByIdWithAvailability(eventId);
    expect(afterIncrease?.capacity).toBe(3);
    expect(afterIncrease?.availableSeats).toBe(1);
  });

  it('E2E-CF02-MYTICKETS-01 (CF-02): newly registered participant buys ticket and only sees their own tickets in Meus ingressos', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, { name: 'Show Exclusivo P2', capacity: '5' }, true);

    // Register new participant via /register
    const regRes = await app.inject({
      method: 'POST',
      url: '/register',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        name: 'Maria Participante',
        email: 'maria@catraca.local',
        password: 'SenhaMaria123!',
      }).toString(),
    });
    expect(regRes.statusCode).toBe(302);
    const mariaCookie = extractCookieHeader(regRes.headers['set-cookie']);

    // Maria buys a ticket
    const buyRes = await app.inject({
      method: 'POST',
      url: `/events/${eventId}/purchase`,
      headers: {
        cookie: mariaCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
    });
    expect(buyRes.statusCode).toBe(302);

    const tickets = await ticketRepo.listByEventId(eventId);
    expect(tickets).toHaveLength(1);
    const mariaCode = tickets[0]!.code;

    // Maria sees her ticket
    const mariaTicketsRes = await app.inject({
      method: 'GET',
      url: '/my-tickets',
      headers: { cookie: mariaCookie },
    });
    expect(mariaTicketsRes.statusCode).toBe(200);
    expect(mariaTicketsRes.body).toContain('Show Exclusivo P2');
    expect(mariaTicketsRes.body).toContain('pendente');
    expect(mariaTicketsRes.body).toContain(mariaCode);

    // Seed participant does NOT see Maria's ticket
    const seedPartCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');
    const seedTicketsRes = await app.inject({
      method: 'GET',
      url: '/my-tickets',
      headers: { cookie: seedPartCookie },
    });
    expect(seedTicketsRes.statusCode).toBe(200);
    expect(seedTicketsRes.body).not.toContain('Show Exclusivo P2');
    expect(seedTicketsRes.body).not.toContain(mariaCode);

    // Unauthenticated visitor is redirected to /login; organizer gets 403
    const anonRes = await app.inject({ method: 'GET', url: '/my-tickets' });
    expect(anonRes.statusCode).toBe(302);
    expect(anonRes.headers.location).toBe('/login');

    const orgTicketsRes = await app.inject({
      method: 'GET',
      url: '/my-tickets',
      headers: { cookie: orgACookie },
    });
    expect(orgTicketsRes.statusCode).toBe(403);
  });
});
