import type pg from 'pg';
import { withTransaction } from '../../db/pool.js';
import {
  EventConflictError,
  EventForbiddenError,
  EventNotFoundError,
} from '../events/service.js';
import type { EventStatus } from '../events/types.js';

interface LockedEventRow {
  id: string;
  organizer_id: string;
  status: EventStatus;
}

export interface CancelEventResult {
  eventId: string;
  status: 'cancelled';
  refundedTickets: number;
  cancelledTickets: number;
}

export class EventCancellationService {
  constructor(private readonly pool: pg.Pool) {}

  async cancelEvent(eventId: string, organizerId: string): Promise<CancelEventResult> {
    return withTransaction(this.pool, async (client) => {
      // Single lock order (R07 / R11): ALWAYS lock the event row first before reading/modifying tickets
      const eventResult = await client.query<LockedEventRow>(
        `
        SELECT id, organizer_id, status
        FROM events
        WHERE id = $1
        FOR UPDATE
        `,
        [eventId],
      );

      const event = eventResult.rows[0];
      if (!event) {
        throw new EventNotFoundError();
      }

      // Ownership validation (R13)
      if (event.organizer_id !== organizerId) {
        throw new EventForbiddenError();
      }

      // Only published events can be cancelled (R11)
      if (event.status === 'cancelled') {
        throw new EventConflictError('Este evento já foi cancelado.');
      }

      if (event.status !== 'published') {
        throw new EventConflictError('Apenas eventos publicados podem ser cancelados.');
      }

      // Atomic transition in the same transaction:
      // 1. Mark event as cancelled
      await client.query(
        `
        UPDATE events
        SET status = 'cancelled',
            updated_at = NOW()
        WHERE id = $1
        `,
        [event.id],
      );

      // 2. Convert confirmed tickets to refunded
      const refundedResult = await client.query(
        `
        UPDATE tickets
        SET status = 'refunded',
            updated_at = NOW()
        WHERE event_id = $1
          AND status = 'confirmed'
        `,
        [event.id],
      );

      // 3. Convert pending tickets to cancelled (declined tickets remain declined)
      const cancelledResult = await client.query(
        `
        UPDATE tickets
        SET status = 'cancelled',
            updated_at = NOW()
        WHERE event_id = $1
          AND status = 'pending'
        `,
        [event.id],
      );

      return {
        eventId: event.id,
        status: 'cancelled',
        refundedTickets: refundedResult.rowCount ?? 0,
        cancelledTickets: cancelledResult.rowCount ?? 0,
      };
    });
  }
}
