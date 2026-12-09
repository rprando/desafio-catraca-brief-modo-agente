# Catraca

## 1. Executive Summary

**Catraca** é uma plataforma web e API de venda e operação de ingressos para eventos pequenos — como shows em bares, workshops e meetups. O produto atende visitantes, participantes, organizadores e parceiros externos integrados via API HTTP de contrato fixo, cobrindo todo o ciclo de vida do ingresso: publicação do evento, reserva imediata de vaga com confirmação assíncrona via gateway simulado, acompanhamento em "Meus ingressos", check-in na portaria, painel financeiro/operacional e cancelamento irreversível com estorno/cancelamento em lote.

O MVP é projetado para operar sob integridade estrita entre módulos: eventos em rascunho ou cancelados nunca vazam para vitrine ou API, a lotação nunca é ultrapassada mesmo sob picos de compras simultâneas, alterações de preço preservam a receita histórica de compras anteriores, respostas tardias do gateway nunca sobrescrevem ingressos de eventos cancelados e cada organizador permanece completamente isolado nos próprios eventos.

## 2. Problem and Opportunity

### The Problem
- **Quebra de invariantes quando features se encontram:** implementações isoladas funcionam individualmente, mas falham juntas — permitindo check-in em evento cancelado, somando estornos como receita ou expondo eventos de outros organizadores via URL direta.
- **Overselling sob compras simultâneas:** sem reserva atômica de vagas no momento da compra, picos concorrentes vendem acima da lotação máxima (ex.: 112 ingressos vendidos para 100 lugares).
- **Condições de corrida com pagamentos assíncronos:** gateways lentos (30–40 segundos) podem responder após o cancelamento de um evento, corrompendo o status de ingressos já cancelados ou distorcendo o saldo de vagas disponíveis.
- **Falta de um contrato confiável para canais externos:** parceiros de venda precisam de uma API previsível, autenticada e compartilhando exatamente o mesmo estoque, painel, check-in e cancelamento da vitrine web.

### The Opportunity
- **Invariantes unificadas no núcleo de domínio:** vitrine e API de parceiros compartilham o mesmo motor transacional de vagas, snapshot de preço e liquidação assíncrona, eliminando divergências entre canais.
- **Contratos executáveis e rastreabilidade `R01`–`R13`:** cada regra de negócio e cada fronteira entre features são formalizadas em critérios verificáveis e exercitadas por um avaliador independente antes da entrega.
- **Ambiente reproduzível em um comando:** subida completa com banco, migrations, seed idempotente e gateway simulado sem chaves reais permite testes determinísticos e auditoria ponta a ponta.

## 3. Target Audience

### Primary Users

**Visitante (sem login)**
- Navega na vitrine pública para descobrir eventos publicados e disponíveis.
- Visualiza informações essenciais (nome, data/hora, local, preço e disponibilidade) sem precisar criar conta.
- Não possui acesso à área de organizador nem a páginas de gestão de eventos.

**Participante**
- Cria sua própria conta informando nome, e-mail e senha, autentica-se e encerra sessão.
- Compra 1 ingresso por transação na vitrine para eventos publicados com vagas disponíveis.
- Consulta todos os seus ingressos em `"Meus ingressos"`, vendo evento, status em português e código único de check-in.

**Organizador**
- Recebe credenciais pré-provisionadas via seed (sem auto-cadastro no produto).
- Cria, edita, publica e cancela seus próprios eventos em página de gestão com URL exclusiva.
- Opera check-in por código na portaria e acompanha o painel consolidado (vitrine + API) apenas dos próprios eventos.

**Parceiro (Sistema Externo)**
- Integra-se via API HTTP de contrato fixo autenticada pelo cabeçalho `X-Api-Key`.
- Lista eventos à venda, submete compras assíncronas (1 ingresso por chamada) e consulta status/check-in de ingressos de qualquer canal.
- Suas vendas não vinculam conta de participante, mas participam integralmente de lotação, painel, check-in e cancelamento.

### Behavioral Profile
- Todos os canais exigem feedback imediato sobre reserva de vaga e consistência total ao recarregar a página após a liquidação assíncrona do gateway (sem necessidade de tempo real via WebSockets).
- A operação de portaria e gestão exige mensagens exatas e inequívocas para decisão rápida na entrada do evento.

## 4. Objectives

### Product Objectives
- **Garantir integridade de estoque (`R05`, `R07`):** impedir qualquer venda acima da lotação máxima, inclusive sob rajadas simultâneas de compras pela API e vitrine.
- **Assegurar consistência financeira e operacional (`R03`, `R10`, `R12`):** manter painel, receita histórica e check-in sempre coerentes entre vitrine e API de parceiros.
- **Blindar cancelamentos irreversíveis (`R11`):** remover o evento imediatamente dos canais de venda, converter ingressos confirmados/pendentes em até 10 segundos e manter imunidade total contra respostas tardias do gateway.
- **Garantir isolamento estrito de acesso (`R13`):** impedir que visitantes, participantes ou outros organizadores vejam ou operem eventos alheios, inclusive por acesso direto à URL de gestão.
- **Entregar ambiente autônomo e auditável:** permitir subida, derrubada e execução de gates a partir de um clone limpo em Linux/macOS com Docker, Git e Node.js LTS.

