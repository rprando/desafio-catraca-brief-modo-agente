#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

PORT="${PORT:-3000}"
BASE_URL="${BASE_URL:-http://localhost:${PORT}}"
API_KEY="${PARTNER_API_KEY:-catraca-partner-key-dev-2026}"
SKIP_LIFECYCLE="${SKIP_LIFECYCLE:-0}"
SKIP_GATES="${SKIP_GATES:-0}"

echo "================================================================="
echo "[verify-evaluator-flow] Catraca — Fluxo Completo do Avaliador"
echo "BASE_URL=${BASE_URL}"
echo "================================================================="

if [ "${SKIP_LIFECYCLE}" != "1" ]; then
  echo ""
  echo "[Passo 1] Derrubando ambiente anterior e subindo clone limpo..."
  ./scripts/stop.sh
  ./scripts/init.sh
fi

echo ""
echo "[Passos 2-16] Executando verificacao ponta a ponta via HTTP contra ${BASE_URL}..."

node --input-type=module - "${BASE_URL}" "${API_KEY}" <<'NODE_SCRIPT'
import assert from 'node:assert/strict';

const baseUrl = process.argv[2];
const apiKey = process.argv[3];

function futureIso(daysFromNow = 30) {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
}

function pastIso(daysAgo = 2) {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, fn, timeoutMs = 15_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const ok = await fn();
      if (ok) {
        return;
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timeout aguardando "${label}" apos ${timeoutMs}ms${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

function extractCookie(res) {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  for (const item of setCookies) {
    if (item && item.startsWith('catraca_session=')) {
      return item.split(';')[0];
    }
  }
  return '';
}

function extractMetric(html, metricAttr) {
  const re = new RegExp(
    `data-metric="${metricAttr}"[\\s\\S]*?<div[^>]*style="[^"]*font-weight:\\s*700[^"]*"[^>]*>([^<]+)<\\/div>`,
  );
  const m = re.exec(html);
  assert.ok(m, `Metrica "${metricAttr}" nao encontrada no HTML`);
  return m[1].trim();
}

function extractCheckinMessage(html) {
  const m = /data-testid="checkin-result"[^>]*>([^<]+)<\/div>/.exec(html);
  assert.ok(m, 'Elemento checkin-result nao encontrado no HTML');
  return m[1].trim();
}

async function login(email, password) {
  const res = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, password }),
  });
  assert.equal(res.status, 302, `Login falhou para ${email}: status ${res.status}`);
  const cookie = extractCookie(res);
  assert.ok(cookie.startsWith('catraca_session='), `Cookie ausente para ${email}`);
  return cookie;
}

async function createEvent(cookie, data) {
  const res = await fetch(`${baseUrl}/organizer/events`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(data),
  });
  return res;
}

async function publishEvent(cookie, eventId) {
  const res = await fetch(`${baseUrl}/organizer/events/${eventId}/publish`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie },
  });
  return res;
}

async function partnerGetEvents() {
  const res = await fetch(`${baseUrl}/api/partner/events`, {
    headers: { 'x-api-key': apiKey },
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function partnerBuy(eventId, buyerEmail, cardNumber) {
  const res = await fetch(`${baseUrl}/api/partner/events/${eventId}/purchases`, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ buyerEmail, cardNumber }),
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function partnerGetTicket(ticketId) {
  const res = await fetch(`${baseUrl}/api/partner/tickets/${ticketId}`, {
    headers: { 'x-api-key': apiKey },
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function runCheckin(cookie, eventId, code) {
  const res = await fetch(`${baseUrl}/organizer/events/${eventId}/checkin`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ code }),
  });
  const html = await res.text();
  return { status: res.status, html };
}

const runTag = Date.now().toString(36);

// Healthcheck
{
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.db, 'ok');
  console.log('  [OK] Passo 1: Healthcheck OK');
}

// Passos 2-4: Org A, rascunho invisivel, data no passado rejeitada, publicacao E1
const orgACookie = await login('org.a@catraca.local', 'SenhaOrgA123!');
const orgBCookie = await login('org.b@catraca.local', 'SenhaOrgB123!');

const pastCreateRes = await createEvent(orgACookie, {
  name: `Past Event ${runTag}`,
  startsAt: pastIso(2),
  location: 'Bar Passado',
  capacity: '2',
  price: '100.00',
});
assert.equal(pastCreateRes.status, 422, 'Data no passado deveria ser rejeitada na criacao');

const e1Name = `Show E1 ${runTag}`;
const e1CreateRes = await createEvent(orgACookie, {
  name: e1Name,
  startsAt: futureIso(20),
  location: 'Bar do Jazz',
  capacity: '2',
  price: '100.00',
});
assert.equal(e1CreateRes.status, 302);
const e1Location = e1CreateRes.headers.get('location') || '';
const e1Match = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(e1Location);
assert.ok(e1Match, `Redirect inesperado ao criar E1: ${e1Location}`);
const eventE1 = e1Match[1];

// Draft nao aparece na vitrine nem na API
{
  const vitrineHtml = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(!vitrineHtml.includes(e1Name), 'Rascunho E1 vazou na vitrine');
  const apiEvents = await partnerGetEvents();
  assert.ok(!apiEvents.some((e) => e.id === eventE1), 'Rascunho E1 vazou na API');
}

// Data no passado rejeitada na edicao
{
  const pastEditRes = await fetch(`${baseUrl}/organizer/events/${eventE1}/edit`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: orgACookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ startsAt: pastIso(1) }),
  });
  assert.equal(pastEditRes.status, 422, 'Data no passado deveria ser rejeitada na edicao');
}

