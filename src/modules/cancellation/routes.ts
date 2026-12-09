import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prefersJson, requireOrganizer } from '../auth/middleware.js';
import type { DashboardService } from '../dashboard/service.js';
import { buildOrganizerEventViewModel } from '../events/routes.js';
import {
  EventConflictError,
  EventForbiddenError,
  EventNotFoundError,
  type EventService,
} from '../events/service.js';
import type { EventCancellationService } from './service.js';

interface CancelEventParams {
  eventId: string;
}

function sendForbidden(req: FastifyRequest, reply: FastifyReply) {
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

function sendNotFound(req: FastifyRequest, reply: FastifyReply) {
  if (prefersJson(req)) {
    return reply.code(404).send({ error: 'event_not_found' });
  }
  return reply.code(404).view('error.ejs', {
    title: 'Evento não encontrado',
    statusCode: 404,
    message: 'O evento solicitado não foi encontrado.',
    user: req.user,
  });
}

export async function registerCancellationRoutes(
  app: FastifyInstance,
  deps: {
    eventService: EventService;
    dashboardService: DashboardService;
    cancellationService: EventCancellationService;
  },
): Promise<void> {
  const { eventService, dashboardService, cancellationService } = deps;

  app.post<{ Params: CancelEventParams }>(
    '/organizer/events/:eventId/cancel',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      try {
        const result = await cancellationService.cancelEvent(
          req.params.eventId,
          req.user.id,
        );

        if (prefersJson(req)) {
          return reply.code(200).send(result);
        }

        return reply.redirect(`/organizer/events/${result.eventId}?cancelled=1`);
      } catch (err) {
        if (err instanceof EventForbiddenError) {
          return sendForbidden(req, reply);
        }
        if (err instanceof EventNotFoundError) {
          return sendNotFound(req, reply);
        }
        if (err instanceof EventConflictError) {
          if (prefersJson(req)) {
            return reply.code(409).send({
              error: 'conflict',
              message: err.message,
            });
          }

          const [event, metrics] = await Promise.all([
            eventService.getOrganizerEvent(req.params.eventId, req.user.id),
            dashboardService.getMetrics(req.params.eventId),
          ]);

          return reply.code(409).view(
            'organizer-event.ejs',
            buildOrganizerEventViewModel({
              user: req.user,
              event,
              metrics,
              error: err.message,
              notice: null,
            }),
          );
        }
        throw err;
      }
    },
  );
}
