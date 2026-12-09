#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

echo "[catraca] Encerrando ambiente Docker Compose..."
docker compose down --remove-orphans

REMAINING="$(docker compose ps -q)"
if [ -n "${REMAINING}" ]; then
  echo "[catraca] Erro: ainda existem containers ativos do projeto:"
  docker compose ps
  exit 1
fi

echo "[catraca] Ambiente encerrado com sucesso (zero containers ativos)."
