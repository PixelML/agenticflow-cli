# Contributing

## Requirements

- Node.js 18 or newer. CI covers Node 20, 22 and 24.
- npm with the repository's checked-in `package-lock.json`.

## Setup

```bash
npm ci
npm run build
```

## Checks

Run the relevant gates before committing:

```bash
npm run lint
npm run build
npm test
```

`npm run check` runs all three. The release preflight adds a clean install,
a production dependency audit, built CLI smoke checks and an optional live
authentication check:

```bash
bash scripts/release_readiness.sh
bash scripts/release_readiness.sh --skip-install --skip-tests
```

Tests run natively on macOS, Linux and CI. Docker is not required.

## Testing boundaries

- Use fake keys for authentication failure tests.
- Mock external HTTP services at the request boundary when the behavior can be
  tested locally.
- Use only a disposable account and dedicated workspace/project for live tests.
- Do not commit credentials, production exports or captured secret-bearing logs.

## Standards

- Keep CLI output machine-readable where `--json` is supported.
- Never print secrets in logs or command output.
- Prefer `AGENTICFLOW_API_KEY`. `AGENTICFLOW_PUBLIC_API_KEY` remains a legacy
  read-only alias for existing configurations.
- Keep TLS certificate verification enabled. `AF_INSECURE_TLS=1` is an explicit
  local-development opt-in and must never be set by wrapper scripts or CI.
- Treat webhook payloads, pack manifests, skill paths and callback URLs as
  untrusted input.
