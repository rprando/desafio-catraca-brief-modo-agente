import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prefersJson, requireOrganizer } from '../auth/middleware.js';
import type { DashboardService } from '../dashboard/service.js';
import { buildOrganizerEventViewModel } from '../events/routes.js';
import {
  EventForbiddenError,
  EventNotFoundError,
  type EventService,
} from '../events/service.js';
import type { CheckinService } from './service.js';

interface CheckinParams {
  eventId: string;
}

interface CheckinBody {
  code?: unknown;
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

export async function registerCheckinRoutes(
  app: FastifyInstance,
  deps: {
    eventService: EventService;
    dashboardService: DashboardService;
    checkinService: CheckinService;
  },
): Promise<void> {
  const { eventService, dashboardService, checkinService } = deps;

  app.post<{ Params: CheckinParams; Body: CheckinBody }>(
    '/organizer/events/:eventId/checkin',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      const rawCode = typeof req.body?.code === 'string' ? req.body.code : '';

      try {
        const checkinResult = await checkinService.performCheckin({
          eventId: req.params.eventId,
          organizerId: req.user.id,
          code: rawCode,
        });

        const [event, metrics] = await Promise.all([
          eventService.getOrganizerEvent(req.params.eventId, req.user.id),
          dashboardService.getMetrics(req.params.eventId),
        ]);

        if (prefersJson(req)) {
          return reply.code(200).send({
            ...checkinResult,
            metrics,
          });
        }

        return reply.code(200).view(
          'organizer-event.ejs',
          buildOrganizerEventViewModel({
            user: req.user,
            event,
            metrics,
            error: null,
            notice: null,
            checkinResult,
            checkinCode: rawCode.trim(),
          }),
        );
      } catch (err) {
        if (err instanceof EventForbiddenError) {
          return sendForbidden(req, reply);
        }
        if (err instanceof EventNotFoundError) {
          return sendNotFound(req, reply);
        }
        throw err;
      }
    },
  );
}