### Success Metrics
- **0% de overselling:** em 2 rodadas consecutivas com 30 compras simultâneas em eventos novos de lotação 5, exatamente 5 respostas `202` e 25 respostas `409` (`sold_out`), sem erros `500`.
- **SLA de liquidação e cancelamento:** aprovação/recusa de cartão rápido (`0001`/`0002`) concluída entre 2s e 5s; cartão lento (`0003`/`0004`) entre 30s e 40s; conversão de ingressos no cancelamento em até 10s (alvo `< 1s`).
- **100% de aderência ao contrato fixo da API de parceiros:** todas as 3 rotas respeitam campos, códigos HTTP e precedência de erro `401 → 422 → 404 → 409`.
- **100% de aprovação independente:** todas as 6 features possuem relatório de avaliação imutável com 100% dos itens aprovados e passam nos 18 passos do Fluxo do Avaliador em clone limpo.

## 5. User Stories

### F01. Harness, Persistência, Autenticação e Controle de Acesso
- Como operador/avaliador, quero subir todo o ambiente com seed carregada em um único comando e derrubá-lo completamente em outro comando para validar o produto sem passos manuais.
- Como participante, quero criar minha conta com nome, e-mail e senha, entrar e sair do sistema para comprar e acompanhar meus ingressos.
- Como organizador da seed, quero entrar com minhas credenciais para acessar a área de organizador.
- Como sistema, quero bloquear visitantes e participantes na área de organizador e exigir `X-Api-Key` válida nas rotas de parceiros para garantir controle de acesso (`R13`).

### F02. Gestão de Eventos pelo Organizador e Vitrine Pública
- Como organizador, quero criar eventos como rascunho com nome, data/hora futura, local, lotação mínima 1 e preço maior que zero para prepará-los antes de abrir vendas (`R01`, `R02`).
- Como organizador, quero editar, publicar e acessar cada evento por uma URL própria de gestão para operá-lo com segurança (`R03`, `R04`).
- Como organizador, quero ver e operar apenas os meus próprios eventos, mesmo quando alguém tenta abrir a URL direta de gestão de um evento alheio (`R13`).
- Como visitante ou participante, quero visualizar na vitrine apenas eventos publicados e não cancelados (`R02`).

### F03. Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos
- Como participante, quero comprar 1 ingresso na vitrine informando um cartão de 16 dígitos e receber resposta imediata com o ingresso pendente já ocupando vaga (`R05`, `R06`).
- Como participante, quero ver `Ingressos esgotados` na vitrine quando não houver vaga disponível e ter garantia de que a lotação nunca será ultrapassada (`R07`).
- Como sistema, quero processar pagamentos de forma assíncrona no gateway simulado (`0001`–`0004` e demais finais), confirmando o ingresso na aprovação ou liberando a vaga na recusa (`R08`).
- Como participante, quero consultar `"Meus ingressos"` vendo evento, status em português e código único de cada ingresso comprado (`R09`).
- Como organizador, quero ser impedido de reduzir a lotação abaixo das vagas ocupadas e ter a mudança de preço aplicada apenas a compras futuras (`R03`).

### F04. API de Parceiros (Contrato Fixo e Concorrência sob Rajada)
- Como parceiro autenticado por `X-Api-Key`, quero listar eventos publicados e não cancelados em `GET /api/partner/events` com `id`, `name`, `startsAt`, `priceCents` e `availableSeats` (`R02`, `R05`).
- Como parceiro, quero comprar 1 ingresso em `POST /api/partner/events/{eventId}/purchases` recebendo `202` imediato com `pending` ou erros na ordem exata `401 → 422 → 404 → 409` (`R06`, `R07`, `R08`).
- Como parceiro, quero consultar qualquer ingresso (comprado pela API ou pela vitrine) em `GET /api/partner/tickets/{ticketId}` vendo `status` e `checkedIn` (`R09`).
- Como sistema, quero suportar 30 compras simultâneas em evento de lotação 5 devolvendo exatamente 5 respostas `202` e 25 respostas `409` (`sold_out`) (`R07`).

### F05. Check-in de Ingressos e Painel do Organizador
- Como organizador, quero validar códigos de ingresso na página de gestão recebendo exatamente a mensagem correspondente à primeira regra aplicável da lista de check-in (`R10`).
- Como organizador, quero ver no painel da página de gestão os números exatos de Confirmados, Pendentes, Check-ins, Vagas disponíveis, Receita (pelo preço pago em cada compra) e Estornados consolidando vitrine e API (`R03`, `R05`, `R12`).
- Como organizador, quero que apenas eu possa acessar o painel e operar o check-in dos meus eventos (`R13`).

