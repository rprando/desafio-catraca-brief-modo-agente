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
import { registerCancellationRoutes } from './modules/cancellation/routes.js';
import { EventCancellationService } from './modules/cancellation/service.js';
import { registerCheckinRoutes } from './modules/checkin/routes.js';
import { CheckinService } from './modules/checkin/service.js';
import { DashboardService } from './modules/dashboard/service.js';
import { EventRepository } from './modules/events/repository.js';
import { registerEventRoutes } from './modules/events/routes.js';
import { EventService } from './modules/events/service.js';
import { SimulatedPaymentGateway } from './modules/gateway/simulator.js';
import { PaymentWorker } from './modules/gateway/worker.js';
import { registerPartnerApiRoutes } from './modules/partner-api/routes.js';
import { TicketRepository } from './modules/tickets/repository.js';
import { registerTicketRoutes } from './modules/tickets/routes.js';
import { PurchaseService } from './modules/tickets/service.js';

export interface BuildAppOptions {
  pool: pg.Pool;
  config?: AppConfig;
  logger?: boolean;
  startWorker?: boolean;
  workerPollIntervalMs?: number;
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
  const ticketRepo = new TicketRepository(options.pool);
  const eventService = new EventService(options.pool, eventRepo);
  const gateway = new SimulatedPaymentGateway({
    fastMinMs: config.gatewayFastMinMs,
    fastMaxMs: config.gatewayFastMaxMs,
    slowMinMs: config.gatewaySlowMinMs,
    slowMaxMs: config.gatewaySlowMaxMs,
  });
  const purchaseService = new PurchaseService(
    options.pool,
    eventRepo,
    ticketRepo,
    gateway,
  );
  const dashboardService = new DashboardService(options.pool);
  const checkinService = new CheckinService(options.pool, eventRepo, ticketRepo);
  const cancellationService = new EventCancellationService(options.pool);

  app.decorateRequest('user', null);
  app.addHook('preHandler', createAttachUserHook(userRepo, config));

  await registerAuthRoutes(app, {
    pool: options.pool,
    userRepo,
    config,
  });

  await registerEventRoutes(app, {
    eventService,
    dashboardService,
  });

  await registerTicketRoutes(app, {
    eventService,
    purchaseService,
  });

  await registerCheckinRoutes(app, {
    eventService,
    dashboardService,
    checkinService,
  });

  await registerCancellationRoutes(app, {
    eventService,
    dashboardService,
    cancellationService,
  });

  await registerPartnerApiRoutes(app, {
    config,
    eventService,
    purchaseService,
  });

  if (options.startWorker) {
    const paymentWorker = new PaymentWorker(options.pool, {
      pollIntervalMs: options.workerPollIntervalMs ?? 200,
      logger: app.log,
    });
    paymentWorker.start();
    app.addHook('onClose', async () => {
      await paymentWorker.stop();
    });
  }

  return app;
}
