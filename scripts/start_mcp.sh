#!/usr/bin/env bash
# Serve a RedString case file over MCP (streamable HTTP) on 127.0.0.1:7475.
# Usage: scripts/start_mcp.sh [case.rl]   (default: data/cases/mule_daily_case.rl)
#        scripts/start_mcp.sh data/cases/icij_offshore_case.rl
set -euo pipefail
cd "$(dirname "$0")/.."

RELATE="${RELATE_BIN:-$HOME/.local/bin/relate}"
command -v "$RELATE" >/dev/null 2>&1 || RELATE="$(command -v relate || true)"
if [[ -z "$RELATE" || ! -x "$RELATE" ]]; then
  echo "error: relate CLI not found. Install it to ~/.local/bin/relate or set RELATE_BIN." >&2
  exit 1
fi

DB="${1:-data/cases/mule_daily_case.rl}"
if [[ ! -e "$DB" ]]; then
  echo "error: case file '$DB' not found. Run scripts/daily_mule_scan.py or scripts/slice_icij_case.py first." >&2
  exit 1
fi

echo "Serving $DB over MCP at http://127.0.0.1:7475/mcp (basic auth; token is written to $DB.auth-token)"
exec "$RELATE" serve --database "$DB" --mcp 7475
