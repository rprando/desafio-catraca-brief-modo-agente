import { describe, expect, it } from 'vitest';
import {
  buildDashboardMetrics,
  formatBrlCents,
} from '../../src/modules/dashboard/service.js';

describe('F05 — Dashboard BRL Formatting & Metrics Calculation (R05, R12)', () => {
  describe('formatBrlCents', () => {
    it('formats zero and positive cent values deterministically with ASCII space', () => {
      expect(formatBrlCents(0)).toBe('R$ 0,00');
      expect(formatBrlCents(99)).toBe('R$ 0,99');
      expect(formatBrlCents(10000)).toBe('R$ 100,00');
      expect(formatBrlCents(35000)).toBe('R$ 350,00');
      expect(formatBrlCents(15050)).toBe('R$ 150,50');
      expect(formatBrlCents(123456)).toBe('R$ 1.234,56');
      expect(formatBrlCents(100000000)).toBe('R$ 1.000.000,00');

      // Guarantee standard ASCII space (U+0020) and no NBSP (U+00A0)
      expect(formatBrlCents(35000)).not.toContain('\u00A0');
      expect(formatBrlCents(0)).not.toContain('\u00A0');
    });
  });

  describe('buildDashboardMetrics', () => {
    it('computes all 6 metrics accurately for a published event with mixed ticket states', () => {
      const metrics = buildDashboardMetrics({
        capacity: 10,
        eventStatus: 'published',
        confirmedCount: 3,
        pendingCount: 2,
        checkedInCount: 1,
        revenueCents: 35000,
        refundedCount: 1,
      });

      expect(metrics).toEqual({
        confirmedCount: 3,
        pendingCount: 2,
        checkedInCount: 1,
        availableSeats: 5,
        revenueCents: 35000,
        revenueFormatted: 'R$ 350,00',
        refundedCount: 1,
      });
    });

    it('returns availableSeats = 0 for a cancelled event regardless of capacity (R05, R12)', () => {
      const metrics = buildDashboardMetrics({
        capacity: 50,
        eventStatus: 'cancelled',
        confirmedCount: 0,
        pendingCount: 0,
        checkedInCount: 0,
        revenueCents: 0,
        refundedCount: 4,
      });

      expect(metrics).toEqual({
        confirmedCount: 0,
        pendingCount: 0,
        checkedInCount: 0,
        availableSeats: 0,
        revenueCents: 0,
        revenueFormatted: 'R$ 0,00',
        refundedCount: 4,
      });
    });

    it('clamps availableSeats to 0 when occupied seats equal or exceed capacity', () => {
      const soldOut = buildDashboardMetrics({
        capacity: 3,
        eventStatus: 'published',
        confirmedCount: 2,
        pendingCount: 1,
        checkedInCount: 0,
        revenueCents: 20000,
        refundedCount: 0,
      });

      expect(soldOut.availableSeats).toBe(0);
      expect(soldOut.revenueFormatted).toBe('R$ 200,00');
    });

    it('returns full capacity and R$ 0,00 revenue for a draft event with no tickets', () => {
      const draft = buildDashboardMetrics({
        capacity: 25,
        eventStatus: 'draft',
        confirmedCount: 0,
        pendingCount: 0,
        checkedInCount: 0,
        revenueCents: 0,
        refundedCount: 0,
      });

      expect(draft).toEqual({
        confirmedCount: 0,
        pendingCount: 0,
        checkedInCount: 0,
        availableSeats: 25,
        revenueCents: 0,
        revenueFormatted: 'R$ 0,00',
        refundedCount: 0,
      });
    });
  });
});
