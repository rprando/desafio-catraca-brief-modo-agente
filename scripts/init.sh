#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

PORT="${PORT:-3000}"
HEALTH_URL="http://localhost:${PORT}/health"

echo "[catraca] Subindo servicos via Docker Compose (porta ${PORT})..."
docker compose up -d --build --wait

echo "[catraca] Verificando healthcheck em ${HEALTH_URL}..."
node -e '
const url = process.argv[1];
const deadline = Date.now() + 60_000;
async function waitHealthy() {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = await res.json();
        if (body && body.status === "ok" && body.db === "ok") {
          console.log("[catraca] Healthcheck OK:", JSON.stringify(body));
          process.exit(0);
        }
      }
    } catch {
      // aguarda inicializacao
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error("[catraca] Falha: healthcheck nao respondeu OK dentro de 60s.");
  process.exit(1);
}
waitHealthy();
' "${HEALTH_URL}"

echo "[catraca] Ambiente pronto em http://localhost:${PORT}"
