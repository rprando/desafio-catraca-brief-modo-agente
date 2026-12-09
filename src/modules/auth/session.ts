import crypto from 'node:crypto';
import type { FastifyReply } from 'fastify';

export const SESSION_COOKIE_NAME = 'catraca_session';
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionPayload {
  uid: string;
  exp: number;
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');
}

export function createSessionToken(
  userId: string,
  secret: string,
  ttlMs: number = DEFAULT_SESSION_TTL_MS,
  nowMs: number = Date.now(),
): string {
  const payload: SessionPayload = {
    uid: userId,
    exp: nowMs + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encoded, secret);
  return `${encoded}.${signature}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): SessionPayload | null {
  if (!token || typeof token !== 'string') {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = signPayload(encoded, secret);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const raw = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as SessionPayload).uid !== 'string' ||
      !(parsed as SessionPayload).uid ||
      typeof (parsed as SessionPayload).exp !== 'number' ||
      !Number.isFinite((parsed as SessionPayload).exp)
    ) {
      return null;
    }

    const payload = parsed as SessionPayload;
    if (payload.exp <= nowMs) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function setSessionCookie(
  reply: FastifyReply,
  userId: string,
  secret: string,
  ttlMs: number = DEFAULT_SESSION_TTL_MS,
): void {
  const token = createSessionToken(userId, secret, ttlMs);
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.max(1, Math.floor(ttlMs / 1000)),
    secure: false,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: false,
  });
}
