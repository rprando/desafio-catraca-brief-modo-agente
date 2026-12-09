import type { EventStatus, RawEventInput, ValidatedEventInput } from './types.js';

const MAX_PG_INT = 2_147_483_647;

const ISO_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

const BRL_THOUSANDS_PATTERN = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/;
const US_THOUSANDS_PATTERN = /^\d{1,3}(?:,\d{3})+\.\d{1,2}$/;
const SIMPLE_PRICE_PATTERN = /^\d+(?:[.,]\d{1,2})?$/;

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; errors: string[] };

export function parseStartsAt(raw: unknown): Date | null {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : new Date(raw.getTime());
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  // Validate calendar day (e.g. reject Feb 30)
  const checkCalendar = new Date(Date.UTC(year, month - 1, day));
  if (
    checkCalendar.getUTCFullYear() !== year ||
    checkCalendar.getUTCMonth() !== month - 1 ||
    checkCalendar.getUTCDate() !== day
  ) {
    return null;
  }

  const normalized = trimmed.replace(' ', 'T');
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed;
}

export function parseCapacity(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_PG_INT) {
      return null;
    }
    return raw;
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PG_INT) {
    return null;
  }

  return parsed;
}

export function parseBrlPriceToCents(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      return null;
    }
    const scaled = raw * 100;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-6) {
      return null;
    }
    if (rounded < 1 || rounded > MAX_PG_INT) {
      return null;
    }
    return rounded;
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const cleaned = raw.trim().replace(/^R\$\s*/i, '').trim();
  if (!cleaned) {
    return null;
  }

  let integerStr: string;
  let fractionStr = '';

  if (BRL_THOUSANDS_PATTERN.test(cleaned)) {
    const [intPart = '', fracPart = ''] = cleaned.split(',');
    integerStr = intPart.replace(/\./g, '');
    fractionStr = fracPart;
  } else if (US_THOUSANDS_PATTERN.test(cleaned)) {
    const [intPart = '', fracPart = ''] = cleaned.split('.');
    integerStr = intPart.replace(/,/g, '');
    fractionStr = fracPart;
  } else if (SIMPLE_PRICE_PATTERN.test(cleaned)) {
    const [intPart = '', fracPart = ''] = cleaned.split(/[.,]/);
    integerStr = intPart;
    fractionStr = fracPart;
  } else {
    return null;
  }

  const reais = Number.parseInt(integerStr, 10);
  const centsPart = fractionStr ? Number.parseInt(fractionStr.padEnd(2, '0'), 10) : 0;
  if (!Number.isSafeInteger(reais) || !Number.isSafeInteger(centsPart)) {
    return null;
  }

  const totalCents = reais * 100 + centsPart;
  if (!Number.isSafeInteger(totalCents) || totalCents < 1 || totalCents > MAX_PG_INT) {
    return null;
  }

  return totalCents;
}

export function validateEventInput(
  raw: RawEventInput,
  options?: { now?: Date },
): ValidationResult<ValidatedEventInput> {
  const now = options?.now ?? new Date();
  const errors: string[] = [];

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    errors.push('Informe o nome do evento.');
  }

  const startsAt = parseStartsAt(raw.startsAt);
  if (!startsAt) {
    errors.push('Informe uma data e hora de início válida.');
  } else if (startsAt.getTime() <= now.getTime()) {
    errors.push('A data de início deve estar no futuro.');
  }

  const location = typeof raw.location === 'string' ? raw.location.trim() : '';
  if (!location) {
    errors.push('Informe o local do evento.');
  }

  const capacity = parseCapacity(raw.capacity);
  if (capacity === null) {
    errors.push('A lotação deve ser um número inteiro maior ou igual a 1.');
  }

  const priceCents = parseBrlPriceToCents(raw.price);
  if (priceCents === null) {
    errors.push('O preço deve ser um valor em reais maior que zero.');
  }

  if (errors.length > 0 || !startsAt || capacity === null || priceCents === null) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      name,
      startsAt,
      location,
      capacity,
      priceCents,
    },
  };
}

export function formatPriceBrl(priceCents: number): string {
  const isNegative = priceCents < 0;
  const abs = Math.abs(Math.trunc(priceCents));
  const reais = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const reaisFormatted = reais.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${isNegative ? '-' : ''}R$ ${reaisFormatted},${cents}`;
}

export function formatPriceInput(priceCents: number): string {
  return (priceCents / 100).toFixed(2);
}

export function formatDateTimePtBr(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} ${hours}:${minutes}`;
}

export function formatDateTimeLocalInput(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function formatEventStatusPtBr(status: EventStatus): string {
  switch (status) {
    case 'draft':
      return 'Rascunho';
    case 'published':
      return 'Publicado';
    case 'cancelled':
      return 'Cancelado';
  }
}