### F06. Cancelamento Irreversível de Eventos e Integração Cross-Feature
- Como organizador, quero cancelar irreversivelmente um evento publicado para encerrar vendas, removê-lo da vitrine e da API e bloquear edição/republicação (`R02`, `R11`).
- Como sistema, quero converter em até 10 segundos todos os ingressos confirmados para estornados (`refunded`) e os pendentes para cancelados (`cancelled`), permanecendo imune a respostas tardias do gateway (`R11`).
- Como organizador, quero que o check-in de evento cancelado exiba `Evento cancelado` e o painel reflita zero confirmados, zero pendentes, zero check-ins, zero vagas disponíveis, receita `R$ 0,00` e o total correto de estornados (`R05`, `R10`, `R11`, `R12`).

## 6. Functionalities

### F01. Harness, Persistência, Autenticação e Controle de Acesso

**Provides:**
- Banco de dados PostgreSQL migrado com schema base, pool transacional e seed idempotente com Organizador A, Organizador B e Participante Seed (usado por F02, F03, F04, F05)
- Scripts de harness (`scripts/init.sh`, `scripts/stop.sh`, `scripts/run-gates.mjs`), Docker Compose e endpoint `/health` (usado por F02, F03, F04, F05, F06)
- Sessão de usuário autenticado (`id`, `name`, `email`, `role`) e guardas RBAC de participante e organizador (`R13`) (usado por F02, F03, F05)
- Validação de cabeçalho `X-Api-Key` para parceiros retornando `401 {"error":"unauthorized"}` (usado por F04)

**Capabilities:**
- Sobe o produto completo com seed idempotente a partir de clone limpo usando um único comando (`./scripts/init.sh`), sem chaves externas e sem utilitários de Postgres no host.
- Derruba todos os containers e portas do projeto com um único comando (`./scripts/stop.sh`), deixando `docker ps` limpo para o projeto.
- Executa todos os gates automatizados (`tsc --noEmit`, `eslint`, testes Vitest) via `./scripts/run-gates.mjs`.
- Seed idempotente cria 2 organizadores (`org.a@catraca.local`, `org.b@catraca.local`) e 1 participante (`participante@catraca.local`), podendo ser reexecutada infinitas vezes sem erro.
- Cadastro de participante aceita `name`, `email` único (normalizado em lowercase) e `password` (armazenada com hash seguro), sem oferecer cadastro de organizador.
- Login/logout por cookie de sessão `HttpOnly` assinado; área `/organizer/*` exige `role === 'organizer'` (`R13`).

**Experience:**
- Visitante acessa `/login` ou `/register`; ao cadastrar conta de participante, entra autenticado na vitrine.
- Visitante acessando `/organizer/*` é bloqueado/redirecionado sem ver dados; participante acessando `/organizer/*` recebe HTTP `403` sem dados.
- Botão de logout encerra a sessão e limpa o cookie.

**Error Handling:**
- E-mail já cadastrado no registro de participante retorna erro claro sem sobrescrever usuário existente.
- Credenciais inválidas no login retornam mensagem genérica sem vazar qual campo falhou.
- Ausência ou invalidez de `X-Api-Key` em `/api/partner/*` responde imediatamente `401` com `{"error":"unauthorized"}`.

---

### F02. Gestão de Eventos pelo Organizador e Vitrine Pública

**Consumes:**
- F01: banco PostgreSQL migrado, sessão de organizador/participante, contas da seed e guarda RBAC de organizador

**Provides:**
- Entidade e repositório de eventos (`id`, `organizerId`, `name`, `startsAt`, `location`, `capacity`, `priceCents`, `status`) com ciclo `draft → published → cancelled` (usado por F03, F04, F05, F06)
- Vitrine pública (`/`) listando eventos publicados e não cancelados (usado por F03, F06)
- Página de gestão exclusiva por evento (`/organizer/events/:eventId`) com verificação de ownership (`R04`, `R13`) (usado por F05, F06)
- Operação de edição de evento com ponto de extensão para validação de vagas ocupadas (`R03`) e bloqueio de eventos cancelados (`R11`) (usado por F03, F06)

**Capabilities:**
- Criação de evento exige: `name` não vazio, `startsAt` estritamente no futuro (`> now`), `location` não vazio, `capacity` inteiro `>= 1` e preço em reais `> 0` armazenado como `priceCents` inteiro `>= 1` (`R01`).
- Todo evento nasce em status `draft` (`rascunho`); somente `published` (e não `cancelled`) aparece na vitrine (`R02`).
- Edição valida `startsAt` no futuro, `capacity >= 1` e `priceCents > 0`; mudança de preço afeta somente compras futuras (`R01`, `R03`).
- Publicação transiciona evento `draft → published`.
- Cada evento possui URL própria `/organizer/events/:eventId` acessível apenas ao organizador dono (`R04`, `R13`).

**Experience:**
- Em `/organizer`, o organizador vê apenas a lista dos próprios eventos com status e link para a página de gestão, além do formulário de criação.
- Na página `/organizer/events/:eventId`, o organizador edita campos, publica rascunho e visualiza as seções operacionais (painel, check-in e cancelamento).
- Em `/` (vitrine), visitantes e participantes veem todos os eventos publicados e não cancelados com nome, data/hora, local, preço formatado em `R$` e vagas disponíveis.

