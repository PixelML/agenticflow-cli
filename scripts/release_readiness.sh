#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")"/.. && pwd)"
CLI_BIN="$ROOT_DIR/packages/cli/dist/bin/agenticflow.js"
SKIP_INSTALL=0
SKIP_TESTS=0
LIVE_GATE=0
ENV_FILE=""

usage() {
  cat <<'EOF'
Usage:
  scripts/release_readiness.sh [--skip-install] [--skip-tests] [--live-gate] [--env-file <path>]

Runs the release gates for this npm monorepo:
  1) clean dependency install (unless --skip-install)
  2) lint, TypeScript build and test suites (or lint + build with --skip-tests)
  3) production dependency audit
  4) built CLI and clean packed-package smoke checks
  5) optional authenticated doctor check (--live-gate)

An env file is parsed as data by scripts/run_with_dotenv.mjs. It is never
executed as shell code, and ambient environment values take precedence.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-install)
      SKIP_INSTALL=1
      shift
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --live-gate)
      LIVE_GATE=1
      shift
      ;;
    --env-file)
      if [[ $# -lt 2 ]]; then
        echo "--env-file requires a path." >&2
        exit 2
      fi
      ENV_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required (Node 18 or newer)." >&2
  exit 1
fi

if [[ -n "$ENV_FILE" && ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE" >&2
  exit 1
fi

cd "$ROOT_DIR"

if [[ "$SKIP_INSTALL" -eq 0 ]]; then
  echo "[gate] clean dependency install"
  npm ci
fi

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  echo "[gate] lint, build and tests"
  npm run check
else
  echo "[gate] lint and build"
  npm run lint
  npm run build
fi

echo "[gate] production dependency audit"
npm audit --omit=dev --audit-level=high

if [[ ! -f "$CLI_BIN" ]]; then
  echo "Built CLI not found: $CLI_BIN" >&2
  exit 1
fi

echo "[gate] built CLI smoke"
node "$CLI_BIN" --help >/dev/null
node "$CLI_BIN" --json call --method GET --path /v1/health --dry-run >/dev/null
node "$CLI_BIN" --json workflow init --blueprint llm-hello --dry-run >/dev/null

echo "[gate] clean packed-package smoke"
bash "$ROOT_DIR/scripts/check_packaged_cli.sh"

if [[ "$LIVE_GATE" -eq 1 ]]; then
  echo "[gate] authenticated doctor check"
  ENV_ARGS=()
  if [[ -n "$ENV_FILE" ]]; then
    ENV_ARGS+=(--env-file "$ENV_FILE")
  fi
  node "$ROOT_DIR/scripts/run_with_dotenv.mjs" \
    "${ENV_ARGS[@]}" \
    --require-env AGENTICFLOW_API_KEY \
    -- node "$CLI_BIN" doctor --strict --json >/dev/null
fi

echo "[gate] release readiness passed"
