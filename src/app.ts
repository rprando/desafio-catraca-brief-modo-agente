import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyFormbody from '@fastify/formbody';
import fastifyView from '@fastify/view';
import ejs from 'ejs';
import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { type AppConfig, loadConfig, resolveProjectRoot } from './config.js';
import { createAttachUserHook } from './modules/auth/middleware.js';
import { UserRepository } from './modules/auth/repository.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import './modules/auth/types.js';
import { EventRepository } from './modules/events/repository.js';
import { registerEventRoutes } from './modules/events/routes.js';
import { EventService } from './modules/events/service.js';

export interface BuildAppOptions {
  pool: pg.Pool;
  config?: AppConfig;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: options.logger ?? false,
  });

  await app.register(fastifyCookie);
  await app.register(fastifyFormbody);
  await app.register(fastifyView, {
    engine: { ejs },
    root: path.join(resolveProjectRoot(), 'src', 'views'),
    layout: 'layout.ejs',
  });

  const userRepo = new UserRepository(options.pool);
  const eventRepo = new EventRepository(options.pool);
  const eventService = new EventService(options.pool, eventRepo);

  app.decorateRequest('user', null);
  app.addHook('preHandler', createAttachUserHook(userRepo, config));

  await registerAuthRoutes(app, {
    pool: options.pool,
    userRepo,
    config,
  });

  await registerEventRoutes(app, {
    eventService,
  });

  return app;
}
