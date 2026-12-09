import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  DEFAULT_GATEWAY_DELAYS,
  isValidCardNumber,
  SimulatedPaymentGateway,
} from '../../src/modules/gateway/simulator.js';
import { formatTicketStatusPtBr } from '../../src/modules/tickets/labels.js';
import { generateTicketCode } from '../../src/modules/tickets/repository.js';

describe('F03 Unit — SimulatedPaymentGateway, Card Validation & Ticket Helpers', () => {
  describe('isValidCardNumber', () => {
    it('accepts strictly 16 numeric digits', () => {
      expect(isValidCardNumber('4000000000000001')).toBe(true);
      expect(isValidCardNumber('0000000000000000')).toBe(true);
      expect(isValidCardNumber('9999999999999999')).toBe(true);
    });

    it('rejects card numbers that are not exactly 16 numeric digits', () => {
      expect(isValidCardNumber('')).toBe(false);
      expect(isValidCardNumber('123')).toBe(false);
      expect(isValidCardNumber('400000000000001')).toBe(false); // 15 digits
      expect(isValidCardNumber('40000000000000001')).toBe(false); // 17 digits
      expect(isValidCardNumber('4000 0000 0000 0001')).toBe(false);
      expect(isValidCardNumber('4000-0000-0000-0001')).toBe(false);
      expect(isValidCardNumber('400000000000000a')).toBe(false);
      expect(isValidCardNumber(null)).toBe(false);
      expect(isValidCardNumber(undefined)).toBe(false);
      expect(isValidCardNumber(4000000000000001)).toBe(false);
    });
  });

  describe('SimulatedPaymentGateway default mode', () => {
    it('uses default calibrated delay windows when no env overrides are provided', () => {
      const cfg = loadConfig({});
      expect(cfg.gatewayFastMinMs).toBe(2200);
      expect(cfg.gatewayFastMaxMs).toBe(3500);
      expect(cfg.gatewaySlowMinMs).toBe(32000);
      expect(cfg.gatewaySlowMaxMs).toBe(36000);
      expect(DEFAULT_GATEWAY_DELAYS).toEqual({
        fastMinMs: 2200,
        fastMaxMs: 3500,
        slowMinMs: 32000,
        slowMaxMs: 36000,
      });
    });

    it('approves ending 0001 in 2.2s–3.5s', () => {
      const minGw = new SimulatedPaymentGateway(undefined, () => 0);
      const maxGw = new SimulatedPaymentGateway(undefined, () => 0.999999);
      const randGw = new SimulatedPaymentGateway();

      expect(minGw.evaluate('4000000000000001')).toEqual({
        cardLast4: '0001',
        outcome: 'approved',
        delayMs: 2200,
        isSlow: false,
      });
      expect(maxGw.evaluate('4000000000000001')).toEqual({
        cardLast4: '0001',
        outcome: 'approved',
        delayMs: 3500,
        isSlow: false,
      });

      const decision = randGw.evaluate('4000000000000001');
      expect(decision.outcome).toBe('approved');
      expect(decision.delayMs).toBeGreaterThanOrEqual(2200);
      expect(decision.delayMs).toBeLessThanOrEqual(3500);
    });

    it('declines ending 0002 in 2.2s–3.5s', () => {
      const gw = new SimulatedPaymentGateway();
      const decision = gw.evaluate('4000000000000002');
      expect(decision.cardLast4).toBe('0002');
      expect(decision.outcome).toBe('declined');
      expect(decision.isSlow).toBe(false);
      expect(decision.delayMs).toBeGreaterThanOrEqual(2200);
      expect(decision.delayMs).toBeLessThanOrEqual(3500);
    });

    it('approves ending 0003 in 32s–36s', () => {
      const minGw = new SimulatedPaymentGateway(undefined, () => 0);
      const maxGw = new SimulatedPaymentGateway(undefined, () => 0.999999);
      const randGw = new SimulatedPaymentGateway();

      expect(minGw.evaluate('4000000000000003')).toEqual({
        cardLast4: '0003',
        outcome: 'approved',
        delayMs: 32000,
        isSlow: true,
      });
      expect(maxGw.evaluate('4000000000000003')).toEqual({
        cardLast4: '0003',
        outcome: 'approved',
        delayMs: 36000,
        isSlow: true,
      });

      const decision = randGw.evaluate('4000000000000003');
      expect(decision.outcome).toBe('approved');
      expect(decision.delayMs).toBeGreaterThanOrEqual(32000);
      expect(decision.delayMs).toBeLessThanOrEqual(36000);
    });

    it('declines ending 0004 in 32s–36s', () => {
      const gw = new SimulatedPaymentGateway();
      const decision = gw.evaluate('4000000000000004');
      expect(decision.cardLast4).toBe('0004');
      expect(decision.outcome).toBe('declined');
      expect(decision.isSlow).toBe(true);
      expect(decision.delayMs).toBeGreaterThanOrEqual(32000);
      expect(decision.delayMs).toBeLessThanOrEqual(36000);
    });

    it('declines any other 16-digit ending in 2.2s–3.5s', () => {
      const gw = new SimulatedPaymentGateway();
      for (const card of ['4000000000000005', '4000000000009999', '1234567890123456']) {
        const decision = gw.evaluate(card);
        expect(decision.outcome).toBe('declined');
        expect(decision.isSlow).toBe(false);
        expect(decision.delayMs).toBeGreaterThanOrEqual(2200);
        expect(decision.delayMs).toBeLessThanOrEqual(3500);
      }
    });

    it('throws when evaluating an invalid card number', () => {
      const gw = new SimulatedPaymentGateway();
      expect(() => gw.evaluate('12345')).toThrow();
      expect(() => gw.evaluate('400000000000000x')).toThrow();
    });

    it('supports custom delay env overrides for fast automated tests', () => {
      const cfg = loadConfig({
        GATEWAY_FAST_MIN_MS: '50',
        GATEWAY_FAST_MAX_MS: '80',
        GATEWAY_SLOW_MIN_MS: '150',
        GATEWAY_SLOW_MAX_MS: '200',
      });
      const gw = new SimulatedPaymentGateway({
        fastMinMs: cfg.gatewayFastMinMs,
        fastMaxMs: cfg.gatewayFastMaxMs,
        slowMinMs: cfg.gatewaySlowMinMs,
        slowMaxMs: cfg.gatewaySlowMaxMs,
      });

      const fast = gw.evaluate('4000000000000001');
      expect(fast.delayMs).toBeGreaterThanOrEqual(50);
      expect(fast.delayMs).toBeLessThanOrEqual(80);

      const slow = gw.evaluate('4000000000000004');
      expect(slow.delayMs).toBeGreaterThanOrEqual(150);
      expect(slow.delayMs).toBeLessThanOrEqual(200);
    });
  });

  describe('ticket labels and code generator', () => {
    it('maps all 5 ticket statuses to exact Portuguese labels', () => {
      expect(formatTicketStatusPtBr('pending')).toBe('pendente');
      expect(formatTicketStatusPtBr('confirmed')).toBe('confirmado');
      expect(formatTicketStatusPtBr('declined')).toBe('recusado');
      expect(formatTicketStatusPtBr('cancelled')).toBe('cancelado');
      expect(formatTicketStatusPtBr('refunded')).toBe('estornado');
    });

    it('generates 8-character uppercase alphanumeric codes [A-Z0-9]{8}', () => {
      const codes = new Set<string>();
      for (let i = 0; i < 100; i += 1) {
        const code = generateTicketCode();
        expect(code).toMatch(/^[A-Z0-9]{8}$/);
        codes.add(code);
      }
      expect(codes.size).toBe(100);
    });
  });
});
