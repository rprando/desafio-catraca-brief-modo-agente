import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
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

describe('F04 — Partner API Concurrency Burst (R07)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let baseUrl: string;
  let ticketRepo: TicketRepository;

  async function loginAsOrganizerA(): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        email: 'org.a@catraca.local',
        password: 'SenhaOrgA123!',
      }).toString(),
    });
    expect(res.statusCode).toBe(302);
    return extractCookieHeader(res.headers['set-cookie']);
  }

  async function createPublishedEvent(cookie: string, name: string, capacity: number): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/organizer/events',
      headers: {
        cookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name,
        startsAt: futureIso(30),
        location: 'Arena Concorrência',
        capacity: String(capacity),
        price: '75.00',
      }).toString(),
    });
    expect(res.statusCode).toBe(302);
    const match = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(String(res.headers.location || ''));
    expect(match).not.toBeNull();
    const eventId = match![1]!;

    const pubRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/publish`,
      headers: { cookie },
    });
    expect(pubRes.statusCode).toBe(302);

    return eventId;
  }

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY,
    });

    app = await buildApp({
      pool,
      config,
      startWorker: false,
    });
    baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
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

  it('E2E-PARTNER-BURST-01 (R07, CF-06): 2 independent rounds of 30 simultaneous HTTP purchases on capacity-5 events yield exactly 5x 202 and 25x 409 sold_out', async () => {
    const orgACookie = await loginAsOrganizerA();

    for (const round of [1, 2]) {
      const eventId = await createPublishedEvent(orgACookie, `Rajada Rodada ${round}`, 5);

      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          fetch(`${baseUrl}/api/partner/events/${eventId}/purchases`, {
            method: 'POST',
            headers: {
              'X-Api-Key': PARTNER_API_KEY,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              buyerEmail: `burst.r${round}.u${index}@example.com`,
              cardNumber: '4000000000000001',
            }),
          }).then(async (res) => ({
            status: res.status,
            body: (await res.json()) as Record<string, unknown>,
          })),
        ),
      );

      const accepted = responses.filter((r) => r.status === 202);
      const soldOut = responses.filter((r) => r.status === 409);
      const unexpected = responses.filter((r) => r.status !== 202 && r.status !== 409);

      expect(unexpected).toEqual([]);
      expect(accepted).toHaveLength(5);
      expect(soldOut).toHaveLength(25);

      const ticketIds = new Set<string>();
      const codes = new Set<string>();
      for (const item of accepted) {
        expect(item.body.status).toBe('pending');
        expect(typeof item.body.ticketId).toBe('string');
        expect(String(item.body.code)).toMatch(/^[A-Z0-9]{8}$/);
        ticketIds.add(String(item.body.ticketId));
        codes.add(String(item.body.code));
      }
      expect(ticketIds.size).toBe(5);
      expect(codes.size).toBe(5);

      for (const item of soldOut) {
        expect(item.body).toEqual({ error: 'sold_out' });
      }

      // Verify availableSeats === 0 via Partner API
      const listRes = await fetch(`${baseUrl}/api/partner/events`, {
        headers: { 'X-Api-Key': PARTNER_API_KEY },
      });
      expect(listRes.status).toBe(200);
      const events = (await listRes.json()) as Array<{ id: string; availableSeats: number }>;
      expect(events.find((e) => e.id === eventId)?.availableSeats).toBe(0);

      // Verify exact DB persistence (5 occupied seats, no overselling)
      const occupiedSeats = await ticketRepo.countOccupiedSeats(eventId);
      expect(occupiedSeats).toBe(5);
      const tickets = await ticketRepo.listByEventId(eventId);
      expect(tickets).toHaveLength(5);
      for (const ticket of tickets) {
        expect(ticket.channel).toBe('partner_api');
        expect(ticket.userId).toBeNull();
        expect(ticket.status).toBe('pending');
      }
    }
  });
});
