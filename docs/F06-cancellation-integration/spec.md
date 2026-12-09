# Spec: F06 — Cancelamento Irreversível de Eventos e Integração Cross-Feature

## 1. Technical Overview

- **What:** Serviço e fluxo web de cancelamento irreversível de eventos publicados (`EventCancellationService`), conversão atômica de ingressos (`confirmed → refunded`, `pending → cancelled`), bloqueio definitivo de edição/republicação/venda em vitrine e API, garantia de imunidade contra respostas tardias do gateway (`PaymentWorker`) e verificação integrada ponta a ponta de todas as features (incluindo o Fluxo do Avaliador).
- **Why:** Resolver exatamente os bugs de fronteira onde as features se encontram (`R11` × `R02`, `R05`, `R08`, `R10`, `R12`, `R13`): impedir check-in em evento cancelado, zerar receita/vagas/confirmados no painel, remover da vitrine/API e impedir que cartões lentos (`0003`) reativem ingressos cancelados.
- **Scope:**
  - *Included:* `EventCancellationService`, rota `POST /organizer/events/:eventId/cancel`, atualização de `src/views/organizer-event.ejs` (botão cancelar em evento publicado, remoção/bloqueio do formulário de edição e republicação quando cancelado), testes de integração cross-feature (`F02`+`F03`+`F04`+`F05`+`F06`) e script `scripts/verify-evaluator-flow.sh`.
  - *Excluded:* Cancelamento de ingresso individual pelo participante (Fora de escopo).

## 2. Architecture Impact

- **Affected components:** `src/modules/cancellation/service.ts`, `src/modules/cancellation/routes.ts`, `src/views/organizer-event.ejs`, `src/app.ts`, `tests/integration/cancellation-e2e.test.ts`, `scripts/verify-evaluator-flow.sh`.

```mermaid
graph TD
    O["Organizador Dono"] --> CR["POST /organizer/events/:id/cancel"]
    CR --> RBAC["requireOrganizer + Ownership (F01/F02)"]
    RBAC --> CS["EventCancellationService (FOR UPDATE)"]
    CS --> DB["PostgreSQL (events + tickets)"]
    PW["PaymentWorker (F03)"] --> DB
    API["Partner API (F04)"] --> DB
    CI["Check-in & Dashboard (F05)"] --> DB
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Conversão dos ingressos no cancelamento | Executada sincronamente na **mesma transação SQL** que muda `events.status = 'cancelled'` sob `SELECT ... FROM events WHERE id = $1 FOR UPDATE` | Fila assíncrona separada para estorno | Conclui em `< 50ms` (folga gigante frente aos 10s de `R11`) e elimina qualquer janela de corrida entre cancelar o evento e o `PaymentWorker` liquidar um ingresso `pending` |
| Proteção contra resposta tardia do gateway | `PaymentWorker` trava `events` (`FOR UPDATE`), verifica `event.status !== 'cancelled'` e executa `UPDATE tickets SET status = $target WHERE id = $1 AND status = 'pending'` | Checar apenas `ticket.status` sem travar `events` | Dupla defesa transacional: mesmo que o gateway responda no exato milissegundo do cancelamento, a serialização por `events` garante que `cancelled` jamais volte a `confirmed` |
| UI da página de gestão para evento cancelado | Ocultar/não renderizar o formulário de edição e botões de publicar/cancelar; manter o painel de 6 métricas e o campo de check-in (que exibe `Evento cancelado` para ingressos do evento conforme `R10`) | Desabilitar campos com atributo `disabled` apenas no HTML | Cumpre literalmente o Passo 13 ("A página de gestão de E3 não permite editar o evento") e o Passo 14 ("No check-in de E3, C6 resulta em Evento cancelado") |

## 4. Component Overview

### Backend & Views
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/modules/cancellation/service.ts` | New | `EventCancellationService` | Trava `events FOR UPDATE`, verifica ownership (`R13`) e `status === 'published'`, atualiza evento para `cancelled`, `confirmed → refunded` e `pending → cancelled` atomicamente |
| `src/modules/cancellation/routes.ts` | New | Rota `POST /organizer/events/:eventId/cancel` | Aplica `requireOrganizer`, invoca `EventCancellationService` e redireciona para `/organizer/events/:eventId` |
| `src/views/organizer-event.ejs` | Modified | Estado cancelado na gestão | Exibe botão "Cancelar evento" para `published`; quando `cancelled`, remove formulário de edição e botão de publicar |
| `src/app.ts` | Modified | Registro de rotas | Monta `cancellationRoutes` |
| `scripts/verify-evaluator-flow.sh` | New | Verificação dos Passos 1–18 | Script reproduzível para auditar o fluxo completo do avaliador na `main` |

## 5. API Contracts (Rota Web e Efeitos em API/UI)

- `POST /organizer/events/:eventId/cancel` — Requer `organizer` dono (`R13`).
  - Só aceita evento em `published` (se `draft` ou já `cancelled`, retorna `409`/`422`).
  - Redireciona (`302`) para `/organizer/events/:eventId`.
- Efeitos imediatos verificáveis nas demais superfícies:
  - `GET /` (vitrine) e `GET /api/partner/events` omitirão o evento.
  - `POST /api/partner/events/:eventId/purchases` retorna `404` `{"error":"event_not_available"}`.
  - `POST /organizer/events/:eventId/edit` e `/publish` retornam `409`/`422`.
  - `GET /api/partner/tickets/:ticketId` retorna `refunded` para ex-confirmados e `cancelled` para ex-pendentes (mesmo após 45s de um cartão `0003`).
  - Check-in de ingresso do evento retorna `Evento cancelado`.
  - Painel exibe `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00` e `Estornados N`.

## 6. Data Model

Sem novas tabelas; transação atômica sobre `events` e `tickets`:
```sql
BEGIN;
SELECT id, organizer_id, status FROM events WHERE id = $1 FOR UPDATE;
UPDATE events SET status = 'cancelled', updated_at = NOW() WHERE id = $1;
UPDATE tickets SET status = 'refunded', updated_at = NOW() WHERE event_id = $1 AND status = 'confirmed';
UPDATE tickets SET status = 'cancelled', updated_at = NOW() WHERE event_id = $1 AND status = 'pending';
COMMIT;
```

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/integration/cancellation-e2e.test.ts` | Integration / E2E | `F06` × `F02` × `F03` × `F04` × `F05` | Cancelamento irreversível, remoção da vitrine/API, `404 event_not_available`, bloqueio de edição/republicação (UI + POST), conversão `confirmed→refunded` e `pending→cancelled`, **imunidade a resposta tardia do cartão `0003`**, check-in `Evento cancelado`, painel zerado com `Estornados 1`, e bloqueio `R13` para Org B |
