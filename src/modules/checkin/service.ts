import type pg from 'pg';
import { withTransaction } from '../../db/pool.js';
import { EventRepository } from '../events/repository.js';
import { EventForbiddenError, EventNotFoundError } from '../events/service.js';
import { TicketRepository } from '../tickets/repository.js';

export const CHECKIN_MESSAGES = {
  INVALID_TICKET: 'Ingresso inválido para este evento',
  EVENT_CANCELLED: 'Evento cancelado',
  TICKET_NOT_CONFIRMED: 'Ingresso não confirmado',
  TICKET_ALREADY_USED: 'Ingresso já utilizado',
  ENTRY_GRANTED: 'Entrada liberada',
} as const;

export type CheckinMessage = (typeof CHECKIN_MESSAGES)[keyof typeof CHECKIN_MESSAGES];

export type CheckinOutcome =
  | 'invalid_ticket'
  | 'event_cancelled'
  | 'ticket_not_confirmed'
  | 'ticket_already_used'
  | 'entry_granted';

export interface CheckinInput {
  eventId: string;
  code: string;
  organizerId?: string;
}

export interface CheckinResult {
  ok: boolean;
  outcome: CheckinOutcome;
  message: CheckinMessage;
  ticketId: string | null;
}

export class CheckinService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly eventRepo: EventRepository,
    private readonly ticketRepo: TicketRepository,
  ) {}

  async performCheckin(input: CheckinInput): Promise<CheckinResult> {
    const normalizedCode = typeof input.code === 'string' ? input.code.trim() : '';

    return withTransaction(this.pool, async (client) => {
      // Lock the event row first (R07, R11 lock ordering: events -> tickets)
      const event = await this.eventRepo.findByIdForUpdate(input.eventId, client);
      if (!event) {
        throw new EventNotFoundError();
      }
      if (input.organizerId !== undefined && event.organizerId !== input.organizerId) {
        throw new EventForbiddenError();
      }

      // Rule 1: Code does not exist or belongs to another event
      if (!normalizedCode) {
        return {
          ok: false,
          outcome: 'invalid_ticket',
          message: CHECKIN_MESSAGES.INVALID_TICKET,
          ticketId: null,
        };
      }

      const ticket = await this.ticketRepo.findByCode(normalizedCode, client);
      if (!ticket || ticket.eventId !== event.id) {
        return {
          ok: false,
          outcome: 'invalid_ticket',
          message: CHECKIN_MESSAGES.INVALID_TICKET,
          ticketId: null,
        };
      }

      // Rule 2: Event is cancelled
      if (event.status === 'cancelled') {
        return {
          ok: false,
          outcome: 'event_cancelled',
          message: CHECKIN_MESSAGES.EVENT_CANCELLED,
          ticketId: ticket.id,
        };
      }

      // Rule 3: Ticket is not confirmed
      if (ticket.status !== 'confirmed') {
        return {
          ok: false,
          outcome: 'ticket_not_confirmed',
          message: CHECKIN_MESSAGES.TICKET_NOT_CONFIRMED,
          ticketId: ticket.id,
        };
      }

      // Rule 4: Ticket already checked in
      if (ticket.checkedIn) {
        return {
          ok: false,
          outcome: 'ticket_already_used',
          message: CHECKIN_MESSAGES.TICKET_ALREADY_USED,
          ticketId: ticket.id,
        };
      }

      // Rule 5: Atomic check-in transition (only once for confirmed & not yet checked in)
      const updateResult = await client.query<{ id: string }>(
        `
        UPDATE tickets
        SET checked_in = true,
            checked_in_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
          AND event_id = $2
          AND status = 'confirmed'
          AND checked_in = false
        RETURNING id
        `,
        [ticket.id, event.id],
      );

      if (updateResult.rowCount === 0) {
        return {
          ok: false,
          outcome: 'ticket_already_used',
          message: CHECKIN_MESSAGES.TICKET_ALREADY_USED,
          ticketId: ticket.id,
        };
      }

      return {
        ok: true,
        outcome: 'entry_granted',
        message: CHECKIN_MESSAGES.ENTRY_GRANTED,
        ticketId: ticket.id,
      };
    });
  }
}
