# Spec: F03 — Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos

## 1. Technical Overview

- **What:** Núcleo transacional de venda de ingressos (`PurchaseService`), gateway de pagamento simulado (`SimulatedPaymentGateway`), worker assíncrono persistido em PostgreSQL (`PaymentWorker` sobre `payment_jobs`), fluxo de compra na vitrine web, página `"Meus ingressos"` (`/my-tickets`) e integração da restrição de lotação mínima (`capacity >= occupiedSeats`) na edição de eventos (`F02`).
- **Why:** Garantir a invariante central de vagas (`R05`, `R06`, `R07`, `R08`, `R09`, `R03`) de forma atômica e compartilhada entre vitrine e API de parceiros (`F04`), evitando overselling sob concorrência e preparando liquidação assíncrona segura para o cancelamento (`F06`).
- **Scope:**
  - *Included:* `TicketRepository`, `PurchaseService` (com `SELECT ... FOR UPDATE`), gerador de código único `[A-Z0-9]{8}`, `SimulatedPaymentGateway`, `PaymentWorker`, rotas web `POST /events/:eventId/purchase` e `GET /my-tickets`, exibição de `Ingressos esgotados` na vitrine, e validação de `capacity >= occupiedSeats` na edição de evento.
  - *Excluded:* Rotas HTTP `/api/partner/*` (`F04`), check-in e painel (`F05`), ação de cancelamento de evento (`F06`).

## 2. Architecture Impact

- **Affected components:** `src/modules/tickets/repository.ts`, `src/modules/tickets/service.ts`, `src/modules/tickets/routes.ts`, `src/modules/tickets/labels.ts`, `src/modules/gateway/simulator.ts`, `src/modules/gateway/worker.ts`, `src/modules/events/service.ts` (validação `R03`), `src/views/vitrine.ejs`, `src/views/my-tickets.ejs`, `src/server.ts`, `src/app.ts`.

```mermaid
graph TD
    P["Participante Logado"] --> WR["POST /events/:id/purchase & GET /my-tickets"]
    WR --> PS["PurchaseService (FOR UPDATE)"]
    PS --> DB["PostgreSQL (events, tickets, payment_jobs)"]
    PW["PaymentWorker (poll 200ms)"] --> DB
    PS --> SIM["SimulatedPaymentGateway"]
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Controle de concorrência (`R07`) | Transação PostgreSQL travando a linha do evento com `SELECT ... FROM events WHERE id = $1 FOR UPDATE` antes de contar `pending + confirmed` e inserir o ingresso | `SERIALIZABLE` com retries ou mutex em memória | Serialização determinística por evento sem falsos abortos, funciona mesmo com múltiplas instâncias e zero erro 500 sob rajada |
| Execução assíncrona do gateway | Fila persistida em tabela `payment_jobs` + `PaymentWorker` (loop a cada `200ms` usando `FOR UPDATE SKIP LOCKED`) | `setTimeout` puro em memória | Resiste a rajadas concorrentes, auditável no banco, fácil de testar e sincroniza via lock na linha de `events` com cancelamento (`R11`) |
| Calibração de latência do gateway | Padrão: rápidos (`0001`/`0002`/outros) em `2200–3500ms`; lentos (`0003`/`0004`) em `32000–36000ms`; sobrescrevível apenas por env vars em testes unitários/integração | Valores fixos nos extremos (5000ms / 30000ms) | Fica 100% dentro das janelas do brief (2–5s e 30–40s) com margem de folga contra jitter nos passos 5, 7, 8, 12 e 14 do avaliador |
| Código único do ingresso | 8 caracteres aleatórios `[A-Z0-9]` via `crypto.randomBytes` com constraint `UNIQUE(code)` e retry em colisão | UUID longo | Fácil de digitar no check-in (`R09`/`R10`) e idêntico ao formato exemplificado no contrato da API (`K7Q2M9XA`) |

## 4. Component Overview

### Backend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/modules/gateway/simulator.ts` | New | Regras de cartão | Valida `/^\d{16}$/` e resolve `{ outcome: 'approved' \| 'declined', delayMs }` para finais `0001`, `0002`, `0003`, `0004` e padrão |
| `src/modules/gateway/worker.ts` | New | Worker assíncrono | Polling `200ms`, busca jobs vencidos, trava `events` (`FOR UPDATE`), verifica `event.status !== 'cancelled'` e atualiza `tickets` onde `status = 'pending'` |
| `src/modules/tickets/labels.ts` | New | Rótulos UI | Mapeia `pending→pendente`, `confirmed→confirmado`, `declined→recusado`, `cancelled→cancelado`, `refunded→estornado` |
| `src/modules/tickets/repository.ts` | New | Persistência `tickets` | Contagem de ocupação (`R05`), inserção de ingresso/job, busca por `ticketId`, busca por `userId` |
| `src/modules/tickets/service.ts` | New | `PurchaseService` | `purchaseTicket({ eventId, buyerEmail, cardNumber, channel, userId? })` com erros tipados (`InvalidRequestError`, `EventNotAvailableError`, `SoldOutError`) |
| `src/modules/tickets/routes.ts` | New | Rotas web de compra | `POST /events/:eventId/purchase` e `GET /my-tickets` |
| `src/modules/events/service.ts` | Modified | Integração `R03` | Valida `newCapacity >= occupiedSeats` sob `FOR UPDATE` ao editar evento |

