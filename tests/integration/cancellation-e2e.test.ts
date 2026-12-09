import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeed } from '../../db/seed.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/session.js';
import { EventCancellationService } from '../../src/modules/cancellation/service.js';
import { PaymentWorker } from '../../src/modules/gateway/worker.js';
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

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('F06 — Irreversible Event Cancellation, Late Gateway Immunity & Cross-Feature Integration', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let worker: PaymentWorker;
  let cancellationService: EventCancellationService;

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
      name: 'Evento E3 Cancelamento',
      startsAt: futureIso(30),
      location: 'Auditório Central',
      capacity: '5',
      price: '50.00',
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

  async function buyPartnerTicket(
    eventId: string,
    cardNumber: string,
    buyerEmail = 'partner.buyer@catraca.local',
  ): Promise<{ ticketId: string; code: string; status: string }> {
    const res = await app.inject({
      method: 'POST',
      url: `/api/partner/events/${eventId}/purchases`,
      headers: {
        'x-api-key': PARTNER_API_KEY,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ buyerEmail, cardNumber }),
    });
    expect(res.statusCode).toBe(202);
    return res.json<{ ticketId: string; code: string; status: string }>();
  }

  async function getPartnerTicket(ticketId: string): Promise<{
    ticketId: string;
    code: string;
    eventId: string;
    status: string;
    checkedIn: boolean;
  }> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/partner/tickets/${ticketId}`,
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  beforeAll(async () => {
    pool = await setupTestPool();
    const config = loadConfig({
      ...process.env,
      SESSION_SECRET: 'test-session-secret',
      PARTNER_API_KEY,
      // Fast cards settle quickly in tests; slow cards stay pending long enough to test cancellation before settlement
      GATEWAY_FAST_MIN_MS: '60',
      GATEWAY_FAST_MAX_MS: '100',
      GATEWAY_SLOW_MIN_MS: '600',
      GATEWAY_SLOW_MAX_MS: '800',
    });
    app = await buildApp({
      pool,
      config,
      startWorker: false,
    });
    await app.ready();
    worker = new PaymentWorker(pool, { pollIntervalMs: 30 });
    cancellationService = new EventCancellationService(pool);
  });

  beforeEach(async () => {
    await worker.stop();
    await resetDatabase(pool);
    await runSeed(pool);
  });

  afterAll(async () => {
    await worker.stop();
    await app.close();
    await pool.end();
  });

  it('UI-CANCEL-AUTH-01 (R13): only the owning organizer can cancel an event; blocks Org B, participant, visitor, draft and double cancel', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');

    const publishedEventId = await createEventAs(
      orgACookie,
      { name: 'Evento Secreto E3', location: 'Local Privado', price: '50.00' },
      true,
    );
    const draftEventId = await createEventAs(
      orgACookie,
      { name: 'Rascunho Nao Cancelavel', price: '50.00' },
      false,
    );

    // 1. Unauthenticated visitor -> 302 /login (HTML) & 401 (JSON)
    const anonHtml = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
    });
    expect(anonHtml.statusCode).toBe(302);
    expect(anonHtml.headers.location).toBe('/login');
    expect(anonHtml.body).not.toContain('Evento Secreto E3');

    const anonJson = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { accept: 'application/json' },
    });
    expect(anonJson.statusCode).toBe(401);

    // 2. Participant Seed -> 403 without leaking data
    const partRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { cookie: partCookie },
    });
    expect(partRes.statusCode).toBe(403);
    expect(partRes.body).not.toContain('Evento Secreto E3');

    // 3. Organizer B -> 403 without leaking data
    const orgBRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { cookie: orgBCookie },
    });
    expect(orgBRes.statusCode).toBe(403);
    expect(orgBRes.body).not.toContain('Evento Secreto E3');

    const orgBJson = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { cookie: orgBCookie, accept: 'application/json' },
    });
    expect(orgBJson.statusCode).toBe(403);

    // Confirm E3 is still published in DB
    const statusCheck = await pool.query<{ status: string }>(
      `SELECT status FROM events WHERE id = $1`,
      [publishedEventId],
    );
    expect(statusCheck.rows[0]?.status).toBe('published');

    // 4. Draft event cannot be cancelled -> 409
    const draftCancel = await app.inject({
      method: 'POST',
      url: `/organizer/events/${draftEventId}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(draftCancel.statusCode).toBe(409);

    const draftCheck = await pool.query<{ status: string }>(
      `SELECT status FROM events WHERE id = $1`,
      [draftEventId],
    );
    expect(draftCheck.rows[0]?.status).toBe('draft');

    // 5. Non-existent event -> 404
    const notFound = await app.inject({
      method: 'POST',
      url: '/organizer/events/evt_inexistente/cancel',
      headers: { cookie: orgACookie },
    });
    expect(notFound.statusCode).toBe(404);

    // 6. Owning organizer cancels published event -> 302; cancelling again -> 409
    const ownerCancel = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(ownerCancel.statusCode).toBe(302);
    expect(ownerCancel.headers.location).toBe(
      `/organizer/events/${publishedEventId}?cancelled=1`,
    );

    const secondCancel = await app.inject({
      method: 'POST',
      url: `/organizer/events/${publishedEventId}/cancel`,
      headers: { cookie: orgACookie, accept: 'application/json' },
    });
    expect(secondCancel.statusCode).toBe(409);
  });

  it('E2E-CANCEL-IRREVERSIBLE-01 (R02, R04, R11, CF-10, CF-12): removes cancelled event from vitrine & API, rejects purchases with 404, and blocks editing/republishing in UI and backend', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');

    const eventE3 = await createEventAs(
      orgACookie,
      { name: 'Show Irreversivel E3', capacity: '5', price: '50.00' },
      true,
    );

    // Before cancellation: visible on vitrine, partner API, and management page renders cancel & edit forms
    const vitrineBefore = await app.inject({ method: 'GET', url: '/' });
    expect(vitrineBefore.statusCode).toBe(200);
    expect(vitrineBefore.body).toContain('Show Irreversivel E3');

    const partnerBefore = await app.inject({
      method: 'GET',
      url: '/api/partner/events',
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(partnerBefore.statusCode).toBe(200);
    expect(
      partnerBefore.json<Array<{ id: string }>>().some((e) => e.id === eventE3),
    ).toBe(true);

    const manageBefore = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventE3}`,
      headers: { cookie: orgACookie },
    });
    expect(manageBefore.statusCode).toBe(200);
    expect(manageBefore.body).toContain(`action="/organizer/events/${eventE3}/cancel"`);
    expect(manageBefore.body).toContain(`action="/organizer/events/${eventE3}/edit"`);

    // Cancel event E3
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(cancelRes.statusCode).toBe(302);

    // 1. Disappears immediately from vitrine (GET /)
    const vitrineAfter = await app.inject({ method: 'GET', url: '/' });
    expect(vitrineAfter.statusCode).toBe(200);
    expect(vitrineAfter.body).not.toContain('Show Irreversivel E3');
    expect(vitrineAfter.body).not.toContain(eventE3);

    // 2. Disappears immediately from GET /api/partner/events
    const partnerAfter = await app.inject({
      method: 'GET',
      url: '/api/partner/events',
      headers: { 'x-api-key': PARTNER_API_KEY },
    });
    expect(partnerAfter.statusCode).toBe(200);
    expect(
      partnerAfter.json<Array<{ id: string }>>().some((e) => e.id === eventE3),
    ).toBe(false);

    // 3. Partner API purchase returns 404 {"error":"event_not_available"}
    const partnerBuyAfter = await app.inject({
      method: 'POST',
      url: `/api/partner/events/${eventE3}/purchases`,
      headers: {
        'x-api-key': PARTNER_API_KEY,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        buyerEmail: 'late@catraca.local',
        cardNumber: '4000000000000001',
      }),
    });
    expect(partnerBuyAfter.statusCode).toBe(404);
    expect(partnerBuyAfter.json()).toEqual({ error: 'event_not_available' });

    // Vitrine purchase also blocked (404)
    const vitrineBuyAfter = await app.inject({
      method: 'POST',
      url: `/events/${eventE3}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ cardNumber: '4000000000000001' }).toString(),
    });
    expect(vitrineBuyAfter.statusCode).toBe(404);

    // 4. Management page does NOT render edit form, publish button, or cancel button
    const manageAfter = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventE3}`,
      headers: { cookie: orgACookie },
    });
    expect(manageAfter.statusCode).toBe(200);
    expect(manageAfter.body).toContain('Cancelado');
    expect(manageAfter.body).not.toContain(`action="/organizer/events/${eventE3}/edit"`);
    expect(manageAfter.body).not.toContain(`action="/organizer/events/${eventE3}/publish"`);
    expect(manageAfter.body).not.toContain(`action="/organizer/events/${eventE3}/cancel"`);
    expect(manageAfter.body).toContain('data-testid="event-dashboard"');
    expect(manageAfter.body).toContain(`action="/organizer/events/${eventE3}/checkin"`);

    // 5. Direct POST to /edit and /publish rejected with 409
    const editDirectHtml = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        name: 'Tentativa Edicao Pos Cancelamento',
        capacity: '10',
        price: '99.00',
      }).toString(),
    });
    expect(editDirectHtml.statusCode).toBe(409);

    const editDirectJson = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/edit`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      payload: JSON.stringify({ name: 'Tentativa Edicao JSON' }),
    });
    expect(editDirectJson.statusCode).toBe(409);

    const publishDirectHtml = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/publish`,
      headers: { cookie: orgACookie },
    });
    expect(publishDirectHtml.statusCode).toBe(409);

    const publishDirectJson = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/publish`,
      headers: { cookie: orgACookie, accept: 'application/json' },
    });
    expect(publishDirectJson.statusCode).toBe(409);

    // Event remains cancelled with original name in DB
    const dbEvent = await pool.query<{ name: string; status: string }>(
      `SELECT name, status FROM events WHERE id = $1`,
      [eventE3],
    );
    expect(dbEvent.rows[0]).toEqual({
      name: 'Show Irreversivel E3',
      status: 'cancelled',
    });
  });

  it('E2E-CANCEL-LATEGATEWAY-01 (R08, R11, CF-11, CF-12): atomically converts confirmed->refunded & pending->cancelled (preserving declined) and stays 100% immune to late 0003 gateway approval', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const partCookie = await loginAs('participante@catraca.local', 'SenhaPart123!');

    const eventE3 = await createEventAs(
      orgACookie,
      { name: 'Show Gateway Tardio E3', capacity: '5', price: '50.00' },
      true,
    );

    worker.start();

    // T5: Partner API purchase with slow approved card 0003 (stays pending during cancellation)
    const t5 = await buyPartnerTicket(eventE3, '4000000000000003', 'slow@catraca.local');
    expect(t5.status).toBe('pending');

    // T6: Partner API purchase with fast approved card 0001
    const t6 = await buyPartnerTicket(eventE3, '4000000000000001', 'fast@catraca.local');
    expect(t6.status).toBe('pending');

    // T7: Vitrine purchase with fast declined card 0002 (should remain declined after cancellation)
    const t7Res = await app.inject({
      method: 'POST',
      url: `/events/${eventE3}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      payload: JSON.stringify({ cardNumber: '4000000000000002' }),
    });
    expect(t7Res.statusCode).toBe(202);
    const t7 = t7Res.json<{ ticketId: string; code: string; status: string }>();

    // T8: Vitrine purchase with fast approved card 0001 (should become refunded / "estornado" in Meus ingressos)
    const t8Res = await app.inject({
      method: 'POST',
      url: `/events/${eventE3}/purchase`,
      headers: {
        cookie: partCookie,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      payload: JSON.stringify({ cardNumber: '4000000000000001' }),
    });
    expect(t8Res.statusCode).toBe(202);
    const t8 = t8Res.json<{ ticketId: string; code: string; status: string }>();

    // Wait for fast cards (T6 confirmed, T7 declined, T8 confirmed) while T5 (0003) is still pending
    await waitForCondition(async () => {
      const [s6, s7, s8] = await Promise.all([
        getPartnerTicket(t6.ticketId),
        getPartnerTicket(t7.ticketId),
        getPartnerTicket(t8.ticketId),
      ]);
      return (
        s6.status === 'confirmed' &&
        s7.status === 'declined' &&
        s8.status === 'confirmed'
      );
    });

    const t5BeforeCancel = await getPartnerTicket(t5.ticketId);
    expect(t5BeforeCancel.status).toBe('pending');

    // Organizer A cancels E3 before T5's slow 0003 gateway job completes
    const cancelStartedAt = Date.now();
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(cancelRes.statusCode).toBe(302);
    const cancelElapsedMs = Date.now() - cancelStartedAt;
    expect(cancelElapsedMs).toBeLessThan(10_000);

    // Immediately verify conversions: confirmed -> refunded, pending -> cancelled, declined -> declined
    const [t5AfterCancel, t6AfterCancel, t7AfterCancel, t8AfterCancel] =
      await Promise.all([
        getPartnerTicket(t5.ticketId),
        getPartnerTicket(t6.ticketId),
        getPartnerTicket(t7.ticketId),
        getPartnerTicket(t8.ticketId),
      ]);
    expect(t5AfterCancel.status).toBe('cancelled');
    expect(t6AfterCancel.status).toBe('refunded');
    expect(t7AfterCancel.status).toBe('declined');
    expect(t8AfterCancel.status).toBe('refunded');

    // Verify "Meus ingressos" renders Portuguese labels ("estornado" and "recusado")
    const myTicketsRes = await app.inject({
      method: 'GET',
      url: '/my-tickets',
      headers: { cookie: partCookie },
    });
    expect(myTicketsRes.statusCode).toBe(200);
    expect(myTicketsRes.body).toContain('estornado');
    expect(myTicketsRes.body).toContain('recusado');

    // Wait for T5's slow 0003 payment job to mature and be processed by PaymentWorker
    await waitForCondition(async () => {
      const jobRes = await pool.query<{ processed_at: Date | null }>(
        `SELECT processed_at FROM payment_jobs WHERE ticket_id = $1`,
        [t5.ticketId],
      );
      return jobRes.rows[0]?.processed_at !== null;
    }, 5000);

    // Late gateway approval MUST NOT alter T5 (remains strictly 'cancelled')
    const t5AfterLateGateway = await getPartnerTicket(t5.ticketId);
    expect(t5AfterLateGateway.status).toBe('cancelled');
    expect(t5AfterLateGateway.checkedIn).toBe(false);

    // Also verify direct late worker execution on a newly inserted due job for a cancelled event
    await pool.query(
      `
      UPDATE payment_jobs
      SET processed_at = NULL,
          process_after = NOW() - INTERVAL '1 second'
      WHERE ticket_id = $1
      `,
      [t5.ticketId],
    );
    await worker.stop();
    const processed = await worker.processDueJobs();
    expect(processed).toBe(1);

    const t5Final = await getPartnerTicket(t5.ticketId);
    expect(t5Final.status).toBe('cancelled');
  });

  it('E2E-CANCEL-CHECKIN-DASHBOARD-01 (R05, R10, R11, R12, CF-13): check-in shows "Evento cancelado" and dashboard shows zero confirmed/pending/check-ins/available, R$ 0,00 revenue and exact refunded count', async () => {
    const orgACookie = await loginAs('org.a@catraca.local', 'SenhaOrgA123!');
    const orgBCookie = await loginAs('org.b@catraca.local', 'SenhaOrgB123!');

    const eventE3 = await createEventAs(
      orgACookie,
      { name: 'Evento E3 Painel e Checkin', capacity: '5', price: '50.00' },
      true,
    );
    const otherEvent = await createEventAs(
      orgBCookie,
      { name: 'Evento Outro Org', capacity: '5', price: '50.00' },
      true,
    );

    worker.start();

    // T5: pending slow 0003
    const t5 = await buyPartnerTicket(eventE3, '4000000000000003', 't5@catraca.local');
    // T6 (code C6): confirmed fast 0001
    const t6 = await buyPartnerTicket(eventE3, '4000000000000001', 't6@catraca.local');
    // Other event ticket to verify Rule 1 precedence over Rule 2
    const tOther = await buyPartnerTicket(otherEvent, '4000000000000001', 'other@catraca.local');

    await waitForCondition(async () => {
      const [s6, sOther] = await Promise.all([
        getPartnerTicket(t6.ticketId),
        getPartnerTicket(tOther.ticketId),
      ]);
      return s6.status === 'confirmed' && sOther.status === 'confirmed';
    });

    // Check in T6 BEFORE cancellation to also prove Check-ins metric drops to 0 after cancellation
    const preCancelCheckin = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: t6.code }).toString(),
    });
    expect(preCancelCheckin.statusCode).toBe(200);
    expect(extractCheckinMessage(preCancelCheckin.body)).toBe('Entrada liberada');
    expect(extractMetricValue(preCancelCheckin.body, 'checked-in')).toBe('1');

    // Cancel E3 using EventCancellationService / POST route
    const cancelResult = await cancellationService.cancelEvent(
      eventE3,
      (
        await pool.query<{ id: string }>(
          `SELECT id FROM users WHERE email = 'org.a@catraca.local'`,
        )
      ).rows[0]!.id,
    );
    expect(cancelResult).toEqual({
      eventId: eventE3,
      status: 'cancelled',
      refundedTickets: 1,
      cancelledTickets: 1,
    });

    // 1. Check-in of C6 (T6) on cancelled E3 returns literally "Evento cancelado"
    const checkinC6 = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: t6.code }).toString(),
    });
    expect(checkinC6.statusCode).toBe(200);
    expect(extractCheckinMessage(checkinC6.body)).toBe('Evento cancelado');

    // Check-in of T5 (cancelled ticket of E3) also returns "Evento cancelado" (Rule 2 before Rule 3)
    const checkinT5 = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: t5.code }).toString(),
    });
    expect(checkinT5.statusCode).toBe(200);
    expect(extractCheckinMessage(checkinT5.body)).toBe('Evento cancelado');

    // Check-in of ticket from another event still returns "Ingresso inválido para este evento" (Rule 1 before Rule 2)
    const checkinOther = await app.inject({
      method: 'POST',
      url: `/organizer/events/${eventE3}/checkin`,
      headers: {
        cookie: orgACookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({ code: tOther.code }).toString(),
    });
    expect(checkinOther.statusCode).toBe(200);
    expect(extractCheckinMessage(checkinOther.body)).toBe(
      'Ingresso inválido para este evento',
    );

    // 2. Dashboard on GET /organizer/events/:E3 displays exact post-cancellation metrics
    const dashboardRes = await app.inject({
      method: 'GET',
      url: `/organizer/events/${eventE3}`,
      headers: { cookie: orgACookie },
    });
    expect(dashboardRes.statusCode).toBe(200);
    expect(extractMetricValue(dashboardRes.body, 'confirmed')).toBe('0');
    expect(extractMetricValue(dashboardRes.body, 'pending')).toBe('0');
    expect(extractMetricValue(dashboardRes.body, 'checked-in')).toBe('0');
    expect(extractMetricValue(dashboardRes.body, 'available-seats')).toBe('0');
    expect(extractMetricValue(dashboardRes.body, 'revenue')).toBe('R$ 0,00');
    expect(extractMetricValue(dashboardRes.body, 'refunded')).toBe('1');
  });
});