**Error Handling:**
- Data de início no passado (ou presente) na criação ou edição é rejeitada com erro visível e sem persistir alteração (`R01`).
- Lotação `< 1` ou preço `<= 0` são rejeitados com erro de validação (`R01`).
- Organizador B, participante ou visitante acessando `/organizer/events/:idDeA` recebem HTTP `403`/`404` sem exibir nome, números ou ingressos do evento (`R13`).

---

### F03. Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos

**Consumes:**
- F01: banco PostgreSQL transacional, autenticação de participante
- F02: eventos publicados, vitrine pública (`/`) e operação de edição de evento para validação de lotação

**Provides:**
- Motor transacional `PurchaseService.purchaseTicket` com lock pessimista `SELECT ... FROM events WHERE id = $1 FOR UPDATE`, validação de disponibilidade, snapshot `unitPriceCents` e código único de ingresso (`code`) (usado por F04)
- Entidade e repositório de ingressos (`id`, `eventId`, `userId`, `buyerEmail`, `code`, `channel`, `status`, `unitPriceCents`, `checkedIn`, `checkedInAt`) e função de cálculo de vagas ocupadas/disponíveis (`R05`) (usado por F04, F05, F06)
- Gateway de pagamento simulado (`SimulatedPaymentGateway`) e worker assíncrono (`PaymentWorker` via tabela `payment_jobs`) respeitando finais `0001`–`0004` + padrão e trava de segurança por evento (usado por F04, F06)

**Capabilities:**
- `occupiedSeats = count(pending) + count(confirmed)` e `availableSeats = (status === 'cancelled') ? 0 : capacity - occupiedSeats` (`R05`).
- Cada compra cria exatamente 1 ingresso com status inicial `pending` (`pendente`), `unitPriceCents = event.priceCents`, código único global (ex.: 8 caracteres `[A-Z0-9]`), ocupa vaga imediatamente e responde sem esperar o gateway (`R03`, `R06`, `R09`).
- Validação de cartão exige exatamente 16 dígitos numéricos (`/^\d{16}$/`); cartão inválido é rejeitado antes de criar ingresso.
- Sem vaga disponível, a compra é recusada: vitrine exibe exatamente `Ingressos esgotados` e serviço lança erro `sold_out`; vagas ocupadas nunca excedem `capacity`, mesmo sob concorrência (`R07`).
- Gateway simulado no modo padrão (sem chaves reais):
  - final `0001`: aprovado em 2–5s (calibrado em 2,2–3,5s);
  - final `0002`: recusado em 2–5s (calibrado em 2,2–3,5s);
  - final `0003`: aprovado em 30–40s (calibrado em 32–36s);
  - final `0004`: recusado em 30–40s (calibrado em 32–36s);
  - qualquer outro final de 16 dígitos: recusado em 2–5s (calibrado em 2,2–3,5s).
- Aprovação transiciona `pending → confirmed` (`confirmado`); recusa transiciona `pending → declined` (`recusado`) liberando a vaga (`R08`).
- A edição de evento de `F02` passa a bloquear `newCapacity < occupiedSeats` sob lock transacional na linha do evento, aceitando aumentos (`R03`).
- Página `"Meus ingressos"` (`/my-tickets`) exibe todos os ingressos comprados pelo participante autenticado com nome do evento, rótulo de status em português (`pendente`, `confirmado`, `recusado`, `cancelado`, `estornado`) e código único (`R09`).

**Experience:**
- Participante logado seleciona um evento publicado na vitrine, informa número do cartão (16 dígitos) e envia a compra; é redirecionado imediatamente para `"Meus ingressos"` onde o ingresso já aparece como `pendente`.
- Ao recarregar `"Meus ingressos"` após a janela do gateway, o status atualizado (`confirmado` ou `recusado`) é exibido junto ao código único.
- Quando `availableSeats === 0` (inclusive porque compras da API ocuparam as vagas), a vitrine exibe `Ingressos esgotados` no lugar da compra e também em caso de corrida no envio do formulário.

**Error Handling:**
- Cartão com formato diferente de 16 dígitos retorna erro claro antes de criar ingresso ou ocupar vaga.
- Tentativa de compra em evento sem vagas exibe `Ingressos esgotados` sem exceder a lotação (`R07`).
- Tentativa de reduzir lotação de evento abaixo das vagas ocupadas é rejeitada com erro claro (`R03`).

---

### F04. API de Parceiros (Contrato Fixo e Concorrência sob Rajada)

**Consumes:**
- F01: middleware `requirePartnerApiKey` (`401 {"error":"unauthorized"}`)
- F02: consulta de eventos publicados e não cancelados
- F03: `PurchaseService.purchaseTicket`, cálculo de `availableSeats` (`R05`), repositório de ingressos e worker assíncrono do gateway

**Provides:**
- Contrato HTTP fixo de parceiros (`GET /api/partner/events`, `POST /api/partner/events/{eventId}/purchases`, `GET /api/partner/tickets/{ticketId}`) refletindo vendas e cancelamentos em tempo real de banco (usado por F06)

