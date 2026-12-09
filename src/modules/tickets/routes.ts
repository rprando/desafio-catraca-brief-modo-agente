import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prefersJson, requireParticipant } from '../auth/middleware.js';
import type { EventService } from '../events/service.js';
import { formatDateTimePtBr, formatPriceBrl } from '../events/validation.js';
import { formatTicketStatusPtBr } from './labels.js';
import {
  EventNotAvailableError,
  InvalidRequestError,
  PurchaseService,
  SoldOutError,
} from './service.js';

interface EventIdParams {
  eventId: string;
}

interface PurchaseBody {
  cardNumber?: unknown;
}

interface MyTicketsQuery {
  purchased?: string;
}

function sendForbidden(req: FastifyRequest, reply: FastifyReply) {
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

export async function registerTicketRoutes(
  app: FastifyInstance,
  deps: {
    eventService: EventService;
    purchaseService: PurchaseService;
  },
): Promise<void> {
  const { eventService, purchaseService } = deps;

  app.post<{ Params: EventIdParams; Body: PurchaseBody }>(
    '/events/:eventId/purchase',
    { preHandler: [requireParticipant] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'participant') {
        return sendForbidden(req, reply);
      }

      const body = req.body ?? {};
      const cardNumber = typeof body.cardNumber === 'string' ? body.cardNumber : '';

      try {
        const result = await purchaseService.purchaseTicket({
          eventId: req.params.eventId,
          buyerEmail: req.user.email,
          cardNumber,
          channel: 'vitrine',
          userId: req.user.id,
        });

        if (prefersJson(req)) {
          return reply.code(202).send(result);
        }

        return reply.redirect('/my-tickets?purchased=1');
      } catch (err) {
        if (err instanceof InvalidRequestError) {
          if (prefersJson(req)) {
            return reply.code(422).send({
              error: 'invalid_request',
              message: err.message,
            });
          }

          const events = await eventService.listPublicEvents();
          return reply.code(422).view('vitrine.ejs', {
            title: 'Vitrine de Eventos',
            user: req.user,
            events,
            error: err.message,
            errorEventId: req.params.eventId,
            cardNumber,
            formatPriceBrl,
            formatDateTimePtBr,
          });
        }

        if (err instanceof EventNotAvailableError) {
          if (prefersJson(req)) {
            return reply.code(404).send({
              error: 'event_not_available',
              message: err.message,
            });
          }

          const events = await eventService.listPublicEvents();
          return reply.code(404).view('vitrine.ejs', {
            title: 'Vitrine de Eventos',
            user: req.user,
            events,
            error: err.message,
            errorEventId: req.params.eventId,
            cardNumber: '',
            formatPriceBrl,
            formatDateTimePtBr,
          });
        }

        if (err instanceof SoldOutError) {
          if (prefersJson(req)) {
            return reply.code(409).send({
              error: 'sold_out',
              message: 'Ingressos esgotados',
            });
          }

          const events = await eventService.listPublicEvents();
          return reply.code(409).view('vitrine.ejs', {
            title: 'Vitrine de Eventos',
            user: req.user,
            events,
            error: 'Ingressos esgotados',
            errorEventId: req.params.eventId,
            cardNumber: '',
            formatPriceBrl,
            formatDateTimePtBr,
          });
        }

        throw err;
      }
    },
  );

  app.get<{ Querystring: MyTicketsQuery }>(
    '/my-tickets',
    { preHandler: [requireParticipant] },
    async (req, reply) => {
      if (!req.user || req.user.role !== 'participant') {
        return sendForbidden(req, reply);
      }

      const tickets = await purchaseService.listUserTickets(req.user.id);

      if (prefersJson(req)) {
        return reply.code(200).send(
          tickets.map((t) => ({
            ...t,
            statusLabel: formatTicketStatusPtBr(t.status),
          })),
        );
      }

      const notice =
        req.query.purchased === '1'
          ? 'Compra recebida! Seu ingresso foi reservado como pendente e aguarda confirmação do pagamento. Recarregue esta página em alguns segundos para ver o status atualizado.'
          : null;

      return reply.view('my-tickets.ejs', {
        title: 'Meus ingressos',
        user: req.user,
        tickets,
        notice,
        formatTicketStatusPtBr,
        formatPriceBrl,
        formatDateTimePtBr,
      });
    },
  );
}
