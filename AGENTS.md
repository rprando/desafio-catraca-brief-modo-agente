# AGENTS.md — Catraca

Porta de entrada oficial para qualquer agente de código (Gemini CLI, Claude Code, Codex, Cursor) trabalhando neste repositório.

## 1. Visão Geral
**Catraca** é um MVP de venda e operação de ingressos para eventos pequenos (shows em bar, workshops, meetups), desenvolvido em modo agente com **SDD (Spec-Driven Development)**, **Harness Engineering**, **entrega em waves (incluindo wave paralela via worktrees + PRs)** e **avaliação independente**.

- **Fonte oficial do brief:** [`desafio-catraca-brief-modo-agente.md`](./desafio-catraca-brief-modo-agente.md)
- **Guia mestre de execução:** [`GUIA-EXECUCAO-AGENTE-CATRACA.md`](./GUIA-EXECUCAO-AGENTE-CATRACA.md)
- **Stack:** Node.js 22 LTS + TypeScript (`strict: true`) + Fastify + EJS (SSR HTML) + PostgreSQL 16 (`pg` com SQL migrations) + Docker Compose + Vitest + Supertest.

## 2. Comandos de Harness (Ambiente e Qualidade)

Execute **sempre** via scripts oficiais do repositório (em Linux, macOS ou WSL2). Não suba processos soltos fora do harness.

| Ação | Comando | Comportamento Garantido |
| :--- | :--- | :--- |
| **Subir ambiente completo** | `./scripts/init.sh` | Sobe PostgreSQL + App via Docker Compose, aguarda `/health`, aplica migrations e executa seed idempotente (zero passos extras a partir de clone limpo, modo gateway simulado sem chaves reais). |
| **Derrubar ambiente completo** | `./scripts/stop.sh` | Encerra tudo que a subida iniciou (`docker compose down --remove-orphans`): nenhuma porta do produto responde e nenhum container do projeto continua em `docker ps`. |
| **Rodar gates do projeto** | `./scripts/run-gates.mjs` | Executa checagem de tipos (`tsc --noEmit`), lint (`eslint`), testes unitários, testes de integração e teste de concorrência (`R07`). |

### Endereços Padrão
- **Produto Web (`$WEB`):** `http://localhost:3000`
- **API de Parceiros (`$API`):** `http://localhost:3000`
- **Healthcheck:** `GET http://localhost:3000/health`

*(Para execução paralela em `git worktree` na Wave 4, é possível isolar instâncias via `COMPOSE_PROJECT_NAME` e `PORT`, mantendo `PORT=3000` como padrão.)*

### Credenciais da Seed (Idempotente)
- **Organizador A:** `org.a@catraca.local` / `SenhaOrgA123!`
- **Organizador B:** `org.b@catraca.local` / `SenhaOrgB123!`
- **Participante Seed:** `participante@catraca.local` / `SenhaPart123!`
- **Chave de Parceiro (`X-Api-Key`):** `catraca-partner-key-dev-2026`

## 3. Regras Invioláveis do Projeto

1. **SDD-First:** nunca implemente código fora do que está especificado em `docs/PRD.md` e em `docs/F0X-<slug>/{spec.md, plan.md, contract.md}`.
2. **Ordem das Waves:** implemente estritamente na ordem das waves do PRD (`Wave 1: F01` → `Wave 2: F02` → `Wave 3: F03` → `Wave 4 paralela: F04 + F05` → `Wave 5: F06`).
3. **Sem Autoavaliação (Isolamento do Avaliador):** quem implementou uma feature **nunca** a avalia. Cada avaliação roda em uma **nova sessão limpa** (ou subagente de contexto vazio), exercitando `docs/F0X-<slug>/contract.md` contra o sistema em execução.
4. **Imutabilidade dos Relatórios de Avaliação:** cada rodada de avaliação cria um arquivo **novo** `docs/F0X-<slug>/eval-report-<ISO-timestamp>.md` contendo **Data, Commit avaliado (`git rev-parse HEAD`), Ferramenta, Modelo, Coverage Manifest e Veredito + Evidência por item**. Depois de commitado, **JAMAIS edite ou reformate** um relatório existente (em caso de `FAIL`, corrija o código em novo commit e gere um novo arquivo `eval-report-<novo-timestamp>.md`).
5. **Ordem Única de Lock no Banco (`R07` e `R11`):** toda transação que cria ingresso, altera lotação, cancela evento ou liquida job de pagamento **DEVE** travar primeiro a linha do evento com `SELECT ... FROM events WHERE id = $1 FOR UPDATE` antes de consultar/modificar `tickets`. Isso elimina race conditions e deadlocks.
6. **Imunidade ao Gateway Tardio (`R11`):** o worker assíncrono do gateway só pode transicionar ingressos com `status = 'pending'` cujo evento **não** esteja `'cancelled'`.
7. **Sem Vazamento de Acesso (`R13`):** valide sessão (`role === 'organizer'`) e ownership (`event.organizer_id === session.user.id`) no servidor **antes** de renderizar qualquer HTML ou responder JSON da área de organizador.
8. **Máquina do Avaliador:** não dependa de binários extras no host (`psql`, `pg_isready`, `lsof`, Python etc.). Apenas Linux/macOS, Docker, Git e Node.js LTS são garantidos.
9. **Higiene do Repositório:** mantenha fins de linha `LF` em todos os arquivos (`.gitattributes`), não deixe arquivos temporários/scripts avulsos na raiz e mantenha `docs/prd_progress.json` sincronizado com a realidade.

## 4. Mapa dos Artefatos

| Artefato | Caminho |
| :--- | :--- |
| PRD completo (9 seções) | [`docs/PRD.md`](./docs/PRD.md) |
| Estado do projeto (tracking) | [`docs/prd_progress.json`](./docs/prd_progress.json) |
| Feature F01 — Harness, Persistência, Auth & RBAC | [`docs/F01-harness-auth/`](./docs/F01-harness-auth/) |
| Feature F02 — Gestão de Eventos & Vitrine Pública | [`docs/F02-events-vitrine/`](./docs/F02-events-vitrine/) |
| Feature F03 — Vagas, Gateway Assíncrono, Compra & Meus Ingressos | [`docs/F03-purchase-gateway/`](./docs/F03-purchase-gateway/) |
| Feature F04 — API de Parceiros (Contrato Fixo & Concorrência) | [`docs/F04-partner-api/`](./docs/F04-partner-api/) |
| Feature F05 — Check-in & Painel do Organizador | [`docs/F05-checkin-dashboard/`](./docs/F05-checkin-dashboard/) |
| Feature F06 — Cancelamento Irreversível & Integração Final | [`docs/F06-cancellation-integration/`](./docs/F06-cancellation-integration/) |
| Scripts de Harness | [`scripts/`](./scripts/) |
| Instruções específicas do Gemini CLI | [`GEMINI.md`](./GEMINI.md) |
| README do Entregável | [`README.md`](./README.md) |
