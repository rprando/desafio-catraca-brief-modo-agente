# Implementation Plan: F03 — Motor de Vagas, Gateway Assíncrono, Compra na Vitrine e Meus Ingressos

**Prerequisites:**
- `F01` e `F02` concluídas e aprovadas na `main`

### Stage 1: Gateway Simulado e Worker Assíncrono

**1. Simulador de Gateway** - Implementar a validação de cartão de 16 dígitos e o mapeamento de resultados e atrasos para os finais especificados no modo padrão, com suporte a variáveis opcionais de aceleração apenas em ambiente de teste automatizado conforme a spec.

**2. Worker de Liquidação Assíncrona** - Implementar o loop de processamento de jobs vencidos no PostgreSQL com travamento pessimista na linha do evento, respeitando a proteção contra eventos cancelados e inicializando o worker junto ao servidor HTTP.

### Stage 2: Motor Transacional de Compra e Regra de Lotação

**3. Repositório de Ingressos e PurchaseService** - Implementar o cálculo unificado de vagas ocupadas e disponíveis, a geração de código único de ingresso e o fluxo transacional de reserva de vaga com snapshot de preço e criação de job de pagamento.

**4. Validação de Lotação Mínima na Edição de Eventos** - Integrar a verificação de vagas ocupadas na atualização de eventos de `F02`, rejeitando reduções abaixo das vagas já ocupadas e permitindo aumentos.

### Stage 3: Vitrine de Compra e Meus Ingressos

**5. Rotas e Views de Compra e Meus Ingressos** - Adicionar o formulário de compra e o estado de esgotamento na vitrine pública, além da página `"Meus ingressos"` com rótulos de status em português e código do ingresso.

### Stage 4: Testes Automatizados

**6. Suíte de Testes de Compra, Gateway e Regras de Estoque** - Criar testes unitários e de integração cobrindo aprovação, recusa com liberação de vaga, esgotamento na vitrine, rejeição de redução de lotação e preservação do preço vigente no momento da compra.
