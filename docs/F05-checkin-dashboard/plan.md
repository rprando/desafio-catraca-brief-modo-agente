# Implementation Plan: F05 — Check-in de Ingressos e Painel do Organizador

**Prerequisites:**
- `F01`, `F02` e `F03` concluídas e aprovadas na `main`
- Branch dedicada em `git worktree` paralela à `F04` (Wave 4)

### Stage 1: Serviços de Painel e Check-in

**1. Serviço de Painel Consolidado** - Implementar o serviço que agrega os seis indicadores operacionais e financeiros do evento a partir dos ingressos de todos os canais, respeitando o preço histórico de cada compra e o cálculo de vagas disponíveis.

**2. Serviço de Check-in** - Implementar a avaliação estrita na ordem das cinco regras de check-in com atualização atômica de utilização, garantindo que cada ingresso confirmado só libere entrada uma única vez.

### Stage 2: Rotas e Interface na Página de Gestão

**3. Integração na Página de Gestão** - Integrar as métricas do painel e o endpoint de submissão de check-in sob as guardas de acesso e ownership do organizador, atualizando o template da página de gestão para exibir os seis indicadores e a mensagem literal de retorno.

### Stage 3: Testes Automatizados

**4. Testes Unitários e de Integração** - Criar testes cobrindo todas as cinco mensagens de check-in, precedência entre regras, consolidação de receita após mudança de preço e bloqueio de acesso para usuários não autorizados.