**Capabilities:**
- Todas as 3 rotas exigem `X-Api-Key` válida; ausência ou chave inválida retorna `401` com `{"error":"unauthorized"}` antes de qualquer outra verificação.
- `GET /api/partner/events` retorna `200` com array JSON contendo `id`, `name`, `startsAt`, `priceCents`, `availableSeats` somente para eventos `published` (`R02`, `R05`).
- `POST /api/partner/events/{eventId}/purchases` valida na ordem rigorosa:
  1. `401 {"error":"unauthorized"}` (chave)
  2. `422 {"error":"invalid_request"}` (JSON inválido, campo faltando, `buyerEmail` malformado ou `cardNumber` diferente de 16 dígitos)
  3. `404 {"error":"event_not_available"}` (evento inexistente, `draft` ou `cancelled`)
  4. `409 {"error":"sold_out"}` (sem vagas disponíveis)
  5. Sucesso: `202` com `{"ticketId","code","status":"pending"}` (`R06`, `R07`, `R08`).
- `GET /api/partner/tickets/{ticketId}` consulta ingressos de **qualquer canal** (API ou vitrine) retornando `200` com `{"ticketId","code","eventId","status","checkedIn"}`, ou `404 {"error":"ticket_not_found"}`.
- Suporta rajada de 30 compras simultâneas em evento de lotação 5 devolvendo exatamente 5 respostas `202` e 25 respostas `409` em múltiplas rodadas consecutivas (`R07`).

**Experience:**
- Parceiro consulta eventos disponíveis, realiza compras assíncronas e faz polling em `/api/partner/tickets/{ticketId}` para acompanhar transições (`pending` → `confirmed`/`declined`/`cancelled`/`refunded`) e `checkedIn`.

**Error Handling:**
- JSON malformado ou `Content-Type` inválido devolve `422 {"error":"invalid_request"}` (nunca `400` ou `500`).
- Sob 30 requisições simultâneas no mesmo evento, todas as respostas são estritamente `202` ou `409` sem timeouts ou `500`.

---

### F05. Check-in de Ingressos e Painel do Organizador

**Consumes:**
- F01: guarda RBAC de organizador autenticado (`R13`)
- F02: página de gestão `/organizer/events/:eventId` e verificação de ownership do organizador
- F03: ingressos de todos os canais (`vitrine` e `partner_api`), seus status, `code`, `checkedIn`, `unitPriceCents` e cálculo de vagas disponíveis

**Provides:**
- Serviço e interface de check-in na página de gestão seguindo a precedência exata de 5 situações de `R10` (usado por F06)
- Serviço e interface de painel consolidado na página de gestão com as 6 métricas de `R12` (usado por F06)

**Capabilities:**
- Check-in avalia o código informado (com trim) rigorosamente nesta ordem, retornando a mensagem exata da primeira condição verdadeira (`R10`):
  1. Código inexistente ou pertencente a outro evento → `Ingresso inválido para este evento`
  2. Evento cancelado → `Evento cancelado`
  3. Ingresso não está `confirmed` → `Ingresso não confirmado`
  4. Ingresso já passou pelo check-in (`checkedIn === true`) → `Ingresso já utilizado`
  5. Nenhuma das anteriores → marca `checkedIn = true` atomicamente → `Entrada liberada`
- Painel na página `/organizer/events/:eventId` contabiliza vitrine + API com definições exatas (`R12`):
  - `Confirmados`: ingressos `confirmed` (inclusive com `checkedIn = true`)
  - `Pendentes`: ingressos `pending`
  - `Check-ins`: ingressos `confirmed` com `checkedIn = true`
  - `Vagas disponíveis`: conforme `R05` (`0` se cancelado)
  - `Receita`: soma de `unitPriceCents` dos ingressos `confirmed`, formatada em BRL (`R$ 350,00`, `R$ 0,00`)
  - `Estornados`: ingressos `refunded`
- Operações de check-in e leitura do painel validam ownership do organizador (`R13`).

**Experience:**
- Na página de gestão do evento, o organizador vê os 6 indicadores do painel de forma clara e utiliza o formulário de check-in por código recebendo o feedback exato após submissão.
- Após um check-in bem-sucedido (`Entrada liberada`), o contador `Check-ins` no painel incrementa imediatamente no recarregamento, enquanto `Confirmados` permanece inalterado.

**Error Handling:**
- Tentativas concorrentes de check-in do mesmo código liberam entrada exatamente uma vez (`UPDATE ... WHERE checked_in = false`) e retornam `Ingresso já utilizado` na segunda.
- Outro organizador, participante ou visitante tentando submeter check-in ou consultar o painel recebe `403`/`404` sem dados (`R13`).

---

### F06. Cancelamento Irreversível de Eventos e Integração Cross-Feature

