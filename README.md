# Catraca — Do Brief ao Produto em Modo Agente

MVP de venda e operação de ingressos para eventos pequenos (shows em bar, workshops, meetups), construído integralmente do zero em modo agente com **SDD (Spec-Driven Development)**, **Harness Engineering**, **entrega em waves (com Wave 4 paralela via `git worktree` + Pull Requests no GitHub)** e **avaliação independente com relatórios imutáveis**.

---

## 1. Como rodar

### Pré-requisitos
- **Linux ou macOS** (no Windows, utilize **WSL2** com Docker Desktop integrado)
- **Docker** com Docker Compose v2 (`docker compose`)
- **Git**
- **Node.js LTS** (v20+ / v22 LTS)

> Nenhuma chave real de pagamento, arquivo `.env` manual ou utilitário extra no host (`psql`, `pg_isready`, `lsof`) é necessário. O modo padrão utiliza o gateway de pagamento simulado.

### Subir o ambiente (a partir de um clone limpo, em um único comando)
```bash
./scripts/init.sh
```
O script constrói e sobe os containers (`postgres` + `app`), aguarda `GET /health` responder `200 {"status":"ok","db":"ok"}`, aplica as migrations SQL e executa a seed idempotente automaticamente.

### Derrubar o ambiente completamente
```bash
./scripts/stop.sh
```
Encerra todos os containers e redes iniciados pela subida (`docker compose down --remove-orphans`) e valida que nenhum container do projeto permanece ativo em `docker ps` e nenhuma porta do produto continua respondendo. Subir novamente com `./scripts/init.sh` após derrubar funciona sem erro, inclusive na reexecução idempotente da seed.

### Rodar os gates do projeto
```bash
./scripts/run-gates.mjs
```
*(ou `node ./scripts/run-gates.mjs`)*

Executa na sequência:
1. Checagem de tipos TypeScript (`tsc --noEmit`)
2. Lint (`eslint .`)
3. Suíte completa de testes automatizados (`vitest run`: unitários, integração, isolamento `R13`, cancelamento com resposta tardia `R11` e teste de concorrência `R07` com 2 rodadas de 30 compras simultâneas)

### Verificar o Fluxo do Avaliador (opcional)
```bash
./scripts/verify-evaluator-flow.sh
```

---

## 2. Endereços

| Serviço | Variável no Fluxo | Endereço |
| :--- | :---: | :--- |
| **Produto Web (Vitrine, Auth, Meus Ingressos, Área do Organizador)** | `$WEB` | `http://localhost:3000` |
| **API de Parceiros (Contrato Fixo)** | `$API` | `http://localhost:3000` |
| **Healthcheck** | — | `GET http://localhost:3000/health` |

### Rotas da API de Parceiros (`$API`)
Todas exigem o cabeçalho `X-Api-Key: <chave de parceiro>` (`401 {"error":"unauthorized"}` quando ausente ou inválida):
- `GET /api/partner/events`
- `POST /api/partner/events/{eventId}/purchases`
- `GET /api/partner/tickets/{ticketId}`

---

## 3. Credenciais

Todas as contas abaixo são criadas automaticamente pela seed idempotente executada em `./scripts/init.sh`:

| Perfil | E-mail / Header | Senha / Valor |
| :--- | :--- | :--- |
| **Organizador A** | `org.a@catraca.local` | `SenhaOrgA123!` |
| **Organizador B** | `org.b@catraca.local` | `SenhaOrgB123!` |
| **Participante da Seed** | `participante@catraca.local` | `SenhaPart123!` |
| **Chave de Parceiro (`$KEY`)** | Header `X-Api-Key` | `catraca-partner-key-dev-2026` |

---

## 4. Mapa dos artefatos

### Documentação Geral, Harness e Estado
| Artefato | Caminho |
| :--- | :--- |
| **PRD completo (9 seções, grafo, waves, `R01`–`R13`, `CF-01`–`CF-13`)** | [`docs/PRD.md`](./docs/PRD.md) |
| **Arquivo de estado do projeto** | [`docs/prd_progress.json`](./docs/prd_progress.json) |
| **Porta de entrada para agentes (`AGENTS.md`)** | [`AGENTS.md`](./AGENTS.md) |
| **Entrada específica do Gemini CLI (aponta para `AGENTS.md`)** | [`GEMINI.md`](./GEMINI.md) |
| **Scripts de harness (`init.sh`, `stop.sh`, `run-gates.mjs`, `verify-evaluator-flow.sh`)** | [`scripts/`](./scripts/) |

### Features (`spec.md`, `plan.md`, `contract.md` e relatórios imutáveis)

