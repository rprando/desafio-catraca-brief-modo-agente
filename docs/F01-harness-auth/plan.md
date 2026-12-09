# Implementation Plan: F01 — Harness, Persistência, Autenticação e Controle de Acesso

**Prerequisites:**
- Node.js 22 LTS, Docker com Docker Compose v2 e Git
- Arquivo `.gitattributes` configurado com fins de linha LF

### Stage 1: Base do Projeto e Orquestração Docker

**1. Configuração Node, TypeScript e Linters** - Inicializar o projeto TypeScript com Fastify, suporte a templates EJS, cliente PostgreSQL, ESLint e Vitest. Garantir configuração estrita de tipos e scripts de desenvolvimento alinhados à spec.

**2. Docker Compose e Scripts de Harness** - Criar o Dockerfile da aplicação, o arquivo de composição com PostgreSQL 16 e aplicação na porta padrão 3000, e os scripts executáveis de subida, derrubada completa e execução de gates conforme detalhado na spec.

### Stage 2: Persistência, Migrations e Seed Idempotente

**3. Pool de Banco e Migration Inicial** - Implementar o módulo de conexão com PostgreSQL, o helper transacional e o executor automático de migrations com o schema inicial do projeto.

**4. Seed Idempotente** - Implementar o script de carga inicial criando os dois organizadores e o participante padrão de forma idempotente, integrado ao processo de subida do ambiente.

### Stage 3: Autenticação, Sessão e Guardas de Acesso

**5. Serviço de Senha, Sessão e Middlewares RBAC** - Implementar o hashing seguro de senhas, os cookies assinados de sessão e os middlewares de controle de acesso para participante, organizador e chave de parceiro.

**6. Rotas Web de Autenticação e Layout Base** - Implementar o endpoint de healthcheck, as telas SSR de cadastro de participante, login e logout, o layout base e a rota protegida inicial da área de organizador.

### Stage 4: Verificação Automatizada

**7. Suíte de Testes e Validação do Harness** - Criar os testes unitários e de integração de autenticação, RBAC e idempotência da seed, e validar a execução completa de subida, gates, derrubada e nova subida.
