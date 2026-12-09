import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  sessionSecret: string;
  sessionTtlMs: number;
  partnerApiKey: string;
  gatewayFastMinMs: number;
  gatewayFastMaxMs: number;
  gatewaySlowMinMs: number;
  gatewaySlowMaxMs: number;
}

export function resolveProjectRoot(fromUrl: string = import.meta.url): string {
  let current = path.dirname(fileURLToPath(fromUrl));
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(current, 'package.json'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return process.cwd();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dbPort = env.DB_PORT || '5439';
  return {
    port: Number(env.PORT || '3000'),
    databaseUrl:
      env.DATABASE_URL ||
      `postgresql://catraca:catraca@127.0.0.1:${dbPort}/catraca`,
    sessionSecret: env.SESSION_SECRET || 'catraca-dev-session-secret-2026',
    sessionTtlMs: Number(env.SESSION_TTL_MS || String(7 * 24 * 60 * 60 * 1000)),
    partnerApiKey: env.PARTNER_API_KEY || 'catraca-partner-key-dev-2026',
    gatewayFastMinMs: Number(env.GATEWAY_FAST_MIN_MS || '2200'),
    gatewayFastMaxMs: Number(env.GATEWAY_FAST_MAX_MS || '3500'),
    gatewaySlowMinMs: Number(env.GATEWAY_SLOW_MIN_MS || '32000'),
    gatewaySlowMaxMs: Number(env.GATEWAY_SLOW_MAX_MS || '36000'),
  };
}
