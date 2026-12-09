import type pg from 'pg';
import { withTransaction } from '../../db/pool.js';
import type { EventStatus } from '../events/types.js';
import type { GatewayOutcome } from './simulator.js';

interface DueJobRow {
  id: string;
  event_id: string;
}

interface LockedEventRow {
  id: string;
  status: EventStatus;
}

interface LockedJobRow {
  id: string;
  ticket_id: string;
  event_id: string;
  expected_outcome: GatewayOutcome;
}

export interface PaymentWorkerLogger {
  error: (obj: unknown, msg?: string) => void;
}

export interface PaymentWorkerOptions {
  pollIntervalMs?: number;
  batchSize?: number;
  logger?: PaymentWorkerLogger;
}

export class PaymentWorker {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly logger?: PaymentWorkerLogger;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly pool: pg.Pool,
    options?: PaymentWorkerOptions,
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 200;
    this.batchSize = options?.batchSize ?? 20;
    this.logger = options?.logger;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running) {
        return;
      }
      this.inFlight = this.tick()
        .catch((err: unknown) => {
          if (this.running) {
            if (this.logger) {
              this.logger.error({ err }, 'PaymentWorker poll tick failed');
            } else {
              console.error('[PaymentWorker] Poll tick failed:', err);
            }
          }
        })
        .finally(() => {
          this.inFlight = null;
          if (this.running) {
            this.scheduleNext(this.pollIntervalMs);
          }
        });
    }, delayMs);
  }

  private async tick(): Promise<void> {
    await this.processDueJobs();
  }

  async processDueJobs(): Promise<number> {
    const dueJobs = await this.pool.query<DueJobRow>(
      `
      SELECT id, event_id
      FROM payment_jobs
      WHERE processed_at IS NULL
        AND process_after <= NOW()
      ORDER BY process_after ASC, id ASC
      LIMIT $1
      `,
      [this.batchSize],
    );

    let processedCount = 0;
    for (const due of dueJobs.rows) {
      const processed = await this.processSingleJob(due.id, due.event_id);
      if (processed) {
        processedCount += 1;
      }
    }
    return processedCount;
  }

  async processSingleJob(jobId: string, eventId: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      // Single lock order (R07 / R11): ALWAYS lock the event row first before reading/updating tickets
      const eventResult = await client.query<LockedEventRow>(
        `
        SELECT id, status
        FROM events
        WHERE id = $1
        FOR UPDATE
        `,
        [eventId],
      );
      const event = eventResult.rows[0];

      const jobResult = await client.query<LockedJobRow>(
        `
        SELECT id, ticket_id, event_id, expected_outcome
        FROM payment_jobs
        WHERE id = $1
          AND processed_at IS NULL
        FOR UPDATE SKIP LOCKED
        `,
        [jobId],
      );
      const job = jobResult.rows[0];
      if (!job) {
        return false;
      }

      // R11 immunity: never transition tickets of a cancelled event, and only settle pending tickets
      if (event && event.status !== 'cancelled') {
        const targetStatus =
          job.expected_outcome === 'approved' ? 'confirmed' : 'declined';
        await client.query(
          `
          UPDATE tickets
          SET status = $2,
              updated_at = NOW()
          WHERE id = $1
            AND status = 'pending'
          `,
          [job.ticket_id, targetStatus],
        );
      }

      await client.query(
        `
        UPDATE payment_jobs
        SET processed_at = NOW()
        WHERE id = $1
        `,
        [job.id],
      );

      return true;
    });
  }
}