| Wave | Feature | Pasta | Spec / Plano / Contrato | Relatórios de Avaliação (imutáveis) |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **F01** — Harness, Persistência, Autenticação e Controle de Acesso | [`docs/F01-harness-auth/`](./docs/F01-harness-auth/) | [spec](./docs/F01-harness-auth/spec.md) · [plan](./docs/F01-harness-auth/plan.md) · [contract](./docs/F01-harness-auth/contract.md) | Rodada 1 (`FAIL`): [`eval-report-2026-12-09T01-11-39Z.md`](./docs/F01-harness-auth/eval-report-2026-12-09T01-11-39Z.md)<br>Rodada 2 (**`PASS`**): [`eval-report-2026-12-09T01-29-48Z.md`](./docs/F01-harness-auth/eval-report-2026-12-09T01-29-48Z.md) |
| **2** | **F02** — Gestão de Eventos e Vitrine Pública | [`docs/F02-events-vitrine/`](./docs/F02-events-vitrine/) | [spec](./docs/F02-events-vitrine/spec.md) · [plan](./docs/F02-events-vitrine/plan.md) · [contract](./docs/F02-events-vitrine/contract.md) | Rodada 1 (**`PASS`**): [`eval-report-2026-12-09T01-56-55Z.md`](./docs/F02-events-vitrine/eval-report-2026-12-09T01-56-55Z.md) |
| **3** | **F03** — Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos | [`docs/F03-purchase-gateway/`](./docs/F03-purchase-gateway/) | [spec](./docs/F03-purchase-gateway/spec.md) · [plan](./docs/F03-purchase-gateway/plan.md) · [contract](./docs/F03-purchase-gateway/contract.md) | Rodada 1 (**`PASS`**): [`eval-report-2026-12-09T02-22-50Z.md`](./docs/F03-purchase-gateway/eval-report-2026-12-09T02-22-50Z.md) |
| **4 (paralela)** | **F04** — API de Parceiros (Contrato Fixo e Concorrência sob Rajada) | [`docs/F04-partner-api/`](./docs/F04-partner-api/) | [spec](./docs/F04-partner-api/spec.md) · [plan](./docs/F04-partner-api/plan.md) · [contract](./docs/F04-partner-api/contract.md) | Rodada 1 (**`PASS`**): [`eval-report-2026-12-09T03-00-17Z.md`](./docs/F04-partner-api/eval-report-2026-12-09T03-00-17Z.md) |
| **4 (paralela)** | **F05** — Check-in de Ingressos e Painel do Organizador | [`docs/F05-checkin-dashboard/`](./docs/F05-checkin-dashboard/) | [spec](./docs/F05-checkin-dashboard/spec.md) · [plan](./docs/F05-checkin-dashboard/plan.md) · [contract](./docs/F05-checkin-dashboard/contract.md) | Rodada 1 (**`PASS`**): [`eval-report-2026-12-09T02-59-57Z.md`](./docs/F05-checkin-dashboard/eval-report-2026-12-09T02-59-57Z.md) |
| **5** | **F06** — Cancelamento Irreversível de Eventos e Integração Cross-Feature | [`docs/F06-cancellation-integration/`](./docs/F06-cancellation-integration/) | [spec](./docs/F06-cancellation-integration/spec.md) · [plan](./docs/F06-cancellation-integration/plan.md) · [contract](./docs/F06-cancellation-integration/contract.md) | Rodada 1 (**`PASS`**): [`eval-report-2026-12-09T03-45-56Z.md`](./docs/F06-cancellation-integration/eval-report-2026-12-09T03-45-56Z.md) |

### Pull Requests da Wave Paralela (Wave 4: `F04` + `F05`)
Implementadas simultaneamente em `git worktree`s separados (`feat/F04-partner-api` e `feat/F05-checkin-dashboard`), com sobreposição comprovada nos timestamps dos commits (`F04`: `23:39:29`–`00:01:59` e `F05`: `23:39:51`–`00:01:20`) e resolução de conflito de merge em `src/app.ts`:

- **PR #1 (`F04` — API de Parceiros):** https://github.com/rprando/desafio-catraca-brief-modo-agente/pull/1
- **PR #2 (`F05` — Check-in & Painel do Organizador):** https://github.com/rprando/desafio-catraca-brief-modo-agente/pull/2

---

## 5. Decisões

### Stack escolhida e por quê
- **Node.js 22 LTS + TypeScript (`strict: true`) + Fastify + EJS (SSR HTML) + PostgreSQL 16 (`pg` + SQL migrations) + Docker Compose + Vitest/Supertest.**
- **Compatibilidade total com a máquina do avaliador:** toda a aplicação e o PostgreSQL rodam em containers Docker Compose; no host só são utilizados Docker, Git e Node.js LTS.
- **Segurança de acesso (`R13`) sem vazamentos de SSR/hydration:** renderização server-side com verificação de sessão (`role === 'organizer'`) e ownership (`event.organizer_id === req.user.id`) **antes** de ler ou renderizar qualquer dado de evento.
- **Controle transacional explícito:** uso direto de `pg` com migrations SQL e transações explícitas sem abstrações ocultas de ORM, garantindo previsibilidade sob concorrência e build rápido no Docker.
- **Precisão financeira (`R03`, `R12`):** preços armazenados em centavos inteiros (`price_cents` no evento e snapshot `unit_price_cents` em cada ingresso no momento da compra), eliminando erros de ponto flutuante e garantindo que mudanças de preço nunca alterem a receita de compras anteriores.