// Publicar E1
{
  const pubRes = await publishEvent(orgACookie, eventE1);
  assert.equal(pubRes.status, 302);
  const vitrineHtml = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(vitrineHtml.includes(e1Name), 'E1 publicado deveria aparecer na vitrine');
  const apiEvents = await partnerGetEvents();
  const found = apiEvents.find((e) => e.id === eventE1);
  assert.ok(found, 'E1 publicado deveria aparecer na API');
  assert.equal(found.priceCents, 10000);
  assert.equal(found.availableSeats, 2);
  console.log(`  [OK] Passos 2-4: Rascunho/Data passada/Publicacao E1 (${eventE1})`);
}

// Passo 5: Cadastro de participante + compra na vitrine com 0001
const partEmail = `part.${runTag}@catraca.local`;
let partCookie = '';
{
  const regRes = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      name: 'Participante Avaliador',
      email: partEmail,
      password: 'SenhaUser123!',
    }),
  });
  assert.equal(regRes.status, 302);
  partCookie = extractCookie(regRes);
  assert.ok(partCookie.startsWith('catraca_session='));
}

let t1Id = '';
let c1Code = '';
{
  const buyRes = await fetch(`${baseUrl}/events/${eventE1}/purchase`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: partCookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ cardNumber: '4000000000000001' }),
  });
  assert.equal(buyRes.status, 302);

  const myTicketsPending = await (
    await fetch(`${baseUrl}/my-tickets`, { headers: { cookie: partCookie } })
  ).text();
  assert.ok(myTicketsPending.includes(e1Name));
  assert.ok(myTicketsPending.includes('pendente'), 'Ingresso recem-comprado deveria estar pendente');
  const idMatch = /data-ticket-id="(tkt_[a-f0-9]+)"/.exec(myTicketsPending);
  const codeMatch = /class="ticket-code">([A-Z0-9]+)<\/code>/.exec(myTicketsPending);
  assert.ok(idMatch && codeMatch, 'Nao encontrou ticketId/code em Meus ingressos');
  t1Id = idMatch[1];
  c1Code = codeMatch[1];

  await waitFor('T1 confirmado (<= 7s)', async () => {
    const r = await partnerGetTicket(t1Id);
    return r.status === 200 && r.body.status === 'confirmed';
  }, 8000, 400);

  const myTicketsConfirmed = await (
    await fetch(`${baseUrl}/my-tickets`, { headers: { cookie: partCookie } })
  ).text();
  assert.ok(myTicketsConfirmed.includes('confirmado'));
  console.log(`  [OK] Passo 5: Compra vitrine T1 (${t1Id}, code ${c1Code}) pendente -> confirmado`);
}

