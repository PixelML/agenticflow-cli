# AgenticFlow SDK Development Plan

Status: implemented in the TypeScript SDK at `packages/sdk/`.

Earlier revisions of this file described a Python SDK under `src/agenticflow_sdk/`.
That source tree is not part of this repository. The current SDK is distributed
as `@pixelml/agenticflow-sdk` and is built and tested in the Node workspace.

## Current architecture

- `packages/sdk/src/core.ts` contains the typed HTTP client, auth resolution,
  base URL normalization and structured error handling.
- `packages/sdk/src/resources/` contains the resource clients for agents,
  workflows, connections, node types, workforces, marketplace, uploads, threads,
  knowledge, databases, MCP clients and triggers.
- `packages/sdk/tests/` contains deterministic tests. External HTTP calls are
  mocked at the request boundary.
- `docs/sdk.md` and `packages/sdk/README.md` contain installation and usage
  examples.

## Quality gates

```bash
npm run check
bash scripts/release_readiness.sh --skip-install
```

## Release

Use `sdk-vX.Y.Z` tags and follow `docs/release.md`. The SDK must be staged and
approved on npm before a dependent CLI version is released.