### Como `R07` foi garantida sob concorrência
- Toda operação que altera ocupação ou estado crítico de um evento adquire um **lock pessimista em nível de linha no PostgreSQL**:
  ```sql
  SELECT id, status, capacity, price_cents FROM events WHERE id = $1 FOR UPDATE;
  ```
- Dentro da mesma transação ACID (`PurchaseService.purchaseTicket`), após adquirir o lock do evento:
  1. Confirma que `status = 'published'`;
  2. Conta as vagas ocupadas (`SELECT COUNT(*) FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')`);
  3. Recusa imediatamente com `409 {"error":"sold_out"}` (ou `Ingressos esgotados` na vitrine) caso `occupied >= capacity`;
  4. Insere o ingresso como `pending` (com `unit_price_cents = event.price_cents`) e enfileira o job em `payment_jobs`, liberando o lock no `COMMIT` sem esperar o gateway.
- **Ordem única de lock sem deadlocks:** compra, edição de lotação (`R03`), cancelamento (`R11`), check-in (`R10`) e liquidação do worker (`R08`) sempre travam `events` **antes** de tocar em `tickets`.
- **Dimensionamento do pool:** o pool `pg` é configurado com `max: 50` conexões para que rajadas de 30+ requisições simultâneas enfileirem no lock do PostgreSQL e respondam estritamente `202` ou `409` sem timeouts nem HTTP `500`.
- **Prova automatizada:** `tests/concurrency/partner-burst.test.ts` (executado em `./scripts/run-gates.mjs`) e a validação manual em rajada `seq 30 | xargs -P 30` comprovam exatamente `5` respostas `202` e `25` respostas `409` em eventos novos de lotação `5`.

### Como a resposta assíncrona do gateway foi implementada (e protegida para `R11`)
- No momento da compra, o `PurchaseService` grava um registro na tabela `payment_jobs` com o resultado determinístico derivado dos 4 últimos dígitos do cartão e o instante `process_after`:
  - `0001`: aprovado (`2,2s`–`3,5s`);
  - `0002` e demais finais: recusado (`2,2s`–`3,5s`);
  - `0003`: aprovado (`32s`–`36s`);
  - `0004`: recusado (`32s`–`36s`).
- Um worker persistente (`PaymentWorker`) consulta a cada `200ms` os jobs vencidos usando `SELECT ... FOR UPDATE SKIP LOCKED`, evita `setTimeout` soltos em memória e sobrevive a rajadas concorrentes.
- **Imunidade ao gateway tardio (`R11`):**
  - Ao cancelar um evento, `EventCancellationService` trava a linha do evento (`FOR UPDATE`) e, na **mesma transação**, marca `events.status = 'cancelled'`, converte todos os `confirmed → refunded` e todos os `pending → cancelled` (concluindo em milissegundos, muito abaixo do teto de 10 segundos).
  - Quando o `PaymentWorker` tenta liquidar um job tardio (ex.: cartão `0003` após 30–40s), ele também trava `events FOR UPDATE`, verifica `event.status !== 'cancelled'` e executa `UPDATE tickets SET status = $target WHERE id = $1 AND status = 'pending'`. Se o evento já foi cancelado, o ingresso permanece `cancelled` e o job apenas é encerrado.

### Como a avaliação foi isolada do implementador
- Nenhuma feature foi avaliada pela mesma sessão que a implementou: após o commit da implementação na branch da feature, foi aberta uma **nova sessão independente com contexto vazio** atuando exclusivamente como Avaliador.
- O Avaliador lê apenas `AGENTS.md` e `docs/F0X-<slug>/contract.md`, reconstrói o ambiente via `./scripts/stop.sh` e `./scripts/init.sh`, executa `./scripts/run-gates.mjs` e testa cada item do contrato contra o sistema em execução, coletando evidências reais (status HTTP, respostas JSON, HTML, queries no PostgreSQL e tempos reais do gateway).
- Cada rodada de avaliação grava um arquivo **novo e imutável** `docs/F0X-<slug>/eval-report-<ISO-timestamp>.md` em commit exclusivo (nunca editado após commitado). Como demonstração real desse isolamento, na **F01** a 1ª avaliação independente detectou um bug no `preHandler` assíncrono do Fastify em `API-RBAC-02` (`eval-report-2026-12-09T01-11-39Z.md`, `FAIL`), que foi corrigido em commit separado (`e6357ed`) e reavaliado em uma nova sessão independente gerando o segundo relatório imutável (`eval-report-2026-12-09T01-29-48Z.md`, `PASS`).