### Views
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/views/vitrine.ejs` | Modified | Compra e esgotamento | Formulário de compra (campo cartão 16 dígitos) para participante logado; exibe exatamente `Ingressos esgotados` quando `availableSeats === 0` ou ao falhar por esgotamento |
| `src/views/my-tickets.ejs` | New | `"Meus ingressos"` (`R09`) | Lista ingressos do participante logado com nome do evento, status em português e código único |

## 5. API Contracts (Serviço e Rotas Web)

### Serviço Público `PurchaseService.purchaseTicket` (consumido por `F04`)
- **Input:** `{ eventId: string, buyerEmail: string, cardNumber: string, channel: 'vitrine' | 'partner_api', userId?: string }`
- **Ordem de validação:**
  1. `buyerEmail` válido e `cardNumber` conforme `/^\d{16}$/` → senão lança `InvalidRequestError`
  2. Dentro da transação (`SELECT ... FROM events WHERE id = $1 FOR UPDATE`): evento ausente ou `status !== 'published'` → lança `EventNotAvailableError`
  3. `occupiedSeats >= event.capacity` → lança `SoldOutError`
  4. Insere `ticket` (`status = 'pending'`, `unit_price_cents = event.price_cents`) + `payment_jobs` → retorna `{ ticketId, code, status: 'pending' }`

### Rotas Web
- `POST /events/:eventId/purchase` — Requer participante autenticado. Submete compra na vitrine e redireciona para `/my-tickets` (ou re-renderiza erro / `Ingressos esgotados`).
- `GET /my-tickets` — Requer participante autenticado. Exibe `"Meus ingressos"` somente do usuário logado.

## 6. Data Model

Utiliza as tabelas `tickets` e `payment_jobs` da migration `001_initial_schema.sql`:
- `tickets`: `id`, `event_id`, `user_id` (nullable para compras da API), `buyer_email`, `code` (`UNIQUE`), `channel`, `status`, `unit_price_cents`, `checked_in`, `checked_in_at`, `created_at`, `updated_at`.
- `payment_jobs`: `id`, `ticket_id` (`UNIQUE`), `event_id`, `card_last4`, `expected_outcome`, `process_after`, `processed_at`, `created_at`.

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/unit/gateway-simulator.test.ts` | Unit | `simulator.ts` | Todos os finais (`0001`, `0002`, `0003`, `0004`, outros), faixas padrão 2–5s e 30–40s, rejeição de cartão != 16 dígitos |
| `tests/integration/purchase-vitrine.test.ts` | Integration | `PurchaseService`, `PaymentWorker`, `/my-tickets`, edição `R03` | Compra `0001` (`pendente → confirmado`), recusa `0002`/`0004` liberando vaga, `Ingressos esgotados`, bloqueio de redução de lotação abaixo de ocupadas (`R03`) e snapshot de preço |
