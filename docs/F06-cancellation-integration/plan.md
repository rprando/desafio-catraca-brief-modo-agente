# Implementation Plan: F06 — Cancelamento Irreversível de Eventos e Integração Cross-Feature

**Prerequisites:**
- Waves 1 a 4 (`F01`, `F02`, `F03`, `F04`, `F05`) concluídas, avaliadas e mergeadas na `main`

### Stage 1: Serviço Atômico de Cancelamento

**1. EventCancellationService** - Implementar o serviço transacional de cancelamento irreversível para eventos publicados com verificação de ownership e atualização em lote dos ingressos confirmados e pendentes sob travamento da linha do evento conforme a spec.

### Stage 2: Rota Web e Atualização da Página de Gestão

**2. Rota de Cancelamento e Interface** - Expor o endpoint de cancelamento sob guarda de organizador, adicionar o botão de cancelamento para eventos publicados na página de gestão e garantir que eventos cancelados não permitam edição nem republicação na interface ou nos endpoints de evento.

### Stage 3: Testes Cross-Feature e Script do Fluxo do Avaliador

**3. Testes Integrados de Cancelamento e Gateway Tardio** - Implementar testes ponta a ponta cobrindo todas as fronteiras com vitrine, API de parceiros, check-in, painel e resposta tardia do gateway com cartão lento.

**4. Script de Verificação do Fluxo do Avaliador** - Criar o script automatizado para exercitar os passos do avaliador na `main` e confirmar zero regressões entre todas as features.
