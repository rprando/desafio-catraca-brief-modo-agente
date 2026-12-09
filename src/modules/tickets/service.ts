import type pg from 'pg';
import { withTransaction } from '../../db/pool.js';
import { EventRepository } from '../events/repository.js';
import {
  isValidCardNumber,
  SimulatedPaymentGateway,
} from '../gateway/simulator.js';
import type { TicketChannel } from './labels.js';
import {
  type ParticipantTicketItem,
  type TicketRecord,
  TicketRepository,
} from './repository.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidBuyerEmail(email: unknown): email is string {
  if (typeof email !== 'string') {
    return false;
  }
  const trimmed = email.trim();
  return trimmed.length > 0 && EMAIL_REGEX.test(trimmed);
}

export class InvalidRequestError extends Error {
  constructor(message = 'Dados inválidos para a compra.') {
    super(message);
    this.name = 'InvalidRequestError';
  }
}

export class EventNotAvailableError extends Error {
  constructor(message = 'Evento indisponível para compra.') {
    super(message);
    this.name = 'EventNotAvailableError';
  }
}

export class SoldOutError extends Error {
  constructor(message = 'Ingressos esgotados') {
    super(message);
    this.name = 'SoldOutError';
  }
}

export interface PurchaseTicketInput {
  eventId: string;
  buyerEmail: string;
  cardNumber: string;
  channel: TicketChannel;
  userId?: string | null;
}

export interface PurchaseTicketResult {
  ticketId: string;
  code: string;
  status: 'pending';
}

export class PurchaseService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly eventRepo: EventRepository,
    private readonly ticketRepo: TicketRepository,
    private readonly gateway: SimulatedPaymentGateway,
  ) {}

  async purchaseTicket(input: PurchaseTicketInput): Promise<PurchaseTicketResult> {
    // 1. Validate request inputs before touching the database (422 before 404/409)
    if (!isValidBuyerEmail(input.buyerEmail)) {
      throw new InvalidRequestError('Informe um e-mail válido.');
    }

    if (!isValidCardNumber(input.cardNumber)) {
      throw new InvalidRequestError(
        'Número de cartão inválido. Informe exatamente 16 dígitos numéricos.',
      );
    }

    const normalizedEmail = input.buyerEmail.trim().toLowerCase();
    const decision = this.gateway.evaluate(input.cardNumber);

    return withTransaction(this.pool, async (client) => {
      // 2. Single lock order (R07 / R11): lock event row FIRST before reading/modifying tickets
      const event = await this.eventRepo.findByIdForUpdate(input.eventId, client);
      if (!event || event.status !== 'published') {
        throw new EventNotAvailableError();
      }

      // 3. Check seat availability (R05 / R07)
      const occupiedSeats = await this.ticketRepo.countOccupiedSeats(event.id, client);
      if (occupiedSeats >= event.capacity) {
        throw new SoldOutError();
      }

      // 4. Reserve seat immediately as 'pending' with price snapshot (R03 / R06 / R09)
      const { ticket } = await this.ticketRepo.createTicketWithPaymentJob(
        {
          eventId: event.id,
          userId: input.userId ?? null,
          buyerEmail: normalizedEmail,
          channel: input.channel,
          unitPriceCents: event.priceCents,
          cardLast4: decision.cardLast4,
          expectedOutcome: decision.outcome,
          delayMs: decision.delayMs,
        },
        client,
      );

      return {
        ticketId: ticket.id,
        code: ticket.code,
        status: 'pending',
      };
    });
  }

  async listUserTickets(userId: string): Promise<ParticipantTicketItem[]> {
    return this.ticketRepo.listByUserId(userId);
  }

  async getTicketById(ticketId: string): Promise<TicketRecord | null> {
    return this.ticketRepo.findById(ticketId);
  }
}
