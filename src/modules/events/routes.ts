import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prefersJson, requireOrganizer } from '../auth/middleware.js';
import type { AuthenticatedUser } from '../auth/types.js';
import type { CheckinResult } from '../checkin/service.js';
import type { DashboardService, EventDashboardMetrics } from '../dashboard/service.js';
import {
  EventConflictError,
  EventForbiddenError,
  EventNotFoundError,
  EventService,
  EventValidationError,
} from './service.js';
import type { EventWithAvailability, RawEventInput } from './types.js';
import {
  formatDateTimeLocalInput,
  formatDateTimePtBr,
  formatEventStatusPtBr,
  formatPriceBrl,
  formatPriceInput,
} from './validation.js';

interface EventIdParams {
  eventId: string;
}

interface EventPageQuery {
  saved?: string;
  published?: string;
  cancelled?: string;
}

function toFormString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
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

function buildEditFormValues(event: EventWithAvailability, body?: RawEventInput) {
  return {
    name:
      body && body.name !== undefined ? toFormString(body.name) : event.name,
    startsAt:
      body && body.startsAt !== undefined
        ? toFormString(body.startsAt)
        : formatDateTimeLocalInput(event.startsAt),
    location:
      body && body.location !== undefined ? toFormString(body.location) : event.location,
    capacity:
      body && body.capacity !== undefined
        ? toFormString(body.capacity)
        : String(event.capacity),
    price:
      body && body.price !== undefined
        ? toFormString(body.price)
        : formatPriceInput(event.priceCents),
  };
}

export function buildOrganizerEventViewModel(params: {
  user: AuthenticatedUser;
  event: EventWithAvailability;
  metrics: EventDashboardMetrics;
  error: string | null;
  notice: string | null;
  body?: RawEventInput;
  checkinResult?: CheckinResult | null;
  checkinCode?: string;
}) {
  return {
    title: `Gestão: ${params.event.name}`,
    user: params.user,
    event: params.event,
    metrics: params.metrics,
    error: params.error,
    notice: params.notice,
    values: buildEditFormValues(params.event, params.body),
    checkinResult: params.checkinResult ?? null,
    checkinCode: params.checkinCode ?? '',
    formatPriceBrl,
    formatDateTimePtBr,
    formatEventStatusPtBr,
  };
}

export async function registerEventRoutes(
  app: FastifyInstance,
  deps: { eventService: EventService; dashboardService: DashboardService },
): Promise<void> {
  const { eventService, dashboardService } = deps;

  app.get('/', async (req, reply) => {
    const events = await eventService.listPublicEvents();
    return reply.view('vitrine.ejs', {
      title: 'Vitrine de Eventos',
      user: req.user,
      events,
      error: null,
      errorEventId: null,
      cardNumber: '',
      formatPriceBrl,
      formatDateTimePtBr,
    });
  });

  app.get('/organizer', { preHandler: [requireOrganizer] }, async (req, reply) => {
    if (!req.user || req.user.role !== 'organizer') {
      return sendForbidden(req, reply);
    }

    const events = await eventService.listOrganizerEvents(req.user.id);
    return reply.view('organizer-list.ejs', {
      title: 'Área do Organizador',
      user: req.user,
      events,
      error: null,
      values: {
        name: '',
        startsAt: '',
        location: '',
        capacity: '1',
        price: '',
      },
      formatPriceBrl,
      formatDateTimePtBr,
      formatEventStatusPtBr,
    });
  });

  app.post<{ Body: RawEventInput }>(
    '/organizer/events',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      const body = req.body ?? {};

      try {
        const created = await eventService.createEvent(req.user.id, body);
        if (prefersJson(req)) {
          return reply.code(201).send(created);
        }
        return reply.redirect(`/organizer/events/${created.id}`);
      } catch (err) {
        if (err instanceof EventValidationError) {
          if (prefersJson(req)) {
            return reply.code(422).send({
              error: 'invalid_request',
              message: err.message,
            });
          }

          const events = await eventService.listOrganizerEvents(req.user.id);
          return reply.code(422).view('organizer-list.ejs', {
            title: 'Área do Organizador',
            user: req.user,
            events,
            error: err.message,
            values: {
              name: toFormString(body.name),
              startsAt: toFormString(body.startsAt),
              location: toFormString(body.location),
              capacity: toFormString(body.capacity),
              price: toFormString(body.price),
            },
            formatPriceBrl,
            formatDateTimePtBr,
            formatEventStatusPtBr,
          });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: EventIdParams; Querystring: EventPageQuery }>(
    '/organizer/events/:eventId',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      try {
        const event = await eventService.getOrganizerEvent(
          req.params.eventId,
          req.user.id,
        );
        const metrics = await dashboardService.getMetrics(event.id);

        if (prefersJson(req)) {
          return reply.code(200).send({ ...event, dashboard: metrics });
        }

        let notice: string | null = null;
        if (req.query.cancelled === '1') {
          notice =
            'Evento cancelado irreversivelmente. Ingressos confirmados foram estornados e ingressos pendentes foram cancelados.';
        } else if (req.query.published === '1') {
          notice = 'Evento publicado com sucesso! Agora ele está visível na vitrine.';
        } else if (req.query.saved === '1') {
          notice = 'Alterações salvas com sucesso.';
        }

        return reply.view(
          'organizer-event.ejs',
          buildOrganizerEventViewModel({
            user: req.user,
            event,
            metrics,
            error: null,
            notice,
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

  app.post<{ Params: EventIdParams; Body: RawEventInput }>(
    '/organizer/events/:eventId/edit',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      const body = req.body ?? {};

      try {
        const updated = await eventService.updateEvent(
          req.params.eventId,
          req.user.id,
          body,
        );
        if (prefersJson(req)) {
          return reply.code(200).send(updated);
        }
        return reply.redirect(`/organizer/events/${updated.id}?saved=1`);
      } catch (err) {
        if (err instanceof EventForbiddenError) {
          return sendForbidden(req, reply);
        }
        if (err instanceof EventNotFoundError) {
          return sendNotFound(req, reply);
        }
        if (err instanceof EventValidationError) {
          if (prefersJson(req)) {
            return reply.code(422).send({
              error: 'invalid_request',
              message: err.message,
            });
          }
          const event = await eventService.getOrganizerEvent(
            req.params.eventId,
            req.user.id,
          );
          const metrics = await dashboardService.getMetrics(event.id);
          return reply.code(422).view(
            'organizer-event.ejs',
            buildOrganizerEventViewModel({
              user: req.user,
              event,
              metrics,
              error: err.message,
              notice: null,
              body,
            }),
          );
        }
        if (err instanceof EventConflictError) {
          if (prefersJson(req)) {
            return reply.code(409).send({
              error: 'conflict',
              message: err.message,
            });
          }
          const event = await eventService.getOrganizerEvent(
            req.params.eventId,
            req.user.id,
          );
          const metrics = await dashboardService.getMetrics(event.id);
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

  app.post<{ Params: EventIdParams }>(
    '/organizer/events/:eventId/publish',
    { preHandler: [requireOrganizer] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'organizer') {
        return sendForbidden(req, reply);
      }

      try {
        const published = await eventService.publishEvent(
          req.params.eventId,
          req.user.id,
        );
        if (prefersJson(req)) {
          return reply.code(200).send(published);
        }
        return reply.redirect(`/organizer/events/${published.id}?published=1`);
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
          const event = await eventService.getOrganizerEvent(
            req.params.eventId,
            req.user.id,
          );
          const metrics = await dashboardService.getMetrics(event.id);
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
