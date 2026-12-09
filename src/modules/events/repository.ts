import crypto from 'node:crypto';
import type pg from 'pg';
import type { DbClient } from '../../db/pool.js';
import type {
  EventRecord,
  EventStatus,
  EventWithAvailability,
  ValidatedEventInput,
} from './types.js';

interface EventRow {
  id: string;
  organizer_id: string;
  name: string;
  starts_at: Date;
  location: string;
  capacity: number;
  price_cents: number;
  status: EventStatus;
  created_at: Date;
  updated_at: Date;
}

interface EventWithOccupiedRow extends EventRow {
  occupied_seats: number;
}

type Queryable = pg.Pool | DbClient;

function mapEventRow(row: EventRow): EventRecord {
  return {
    id: row.id,
    organizerId: row.organizer_id,
    name: row.name,
    startsAt: row.starts_at,
    location: row.location,
    capacity: row.capacity,
    priceCents: row.price_cents,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function computeAvailableSeats(
  capacity: number,
  occupiedSeats: number,
  status: EventStatus,
): number {
  if (status === 'cancelled') {
    return 0;
  }
  return Math.max(0, capacity - occupiedSeats);
}

function mapEventWithAvailabilityRow(row: EventWithOccupiedRow): EventWithAvailability {
  const base = mapEventRow(row);
  const occupiedSeats = Number(row.occupied_seats) || 0;
  return {
    ...base,
    occupiedSeats,
    availableSeats: computeAvailableSeats(base.capacity, occupiedSeats, base.status),
  };
}

export class EventRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(
    input: ValidatedEventInput & { organizerId: string },
    client?: DbClient,
  ): Promise<EventRecord> {
    const db: Queryable = client ?? this.pool;
    const id = `evt_${crypto.randomBytes(5).toString('hex')}`;

    const result = await db.query<EventRow>(
      `
      INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft')
      RETURNING id, organizer_id, name, starts_at, location, capacity, price_cents, status, created_at, updated_at
      `,
      [
        id,
        input.organizerId,
        input.name,
        input.startsAt,
        input.location,
        input.capacity,
        input.priceCents,
      ],
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to create event');
    }
    return mapEventRow(row);
  }

  async findById(id: string, client?: DbClient): Promise<EventRecord | null> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<EventRow>(
      `
      SELECT id, organizer_id, name, starts_at, location, capacity, price_cents, status, created_at, updated_at
      FROM events
      WHERE id = $1
      `,
      [id],
    );
    const row = result.rows[0];
    return row ? mapEventRow(row) : null;
  }

  async findByIdForUpdate(id: string, client: DbClient): Promise<EventRecord | null> {
    const result = await client.query<EventRow>(
      `
      SELECT id, organizer_id, name, starts_at, location, capacity, price_cents, status, created_at, updated_at
      FROM events
      WHERE id = $1
      FOR UPDATE
      `,
      [id],
    );
    const row = result.rows[0];
    return row ? mapEventRow(row) : null;
  }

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

  async findByIdWithAvailability(
    id: string,
    client?: DbClient,
  ): Promise<EventWithAvailability | null> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<EventWithOccupiedRow>(
      `
      SELECT
        e.id,
        e.organizer_id,
        e.name,
        e.starts_at,
        e.location,
        e.capacity,
        e.price_cents,
        e.status,
        e.created_at,
        e.updated_at,
        COALESCE(t.occupied_seats, 0)::int AS occupied_seats
      FROM events e
      LEFT JOIN (
        SELECT event_id, COUNT(*)::int AS occupied_seats
        FROM tickets
        WHERE status IN ('pending', 'confirmed')
        GROUP BY event_id
      ) t ON t.event_id = e.id
      WHERE e.id = $1
      `,
      [id],
    );
    const row = result.rows[0];
    return row ? mapEventWithAvailabilityRow(row) : null;
  }

  async listByOrganizer(organizerId: string): Promise<EventWithAvailability[]> {
    const result = await this.pool.query<EventWithOccupiedRow>(
      `
      SELECT
        e.id,
        e.organizer_id,
        e.name,
        e.starts_at,
        e.location,
        e.capacity,
        e.price_cents,
        e.status,
        e.created_at,
        e.updated_at,
        COALESCE(t.occupied_seats, 0)::int AS occupied_seats
      FROM events e
      LEFT JOIN (
        SELECT event_id, COUNT(*)::int AS occupied_seats
        FROM tickets
        WHERE status IN ('pending', 'confirmed')
        GROUP BY event_id
      ) t ON t.event_id = e.id
      WHERE e.organizer_id = $1
      ORDER BY e.created_at DESC, e.id DESC
      `,
      [organizerId],
    );
    return result.rows.map(mapEventWithAvailabilityRow);
  }

  async listPublished(): Promise<EventWithAvailability[]> {
    const result = await this.pool.query<EventWithOccupiedRow>(
      `
      SELECT
        e.id,
        e.organizer_id,
        e.name,
        e.starts_at,
        e.location,
        e.capacity,
        e.price_cents,
        e.status,
        e.created_at,
        e.updated_at,
        COALESCE(t.occupied_seats, 0)::int AS occupied_seats
      FROM events e
      LEFT JOIN (
        SELECT event_id, COUNT(*)::int AS occupied_seats
        FROM tickets
        WHERE status IN ('pending', 'confirmed')
        GROUP BY event_id
      ) t ON t.event_id = e.id
      WHERE e.status = 'published'
      ORDER BY e.starts_at ASC, e.created_at DESC
      `,
    );
    return result.rows.map(mapEventWithAvailabilityRow);
  }

  async update(
    id: string,
    input: ValidatedEventInput,
    client: DbClient,
  ): Promise<EventRecord> {
    const result = await client.query<EventRow>(
      `
      UPDATE events
      SET name = $2,
          starts_at = $3,
          location = $4,
          capacity = $5,
          price_cents = $6,
          updated_at = NOW()
      WHERE id = $1
      RETURNING id, organizer_id, name, starts_at, location, capacity, price_cents, status, created_at, updated_at
      `,
      [id, input.name, input.startsAt, input.location, input.capacity, input.priceCents],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to update event');
    }
    return mapEventRow(row);
  }

  async updateStatus(
    id: string,
    status: EventStatus,
    client: DbClient,
  ): Promise<EventRecord> {
    const result = await client.query<EventRow>(
      `
      UPDATE events
      SET status = $2,
          updated_at = NOW()
      WHERE id = $1
      RETURNING id, organizer_id, name, starts_at, location, capacity, price_cents, status, created_at, updated_at
      `,
      [id, status],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to update event status');
    }
    return mapEventRow(row);
  }
}
