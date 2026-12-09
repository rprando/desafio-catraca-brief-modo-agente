# Spec: F04 — API de Parceiros (Contrato Fixo e Concorrência sob Rajada)

## 1. Technical Overview

- **What:** Implementação das 3 rotas HTTP de contrato fixo da API de parceiros (`/api/partner/events`, `/api/partner/events/:eventId/purchases`, `/api/partner/tickets/:ticketId`), com autenticação `X-Api-Key`, precedência estrita de erros (`401 → 422 → 404 → 409`), compartilhamento total de estoque/gateway com a vitrine e suíte de testes de concorrência sob rajada (2+ rodadas de 30 compras simultâneas em lotação 5).
- **Why:** Permitir integração externa confiável (e auditada via `curl` no Fluxo do Avaliador) garantindo que vendas da API e da vitrine compartilhem exatamente o mesmo motor transacional (`R05`, `R06`, `R07`, `R08`, `R09`).
- **Scope:**
  - *Included:* `src/modules/partner-api/routes.ts`, `src/modules/partner-api/validation.ts`, error handler JSON dedicado para `/api/partner/*` (garantindo que JSON malformado retorne `422 invalid_request`), testes de contrato HTTP e testes de rajada concorrente (`tests/concurrency/partner-burst.test.ts`).
  - *Excluded:* Check-in e painel (`F05` — desenvolvida em paralelo na Wave 4), ação de cancelamento (`F06`).

## 2. Architecture Impact

- **Affected components:** `src/modules/partner-api/validation.ts`, `src/modules/partner-api/routes.ts`, `src/app.ts` (registro do plugin `/api/partner`), `tests/integration/partner-api.test.ts`, `tests/concurrency/partner-burst.test.ts`.

```mermaid
graph TD
    EXT["Parceiro / Avaliador (curl)"] --> P["Plugin Fastify /api/partner"]
    P --> AK["requirePartnerApiKey (F01: 401)"]
    AK --> VAL["Body Validator (422)"]
    VAL --> ES["EventRepository (F02: published)"]
    VAL --> PS["PurchaseService (F03: FOR UPDATE 404/409/202)"]
    AK --> TR["TicketRepository (F03: 200/404)"]
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Isolamento de error handling da API de parceiros | Encapsular `/api/partner/*` em plugin Fastify próprio com `preHandler: requirePartnerApiKey` e `setErrorHandler` customizado convertendo erros de parse JSON em `422 {"error":"invalid_request"}` | Tratar erros no handler global de SSR | Garante precedência exata `401 → 422 → 404 → 409` mesmo quando o corpo JSON é inválido ou `Content-Type` está ausente |
| Validação de corpo antes de consulta ao banco | Validar `buyerEmail` (formato e-mail válido) e `cardNumber` (`/^\d{16}$/`) antes de chamar `PurchaseService` | Consultar evento no banco primeiro | Garante `422 invalid_request` mesmo para `eventId` inexistente quando o corpo está inválido, seguindo exatamente a ordem do brief |
| Teste de rajada concorrente no gate | Teste automatizado disparando 2 rodadas independentes com 30 requisições HTTP simultâneas (`Promise.all`) em eventos novos de lotação 5 contra PostgreSQL real | Mock de banco em memória | Prova a garantia de `R07` no mesmo caminho HTTP + pool `pg` + lock `FOR UPDATE` exercitado pelo Passo 15 |

## 4. Component Overview

### Backend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/modules/partner-api/validation.ts` | New | Validação do payload de compra | Valida `buyerEmail` (e-mail válido) e `cardNumber` (string com exatamente 16 dígitos) |
| `src/modules/partner-api/routes.ts` | New | Rotas fixas `/api/partner/*` | Registra `GET /events`, `POST /events/:eventId/purchases`, `GET /tickets/:ticketId` sob `requirePartnerApiKey` e mapeamento exato de erros |
| `src/app.ts` | Modified | Registro de plugin | Registra `partnerApiRoutes` com prefixo `/api/partner` |

## 5. API Contracts

**Autenticação (todas as rotas):** Header `X-Api-Key`. Ausente ou inválido → `401` com `{"error":"unauthorized"}`.

**Endpoint 1: `GET /api/partner/events`**
- **Response (`200`):** Array JSON de eventos `published` (não `draft`, não `cancelled`):
```json
[
  {
    "id": "evt_8f2k",
    "name": "Jazz no Porão",
    "startsAt": "2026-12-05T21:00:00-03:00",
    "priceCents": 10000,
    "availableSeats": 2
  }
]
```

**Endpoint 2: `POST /api/partner/events/{eventId}/purchases`**
- **Request (`application/json`):** `{"buyerEmail":"ana@example.com","cardNumber":"4000000000000001"}`
- **Response (`202`):** `{"ticketId":"tkt_51xq","code":"K7Q2M9XA","status":"pending"}`
- **Error Precedence (após `401`):**
  1. `422` `{"error":"invalid_request"}` — corpo ausente/JSON inválido, campo faltando, `buyerEmail` malformado ou `cardNumber` diferente de 16 dígitos
  2. `404` `{"error":"event_not_available"}` — evento inexistente, `draft` ou `cancelled`
  3. `409` `{"error":"sold_out"}` — `availableSeats <= 0`

**Endpoint 3: `GET /api/partner/tickets/{ticketId}`**
- **Response (`200`):** `{"ticketId":"tkt_51xq","code":"K7Q2M9XA","eventId":"evt_8f2k","status":"confirmed","checkedIn":false}` (para ingressos de qualquer canal: vitrine ou API)
- **Error (`404`):** `{"error":"ticket_not_found"}`

## 6. Data Model

Sem novas tabelas; consome `events`, `tickets` e `payment_jobs` da migration `001_initial_schema.sql`. Compras pela API gravam `user_id = NULL` e `channel = 'partner_api'`.

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/integration/partner-api.test.ts` | Integration | 3 rotas `/api/partner/*` | `401` sem/com chave errada nas 3 rotas, precedência `422 → 404 → 409`, rascunho oculto, `GET /tickets/:id` para ingresso da vitrine e da API, recusa `0004` liberando vaga |
| `tests/concurrency/partner-burst.test.ts` | Concurrency | `POST /api/partner/events/:id/purchases` | 2 rodadas em eventos novos lotação 5 com 30 requisições simultâneas → exatos 5x `202` e 25x `409` (`sold_out`) |