// Passos 6-8: Compra API 0004 (lento recusado), esgotado (<30s), liberacao vaga (>45s), compra T3 0001
let t2Id = '';
let c2Code = '';
{
  const t2Started = Date.now();
  const buy2 = await partnerBuy(eventE1, 't2@catraca.local', '4000000000000004');
  assert.equal(buy2.status, 202);
  assert.equal(buy2.body.status, 'pending');
  t2Id = buy2.body.ticketId;
  c2Code = buy2.body.code;

  // availableSeats === 0
  const eventsNow = await partnerGetEvents();
  const e1Now = eventsNow.find((e) => e.id === eventE1);
  assert.equal(e1Now.availableSeats, 0);

  // Compra API retorna 409 sold_out
  const soldOutBuy = await partnerBuy(eventE1, 'excess@catraca.local', '4000000000000001');
  assert.equal(soldOutBuy.status, 409);
  assert.deepEqual(soldOutBuy.body, { error: 'sold_out' });

  // Vitrine mostra "Ingressos esgotados"
  const vitrineSoldOut = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(vitrineSoldOut.includes('Ingressos esgotados'));

  // Aguarda recusa tardia (30-40s, limite 48s)
  console.log('  [..] Passos 6-8: Aguardando recusa lenta do cartao 0004 (30-40s)...');
  await waitFor('T2 declined (<= 48s)', async () => {
    const r = await partnerGetTicket(t2Id);
    return r.status === 200 && r.body.status === 'declined';
  }, 48_000, 1000);
  const elapsedSec = ((Date.now() - t2Started) / 1000).toFixed(1);
  assert.ok(Number(elapsedSec) >= 29, `Cartao 0004 respondeu cedo demais (${elapsedSec}s)`);

  const eventsAfterDecline = await partnerGetEvents();
  assert.equal(eventsAfterDecline.find((e) => e.id === eventE1).availableSeats, 1);

  const buy3 = await partnerBuy(eventE1, 't3@catraca.local', '4000000000000001');
  assert.equal(buy3.status, 202);
  await waitFor('T3 confirmed', async () => {
    const r = await partnerGetTicket(buy3.body.ticketId);
    return r.status === 200 && r.body.status === 'confirmed';
  }, 8000, 400);

  console.log(`  [OK] Passos 6-8: 0004 esgotou -> recusado em ${elapsedSec}s -> vaga liberada -> T3 confirmado`);
}

// Passo 9: Reducao lotacao rejeitada; aumento + novo preco; compra T4; receita historica R$ 350,00
{
  const shrinkRes = await fetch(`${baseUrl}/organizer/events/${eventE1}/edit`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: orgACookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ capacity: '1' }),
  });
  assert.equal(shrinkRes.status, 422, 'Reducao abaixo das vagas ocupadas deveria falhar');

  const expandRes = await fetch(`${baseUrl}/organizer/events/${eventE1}/edit`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: orgACookie,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ capacity: '3', price: '150.00' }),
  });
  assert.equal(expandRes.status, 302);

  const buy4 = await partnerBuy(eventE1, 't4@catraca.local', '4000000000000001');
  assert.equal(buy4.status, 202);
  await waitFor('T4 confirmed', async () => {
    const r = await partnerGetTicket(buy4.body.ticketId);
    return r.status === 200 && r.body.status === 'confirmed';
  }, 8000, 400);

  const dashHtml = await (
    await fetch(`${baseUrl}/organizer/events/${eventE1}`, { headers: { cookie: orgACookie } })
  ).text();
  assert.equal(extractMetric(dashHtml, 'confirmed'), '3');
  assert.equal(extractMetric(dashHtml, 'pending'), '0');
  assert.equal(extractMetric(dashHtml, 'checked-in'), '0');
  assert.equal(extractMetric(dashHtml, 'available-seats'), '0');
  assert.equal(extractMetric(dashHtml, 'revenue'), 'R$ 350,00');
  assert.equal(extractMetric(dashHtml, 'refunded'), '0');
  console.log('  [OK] Passo 9: Lotacao + preco historico -> Painel E1 bate R$ 350,00');
}

// Passo 10: Check-in (C1 ok, C1 duplicado, C2 recusado, ZZZZZZZZ invalido)
{
  const r1 = await runCheckin(orgACookie, eventE1, c1Code);
  assert.equal(extractCheckinMessage(r1.html), 'Entrada liberada');
  assert.equal(extractMetric(r1.html, 'checked-in'), '1');
  assert.equal(extractMetric(r1.html, 'confirmed'), '3');

  const r2 = await runCheckin(orgACookie, eventE1, c1Code);
  assert.equal(extractCheckinMessage(r2.html), 'Ingresso já utilizado');

  const r3 = await runCheckin(orgACookie, eventE1, c2Code);
  assert.equal(extractCheckinMessage(r3.html), 'Ingresso não confirmado');

  const r4 = await runCheckin(orgACookie, eventE1, 'ZZZZZZZZ');
  assert.equal(extractCheckinMessage(r4.html), 'Ingresso inválido para este evento');
  console.log('  [OK] Passo 10: Check-in em E1 (todas as mensagens literais OK)');
}

