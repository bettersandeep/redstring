#!/usr/bin/env bash
# Launch an internal read-only RelateDB server (HTTP Query API v2 + Streamable HTTP MCP) for an FRM case file.
# Usage: ./scripts/start_frm_server.sh data/cases/demo_payments.rl [http_port] [mcp_port]
set -euo pipefail

DB_PATH="${1:-data/cases/demo_payments.rl}"
HTTP_PORT="${2:-7687}"
MCP_PORT="${3:-8765}"
HOST="${RELATE_BIND_HOST:-127.0.0.1}"
ORIGIN="${REDSTRING_ORIGIN:-http://localhost:5173}"

if [ ! -e "$DB_PATH" ]; then
  echo "Case database not found: $DB_PATH" >&2
  exit 1
fi

echo "Starting RelateDB read-only server for ${DB_PATH}"
echo "  HTTP Query API v2: http://${HOST}:${HTTP_PORT}"
echo "  Streamable MCP:    http://${HOST}:${MCP_PORT}/mcp"
exec relate serve \
  --database "$DB_PATH" \
  --read-only \
  --host "$HOST" \
  --http "$HTTP_PORT" \
  --origin "$ORIGIN" \
  --mcp "$MCP_PORT" \
  --max-traversal-depth 4