**Consumes:**
- F02: ciclo de vida de eventos, vitrine pública, página de gestão e operação de edição/publicação
- F03: repositório de ingressos e `PaymentWorker` assíncrono do gateway
- F04: rotas da API de parceiros (`/api/partner/events`, `.../purchases`, `/api/partner/tickets/{ticketId}`)
- F05: serviço/interface de check-in (`R10`) e painel de métricas (`R12`)

**Capabilities:**
- Organizador dono pode cancelar um evento `published`; operação é irreversível (`R11`, `R13`).
- Em transação atômica com lock `SELECT ... FROM events WHERE id = $1 FOR UPDATE`:
  - atualiza evento para `cancelled`;
  - converte todos os ingressos `confirmed` do evento para `refunded` (`estornado`);
  - converte todos os ingressos `pending` do evento para `cancelled` (`cancelado`);
  - mantém `declined` como `declined`;
  - conclui muito abaixo do teto de 10 segundos (`R11`).
- Evento cancelado desaparece imediatamente da vitrine e de `GET /api/partner/events`, recusa novas compras (`404 {"error":"event_not_available"}` na API e bloqueio na vitrine) e bloqueia edição e republicação tanto no backend quanto na UI da página de gestão (`R02`, `R11`).
- Respostas tardias do gateway (ex.: cartão `0003` aprovado aos 30–40s após cancelamento) são descartadas pelo `PaymentWorker` sem alterar nenhum ingresso do evento cancelado (`R11`).
- No evento cancelado: check-in de ingresso do evento exibe `Evento cancelado` (`R10`); painel exibe `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00` e `Estornados` igual aos ex-confirmados (`R05`, `R12`).

**Experience:**
- Na página de gestão de um evento publicado, o organizador aciona o botão de cancelar evento.
- Após o cancelamento, a página exibe o status `Cancelado`, remove/desabilita a edição e republicação, atualiza o painel imediatamente e responde `Evento cancelado` no check-in do evento.

**Error Handling:**
- Tentativa de cancelar evento de outro organizador é bloqueada (`R13`).
- Tentativa de cancelar evento em rascunho ou já cancelado é rejeitada sem corromper ingressos.
- Tentativa de editar ou republicar evento cancelado via POST/PUT direto é rejeitada com HTTP `409`/`422` (`R11`).

## 7. Out of Scope

### Infraestrutura e Deploy
- Deploy em nuvem, CI/CD remoto ou qualquer ambiente além da execução local via Docker Compose.

### Pagamentos e Comunicação Externa
- Integração com gateway de pagamento real, emissão de notas fiscais, envio de e-mails ou notificações push/SMS.

### Interface e Dispositivos
- Aplicativo mobile nativo, design avançado ou critérios estéticos visuais.
- Atualização em tempo real (WebSockets, SSE ou auto-polling de frontend); recarregar a página para ver o novo status basta.

### Regras de Negócio Excluídas do MVP
- Cadastro de organizadores pela interface do produto (contas vêm exclusivamente da seed).
- Compra de mais de um ingresso por transação, mapa de assentos numerados, cancelamento de ingresso pelo participante ou transferência de titularidade.
- Gestão avançada de fusos horários (o fluxo avaliado utiliza datas com pelo menos 1 dia de folga).

## 8. Dependency Graph

| # | Feature | Priority | Dependencies |
|---|---------|----------|--------------|
| F01 | Harness, Persistência, Autenticação e Controle de Acesso | 1 | None |
| F02 | Gestão de Eventos pelo Organizador e Vitrine Pública | 1 | F01 |
| F03 | Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos | 1 | F01, F02 |
| F04 | API de Parceiros (Contrato Fixo e Concorrência sob Rajada) | 1 | F01, F02, F03 |
| F05 | Check-in de Ingressos e Painel do Organizador | 1 | F01, F02, F03 |
| F06 | Cancelamento Irreversível de Eventos e Integração Cross-Feature | 1 | F02, F03, F04, F05 |

### Foundation Features
These features set up shared project infrastructure. In a greenfield project they must be implemented sequentially before or alongside any feature that depends on them:
- **F01 Harness, Persistência, Autenticação e Controle de Acesso** — configura Docker Compose, scripts de subida/derrubada/gates, schema inicial PostgreSQL, seed idempotente, sessão de usuários e middlewares de autorização (`R13`) e `X-Api-Key`.

### Execution Waves
Features within the same wave can be built in parallel. A wave starts only after every feature in earlier waves is complete.

**Note:** Foundation features (see "Foundation Features" above) cannot run in parallel in a greenfield project even if they appear together in a wave — they share scaffolding files and must be implemented sequentially until the base is in place.

- **Wave 1**: F01
- **Wave 2**: F02
- **Wave 3**: F03
- **Wave 4**: F04, F05
- **Wave 5**: F06

### Priority levels
- **1** = Essential — product does not work without it
- **2** = Important — significant value addition
- **3** = Desirable — incremental improvement

```mermaid
graph TD
  F01["F01: Harness & Auth"] --> F02["F02: Eventos & Vitrine"]
  F01 --> F03["F03: Vagas & Gateway"]
  F02 --> F03
  F01 --> F04["F04: API Parceiros"]
  F02 --> F04
  F03 --> F04
  F01 --> F05["F05: Check-in & Painel"]
  F02 --> F05
  F03 --> F05
  F02 --> F06["F06: Cancelamento"]
  F03 --> F06
  F04 --> F06
  F05 --> F06
```

