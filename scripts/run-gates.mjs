#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function runCommand(cmd, args, label, extraEnv = {}) {
  console.log(`\n[gates] === ${label} ===`);
  const result = spawnSync(cmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
  });
  if (result.error) {
    console.error(`[gates] Erro ao executar ${label}:`, result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[gates] FALHA em ${label} (exit code ${result.status})`);
    process.exit(result.status ?? 1);
  }
  console.log(`[gates] OK: ${label}`);
}

function checkTcp(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(ok);
      }
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function parseDbTarget() {
  const dbPort = Number(process.env.DB_PORT || '5439');
  const rawUrl =
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    `postgresql://catraca:catraca@127.0.0.1:${dbPort}/catraca_test`;
  const parsed = new URL(rawUrl);
  return {
    url: rawUrl,
    host: parsed.hostname || '127.0.0.1',
    port: Number(parsed.port || '5432'),
  };
}

async function main() {
  const nodeModulesDir = path.join(rootDir, 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    runCommand(npmBin, ['ci'], 'Install dependencies (npm ci)');
  }

  const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const eslintBin = path.join(rootDir, 'node_modules', 'eslint', 'bin', 'eslint.js');
  const vitestBin = path.join(rootDir, 'node_modules', 'vitest', 'vitest.mjs');

  runCommand(process.execPath, [tscBin, '--noEmit'], 'TypeScript typecheck (tsc --noEmit)');
  runCommand(process.execPath, [eslintBin, '.'], 'ESLint check (eslint .)');

  const dbTarget = parseDbTarget();
  let startedPostgres = false;

  const isReachable = await checkTcp(dbTarget.host, dbTarget.port);
  if (!isReachable) {
    console.log(
      `\n[gates] PostgreSQL indisponivel em ${dbTarget.host}:${dbTarget.port}; subindo servico postgres temporario via Docker Compose...`,
    );
    runCommand('docker', ['compose', 'up', '-d', 'postgres', '--wait'], 'Start temporary PostgreSQL');
    startedPostgres = true;
  }

  try {
    runCommand(
      process.execPath,
      [vitestBin, 'run'],
      'Automated test suite (vitest run)',
      { TEST_DATABASE_URL: dbTarget.url },
    );
  } finally {
    if (startedPostgres) {
      console.log('\n[gates] Encerrando servico postgres temporario...');
      spawnSync('docker', ['compose', 'down', '--remove-orphans'], {
        cwd: rootDir,
        stdio: 'inherit',
      });
    }
  }

  console.log('\n[gates] TODOS OS GATES PASSARAM COM SUCESSO.');
}

main().catch((err) => {
  console.error('[gates] Erro inesperado:', err);
  process.exit(1);
});
