import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
import {
  CHECKIN_MESSAGES,
  CheckinService,
} from '../../src/modules/checkin/service.js';
import { DashboardService } from '../../src/modules/dashboard/service.js';
import { EventRepository } from '../../src/modules/events/repository.js';
import { TicketRepository } from '../../src/modules/tickets/repository.js';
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

function extractMetricValue(html: string, metricAttr: string): string {
  const regex = new RegExp(
    `data-metric="${metricAttr}"[\\s\\S]*?<div[^>]*style="[^"]*font-weight:\\s*700[^"]*"[^>]*>([^<]+)<\\/div>`,
  );
  const match = regex.exec(html);
  expect(match, `Expected metric "${metricAttr}" to be rendered in HTML`).not.toBeNull();
  return match![1]!.trim();
}

function extractCheckinMessage(html: string): string {
  const match = /data-testid="checkin-result"[^>]*>([^<]+)<\/div>/.exec(html);
  expect(match, 'Expected checkin-result element in HTML').not.toBeNull();
  return match![1]!.trim();
}

describe('F05 — Ticket Check-in (R10), Organizer Dashboard (R12) & Access Isolation (R13)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let checkinService: CheckinService;
  let dashboardService: DashboardService;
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
      name: 'Show F05',
      startsAt: futureIso(30),
      location: 'Bar Central',
      capacity: '5',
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

  async function insertTicket(params: {
    id: string;
    eventId: string;
    code: string;
    channel?: 'vitrine' | 'partner_api';
    status: 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'refunded';
    unitPriceCents: number;
    checkedIn?: boolean;
    buyerEmail?: string;
  }): Promise<void> {
    await pool.query(
      `
      INSERT INTO tickets (
        id,
        event_id,
        user_id,
        buyer_email,
        code,
        channel,
        status,
        unit_price_cents,
        checked_in,
        checked_in_at
      )
      VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        params.id,
        params.eventId,
        params.buyerEmail ?? 'buyer@catraca.local',
        params.code,
        params.channel ?? 'vitrine',
        params.status,
        params.unitPriceCents,
        params.checkedIn ?? false,
        params.checkedIn ? new Date() : null,
      ],
    );
  }

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY: 'catraca-partner-key-dev-2026',
    });
    app = await buildApp({ pool, config, startWorker: false });
    await app.ready();

    const eventRepo = new EventRepository(pool);
    ticketRepo = new TicketRepository(pool);
    checkinService = new CheckinService(pool, eventRepo, ticketRepo);
    dashboardService = new DashboardService(pool);
  });

  beforeEach(async () => {
    await resetDatabase(pool);
    await runSeed(pool);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('SVC-CHECKIN-01 (R10): enforces Rule 1 (invalid ticket) before Rule 2 (cancelled event), and Rule 2 before Rules 3/4', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');

    const cancelledEventId = await createEventAs(orgACookie, { name: 'Show Cancelado' });
    const otherEventId = await createEventAs(orgBCookie, { name: 'Show Outro' });

    await insertTicket({
      id: 'tkt_canc_ref',
      eventId: cancelledEventId,
      code: 'CANC0001',
      status: 'refunded',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_canc_conf',
      eventId: cancelledEventId,
      code: 'CANC0002',
      status: 'confirmed',
      unitPriceCents: 10000,
      checkedIn: true,
    });
    await insertTicket({
      id: 'tkt_other_ev',
      eventId: otherEventId,
      code: 'OTHR0001',
      status: 'confirmed',
      unitPriceCents: 10000,
    });

    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [cancelledEventId]);

    // (a) Non-existent code on cancelled event -> Rule 1 wins over Rule 2
    const resUnknown = await checkinService.performCheckin({
      eventId: cancelledEventId,
      code: 'ZZZZZZZZ',
    });
    expect(resUnknown.ok).toBe(false);
    expect(resUnknown.message).toBe(CHECKIN_MESSAGES.INVALID_TICKET);

    // Empty / whitespace code -> Rule 1
    const resBlank = await checkinService.performCheckin({
      eventId: cancelledEventId,
      code: '   ',
    });
    expect(resBlank.ok).toBe(false);
    expect(resBlank.message).toBe(CHECKIN_MESSAGES.INVALID_TICKET);

    // Code from another event on cancelled event -> Rule 1 wins over Rule 2
    const resOther = await checkinService.performCheckin({
      eventId: cancelledEventId,
      code: 'OTHR0001',
    });
    expect(resOther.ok).toBe(false);
    expect(resOther.message).toBe(CHECKIN_MESSAGES.INVALID_TICKET);
    expect((await ticketRepo.findById('tkt_other_ev'))?.checkedIn).toBe(false);

    // (b) Ticket belonging to the cancelled event (even refunded or already checked_in) -> Rule 2 wins
    const resCancelledRefunded = await checkinService.performCheckin({
      eventId: cancelledEventId,
      code: 'CANC0001',
    });
    expect(resCancelledRefunded.ok).toBe(false);
    expect(resCancelledRefunded.message).toBe(CHECKIN_MESSAGES.EVENT_CANCELLED);

    const resCancelledUsed = await checkinService.performCheckin({
      eventId: cancelledEventId,
      code: 'CANC0002',
    });
    expect(resCancelledUsed.ok).toBe(false);
    expect(resCancelledUsed.message).toBe(CHECKIN_MESSAGES.EVENT_CANCELLED);

    // Also verify via HTTP UI on cancelled event
    const uiCancelledRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${cancelledEventId}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'CANC0001' }).toString(),
    });
    expect(uiCancelledRes.statusCode).toBe(200);
    expect(extractCheckinMessage(uiCancelledRes.body)).toBe('Evento cancelado');
  });

  it('UI-CHECKIN-01 (R10, CF-09): grants entry once, increments Check-ins without changing Confirmados, blocks duplicate and concurrent check-ins', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, { name: 'Show Entrada', capacity: '3' });

    await insertTicket({
      id: 'tkt_c1',
      eventId,
      code: 'CONF0001',
      channel: 'vitrine',
      status: 'confirmed',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_c2',
      eventId,
      code: 'CONF0002',
      channel: 'partner_api',
      status: 'confirmed',
      unitPriceCents: 10000,
    });

    // First check-in (with surrounding spaces to verify trim)
    const firstRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: '  CONF0001  ' }).toString(),
    });
    expect(firstRes.statusCode).toBe(200);
    expect(extractCheckinMessage(firstRes.body)).toBe('Entrada liberada');
    expect(extractMetricValue(firstRes.body, 'confirmed')).toBe('2');
    expect(extractMetricValue(firstRes.body, 'checked-in')).toBe('1');

    const dbTicket = await ticketRepo.findById('tkt_c1');
    expect(dbTicket?.checkedIn).toBe(true);
    expect(dbTicket?.checkedInAt).not.toBeNull();

    // Second check-in of the same code -> Ingresso já utilizado, Check-ins unchanged
    const secondRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'CONF0001' }).toString(),
    });
    expect(secondRes.statusCode).toBe(200);
    expect(extractCheckinMessage(secondRes.body)).toBe('Ingresso já utilizado');
    expect(extractMetricValue(secondRes.body, 'confirmed')).toBe('2');
    expect(extractMetricValue(secondRes.body, 'checked-in')).toBe('1');

    // Concurrent check-in on CONF0002: exactly 1 succeeds and 4 return Ingresso já utilizado
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        checkinService.performCheckin({ eventId, code: 'CONF0002' }),
      ),
    );
    const granted = concurrent.filter((r) => r.message === 'Entrada liberada');
    const alreadyUsed = concurrent.filter((r) => r.message === 'Ingresso já utilizado');
    expect(granted).toHaveLength(1);
    expect(alreadyUsed).toHaveLength(4);

    const metricsAfter = await dashboardService.getMetrics(eventId);
    expect(metricsAfter.confirmedCount).toBe(2);
    expect(metricsAfter.checkedInCount).toBe(2);
  });

  it('UI-CHECKIN-02, 03 & 04 (R10, CF-08, CF-09): handles non-confirmed tickets, unknown codes, and codes from other events', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');

    const eventE1 = await createEventAs(orgACookie, { name: 'Evento E1' });
    const eventE2 = await createEventAs(orgBCookie, { name: 'Evento E2' });

    await insertTicket({
      id: 'tkt_pend',
      eventId: eventE1,
      code: 'PEND0001',
      status: 'pending',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_decl',
      eventId: eventE1,
      code: 'DECL0001',
      status: 'declined',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_ref',
      eventId: eventE1,
      code: 'REFN0001',
      status: 'refunded',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_e2_c3',
      eventId: eventE2,
      code: 'EV2C0003',
      status: 'confirmed',
      unitPriceCents: 10000,
    });

    // UI-CHECKIN-02: pending, declined, refunded -> Ingresso não confirmado
    for (const code of ['PEND0001', 'DECL0001', 'REFN0001']) {
      const res = await app.inject({
        method: 'POST',
        url: `/organizer/events/${eventE1}/checkin`,
        headers: {
          cookie: orgACookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        payload: new URLSearchParams({ code }).toString(),
      });
      expect(res.statusCode).toBe(200);
      expect(extractCheckinMessage(res.body)).toBe('Ingresso não confirmado');
    }

    // UI-CHECKIN-03: unknown code -> Ingresso inválido para este evento
    const unknownRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE1}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'ZZZZZZZZ' }).toString(),
    });
    expect(unknownRes.statusCode).toBe(200);
    expect(extractCheckinMessage(unknownRes.body)).toBe('Ingresso inválido para este evento');

    // UI-CHECKIN-04: confirmed code from E2 submitted on E1 -> Ingresso inválido para este evento & E2 ticket untouched
    const crossEventRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE1}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'EV2C0003' }).toString(),
    });
    expect(crossEventRes.statusCode).toBe(200);
    expect(extractCheckinMessage(crossEventRes.body)).toBe(
      'Ingresso inválido para este evento',
    );

    const e2Ticket = await ticketRepo.findById('tkt_e2_c3');
    expect(e2Ticket?.checkedIn).toBe(false);
  });

  it('UI-DASHBOARD-01 (R03, R12, CF-08, CF-09): consolidates vitrine + API and sums historical purchase prices after price change', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, {
      name: 'Show Receita',
      capacity: '2',
      price: '100.00',
    });

    // 2 confirmed tickets at R$ 100,00 (1 vitrine + 1 partner_api)
    await insertTicket({
      id: 'tkt_vit_1',
      eventId,
      code: 'VITR0001',
      channel: 'vitrine',
      status: 'confirmed',
      unitPriceCents: 10000,
    });
    await insertTicket({
      id: 'tkt_api_1',
      eventId,
      code: 'PAPI0001',
      channel: 'partner_api',
      status: 'confirmed',
      unitPriceCents: 10000,
    });

    // Organizer increases capacity to 3 and changes price to R$ 150,00
    const editRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        capacity: '3',
        price: '150.00',
      }).toString(),
    });
    expect(editRes.statusCode).toBe(302);

    // 1 confirmed ticket at the new price R$ 150,00
    await insertTicket({
      id: 'tkt_api_2',
      eventId,
      code: 'PAPI0002',
      channel: 'partner_api',
      status: 'confirmed',
      unitPriceCents: 15000,
    });

    const res = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgACookie },
    });
    expect(res.statusCode).toBe(200);

    // All 6 exact labels present
    expect(res.body).toContain('Confirmados');
    expect(res.body).toContain('Pendentes');
    expect(res.body).toContain('Check-ins');
    expect(res.body).toContain('Vagas disponíveis');
    expect(res.body).toContain('Receita');
    expect(res.body).toContain('Estornados');

    // Exact metric values: 2 * 100 + 1 * 150 = R$ 350,00
    expect(extractMetricValue(res.body, 'confirmed')).toBe('3');
    expect(extractMetricValue(res.body, 'pending')).toBe('0');
    expect(extractMetricValue(res.body, 'checked-in')).toBe('0');
    expect(extractMetricValue(res.body, 'available-seats')).toBe('0');
    expect(extractMetricValue(res.body, 'revenue')).toBe('R$ 350,00');
    expect(extractMetricValue(res.body, 'refunded')).toBe('0');
  });

  it('UI-DASHBOARD-02 (R12, CF-09): accurately reflects pending, refunded, declined, checked-in and cancelled states', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const eventId = await createEventAs(orgACookie, {
      name: 'Show Estados',
      capacity: '5',
      price: '120.00',
    });

    await insertTicket({
      id: 'tkt_st_1',
      eventId,
      code: 'STAT0001',
      channel: 'vitrine',
      status: 'confirmed',
      unitPriceCents: 12000,
      checkedIn: true,
    });
    await insertTicket({
      id: 'tkt_st_2',
      eventId,
      code: 'STAT0002',
      channel: 'partner_api',
      status: 'pending',
      unitPriceCents: 12000,
    });
    await insertTicket({
      id: 'tkt_st_3',
      eventId,
      code: 'STAT0003',
      channel: 'vitrine',
      status: 'refunded',
      unitPriceCents: 12000,
      checkedIn: true,
    });
    await insertTicket({
      id: 'tkt_st_4',
      eventId,
      code: 'STAT0004',
      channel: 'partner_api',
      status: 'declined',
      unitPriceCents: 12000,
    });

    const res = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgACookie },
    });
    expect(res.statusCode).toBe(200);
    expect(extractMetricValue(res.body, 'confirmed')).toBe('1');
    expect(extractMetricValue(res.body, 'pending')).toBe('1');
    expect(extractMetricValue(res.body, 'checked-in')).toBe('1');
    expect(extractMetricValue(res.body, 'available-seats')).toBe('3');
    expect(extractMetricValue(res.body, 'revenue')).toBe('R$ 120,00');
    expect(extractMetricValue(res.body, 'refunded')).toBe('1');

    // Simulate cancelled event state (CF-13): 0 confirmed, 0 pending, 0 check-ins, 0 available, R$ 0,00, 2 refunded
    await pool.query(`UPDATE events SET status = 'cancelled' WHERE id = $1`, [eventId]);
    await pool.query(
      `UPDATE tickets SET status = 'refunded' WHERE event_id = $1 AND status = 'confirmed'`,
      [eventId],
    );
    await pool.query(
      `UPDATE tickets SET status = 'cancelled' WHERE event_id = $1 AND status = 'pending'`,
      [eventId],
    );

    const cancelledRes = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgACookie },
    });
    expect(cancelledRes.statusCode).toBe(200);
    expect(extractMetricValue(cancelledRes.body, 'confirmed')).toBe('0');
    expect(extractMetricValue(cancelledRes.body, 'pending')).toBe('0');
    expect(extractMetricValue(cancelledRes.body, 'checked-in')).toBe('0');
    expect(extractMetricValue(cancelledRes.body, 'available-seats')).toBe('0');
    expect(extractMetricValue(cancelledRes.body, 'revenue')).toBe('R$ 0,00');
    expect(extractMetricValue(cancelledRes.body, 'refunded')).toBe('2');
  });

  it('UI-CF07-ACCESS-01 (R13, CF-07): blocks dashboard and check-in for Organizer B, Participant Seed, and unauthenticated visitor without leaking data', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');

    const eventId = await createEventAs(orgACookie, {
      name: 'Show Privado F05',
      location: 'Local Secreto F05',
      capacity: '4',
      price: '432.10',
    });

    await insertTicket({
      id: 'tkt_priv_1',
      eventId,
      code: 'SECR0001',
      status: 'confirmed',
      unitPriceCents: 43210,
    });

    // Organizer B -> 403 on GET dashboard & POST check-in
    const orgBGet = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: orgBCookie },
    });
    expect(orgBGet.statusCode).toBe(403);
    expect(orgBGet.body).not.toContain('Show Privado F05');
    expect(orgBGet.body).not.toContain('432,10');
    expect(orgBGet.body).not.toContain('SECR0001');

    const orgBCheckin = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/checkin`,
      headers: {
        cookie: orgBCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'SECR0001' }).toString(),
    });
    expect(orgBCheckin.statusCode).toBe(403);
    expect(orgBCheckin.body).not.toContain('Entrada liberada');
    expect(orgBCheckin.body).not.toContain('Show Privado F05');
    expect(orgBCheckin.body).not.toContain('432,10');

    // Participant Seed -> 403 on GET dashboard & POST check-in
    const partGet = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
      headers: { cookie: partCookie },
    });
    expect(partGet.statusCode).toBe(403);
    expect(partGet.body).not.toContain('Show Privado F05');
    expect(partGet.body).not.toContain('432,10');

    const partCheckin = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/checkin`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'SECR0001' }).toString(),
    });
    expect(partCheckin.statusCode).toBe(403);
    expect(partCheckin.body).not.toContain('Entrada liberada');
    expect(partCheckin.body).not.toContain('Show Privado F05');

    // Unauthenticated visitor -> 302 /login on GET dashboard & POST check-in
    const anonGet = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventId}`,
    });
    expect(anonGet.statusCode).toBe(302);
    expect(anonGet.headers.location).toBe('/login');
    expect(anonGet.body).not.toContain('Show Privado F05');

    const anonCheckin = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventId}/checkin`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ code: 'SECR0001' }).toString(),
    });
    expect(anonCheckin.statusCode).toBe(302);
    expect(anonCheckin.headers.location).toBe('/login');
    expect(anonCheckin.body).not.toContain('Entrada liberada');

    // Ticket must still be untouched in DB
    const ticketAfter = await ticketRepo.findById('tkt_priv_1');
    expect(ticketAfter?.checkedIn).toBe(false);

    // Non-existent event returns 404 for Organizer A
    const notFoundCheckin = await app.inject({
      method: 'POST',
      url: '/organizer/events/evt_inexistente/checkin',
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: 'SECR0001' }).toString(),
    });
    expect(notFoundCheckin.statusCode).toBe(404);
  });
});
