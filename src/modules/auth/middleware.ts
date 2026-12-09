import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { AppConfig } from '../../config.js';
import { UserRepository } from './repository.js';
import { SESSION_COOKIE_NAME, verifySessionToken } from './session.js';

export function prefersJson(req: FastifyRequest): boolean {
  const contentType = req.headers['content-type'] || '';
  const accept = req.headers.accept || '';
  if (contentType.includes('application/json') && !accept.includes('text/html')) {
    return true;
  }
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return true;
  }
  return false;
}

export function createAttachUserHook(
  userRepo: UserRepository,
  config: AppConfig,
): preHandlerAsyncHookHandler {
  return async function attachUser(req: FastifyRequest): Promise<void> {
    req.user = null;
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    if (!token) {
      return;
    }

    const payload = verifySessionToken(token, config.sessionSecret);
    if (!payload) {
      return;
    }

    const user = await userRepo.findById(payload.uid);
    req.user = user;
  };
}

export const requireAuth: preHandlerAsyncHookHandler = async function requireAuth(
  req: FastifyRequest,
  reply: FastifyReply,
) {
  if (!req.user) {
    if (prefersJson(req)) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return reply.redirect('/login');
  }
};

export const requireParticipant: preHandlerAsyncHookHandler = async function requireParticipant(
  req: FastifyRequest,
  reply: FastifyReply,
) {
  if (!req.user) {
    if (prefersJson(req)) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return reply.redirect('/login');
  }

  if (req.user.role !== 'participant') {
    if (prefersJson(req)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    return reply.code(403).view('error.ejs', {
      title: 'Acesso negado',
      statusCode: 403,
      message: 'Acesso permitido apenas para participantes.',
      user: req.user,
    });
  }
};

export const requireOrganizer: preHandlerAsyncHookHandler = async function requireOrganizer(
  req: FastifyRequest,
  reply: FastifyReply,
) {
  if (!req.user) {
    if (prefersJson(req)) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return reply.redirect('/login');
  }

  if (req.user.role !== 'organizer') {
    if (prefersJson(req)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    return reply.code(403).view('error.ejs', {
      title: 'Acesso negado',
      statusCode: 403,
      message: 'Você não tem permissão para acessar esta página.',
      user: req.user,
    });
  }
};

export function createRequirePartnerApiKey(
  expectedApiKey: string,
): preHandlerAsyncHookHandler {
  const expectedBuf = Buffer.from(expectedApiKey, 'utf8');

  return async function requirePartnerApiKey(
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
    const rawHeader = req.headers['x-api-key'];
    if (typeof rawHeader !== 'string' || rawHeader.length === 0) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const providedBuf = Buffer.from(rawHeader, 'utf8');
    const isMatch =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isMatch) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
  };
}
