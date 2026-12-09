# Spec: F05 — Check-in de Ingressos e Painel do Organizador

## 1. Technical Overview

- **What:** Operação de check-in por código na página de gestão do evento (`CheckinService`) seguindo a precedência exata das 5 regras de `R10`, e painel operacional/financeiro consolidado (`DashboardService`) com as 6 métricas exatas de `R12` somando vendas da vitrine e da API de parceiros.
- **Why:** Permitir operação segura na portaria sem permitir entradas indevidas (código de outro evento, evento cancelado, ingresso não confirmado ou duplicado) e oferecer visão financeira/operacional fiel ao preço pago em cada compra (`R03`, `R12`), respeitando o isolamento de organizador (`R13`).
- **Scope:**
  - *Included:* `CheckinService`, `DashboardService`, rotas `POST /organizer/events/:eventId/checkin`, integração do painel e do formulário de check-in em `GET /organizer/events/:eventId` (`src/views/organizer-event.ejs`), testes unitários e de integração.
  - *Excluded:* API de parceiros (`F04` — desenvolvida em paralelo na Wave 4), ação de cancelamento de evento (`F06`).

## 2. Architecture Impact

- **Affected components:** `src/modules/checkin/service.ts`, `src/modules/checkin/routes.ts`, `src/modules/dashboard/service.ts`, `src/modules/events/routes.ts` (carrega métricas do painel no `GET /organizer/events/:eventId`), `src/views/organizer-event.ejs`, `src/app.ts`.

```mermaid
graph TD
    O["Organizador Dono"] --> MG["GET /organizer/events/:id"]
    O --> CI["POST /organizer/events/:id/checkin"]
    MG --> RBAC["requireOrganizer + Ownership (F01/F02)"]
    CI --> RBAC
    RBAC --> DS["DashboardService (R12)"]
    RBAC --> CS["CheckinService (R10)"]
    DS --> DB["PostgreSQL (events, tickets)"]
    CS --> DB
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Atomicidade do check-in | Dentro de transação: buscar evento e ingresso por `code` (trim), avaliar estritamente a ordem 1→5 de `R10` e executar `UPDATE tickets SET checked_in = true, checked_in_at = NOW() WHERE id = $1 AND status = 'confirmed' AND checked_in = false` | `SELECT` + `UPDATE` sem condição `checked_in = false` | Garante que dois check-ins simultâneos do mesmo código liberem entrada exatamente 1 vez e retornem `Ingresso já utilizado` no segundo |
| Cálculo das métricas do painel (`R12`) | Consulta SQL agregada em tempo de leitura sobre `tickets` filtrando por `event_id` (todas as vendas: `vitrine` + `partner_api`) usando `unit_price_cents` | Contadores desnormalizados em `events` | Elimina qualquer risco de drift após estornos, recusas ou mudanças de preço (`R03`, `R11`, `R12`) |
| Formatação monetária BRL | Formatter determinístico (`R$ 350,00`, `R$ 0,00`) a partir de centavos inteiros com vírgula decimal e separador de milhar padrão pt-BR | `Intl.NumberFormat` com NBSP variável | Evita falhas sutis entre espaço normal (`U+0020`) e NBSP (`U+00A0`) em comparações de texto |

## 4. Component Overview

### Backend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/modules/checkin/service.ts` | New | Regras de check-in (`R10`) | Avalia estritamente ordem 1→5 e realiza marcação atômica `checked_in = true` retornando a mensagem literal exata |
| `src/modules/checkin/routes.ts` | New | Rota `POST /organizer/events/:eventId/checkin` | Valida `requireOrganizer` + ownership (`R13`), executa `CheckinService` e re-renderiza/redireciona página de gestão com a mensagem exata |
| `src/modules/dashboard/service.ts` | New | Métricas do painel (`R12`) | Calcula `confirmedCount`, `pendingCount`, `checkedInCount`, `availableSeats` (`R05`), `revenueCents` (`SUM(unit_price_cents)` dos `confirmed`) e `refundedCount` |
| `src/modules/events/routes.ts` | Modified | Renderização da página de gestão | Carrega `DashboardService.getMetrics(eventId)` para exibir no `organizer-event.ejs` |
| `src/views/organizer-event.ejs` | Modified | UI de painel e check-in | Exibe os 6 rótulos oficiais (`Confirmados`, `Pendentes`, `Check-ins`, `Vagas disponíveis`, `Receita`, `Estornados`) e o formulário/feedback de check-in |

## 5. API Contracts (Rotas Web)

- `GET /organizer/events/:eventId` — Requer `organizer` dono (`R13`). Renderiza página contendo os 6 indicadores do painel (`R12`) e o formulário de check-in (`R10`).
- `POST /organizer/events/:eventId/checkin` — Requer `organizer` dono (`R13`). Campo `code` (string). Retorna página de gestão exibindo exatamente uma das 5 mensagens de `R10`:
  1. `Ingresso inválido para este evento` (código não existe ou pertence a outro `eventId`)
  2. `Evento cancelado` (`event.status === 'cancelled'`)
  3. `Ingresso não confirmado` (`ticket.status !== 'confirmed'`)
  4. `Ingresso já utilizado` (`ticket.checked_in === true`)
  5. `Entrada liberada` (marca `checked_in = true`)

## 6. Data Model

Sem novas tabelas; lê `events` e lê/atualiza `tickets.checked_in` e `tickets.checked_in_at` da migration `001_initial_schema.sql`.

Query agregada de referência (`DashboardService`):
```sql
SELECT
  COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed_count,
  COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
  COUNT(*) FILTER (WHERE status = 'confirmed' AND checked_in = true)::int AS checked_in_count,
  COALESCE(SUM(unit_price_cents) FILTER (WHERE status = 'confirmed'), 0)::bigint AS revenue_cents,
  COUNT(*) FILTER (WHERE status = 'refunded')::int AS refunded_count
FROM tickets
WHERE event_id = $1;
```
E `availableSeats = event.status === 'cancelled' ? 0 : event.capacity - (confirmed_count + pending_count)`.

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/unit/dashboard-format.test.ts` | Unit | Formatter BRL e cálculo `R05`/`R12` | `0 → R$ 0,00`, `35000 → R$ 350,00`, `availableSeats = 0` em cancelado |
| `tests/integration/checkin-dashboard.test.ts` | Integration | `CheckinService`, `DashboardService` e rotas | Todas as 5 mensagens de `R10` na ordem exata (incluindo código de outro evento e precedência 1 vs 2), receita com snapshot após mudança de preço (`R03` + `R12`), consolidação vitrine + API e isolamento `R13` |