## 9. Acceptance Criteria

### F01. Harness, Persistência, Autenticação e Controle de Acesso
- [ ] Em um clone limpo, `./scripts/init.sh` sobe o produto acessível em `http://localhost:3000` com migrations aplicadas e seed carregada (Organizador A, Organizador B e Participante Seed), sem chaves reais e sem passos manuais extras.
- [ ] `./scripts/stop.sh` encerra tudo que a subida iniciou (nenhuma porta responde e nenhum container do projeto continua rodando em `docker ps`), e rodar `./scripts/init.sh` novamente funciona sem erro inclusive na seed idempotente.
- [ ] `./scripts/run-gates.mjs` executa checagem estática e testes automatizados e passa com exit code 0 na `main`.
- [ ] Participante consegue criar conta própria (nome, e-mail e senha), entrar e sair; não existe cadastro público de organizador.
- [ ] Visitante não autenticado e participante autenticado são bloqueados ao tentar acessar qualquer rota da área de organizador, sem exposição de dados (`R13`).

### F02. Gestão de Eventos pelo Organizador e Vitrine Pública
- [ ] Organizador cria evento com nome, data/hora no futuro, local, lotação mínima 1 e preço maior que zero; data de início no passado é rejeitada na criação e na edição (`R01`).
- [ ] Evento recém-criado nasce como rascunho e não aparece na vitrine pública; após publicação, passa a aparecer na vitrine (`R02`).
- [ ] Organizador pode aumentar a lotação e alterar o preço do evento na sua página de gestão com URL própria (`/organizer/events/:eventId`) (`R03`, `R04`).
- [ ] Na área de organizador, cada organizador vê apenas os próprios eventos e, ao abrir diretamente a URL de gestão de um evento de outro organizador, não vê nenhum dado (nome, números ou ingressos) daquele evento (`R13`).

### F03. Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos
- [ ] A compra pela vitrine cria 1 ingresso `pendente`, já ocupa 1 vaga imediatamente sem aguardar o gateway, fica `confirmado` em até 5 segundos com cartão final `0001` e aparece em `"Meus ingressos"` com evento, status em português e código único (`R05`, `R06`, `R08`, `R09`).
- [ ] Compra pendente ocupa vaga até a resposta do gateway, e a recusa (cartões finais `0002`, `0004` ou outros finais de 16 dígitos) muda o status para `recusado` e libera a vaga; cartão fora de 16 dígitos é rejeitado antes de criar ingresso (`R05`, `R06`, `R08`).
- [ ] Quando não há vaga disponível, a vitrine exibe exatamente `Ingressos esgotados` e as vagas ocupadas nunca ultrapassam a lotação (`R07`).
- [ ] Reduzir a lotação do evento abaixo das vagas ocupadas (`pendentes + confirmados`) é rejeitado, enquanto aumentar é aceito; alteração de preço vale somente para compras feitas depois dela (`R03`, `R05`).

### F04. API de Parceiros (Contrato Fixo e Concorrência sob Rajada)
- [ ] Sem cabeçalho `X-Api-Key` ou com chave inválida, todas as 3 rotas (`/api/partner/events`, `/api/partner/events/{eventId}/purchases`, `/api/partner/tickets/{ticketId}`) respondem `401` com `{"error":"unauthorized"}`.
- [ ] `GET /api/partner/events` retorna `200` somente com eventos publicados e não cancelados, trazendo exatamente `id`, `name`, `startsAt`, `priceCents` e `availableSeats` (`R02`, `R05`).
- [ ] `POST /api/partner/events/{eventId}/purchases` valida erros na ordem exata `422 invalid_request` → `404 event_not_available` → `409 sold_out` e, em sucesso, responde imediatamente `202` com `ticketId`, `code` e `status: "pending"` (`R06`, `R07`, `R08`).
- [ ] `GET /api/partner/tickets/{ticketId}` retorna `200` com `ticketId`, `code`, `eventId`, `status` e `checkedIn` para ingressos de qualquer canal e `404` com `{"error":"ticket_not_found"}` para ingresso inexistente (`R09`).
- [ ] Em duas rodadas independentes em eventos novos com lotação 5, 30 compras simultâneas pela API resultam em exatamente 5 respostas `202` e 25 respostas `409` (`sold_out`), sem ultrapassar a lotação (`R07`).

### F05. Check-in de Ingressos e Painel do Organizador
- [ ] O check-in na página de gestão do evento avalia as situações na ordem exata de `R10` e exibe as mensagens literais `Ingresso inválido para este evento`, `Evento cancelado`, `Ingresso não confirmado`, `Ingresso já utilizado` e `Entrada liberada` (`R10`).
- [ ] O painel na página de gestão exibe os 6 números exatos (`Confirmados`, `Pendentes`, `Check-ins`, `Vagas disponíveis`, `Receita` pelo preço vigente na compra e `Estornados`), consolidando vendas da vitrine e da API de parceiros (`R03`, `R05`, `R12`).
- [ ] Apenas o organizador dono do evento consegue visualizar o painel e executar check-in em `/organizer/events/:eventId` (`R04`, `R13`).

