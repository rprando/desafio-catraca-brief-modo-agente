import type pg from 'pg';
import type { DbClient } from '../../db/pool.js';
import { computeAvailableSeats } from '../events/repository.js';
import { EventNotFoundError } from '../events/service.js';
import type { EventStatus } from '../events/types.js';
import { formatPriceBrl } from '../events/validation.js';

type Queryable = pg.Pool | DbClient;

interface DashboardQueryRow {
  capacity: number;
  event_status: EventStatus;
  confirmed_count: number;
  pending_count: number;
  checked_in_count: number;
  revenue_cents: string | number;
  refunded_count: number;
}

export interface RawDashboardCounts {
  capacity: number;
  eventStatus: EventStatus;
  confirmedCount: number;
  pendingCount: number;
  checkedInCount: number;
  revenueCents: number;
  refundedCount: number;
}

export interface EventDashboardMetrics {
  confirmedCount: number;
  pendingCount: number;
  checkedInCount: number;
  availableSeats: number;
  revenueCents: number;
  revenueFormatted: string;
  refundedCount: number;
}

export function formatBrlCents(cents: number): string {
  return formatPriceBrl(cents);
}

export function buildDashboardMetrics(input: RawDashboardCounts): EventDashboardMetrics {
  const occupiedSeats = input.confirmedCount + input.pendingCount;
  const availableSeats = computeAvailableSeats(
    input.capacity,
    occupiedSeats,
    input.eventStatus,
  );
  const revenueCents = Math.max(0, Math.trunc(input.revenueCents));

  return {
    confirmedCount: input.confirmedCount,
    pendingCount: input.pendingCount,
    checkedInCount: input.checkedInCount,
    availableSeats,
    revenueCents,
    revenueFormatted: formatBrlCents(revenueCents),
    refundedCount: input.refundedCount,
  };
}

export class DashboardService {
  constructor(private readonly pool: pg.Pool) {}

  async getMetrics(eventId: string, client?: DbClient): Promise<EventDashboardMetrics> {
    const db: Queryable = client ?? this.pool;
    const result = await db.query<DashboardQueryRow>(
      `
      SELECT
        e.capacity,
        e.status AS event_status,
        COUNT(t.id) FILTER (WHERE t.status = 'confirmed')::int AS confirmed_count,
        COUNT(t.id) FILTER (WHERE t.status = 'pending')::int AS pending_count,
        COUNT(t.id) FILTER (WHERE t.status = 'confirmed' AND t.checked_in = true)::int AS checked_in_count,
        COALESCE(SUM(t.unit_price_cents) FILTER (WHERE t.status = 'confirmed'), 0)::bigint AS revenue_cents,
        COUNT(t.id) FILTER (WHERE t.status = 'refunded')::int AS refunded_count
      FROM events e
      LEFT JOIN tickets t ON t.event_id = e.id
      WHERE e.id = $1
      GROUP BY e.id, e.capacity, e.status
      `,
      [eventId],
    );

    const row = result.rows[0];
    if (!row) {
      throw new EventNotFoundError();
    }

    return buildDashboardMetrics({
      capacity: Number(row.capacity),
      eventStatus: row.event_status,
      confirmedCount: Number(row.confirmed_count ?? 0),
      pendingCount: Number(row.pending_count ?? 0),
      checkedInCount: Number(row.checked_in_count ?? 0),
      revenueCents: Number(row.revenue_cents ?? 0),
      refundedCount: Number(row.refunded_count ?? 0),
    });
  }
}