// Passo 11: Isolamento R13 (Org B, participante, visitante) + ingresso C3 de E2 em E1
{
  const orgBListHtml = await (
    await fetch(`${baseUrl}/organizer`, { headers: { cookie: orgBCookie } })
  ).text();
  assert.ok(!orgBListHtml.includes(e1Name), 'Org B nao deve ver E1 na lista');

  const orgBDirect = await fetch(`${baseUrl}/organizer/events/${eventE1}`, {
    headers: { cookie: orgBCookie },
  });
  assert.equal(orgBDirect.status, 403);
  assert.ok(!(await orgBDirect.text()).includes(e1Name));

  const partDirect = await fetch(`${baseUrl}/organizer/events/${eventE1}`, {
    headers: { cookie: partCookie },
  });
  assert.equal(partDirect.status, 403);
  assert.ok(!(await partDirect.text()).includes(e1Name));

  const anonDirect = await fetch(`${baseUrl}/organizer/events/${eventE1}`, {
    redirect: 'manual',
  });
  assert.equal(anonDirect.status, 302);
  assert.equal(anonDirect.headers.get('location'), '/login');

  // Org B cria e publica E2, compra C3
  const e2Create = await createEvent(orgBCookie, {
    name: `Show E2 ${runTag}`,
    startsAt: futureIso(21),
    location: 'Sala B',
    capacity: '5',
    price: '80.00',
  });
  assert.equal(e2Create.status, 302);
  const eventE2 = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(
    e2Create.headers.get('location') || '',
  )[1];
  assert.equal((await publishEvent(orgBCookie, eventE2)).status, 302);

  const buyC3 = await partnerBuy(eventE2, 'c3@catraca.local', '4000000000000001');
  assert.equal(buyC3.status, 202);
  await waitFor('C3 confirmed', async () => {
    const r = await partnerGetTicket(buyC3.body.ticketId);
    return r.status === 200 && r.body.status === 'confirmed';
  }, 8000, 400);

  const crossCheckin = await runCheckin(orgACookie, eventE1, buyC3.body.code);
  assert.equal(extractCheckinMessage(crossCheckin.html), 'Ingresso inválido para este evento');
  console.log('  [OK] Passo 11: Isolamento R13 + ingresso de outro evento rejeitado');
}

