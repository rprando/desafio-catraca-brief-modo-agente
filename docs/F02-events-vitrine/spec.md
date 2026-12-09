# Spec: F02 — Gestão de Eventos pelo Organizador e Vitrine Pública

## 1. Technical Overview

- **What:** Módulo completo de criação, edição, publicação, listagem de gestão por organizador, página exclusiva de gestão (`/organizer/events/:eventId`) e vitrine pública (`/`) de eventos publicados e não cancelados.
- **Why:** Entregar o ciclo inicial do evento (`draft → published`), garantir todas as validações de criação/edição (`R01`, `R02`, `R03`, `R04`) e blindar o isolamento estrito entre organizadores (`R13`).
- **Scope:**
  - *Included:* `EventRepository`, `EventService`, rotas `/organizer`, `/organizer/events`, `/organizer/events/:eventId`, `/organizer/events/:eventId/edit`, `/organizer/events/:eventId/publish`, vitrine `/`, templates SSR e cálculo inicial de vagas disponíveis (`capacity - occupiedSeats`).
  - *Excluded:* Compra de ingressos e gateway (`F03`), API de parceiros (`F04`), check-in e painel completo (`F05`), cancelamento de evento (`F06`).

## 2. Architecture Impact

- **Affected components:** `src/modules/events/repository.ts`, `src/modules/events/service.ts`, `src/modules/events/validation.ts`, `src/modules/events/routes.ts`, `src/views/vitrine.ejs`, `src/views/organizer-list.ejs`, `src/views/organizer-event.ejs`, `src/app.ts`.

```mermaid
graph TD
    V["Visitante / Participante"] --> R1["GET / (Vitrine)"]
    O["Organizador Autenticado"] --> R2["/organizer & /organizer/events/:id"]
    R1 --> ES["EventService"]
    R2 --> MW["requireOrganizer + Ownership Check"]
    MW --> ES
    ES --> ER["EventRepository"]
    ER --> DB["PostgreSQL (events, tickets)"]
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Representação de preço | Armazenado em centavos inteiros (`price_cents`), convertido na borda de UI (`R$ 100,00` ↔ `10000`) | `NUMERIC` ou `FLOAT` em reais | Zero erro de arredondamento em soma de receita (`R12`) e compatibilidade direta com `priceCents` da API de parceiros |
| Proteção `R13` na página de gestão | Validação de `role === 'organizer'` e `event.organizerId === req.user.id` antes de carregar/renderizar qualquer dado, retornando `403`/`404` genérico | Filtrar apenas no frontend | Elimina 100% qualquer vazamento de nome, números ou ingressos no HTML |
| Validação de data futura (`R01`) | Comparação `startsAt.getTime() > Date.now()` em UTC tanto no `create` quanto no `update` | Validar apenas no input HTML `min` | Validação server-side inviolável mesmo via HTTP direto |
| Extensibilidade da página de gestão | `organizer-event.ejs` possui seções preparadas para painel (`F05`), check-in (`F05`) e cancelamento (`F06`) | Criar páginas separadas por ação | Atende exatamente `R04` (uma URL única de gestão por evento) e reduz conflitos na Wave 4 |

## 4. Component Overview

### Backend
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/modules/events/validation.ts` | New | Validação de entrada | Valida nome, data futura (`R01`), local, lotação `>= 1`, parsing de preço em BRL `> 0` para `priceCents` |
| `src/modules/events/repository.ts` | New | Persistência `events` | CRUD, listagem por organizador, listagem pública (`status = 'published'`), consulta de ocupação |
| `src/modules/events/service.ts` | New | Regras de domínio | Criação em `draft`, edição sob `FOR UPDATE` (validando ownership, data futura, não-cancelado e `capacity >= occupied`), publicação `draft → published` |
| `src/modules/events/routes.ts` | New | Rotas SSR Web | `GET /`, `GET /organizer`, `POST /organizer/events`, `GET /organizer/events/:eventId`, `POST /organizer/events/:eventId/edit`, `POST /organizer/events/:eventId/publish` |

### Views
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/views/vitrine.ejs` | New | Vitrine pública (`/`) | Exibe apenas eventos publicados e não cancelados com preço formatado e vagas disponíveis |
| `src/views/organizer-list.ejs` | New | Lista do organizador | Lista apenas eventos do organizador logado + formulário de criação de novo evento |
| `src/views/organizer-event.ejs` | New | Página de gestão (`R04`) | Formulário de edição, botão publicar (quando `draft`), link/status e slots para painel/check-in/cancelamento |

## 5. API Contracts (Rotas Web)

- `GET /` — Pública. Renderiza vitrine com eventos onde `status = 'published'`.
- `GET /organizer` — Requer `organizer`. Lista apenas eventos onde `organizer_id = session.user.id`.
- `POST /organizer/events` — Requer `organizer`. Campos: `name`, `startsAt`, `location`, `capacity`, `price` (reais, ex. `100.00` ou `100,00`). Cria em `draft` e redireciona para `/organizer/events/:eventId`. Rejeita (`422`) data no passado, lotação `< 1` ou preço `<= 0`.
- `GET /organizer/events/:eventId` — Requer `organizer` dono do evento. Se inexistente ou de outro organizador → HTTP `404`/`403` com página genérica sem nenhum dado do evento (`R13`).
- `POST /organizer/events/:eventId/edit` — Requer `organizer` dono. Valida `status !== 'cancelled'`, `startsAt > now`, `capacity >= 1`, `capacity >= occupiedSeats`, `priceCents > 0`.
- `POST /organizer/events/:eventId/publish` — Requer `organizer` dono. Permite apenas transição `draft → published`.

## 6. Data Model

Utiliza a tabela `events` definida na migration `001_initial_schema.sql`:
- `id TEXT PRIMARY KEY` (formato `evt_<8-12 chars>`)
- `organizer_id TEXT NOT NULL REFERENCES users(id)`
- `name TEXT NOT NULL`
- `starts_at TIMESTAMPTZ NOT NULL`
- `location TEXT NOT NULL`
- `capacity INTEGER NOT NULL CHECK (capacity >= 1)`
- `price_cents INTEGER NOT NULL CHECK (price_cents > 0)`
- `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled'))`
- `created_at`, `updated_at TIMESTAMPTZ`

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/unit/events-validation.test.ts` | Unit | `validation.ts` | Parsing de preço BRL (`100`, `100.00`, `100,50`, `<=0`), data futura vs passada (`R01`), lotação `< 1` |
| `tests/integration/events-vitrine.test.ts` | Integration | Rotas de eventos e vitrine | Rascunho invisível / publicado visível (`R02`), edição e publicação (`R03`, `R04`), isolamento total de Org B / participante / visitante em lista e URL direta (`R13`) |
