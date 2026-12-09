# Spec: F01 — Harness, Persistência, Autenticação e Controle de Acesso

## 1. Technical Overview

- **What:** Infraestrutura fundacional do Catraca: orquestração Docker Compose (`postgres` + `app`), scripts de harness (`scripts/init.sh`, `scripts/stop.sh`, `scripts/run-gates.mjs`), runner de migrations SQL, seed idempotente (Organizador A, Organizador B e Participante Seed), autenticação por sessão em cookie `HttpOnly` (cadastro de participante, login e logout) e middlewares de controle de acesso (`requireAuth`, `requireParticipant`, `requireOrganizer`, `requirePartnerApiKey`).
- **Why:** Estabelecer um ambiente autônomo reproduzível a partir de clone limpo em Linux/macOS/WSL2 (dependendo apenas de Docker, Git e Node.js LTS) e prover base única de persistência, sessão e RBAC (`R13`) para todas as features seguintes.
- **Scope:**
  - *Included:* Dockerfile, `docker-compose.yml`, `scripts/init.sh`, `scripts/stop.sh`, `scripts/run-gates.mjs`, configuração de TypeScript/ESLint/Vitest, tabela `users`, seed idempotente, rotas `/health`, `/register`, `/login`, `/logout`, middlewares RBAC e `X-Api-Key`.
  - *Excluded:* Gestão de eventos (`F02`), compra/gateway (`F03`), rotas de negócio de parceiros (`F04`), check-in/painel (`F05`) e cancelamento (`F06`).

## 2. Architecture Impact

- **Affected components:** `Dockerfile`, `docker-compose.yml`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `scripts/init.sh`, `scripts/stop.sh`, `scripts/run-gates.mjs`, `db/migrations/001_initial_schema.sql`, `db/seed.ts`, `src/config.ts`, `src/db/pool.ts`, `src/db/migrate.ts`, `src/modules/auth/*`, `src/views/layout.ejs`, `src/views/login.ejs`, `src/views/register.ejs`, `src/app.ts`, `src/server.ts`.

```mermaid
graph TD
    U["Usuario / Avaliador"] --> S["scripts/init.sh & stop.sh"]
    S --> DC["Docker Compose (app + postgres)"]
    U --> H["Fastify HTTP Server (:3000)"]
    H --> MW["Auth & RBAC / X-Api-Key Middleware"]
    MW --> AS["AuthService"]
    AS --> DB["PostgreSQL 16 (users)"]
```

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Runtime e framework HTTP | Node.js 22 LTS + TypeScript + Fastify + EJS (SSR) | Next.js + Prisma | Build muito mais rápido em Docker, zero vazamento de hydration em `R13` e controle explícito de respostas HTML/HTTP |
| Acesso ao banco | `pg` (node-postgres) + migrations SQL explícitas | Prisma / TypeORM | Zero dependência de binários nativos de ORM e controle direto sobre `SELECT ... FOR UPDATE` |
| Hash de senha | `crypto.scrypt` nativo do Node.js com salt aleatório por usuário | `bcrypt` nativo | Sem compilação C++/node-gyp entre Linux/macOS/Alpine |
| Sessão | Cookie `HttpOnly`, `SameSite=Lax`, assinado com HMAC-SHA256 (`@fastify/cookie` + validação de usuário no banco) | JWT em localStorage | Protegido contra XSS, compatível com SSR tradicional e revogável imediatamente no logout |
| Subida e derrubada | 100% via Docker Compose (`docker compose up -d --build --wait` / `docker compose down --remove-orphans`) | Processos Node no host + Postgres em container | Garante que `stop.sh` encerre 100% das portas e containers (`docker ps` limpo) sem exigir `psql`/`lsof` no host |

## 4. Component Overview

### Infrastructure & Harness
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `Dockerfile` | New | Imagem da aplicação | Instala dependências Node.js 22, compila TypeScript e executa migrations + seed + servidor |
| `docker-compose.yml` | New | Orquestração local | Define serviços `postgres` (com healthcheck) e `app` (porta `${PORT:-3000}:3000`, env defaults sem chaves reais) |
| `scripts/init.sh` | New | Comando único de subida | Executa `docker compose up -d --build --wait`, aguarda `GET /health` via `curl`/Node, garante migrations + seed idempotente |
| `scripts/stop.sh` | New | Comando único de derrubada | Executa `docker compose down --remove-orphans`, verifica que nenhum container do projeto ficou rodando |
| `scripts/run-gates.mjs` | New | Wrapper único de gates | Executa `tsc --noEmit`, `eslint` e `vitest run` (com saída clara e exit code não-zero em falhas) |

