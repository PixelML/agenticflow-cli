#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")"/.. && pwd)"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agenticflow-pack-smoke.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

PACK_DIR="$TMP_DIR/packages"
CONSUMER_DIR="$TMP_DIR/consumer"
mkdir -p "$PACK_DIR" "$CONSUMER_DIR"

cd "$ROOT_DIR"
SDK_TGZ="$PACK_DIR/$(npm pack --silent --workspace=packages/sdk --pack-destination "$PACK_DIR")"
CLI_TGZ="$PACK_DIR/$(npm pack --silent --workspace=packages/cli --pack-destination "$PACK_DIR")"

if [[ ! -f "$SDK_TGZ" || ! -f "$CLI_TGZ" ]]; then
  echo "Pack smoke failed: npm did not create both package tarballs." >&2
  exit 1
fi

cd "$CONSUMER_DIR"
npm init --yes >/dev/null
npm install --omit=dev --engine-strict --no-audit --no-fund "$SDK_TGZ" "$CLI_TGZ" >/dev/null

if ! node --input-type=module -e "import('@pixelml/agenticflow-sdk').then((sdk) => process.exit(typeof sdk.withMessageIds === 'function' ? 0 : 1))"; then
  echo "Pack smoke failed: packed SDK does not export withMessageIds." >&2
  exit 1
fi

EXPECTED_VERSION="$(node -p "require('$ROOT_DIR/packages/cli/package.json').version")"
ACTUAL_VERSION="$(./node_modules/.bin/af --version)"
if [[ "$ACTUAL_VERSION" != "$EXPECTED_VERSION" ]]; then
  echo "Pack smoke failed: expected CLI $EXPECTED_VERSION, got $ACTUAL_VERSION." >&2
  exit 1
fi

set +e
DOCTOR_OUTPUT="$(HOME="$TMP_DIR/home" AGENTICFLOW_CLI_DIR="$TMP_DIR/cli" ./node_modules/.bin/af doctor --json 2>&1)"
DOCTOR_EXIT=$?
set -e

if [[ "$DOCTOR_EXIT" -ne 0 ]]; then
  echo "Pack smoke failed: doctor exited $DOCTOR_EXIT in a clean profile." >&2
  printf '%s\n' "$DOCTOR_OUTPUT" >&2
  exit 1
fi

if [[ "$DOCTOR_OUTPUT" == *"SyntaxError"* || "$DOCTOR_OUTPUT" == *"does not provide an export named"* ]]; then
  echo "Pack smoke failed: CLI cannot load its packaged SDK dependency." >&2
  printf '%s\n' "$DOCTOR_OUTPUT" >&2
  exit 1
fi

printf 'Clean npm package smoke passed: CLI %s with doctor exit %s.\n' "$ACTUAL_VERSION" "$DOCTOR_EXIT"
