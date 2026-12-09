import crypto from 'node:crypto';
import type pg from 'pg';
import type { DbClient } from '../../db/pool.js';
import type { GatewayOutcome } from '../gateway/simulator.js';
import type { TicketChannel, TicketStatus } from './labels.js';

const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const CODE_LENGTH = 8;
const MAX_UNBIASED_BYTE = 252; // 7 * 36 = 252

interface TicketRow {
  id: string;
  event_id: string;
  user_id: string | null;
  buyer_email: string;
  code: string;
  channel: TicketChannel;
  status: TicketStatus;
  unit_price_cents: number;
  checked_in: boolean;
  checked_in_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ParticipantTicketRow {
  id: string;
  event_id: string;
  event_name: string;
  event_starts_at: Date;
  event_location: string;
  code: string;
  status: TicketStatus;
  unit_price_cents: number;
  checked_in: boolean;
  created_at: Date;
}

interface PaymentJobRow {
  id: string;
  ticket_id: string;
  event_id: string;
  card_last4: string;
  expected_outcome: GatewayOutcome;
  process_after: Date;
  processed_at: Date | null;
  created_at: Date;
}

type Queryable = pg.Pool | DbClient;

export interface TicketRecord {
  id: string;
  eventId: string;
  userId: string | null;
  buyerEmail: string;
  code: string;
  channel: TicketChannel;
  status: TicketStatus;
  unitPriceCents: number;
  checkedIn: boolean;
  checkedInAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ParticipantTicketItem {
  id: string;
  eventId: string;
  eventName: string;
  eventStartsAt: Date;
  eventLocation: string;
  code: string;
  status: TicketStatus;
  unitPriceCents: number;
  checkedIn: boolean;
  createdAt: Date;
}

export interface PaymentJobRecord {
  id: string;
  ticketId: string;
  eventId: string;
  cardLast4: string;
  expectedOutcome: GatewayOutcome;
  processAfter: Date;
  processedAt: Date | null;
  createdAt: Date;
}

export interface CreateTicketWithJobInput {
  eventId: string;
  userId: string | null;
  buyerEmail: string;
  channel: TicketChannel;
  unitPriceCents: number;
  cardLast4: string;
  expectedOutcome: GatewayOutcome;
  delayMs: number;
}

function mapTicketRow(row: TicketRow): TicketRecord {
  return {
    id: row.id,
    eventId: row.event_id,
    userId: row.user_id,
    buyerEmail: row.buyer_email,
    code: row.code,
    channel: row.channel,
    status: row.status,
    unitPriceCents: row.unit_price_cents,
    checkedIn: row.checked_in,
    checkedInAt: row.checked_in_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapParticipantTicketRow(row: ParticipantTicketRow): ParticipantTicketItem {
  return {
    id: row.id,
    eventId: row.event_id,
    eventName: row.event_name,
    eventStartsAt: row.event_starts_at,
    eventLocation: row.event_location,
    code: row.code,
    status: row.status,
    unitPriceCents: row.unit_price_cents,
    checkedIn: row.checked_in,
    createdAt: row.created_at,
  };
}

function mapPaymentJobRow(row: PaymentJobRow): PaymentJobRecord {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    eventId: row.event_id,
    cardLast4: row.card_last4,
    expectedOutcome: row.expected_outcome,
    processAfter: row.process_after,
    processedAt: row.processed_at,
    createdAt: row.created_at,
  };
}

export function generateTicketCode(): string {
  let code = '';
  while (code.length < CODE_LENGTH) {
    const bytes = crypto.randomBytes(16);
    for (const byte of bytes) {
      if (byte < MAX_UNBIASED_BYTE) {
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
        if (code.length === CODE_LENGTH) {
          break;
        }
      }
    }
  }
  return code;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export class TicketRepository {
  constructor(private readonly pool: pg.Pool) {}

  async countOccupiedSeats(eventId: string, client?: DbClient): Promise<number> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<{ count: number }>(
      `
      SELECT COUNT(*)::int AS count
      FROM tickets
      WHERE event_id = $1
        AND status IN ('pending', 'confirmed')
      `,
      [eventId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async createTicketWithPaymentJob(
    input: CreateTicketWithJobInput,
    client: DbClient,
  ): Promise<{ ticket: TicketRecord; paymentJob: PaymentJobRecord }> {
    let insertedTicket: TicketRow | undefined;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const ticketId = `tkt_${crypto.randomBytes(5).toString('hex')}`;
      const code = generateTicketCode();
      const savepoint = `sp_ticket_insert_${attempt}`;

      await client.query(`SAVEPOINT ${savepoint}`);
      try {
        const ticketResult = await client.query<TicketRow>(
          `
          INSERT INTO tickets (
            id,
            event_id,
            user_id,
            buyer_email,
            code,
            channel,
            status,
            unit_price_cents
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
          RETURNING
            id,
            event_id,
            user_id,
            buyer_email,
            code,
            channel,
            status,
            unit_price_cents,
            checked_in,
            checked_in_at,
            created_at,
            updated_at
          `,
          [
            ticketId,
            input.eventId,
            input.userId,
            input.buyerEmail,
            code,
            input.channel,
            input.unitPriceCents,
          ],
        );
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        insertedTicket = ticketResult.rows[0];
        break;
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        if (isPgUniqueViolation(err) && attempt < 4) {
          continue;
        }
        throw err;
      }
    }

    if (!insertedTicket) {
      throw new Error('Failed to create unique ticket');
    }

    const jobId = `job_${crypto.randomBytes(6).toString('hex')}`;
    const jobResult = await client.query<PaymentJobRow>(
      `
      INSERT INTO payment_jobs (
        id,
        ticket_id,
        event_id,
        card_last4,
        expected_outcome,
        process_after
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        NOW() + ($6::double precision * INTERVAL '1 millisecond')
      )
      RETURNING
        id,
        ticket_id,
        event_id,
        card_last4,
        expected_outcome,
        process_after,
        processed_at,
        created_at
      `,
      [
        jobId,
        insertedTicket.id,
        input.eventId,
        input.cardLast4,
        input.expectedOutcome,
        input.delayMs,
      ],
    );

    const insertedJob = jobResult.rows[0];
    if (!insertedJob) {
      throw new Error('Failed to create payment job');
    }

    return {
      ticket: mapTicketRow(insertedTicket),
      paymentJob: mapPaymentJobRow(insertedJob),
    };
  }

  async findById(ticketId: string, client?: DbClient): Promise<TicketRecord | null> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<TicketRow>(
      `
      SELECT
        id,
        event_id,
        user_id,
        buyer_email,
        code,
        channel,
        status,
        unit_price_cents,
        checked_in,
        checked_in_at,
        created_at,
        updated_at
      FROM tickets
      WHERE id = $1
      `,
      [ticketId],
    );
    const row = result.rows[0];
    return row ? mapTicketRow(row) : null;
  }

  async findByCode(code: string, client?: DbClient): Promise<TicketRecord | null> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<TicketRow>(
      `
      SELECT
        id,
        event_id,
        user_id,
        buyer_email,
        code,
        channel,
        status,
        unit_price_cents,
        checked_in,
        checked_in_at,
        created_at,
        updated_at
      FROM tickets
      WHERE code = $1
      `,
      [code],
    );
    const row = result.rows[0];
    return row ? mapTicketRow(row) : null;
  }

  async listByUserId(userId: string): Promise<ParticipantTicketItem[]> {
    const result = await this.pool.query<ParticipantTicketRow>(
      `
      SELECT
        t.id,
        t.event_id,
        e.name AS event_name,
        e.starts_at AS event_starts_at,
        e.location AS event_location,
        t.code,
        t.status,
        t.unit_price_cents,
        t.checked_in,
        t.created_at
      FROM tickets t
      INNER JOIN events e ON e.id = t.event_id
      WHERE t.user_id = $1
      ORDER BY t.created_at DESC, t.id DESC
      `,
      [userId],
    );
    return result.rows.map(mapParticipantTicketRow);
  }

  async listByEventId(eventId: string, client?: DbClient): Promise<TicketRecord[]> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<TicketRow>(
      `
      SELECT
        id,
        event_id,
        user_id,
        buyer_email,
        code,
        channel,
        status,
        unit_price_cents,
        checked_in,
        checked_in_at,
        created_at,
        updated_at
      FROM tickets
      WHERE event_id = $1
      ORDER BY created_at DESC, id DESC
      `,
      [eventId],
    );
    return result.rows.map(mapTicketRow);
  }
}
