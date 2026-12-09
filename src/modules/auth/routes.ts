import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { AppConfig } from '../../config.js';
import { prefersJson, requireOrganizer } from './middleware.js';
import { hashPassword, verifyPassword } from './password.js';
import { EmailAlreadyExistsError, UserRepository } from './repository.js';
import { clearSessionCookie, setSessionCookie } from './session.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface RegisterBody {
  name?: unknown;
  email?: unknown;
  password?: unknown;
}

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  deps: { pool: pg.Pool; userRepo: UserRepository; config: AppConfig },
): Promise<void> {
  const { pool, userRepo, config } = deps;

  app.get('/health', async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
      return reply.code(200).send({ status: 'ok', db: 'ok' });
    } catch {
      return reply.code(503).send({ status: 'error', db: 'error' });
    }
  });

  app.get('/', async (req, reply) => {
    return reply.view('home.ejs', {
      title: 'Vitrine de Eventos',
      user: req.user,
    });
  });

  app.get('/register', async (req, reply) => {
    if (req.user) {
      return reply.redirect(req.user.role === 'organizer' ? '/organizer' : '/');
    }
    return reply.view('register.ejs', {
      title: 'Criar Conta',
      user: null,
      error: null,
      values: { name: '', email: '' },
    });
  });

  app.post<{ Body: RegisterBody }>('/register', async (req, reply) => {
    const body = req.body ?? {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const validationErrors: string[] = [];
    if (!name) {
      validationErrors.push('Informe seu nome.');
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      validationErrors.push('Informe um e-mail válido.');
    }
    if (password.length < 6) {
      validationErrors.push('A senha deve ter pelo menos 6 caracteres.');
    }

    if (validationErrors.length > 0) {
      const errorMessage = validationErrors.join(' ');
      if (prefersJson(req)) {
        return reply.code(422).send({ error: 'invalid_request', message: errorMessage });
      }
      return reply.code(422).view('register.ejs', {
        title: 'Criar Conta',
        user: null,
        error: errorMessage,
        values: { name, email },
      });
    }

    try {
      const passwordHash = await hashPassword(password);
      const user = await userRepo.createParticipant({ name, email, passwordHash });
      setSessionCookie(reply, user.id, config.sessionSecret, config.sessionTtlMs);

      if (prefersJson(req)) {
        return reply.code(201).send(user);
      }
      return reply.redirect('/');
    } catch (err) {
      if (err instanceof EmailAlreadyExistsError) {
        const errorMessage = 'Este e-mail já está cadastrado.';
        if (prefersJson(req)) {
          return reply.code(409).send({ error: 'email_already_exists', message: errorMessage });
        }
        return reply.code(409).view('register.ejs', {
          title: 'Criar Conta',
          user: null,
          error: errorMessage,
          values: { name, email },
        });
      }
      throw err;
    }
  });

  app.get('/login', async (req, reply) => {
    if (req.user) {
      return reply.redirect(req.user.role === 'organizer' ? '/organizer' : '/');
    }
    return reply.view('login.ejs', {
      title: 'Entrar',
      user: null,
      error: null,
      values: { email: '' },
    });
  });

  app.post<{ Body: LoginBody }>('/login', async (req, reply) => {
    const body = req.body ?? {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const invalidMessage = 'E-mail ou senha inválidos.';

    if (!email || !password) {
      if (prefersJson(req)) {
        return reply.code(401).send({ error: 'invalid_credentials', message: invalidMessage });
      }
      return reply.code(401).view('login.ejs', {
        title: 'Entrar',
        user: null,
        error: invalidMessage,
        values: { email },
      });
    }

    const userRecord = await userRepo.findByEmail(email);
    const validPassword = userRecord
      ? await verifyPassword(password, userRecord.passwordHash)
      : false;

    if (!userRecord || !validPassword) {
      if (prefersJson(req)) {
        return reply.code(401).send({ error: 'invalid_credentials', message: invalidMessage });
      }
      return reply.code(401).view('login.ejs', {
        title: 'Entrar',
        user: null,
        error: invalidMessage,
        values: { email },
      });
    }

    setSessionCookie(reply, userRecord.id, config.sessionSecret, config.sessionTtlMs);

    const safeUser = {
      id: userRecord.id,
      name: userRecord.name,
      email: userRecord.email,
      role: userRecord.role,
    };

    if (prefersJson(req)) {
      return reply.code(200).send(safeUser);
    }

    return reply.redirect(userRecord.role === 'organizer' ? '/organizer' : '/');
  });

  app.post('/logout', async (req, reply) => {
    clearSessionCookie(reply);
    if (prefersJson(req)) {
      return reply.code(200).send({ ok: true });
    }
    return reply.redirect('/');
  });

  app.get('/organizer', { preHandler: [requireOrganizer] }, async (req, reply) => {
    return reply.view('organizer.ejs', {
      title: 'Área do Organizador',
      user: req.user,
    });
  });
}