// Passos 12-14: Cancelamento irreversivel E3 + imunidade a cartao 0003 + check-in + painel
{
  const e3Name = `Show E3 ${runTag}`;
  const e3Create = await createEvent(orgACookie, {
    name: e3Name,
    startsAt: futureIso(22),
    location: 'Palco E3',
    capacity: '5',
    price: '50.00',
  });
  assert.equal(e3Create.status, 302);
  const eventE3 = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(
    e3Create.headers.get('location') || '',
  )[1];
  assert.equal((await publishEvent(orgACookie, eventE3)).status, 302);

  const t5Started = Date.now();
  const buyT5 = await partnerBuy(eventE3, 't5@catraca.local', '4000000000000003');
  assert.equal(buyT5.status, 202);
  const t5Id = buyT5.body.ticketId;

  const buyT6 = await partnerBuy(eventE3, 't6@catraca.local', '4000000000000001');
  assert.equal(buyT6.status, 202);
  const t6Id = buyT6.body.ticketId;
  const c6Code = buyT6.body.code;

  await waitFor('T6 confirmed', async () => {
    const r = await partnerGetTicket(t6Id);
    return r.status === 200 && r.body.status === 'confirmed';
  }, 8000, 400);

  // Garante que estamos antes de 30s da compra de T5
  assert.ok(Date.now() - t5Started < 25_000, 'Janela de cancelamento antes de 30s excedida');

  // Cancelar E3
  const cancelRes = await fetch(`${baseUrl}/organizer/events/${eventE3}/cancel`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: orgACookie },
  });
  assert.equal(cancelRes.status, 302);

  // Sai imediatamente da vitrine e API
  const vitrineAfter = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(!vitrineAfter.includes(e3Name), 'E3 cancelado ainda aparece na vitrine');
  const apiAfter = await partnerGetEvents();
  assert.ok(!apiAfter.some((e) => e.id === eventE3), 'E3 cancelado ainda aparece na API');

  // Compra retorna 404 event_not_available
  const buyCancelled = await partnerBuy(eventE3, 'late@catraca.local', '4000000000000001');
  assert.equal(buyCancelled.status, 404);
  assert.deepEqual(buyCancelled.body, { error: 'event_not_available' });

  // Em <= 10s: T6 refunded e T5 cancelled
  await waitFor('T6 refunded & T5 cancelled (<= 10s)', async () => {
    const [r5, r6] = await Promise.all([partnerGetTicket(t5Id), partnerGetTicket(t6Id)]);
    return r5.body.status === 'cancelled' && r6.body.status === 'refunded';
  }, 10_000, 300);

  // Pagina de gestao nao permite editar nem republicar; POST direto retorna 409
  const e3Page = await (
    await fetch(`${baseUrl}/organizer/events/${eventE3}`, { headers: { cookie: orgACookie } })
  ).text();
  assert.ok(!e3Page.includes(`/organizer/events/${eventE3}/edit`));
  assert.ok(!e3Page.includes(`/organizer/events/${eventE3}/publish`));

  const editCancelledRes = await fetch(`${baseUrl}/organizer/events/${eventE3}/edit`, {
    method: 'POST',
    headers: { cookie: orgACookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Nao Deve Editar' }),
  });
  assert.equal(editCancelledRes.status, 409);

  const pubCancelledRes = await publishEvent(orgACookie, eventE3);
  assert.equal(pubCancelledRes.status, 409);

  // Aguarda 45s desde a compra de T5 para comprovar imunidade a resposta tardia do cartao 0003
  const waitRemainingMs = Math.max(0, 45_000 - (Date.now() - t5Started));
  console.log(
    `  [..] Passos 12-14: Aguardando ${(waitRemainingMs / 1000).toFixed(1)}s para completar 45s do cartao lento 0003...`,
  );
  if (waitRemainingMs > 0) {
    await sleep(waitRemainingMs);
  }

  const t5Late = await partnerGetTicket(t5Id);
  assert.equal(
    t5Late.body.status,
    'cancelled',
    `T5 nao deveria ter sido alterado pelo gateway tardio (status=${t5Late.body.status})`,
  );

  // Check-in de C6 -> Evento cancelado
  const checkinC6 = await runCheckin(orgACookie, eventE3, c6Code);
  assert.equal(extractCheckinMessage(checkinC6.html), 'Evento cancelado');

  // Painel de E3
  assert.equal(extractMetric(checkinC6.html, 'confirmed'), '0');
  assert.equal(extractMetric(checkinC6.html, 'pending'), '0');
  assert.equal(extractMetric(checkinC6.html, 'checked-in'), '0');
  assert.equal(extractMetric(checkinC6.html, 'available-seats'), '0');
  assert.equal(extractMetric(checkinC6.html, 'revenue'), 'R$ 0,00');
  assert.equal(extractMetric(checkinC6.html, 'refunded'), '1');
  console.log('  [OK] Passos 12-14: Cancelamento irreversivel + imunidade 0003 + check-in + painel OK');
}

// Passo 15: 2 rodadas de rajada concorrente (30 compras simultaneas em lotacao 5 -> 5x 202 e 25x 409)
for (const label of ['E4', 'E5']) {
  const createRes = await createEvent(orgACookie, {
    name: `Rajada ${label} ${runTag}`,
    startsAt: futureIso(25),
    location: `Arena ${label}`,
    capacity: '5',
    price: '75.00',
  });
  assert.equal(createRes.status, 302);
  const eventId = /^\/organizer\/events\/(evt_[a-f0-9]+)$/.exec(
    createRes.headers.get('location') || '',
  )[1];
  assert.equal((await publishEvent(orgACookie, eventId)).status, 302);

  const burst = await Promise.all(
    Array.from({ length: 30 }, (_, idx) =>
      partnerBuy(eventId, `burst.${label}.${idx}@catraca.local`, '4000000000000001'),
    ),
  );
  const count202 = burst.filter((r) => r.status === 202).length;
  const count409 = burst.filter(
    (r) => r.status === 409 && r.body.error === 'sold_out',
  ).length;
  assert.equal(count202, 5, `${label}: esperado 5x 202, obtido ${count202}`);
  assert.equal(count409, 25, `${label}: esperado 25x 409 sold_out, obtido ${count409}`);

  await waitFor(`${label} 5 confirmed`, async () => {
    const html = await (
      await fetch(`${baseUrl}/organizer/events/${eventId}`, {
        headers: { cookie: orgACookie },
      })
    ).text();
    return (
      extractMetric(html, 'confirmed') === '5' &&
      extractMetric(html, 'available-seats') === '0'
    );
  }, 10_000, 400);

  console.log(`  [OK] Passo 15 (${label}): 30 simultaneas -> 5x 202, 25x 409, 5 Confirmados, 0 Vagas`);
}

