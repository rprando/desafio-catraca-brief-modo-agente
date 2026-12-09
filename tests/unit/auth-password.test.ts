import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { createRequirePartnerApiKey } from '../../src/modules/auth/middleware.js';
import { hashPassword, verifyPassword } from '../../src/modules/auth/password.js';
import {
  createSessionToken,
  verifySessionToken,
} from '../../src/modules/auth/session.js';

describe('password hashing', () => {
  it('hashes and verifies passwords with unique random salts', async () => {
    const hash1 = await hashPassword('SenhaSecreta123!');
    const hash2 = await hashPassword('SenhaSecreta123!');

    expect(hash1).not.toBe(hash2);
    expect(hash1.split(':')).toHaveLength(2);
    expect(await verifyPassword('SenhaSecreta123!', hash1)).toBe(true);
    expect(await verifyPassword('SenhaSecreta123!', hash2)).toBe(true);
    expect(await verifyPassword('SenhaErrada!', hash1)).toBe(false);
  });

  it('rejects malformed stored hashes safely', async () => {
    expect(await verifyPassword('abc123', '')).toBe(false);
    expect(await verifyPassword('abc123', 'not-a-valid-hash')).toBe(false);
    expect(await verifyPassword('abc123', 'abc:123')).toBe(false);
  });
});

describe('session tokens', () => {
  const secret = 'unit-test-secret';

  it('creates and verifies valid signed tokens', () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken('usr_123', secret, 60_000, now);
    const payload = verifySessionToken(token, secret, now + 10_000);

    expect(payload).toEqual({
      uid: 'usr_123',
      exp: now + 60_000,
    });
  });

  it('rejects expired tokens', () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken('usr_123', secret, 1000, now);

    expect(verifySessionToken(token, secret, now + 1000)).toBeNull();
    expect(verifySessionToken(token, secret, now + 5000)).toBeNull();
  });

  it('rejects tampered tokens or wrong secrets', () => {
    const now = 1_700_000_000_000;
    const token = createSessionToken('usr_123', secret, 60_000, now);
    const [payloadPart, sigPart] = token.split('.');

    expect(verifySessionToken(token, 'other-secret', now)).toBeNull();
    expect(verifySessionToken(`${payloadPart}.tampered`, secret, now)).toBeNull();
    expect(verifySessionToken(`tampered.${sigPart}`, secret, now)).toBeNull();
    expect(verifySessionToken('invalid-format', secret, now)).toBeNull();
  });
});

describe('requirePartnerApiKey middleware (SVC-PARTNERKEY-01)', () => {
  it('returns 401 unauthorized when header is missing or invalid, and allows valid key', async () => {
    const app = Fastify();
    const guard = createRequirePartnerApiKey('catraca-partner-key-dev-2026');
    app.get('/partner-probe', { preHandler: [guard] }, async () => ({ ok: true }));

    const missingRes = await app.inject({ method: 'GET', url: '/partner-probe' });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.json()).toEqual({ error: 'unauthorized' });

    const invalidRes = await app.inject({
      method: 'GET',
      url: '/partner-probe',
      headers: { 'X-Api-Key': 'wrong-key' },
    });
    expect(invalidRes.statusCode).toBe(401);
    expect(invalidRes.json()).toEqual({ error: 'unauthorized' });

    const validRes = await app.inject({
      method: 'GET',
      url: '/partner-probe',
      headers: { 'X-Api-Key': 'catraca-partner-key-dev-2026' },
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.json()).toEqual({ ok: true });

    await app.close();
  });
});
