import type { FastifyError, FastifyInstance } from 'fastify';
import type { AppConfig } from '../../config.js';
import { createRequirePartnerApiKey } from '../auth/middleware.js';
import type { EventService } from '../events/service.js';
import {
  EventNotAvailableError,
  InvalidRequestError,
  PurchaseService,
  SoldOutError,
} from '../tickets/service.js';
import {
  isJsonContentType,
  validatePartnerPurchaseBody,
} from './validation.js';

interface EventIdParams {
  eventId: string;
}

interface TicketIdParams {
  ticketId: string;
}

export interface PartnerApiDeps {
  config: AppConfig;
  eventService: EventService;
  purchaseService: PurchaseService;
}

export async function registerPartnerApiRoutes(
  app: FastifyInstance,
  deps: PartnerApiDeps,
): Promise<void> {
  const { config, eventService, purchaseService } = deps;
  const requirePartnerApiKey = createRequirePartnerApiKey(config.partnerApiKey);

  await app.register(
    async function partnerApiPlugin(partnerApp) {
      // Authenticate onRequest (before body parsing) so missing/invalid X-Api-Key
      // always responds 401 {"error":"unauthorized"} before any body/event checks.
      partnerApp.addHook('onRequest', requirePartnerApiKey);

      // Convert malformed JSON and unsupported Content-Type errors to 422 invalid_request
      partnerApp.setErrorHandler((err: FastifyError, _req, reply) => {
        if (
          err.statusCode === 400 ||
          err.statusCode === 415 ||
          (typeof err.code === 'string' && err.code.startsWith('FST_ERR_CTP_'))
        ) {
          return reply.code(422).send({ error: 'invalid_request' });
        }

        partnerApp.log.error(err);
        const statusCode =
          typeof err.statusCode === 'number' && err.statusCode >= 400
            ? err.statusCode
            : 500;
        return reply.code(statusCode).send({ error: 'internal_error' });
      });

      partnerApp.get('/events', async (_req, reply) => {
        const events = await eventService.listPublicEvents();
        const payload = events.map((event) => ({
          id: event.id,
          name: event.name,
          startsAt: event.startsAt.toISOString(),
          priceCents: event.priceCents,
          availableSeats: event.availableSeats,
        }));
        return reply.code(200).send(payload);
      });

      partnerApp.post<{ Params: EventIdParams }>(
        '/events/:eventId/purchases',
        async (req, reply) => {
          if (!isJsonContentType(req.headers['content-type'])) {
            return reply.code(422).send({ error: 'invalid_request' });
          }

          const validation = validatePartnerPurchaseBody(req.body);
          if (!validation.ok) {
            return reply.code(422).send({ error: 'invalid_request' });
          }

          try {
            const result = await purchaseService.purchaseTicket({
              eventId: req.params.eventId,
              buyerEmail: validation.data.buyerEmail,
              cardNumber: validation.data.cardNumber,
              channel: 'partner_api',
              userId: null,
            });

            return reply.code(202).send({
              ticketId: result.ticketId,
              code: result.code,
              status: result.status,
            });
          } catch (err) {
            if (err instanceof InvalidRequestError) {
              return reply.code(422).send({ error: 'invalid_request' });
            }
            if (err instanceof EventNotAvailableError) {
              return reply.code(404).send({ error: 'event_not_available' });
            }
            if (err instanceof SoldOutError) {
              return reply.code(409).send({ error: 'sold_out' });
            }
            throw err;
          }
        },
      );

      partnerApp.get<{ Params: TicketIdParams }>(
        '/tickets/:ticketId',
        async (req, reply) => {
          const ticket = await purchaseService.getTicketById(req.params.ticketId);
          if (!ticket) {
            return reply.code(404).send({ error: 'ticket_not_found' });
          }

          return reply.code(200).send({
            ticketId: ticket.id,
            code: ticket.code,
            eventId: ticket.eventId,
            status: ticket.status,
            checkedIn: ticket.checkedIn,
          });
        },
      );
    },
    { prefix: '/api/partner' },
  );
}