// Passo 16: Contrato de erros da API de parceiros
{
  const routes = [
    { method: 'GET', url: `${baseUrl}/api/partner/events` },
    {
      method: 'POST',
      url: `${baseUrl}/api/partner/events/${eventE1}/purchases`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ buyerEmail: 'a@b.com', cardNumber: '4000000000000001' }),
    },
    { method: 'GET', url: `${baseUrl}/api/partner/tickets/tkt_any` },
  ];

  for (const r of routes) {
    const noKey = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body });
    assert.equal(noKey.status, 401);
    assert.deepEqual(await noKey.json(), { error: 'unauthorized' });

    const badKey = await fetch(r.url, {
      method: r.method,
      headers: { ...(r.headers || {}), 'x-api-key': 'chave-invalida' },
      body: r.body,
    });
    assert.equal(badKey.status, 401);
    assert.deepEqual(await badKey.json(), { error: 'unauthorized' });
  }

  const badCard = await partnerBuy(eventE1, 'bad@catraca.local', '123');
  assert.equal(badCard.status, 422);
  assert.deepEqual(badCard.body, { error: 'invalid_request' });

  const notFoundTicket = await partnerGetTicket('tkt_nao_existe');
  assert.equal(notFoundTicket.status, 404);
  assert.deepEqual(notFoundTicket.body, { error: 'ticket_not_found' });
  console.log('  [OK] Passo 16: Contrato de erros API (401, 422, 404) OK');
}
NODE_SCRIPT

if [ "${SKIP_GATES}" != "1" ]; then
  echo ""
  echo "[Passo 17a] Executando gates automatizados (node ./scripts/run-gates.mjs)..."
  node ./scripts/run-gates.mjs
fi

if [ "${SKIP_LIFECYCLE}" != "1" ]; then
  echo ""
  echo "[Passo 17b] Derrubando ambiente (./scripts/stop.sh) e verificando porta fechada..."
  ./scripts/stop.sh

  node --input-type=module - "${BASE_URL}/health" <<'NODE_CHECK_DOWN'
const url = process.argv[2];
try {
  await fetch(url);
  console.error('[verify-evaluator-flow] ERRO: porta ainda responde apos stop.sh');
  process.exit(1);
} catch {
  console.log('  [OK] Porta encerrada apos stop.sh');
}
NODE_CHECK_DOWN

  echo ""
  echo "[Passo 17c] Subindo novamente (./scripts/init.sh) e validando idempotencia da seed..."
  ./scripts/init.sh

  node --input-type=module - "${BASE_URL}" <<'NODE_CHECK_SEED'
import assert from 'node:assert/strict';
const baseUrl = process.argv[2];
const res = await fetch(`${baseUrl}/login`, {
  method: 'POST',
  redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ email: 'org.a@catraca.local', password: 'SenhaOrgA123!' }),
});
assert.equal(res.status, 302);
console.log('  [OK] Passo 17: stop -> init + seed idempotente OK');
NODE_CHECK_SEED
fi

echo ""
echo "[Passo 18] Verificando presenca dos artefatos SDD..."
for f in \
  AGENTS.md \
  GEMINI.md \
  docs/PRD.md \
  docs/prd_progress.json \
  docs/F01-harness-auth/spec.md docs/F01-harness-auth/plan.md docs/F01-harness-auth/contract.md \
  docs/F02-events-vitrine/spec.md docs/F02-events-vitrine/plan.md docs/F02-events-vitrine/contract.md \
  docs/F03-purchase-gateway/spec.md docs/F03-purchase-gateway/plan.md docs/F03-purchase-gateway/contract.md \
  docs/F04-partner-api/spec.md docs/F04-partner-api/plan.md docs/F04-partner-api/contract.md \
  docs/F05-checkin-dashboard/spec.md docs/F05-checkin-dashboard/plan.md docs/F05-checkin-dashboard/contract.md \
  docs/F06-cancellation-integration/spec.md docs/F06-cancellation-integration/plan.md docs/F06-cancellation-integration/contract.md; do
  if [ ! -f "${f}" ]; then
    echo "[verify-evaluator-flow] ERRO: artefato ausente: ${f}"
    exit 1
  fi
done
echo "  [OK] Passo 18: Todos os artefatos SDD presentes"

echo ""
echo "================================================================="
echo "[verify-evaluator-flow] TODOS OS PASSOS VERIFICADOS COM SUCESSO!"
echo "================================================================="