### F06. Cancelamento Irreversível de Eventos e Integração Cross-Feature
- [ ] Cancelar um evento publicado é irreversível: o evento sai imediatamente da vitrine e da listagem da API, recusa novas compras na API com `404 {"error":"event_not_available"}` e não permite edição nem republicação na página de gestão ou backend (`R02`, `R04`, `R11`).
- [ ] Em até 10 segundos após o cancelamento, ingressos `confirmed` passam a `refunded` (`estornado`) e ingressos `pending` passam a `cancelled` (`cancelado`), e respostas tardias do gateway (cartão final `0003` após 30–40s) não alteram o status de nenhum deles (`R11`).
- [ ] Somente o organizador dono do evento pode cancelá-lo (`R13`).

### Cross-Feature Integration
- [ ] `CF-01 (F01 → F02)`: Organizador autenticado via sessão da seed de `F01` cria, edita e publica apenas seus eventos em `F02`, enquanto visitante, participante e outro organizador são bloqueados sem vazamento de dados na lista e na URL direta (`R04`, `R13`).
- [ ] `CF-02 (F01 → F03)`: Participante cadastrado pelo fluxo de `F01` realiza compra na vitrine em `F03` e visualiza apenas os próprios ingressos em `"Meus ingressos"` (`R06`, `R09`).
- [ ] `CF-03 (F02 → F03)`: Evento em rascunho de `F02` não aceita compra em `F03`; alteração de preço em `F02` preserva o preço pago em ingressos já comprados em `F03`; redução de lotação em `F02` abaixo das vagas ocupadas em `F03` é rejeitada (`R02`, `R03`, `R05`).
- [ ] `CF-04 (F01 → F04)`: As 3 rotas da API de parceiros em `F04` aplicam a autenticação `X-Api-Key` de `F01`, respondendo `401 {"error":"unauthorized"}` antes de qualquer validação de corpo ou evento.
- [ ] `CF-05 (F02 → F04)`: Evento em rascunho de `F02` não aparece em `GET /api/partner/events` e rejeita compra em `F04` com `404 {"error":"event_not_available"}`; após publicação em `F02`, aparece com `priceCents` e `availableSeats` corretos (`R02`, `R05`).
- [ ] `CF-06 (F03 → F04)`: Compras pela API em `F04` compartilham o motor transacional de vagas e gateway assíncrono de `F03`: disputam vagas com a vitrine (exibindo `Ingressos esgotados` na vitrine quando a API esgota o evento), liberam vaga após recusa tardia (`0004`), garantem `R07` sob concorrência e expõem ingressos da vitrine em `GET /api/partner/tickets/{ticketId}` (`R05`, `R06`, `R07`, `R08`).
- [ ] `CF-07 (F01 → F05)`: Apenas o organizador autenticado dono do evento via `F01` visualiza o painel e executa check-in em `F05`, bloqueando outro organizador, participante e visitante sem expor dados (`R13`).
- [ ] `CF-08 (F02 → F05)`: A página de gestão de URL própria de `F02` integra painel e check-in de `F05`, e código de ingresso de outro evento de `F02` retorna `Ingresso inválido para este evento` (`R04`, `R10`).
- [ ] `CF-09 (F03 → F05)`: Ingressos criados em `F03` (vitrine e API) alimentam as 6 métricas do painel de `F05` usando o snapshot de preço pago em cada compra, e o check-in de `F05` valida código único, status (`confirmed` vs não confirmado) e marcação `checkedIn` de `F03` (`R03`, `R05`, `R09`, `R10`, `R12`).
- [ ] `CF-10 (F02 → F06)`: Cancelar um evento publicado em `F06` remove-o da vitrine de `F02` e bloqueia definitivamente edição e republicação na página de gestão e endpoints de `F02` (`R02`, `R04`, `R11`).
- [ ] `CF-11 (F03 → F06)`: Cancelar evento em `F06` converte ingressos de `F03` (`confirmed → refunded`, `pending → cancelled`) em até 10s, e resposta tardia do worker de gateway de `F03` (cartão `0003`) não altera nenhum ingresso do evento cancelado (`R08`, `R11`).
- [ ] `CF-12 (F04 → F06)`: Após cancelamento em `F06`, `GET /api/partner/events` em `F04` omite o evento, `POST /api/partner/events/{eventId}/purchases` responde `404 {"error":"event_not_available"}` e `GET /api/partner/tickets/{ticketId}` reflete `refunded` e `cancelled` (`R02`, `R11`).
- [ ] `CF-13 (F05 → F06)`: Após cancelamento em `F06`, o check-in em `F05` de ingresso do evento retorna `Evento cancelado` e o painel de `F05` exibe `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00` e `Estornados` igual aos ingressos estornados (`R05`, `R10`, `R11`, `R12`).
