# Implementation Plan: F02 — Gestão de Eventos pelo Organizador e Vitrine Pública

**Prerequisites:**
- `F01` concluída e aprovada na `main` (harness, banco migrado, seed, autenticação e middlewares RBAC disponíveis)

### Stage 1: Validação e Camada de Domínio de Eventos

**1. Validador de Dados de Evento** - Implementar as validações de criação e edição de eventos cobrindo campos obrigatórios, data futura, lotação mínima e conversão exata de preço em reais para centavos conforme a spec.

**2. Repositório e Serviço de Eventos** - Implementar o repositório e o serviço de domínio para criar eventos em rascunho, listar por organizador, listar eventos publicados na vitrine, editar sob transação segura e publicar eventos verificando ownership.

### Stage 2: Rotas Web e Interface SSR

**3. Rotas do Organizador e da Vitrine** - Criar as rotas de vitrine pública, listagem do organizador, criação, página individual de gestão, edição e publicação, aplicando estritamente as guardas de acesso e isolamento de organizadores.

**4. Templates SSR** - Criar as telas da vitrine pública, da área de listagem/criação do organizador e da página individual de gestão com URL própria.

### Stage 3: Testes e Gates

**5. Testes Unitários e de Integração** - Adicionar testes validando rejeição de data passada, visibilidade de rascunho versus publicado, edição de preço e lotação, e isolamento rigoroso de acesso por lista e URL direta.