### Backend & Views
| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `src/config.ts` | New | Configuração centralizada | Lê `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `PARTNER_API_KEY`, delays do gateway com defaults seguros |
| `src/db/pool.ts` | New | Conexão PostgreSQL | Cria `Pool` (`max: 50`) e helper `withTransaction(fn)` |
| `src/db/migrate.ts` | New | Executor de migrations | Aplica arquivos SQL de `db/migrations/` de forma idempotente via tabela `schema_migrations` |
| `db/seed.ts` | New | Seed idempotente | Insere Organizador A, Organizador B e Participante Seed usando `ON CONFLICT (email) DO NOTHING` |
| `src/modules/auth/password.ts` | New | Hashing seguro | `hashPassword` e `verifyPassword` via `crypto.scrypt` + `timingSafeEqual` |
| `src/modules/auth/session.ts` | New | Cookie assinado | Cria, valida e limpa cookie `catraca_session` |
| `src/modules/auth/middleware.ts` | New | Guardas RBAC e Partner Key | `attachUser`, `requireParticipant`, `requireOrganizer`, `requirePartnerApiKey` |
| `src/modules/auth/routes.ts` | New | Rotas de autenticação | `GET/POST /register`, `GET/POST /login`, `POST /logout`, `GET /health` |
| `src/views/layout.ejs`, `login.ejs`, `register.ejs` | New | Interface base SSR | Layout limpo com navegação contextual (Visitante / Participante / Organizador) |

### Database
| Migration File | Tables Affected | Operation | Notes |
|---|---|---|---|
| `db/migrations/001_initial_schema.sql` | `schema_migrations`, `users`, `events`, `tickets`, `payment_jobs` | CREATE | Cria o schema base coerente para todas as waves (evitando conflitos de migration na Wave 4 paralela) |

## 5. API Contracts

**Endpoint: Healthcheck**
- **Method:** `GET` | **Path:** `/health` | **Authentication:** None
- **Response (200):** `{"status":"ok","db":"ok"}`

**Endpoint: Cadastro de Participante**
- **Method:** `POST` | **Path:** `/register` | **Authentication:** None
- **Request (form-urlencoded ou JSON):** `name` (string obrigatória), `email` (e-mail válido único), `password` (string `>= 6` chars).
- **Response (302 / 201):** Cria usuário com `role = 'participant'`, grava cookie `catraca_session` (`HttpOnly`, `SameSite=Lax`) e redireciona para `/`.
- **Error Codes:** `422` (campos inválidos), `409` (e-mail já cadastrado).

**Endpoint: Login**
- **Method:** `POST` | **Path:** `/login` | **Authentication:** None
- **Request:** `email`, `password`.
- **Response (302 / 200):** Autentica participante (redireciona para `/`) ou organizador (redireciona para `/organizer`).
- **Error Codes:** `401` (credenciais inválidas — mensagem genérica).

**Endpoint: Logout**
- **Method:** `POST` | **Path:** `/logout` | **Authentication:** Session
- **Response (302):** Remove cookie `catraca_session` e redireciona para `/`.

**Middleware: Partner API Key (`requirePartnerApiKey`)**
- Valida header `X-Api-Key` (case-insensitive) contra `config.partnerApiKey` usando comparação em tempo constante.
- Ausente ou inválida → `401 Unauthorized` com `{"error":"unauthorized"}`.

## 6. Data Model

**Table: `users`**
| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `TEXT` | No | — | PK (`usr_...`) |
| `name` | `TEXT` | No | — | Nome completo |
| `email` | `TEXT` | No | — | Único, normalizado lowercase |
| `password_hash` | `TEXT` | No | — | `salt:derivedKey` via scrypt |
| `role` | `TEXT` | No | — | `CHECK (role IN ('organizer', 'participant'))` |
| `created_at` | `TIMESTAMPTZ` | No | `NOW()` | Timestamp de criação |

*(A migration `001_initial_schema.sql` também cria a estrutura base de `events`, `tickets` e `payment_jobs` com constraints de integridade para estabilizar o contrato de banco entre waves.)*

## 7. Testing Strategy

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `tests/unit/auth-password.test.ts` | Unit | `password.ts`, `session.ts` | Hashing, verificação, assinatura e expiração de cookie |
| `tests/integration/auth-rbac.test.ts` | Integration | `/health`, `/register`, `/login`, `/logout`, `/organizer`, `requirePartnerApiKey` | Fluxo completo de cadastro/login/logout, bloqueio `R13` para visitante/participante, seed idempotente e `401 unauthorized` |
