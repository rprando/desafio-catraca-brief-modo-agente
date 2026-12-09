# Implementation Plan: F04 — API de Parceiros (Contrato Fixo e Concorrência sob Rajada)

**Prerequisites:**
- `F01`, `F02` e `F03` concluídas e aprovadas na `main`
- Branch dedicada em `git worktree` paralela à `F05` (Wave 4)

### Stage 1: Validação e Plugin HTTP de Parceiros

**1. Validador de Requisições de Parceiro** - Implementar a validação estrita de e-mail e cartão de 16 dígitos para a rota de compra da API de parceiros, garantindo conformidade com a ordem de precedência de erros definida na spec.

**2. Rotas Fixas da API de Parceiros** - Criar o plugin isolado para as três rotas de parceiros aplicando o middleware de chave de API, serializando os payloads exatos do contrato fixo e integrando com o motor de compras e repositório de ingressos.

**3. Registro na Aplicação** - Montar o plugin de parceiros no ponto de composição da aplicação HTTP preservando isolamento do tratamento de erros JSON.

### Stage 2: Testes de Contrato e Rajada Concorrente

**4. Testes de Integração do Contrato Fixo** - Implementar testes cobrindo autenticação em todas as três rotas, ordem de erros, visibilidade de rascunho versus publicado, consulta cross-canal de ingressos e interação de vagas com a vitrine.

**5. Testes de Rajada Concorrente** - Implementar o teste de carga com múltiplas rodadas de 30 requisições simultâneas sobre eventos de lotação 5 comprovando exatamente 5 respostas aceitas e 25 esgotadas sem erros internos.
