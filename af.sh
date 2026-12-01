#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI_BIN="$ROOT_DIR/packages/cli/dist/bin/agenticflow.js"

if [[ ! -f "$CLI_BIN" ]]; then
  echo "Built CLI not found. Run npm run build first." >&2
  exit 1
fi

exec node "$CLI_BIN" "$@"
