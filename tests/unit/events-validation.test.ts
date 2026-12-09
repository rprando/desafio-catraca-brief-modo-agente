import { describe, expect, it } from 'vitest';
import {
  formatDateTimeLocalInput,
  formatDateTimePtBr,
  formatEventStatusPtBr,
  formatPriceBrl,
  parseBrlPriceToCents,
  parseCapacity,
  parseStartsAt,
  validateEventInput,
} from '../../src/modules/events/validation.js';

describe('F02 — Event Validation & Formatting', () => {
  const fixedNow = new Date('2026-12-09T12:00:00.000Z');

  describe('parseBrlPriceToCents', () => {
    it('parses valid integer, dot, comma, and BRL-formatted prices', () => {
      expect(parseBrlPriceToCents(100)).toBe(10000);
      expect(parseBrlPriceToCents('100')).toBe(10000);
      expect(parseBrlPriceToCents('100.00')).toBe(10000);
      expect(parseBrlPriceToCents('100,00')).toBe(10000);
      expect(parseBrlPriceToCents('100,50')).toBe(10050);
      expect(parseBrlPriceToCents('100.5')).toBe(10050);
      expect(parseBrlPriceToCents('0.01')).toBe(1);
      expect(parseBrlPriceToCents('0,01')).toBe(1);
      expect(parseBrlPriceToCents('R$ 150,00')).toBe(15000);
      expect(parseBrlPriceToCents('1.250,50')).toBe(125050);
      expect(parseBrlPriceToCents('1,250.50')).toBe(125050);
    });

    it('rejects zero, negative, non-numeric, and over-precise values', () => {
      expect(parseBrlPriceToCents(0)).toBeNull();
      expect(parseBrlPriceToCents('0')).toBeNull();
      expect(parseBrlPriceToCents('0.00')).toBeNull();
      expect(parseBrlPriceToCents('0,00')).toBeNull();
      expect(parseBrlPriceToCents(-10)).toBeNull();
      expect(parseBrlPriceToCents('-10.00')).toBeNull();
      expect(parseBrlPriceToCents('10.123')).toBeNull();
      expect(parseBrlPriceToCents('abc')).toBeNull();
      expect(parseBrlPriceToCents('')).toBeNull();
      expect(parseBrlPriceToCents(null)).toBeNull();
      expect(parseBrlPriceToCents(undefined)).toBeNull();
      expect(parseBrlPriceToCents(Number.NaN)).toBeNull();
      expect(parseBrlPriceToCents(Number.POSITIVE_INFINITY)).toBeNull();
    });
  });

  describe('parseCapacity', () => {
    it('accepts integers >= 1 and rejects < 1 or non-integers', () => {
      expect(parseCapacity(1)).toBe(1);
      expect(parseCapacity('1')).toBe(1);
      expect(parseCapacity('250')).toBe(250);

      expect(parseCapacity(0)).toBeNull();
      expect(parseCapacity('0')).toBeNull();
      expect(parseCapacity(-5)).toBeNull();
      expect(parseCapacity('-5')).toBeNull();
      expect(parseCapacity(2.5)).toBeNull();
      expect(parseCapacity('2.5')).toBeNull();
      expect(parseCapacity('')).toBeNull();
      expect(parseCapacity('abc')).toBeNull();
    });
  });

  describe('parseStartsAt', () => {
    it('accepts valid ISO and datetime-local strings and rejects invalid dates', () => {
      expect(parseStartsAt('2027-01-15T20:00:00Z')?.toISOString()).toBe(
        '2027-01-15T20:00:00.000Z',
      );
      expect(parseStartsAt('2027-01-15T20:00')).toBeInstanceOf(Date);
      expect(parseStartsAt(new Date('2027-01-15T20:00:00Z'))?.toISOString()).toBe(
        '2027-01-15T20:00:00.000Z',
      );

      expect(parseStartsAt('')).toBeNull();
      expect(parseStartsAt('not-a-date')).toBeNull();
      expect(parseStartsAt('2027-02-30T10:00:00Z')).toBeNull();
      expect(parseStartsAt(null)).toBeNull();
    });
  });

  describe('validateEventInput (R01)', () => {
    it('accepts a valid future event', () => {
      const result = validateEventInput(
        {
          name: '  Show E1  ',
          startsAt: '2027-01-15T20:00:00Z',
          location: '  Bar Central ',
          capacity: '2',
          price: '100,00',
        },
        { now: fixedNow },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual({
          name: 'Show E1',
          startsAt: new Date('2027-01-15T20:00:00.000Z'),
          location: 'Bar Central',
          capacity: 2,
          priceCents: 10000,
        });
      }
    });

    it('rejects past and exact present start dates (R01)', () => {
      const past = validateEventInput(
        {
          name: 'Show Passado',
          startsAt: '2026-12-08T12:00:00Z',
          location: 'Bar Central',
          capacity: '10',
          price: '50.00',
        },
        { now: fixedNow },
      );
      expect(past.ok).toBe(false);

      const present = validateEventInput(
        {
          name: 'Show Presente',
          startsAt: fixedNow.toISOString(),
          location: 'Bar Central',
          capacity: '10',
          price: '50.00',
        },
        { now: fixedNow },
      );
      expect(present.ok).toBe(false);
    });

    it('rejects missing required fields, capacity < 1, and price <= 0', () => {
      const invalid = validateEventInput(
        {
          name: '   ',
          startsAt: '2027-01-15T20:00:00Z',
          location: '',
          capacity: '0',
          price: '0,00',
        },
        { now: fixedNow },
      );

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.errors.length).toBe(4);
      }
    });
  });

  describe('Formatting helpers', () => {
    it('formats BRL prices with regular ASCII space and pt-BR labels', () => {
      expect(formatPriceBrl(0)).toBe('R$ 0,00');
      expect(formatPriceBrl(10000)).toBe('R$ 100,00');
      expect(formatPriceBrl(15050)).toBe('R$ 150,50');
      expect(formatPriceBrl(125000)).toBe('R$ 1.250,00');

      const dt = new Date('2027-01-15T20:30:00.000Z');
      expect(formatDateTimePtBr(dt)).toBe('15/01/2027 20:30');
      expect(formatDateTimeLocalInput(dt)).toBe('2027-01-15T20:30');

      expect(formatEventStatusPtBr('draft')).toBe('Rascunho');
      expect(formatEventStatusPtBr('published')).toBe('Publicado');
      expect(formatEventStatusPtBr('cancelled')).toBe('Cancelado');
    });
  });
});
