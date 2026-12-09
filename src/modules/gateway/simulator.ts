export type GatewayOutcome = 'approved' | 'declined';

export interface GatewayDelayConfig {
  fastMinMs: number;
  fastMaxMs: number;
  slowMinMs: number;
  slowMaxMs: number;
}

export interface SimulatedPaymentDecision {
  cardLast4: string;
  outcome: GatewayOutcome;
  delayMs: number;
  isSlow: boolean;
}

export const CARD_NUMBER_REGEX = /^\d{16}$/;

export const DEFAULT_GATEWAY_DELAYS: GatewayDelayConfig = {
  fastMinMs: 2200,
  fastMaxMs: 3500,
  slowMinMs: 32000,
  slowMaxMs: 36000,
};

export function isValidCardNumber(cardNumber: unknown): cardNumber is string {
  return typeof cardNumber === 'string' && CARD_NUMBER_REGEX.test(cardNumber);
}

function randomIntInclusive(
  minMs: number,
  maxMs: number,
  randomFn: () => number,
): number {
  const safeMin = Math.max(0, Math.trunc(minMs));
  const safeMax = Math.max(safeMin, Math.trunc(maxMs));
  if (safeMin === safeMax) {
    return safeMin;
  }
  const r = randomFn();
  const clamped = Number.isFinite(r) ? Math.min(Math.max(r, 0), 0.999999999999) : 0;
  return Math.floor(clamped * (safeMax - safeMin + 1)) + safeMin;
}

export class SimulatedPaymentGateway {
  private readonly delays: GatewayDelayConfig;
  private readonly randomFn: () => number;

  constructor(
    delays?: Partial<GatewayDelayConfig>,
    randomFn: () => number = Math.random,
  ) {
    this.delays = {
      fastMinMs: delays?.fastMinMs ?? DEFAULT_GATEWAY_DELAYS.fastMinMs,
      fastMaxMs: delays?.fastMaxMs ?? DEFAULT_GATEWAY_DELAYS.fastMaxMs,
      slowMinMs: delays?.slowMinMs ?? DEFAULT_GATEWAY_DELAYS.slowMinMs,
      slowMaxMs: delays?.slowMaxMs ?? DEFAULT_GATEWAY_DELAYS.slowMaxMs,
    };
    this.randomFn = randomFn;
  }

  evaluate(cardNumber: string): SimulatedPaymentDecision {
    if (!isValidCardNumber(cardNumber)) {
      throw new Error('Card number must contain exactly 16 numeric digits.');
    }

    const cardLast4 = cardNumber.slice(-4);

    switch (cardLast4) {
      case '0001':
        return {
          cardLast4,
          outcome: 'approved',
          delayMs: randomIntInclusive(
            this.delays.fastMinMs,
            this.delays.fastMaxMs,
            this.randomFn,
          ),
          isSlow: false,
        };
      case '0002':
        return {
          cardLast4,
          outcome: 'declined',
          delayMs: randomIntInclusive(
            this.delays.fastMinMs,
            this.delays.fastMaxMs,
            this.randomFn,
          ),
          isSlow: false,
        };
      case '0003':
        return {
          cardLast4,
          outcome: 'approved',
          delayMs: randomIntInclusive(
            this.delays.slowMinMs,
            this.delays.slowMaxMs,
            this.randomFn,
          ),
          isSlow: true,
        };
      case '0004':
        return {
          cardLast4,
          outcome: 'declined',
          delayMs: randomIntInclusive(
            this.delays.slowMinMs,
            this.delays.slowMaxMs,
            this.randomFn,
          ),
          isSlow: true,
        };
      default:
        return {
          cardLast4,
          outcome: 'declined',
          delayMs: randomIntInclusive(
            this.delays.fastMinMs,
            this.delays.fastMaxMs,
            this.randomFn,
          ),
          isSlow: false,
        };
    }
  }
}
