import { isValidCardNumber } from '../gateway/simulator.js';
import { isValidBuyerEmail } from '../tickets/service.js';

export interface PartnerPurchaseInput {
  buyerEmail: string;
  cardNumber: string;
}

export type PartnerPurchaseValidationResult =
  | { ok: true; data: PartnerPurchaseInput }
  | { ok: false; error: 'invalid_request' };

export function isJsonContentType(contentTypeHeader: unknown): boolean {
  if (typeof contentTypeHeader !== 'string') {
    return false;
  }
  const mediaType = contentTypeHeader.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json' || Boolean(mediaType && mediaType.endsWith('+json'));
}

export function validatePartnerPurchaseBody(
  body: unknown,
): PartnerPurchaseValidationResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'invalid_request' };
  }

  const record = body as Record<string, unknown>;
  const { buyerEmail, cardNumber } = record;

  if (!isValidBuyerEmail(buyerEmail)) {
    return { ok: false, error: 'invalid_request' };
  }

  if (!isValidCardNumber(cardNumber)) {
    return { ok: false, error: 'invalid_request' };
  }

  return {
    ok: true,
    data: {
      buyerEmail: buyerEmail.trim().toLowerCase(),
      cardNumber,
    },
  };
}
