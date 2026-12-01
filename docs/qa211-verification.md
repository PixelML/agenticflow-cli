# QA #211 verification and fixes — 2026-12-01

This branch integrates the Gateway onboarding work from PR #8 with current main and fixes the failures reproduced during QA. No npm release or production inference was performed.

## Issue dispositions

| Issue | Verified behavior and change | Remaining external check |
|---|---|---|
| A12: invalid credentials accepted | Protected agent reads now verify authentication. Doctor strict fails invalid credentials; bootstrap strict also fails incomplete snapshots and reports per-resource errors. Credential presence and health remain separate fields. | Positive production auth/scoping can be replayed with the release QA account. |
| A20: PixelML status hides 401 | Connection read errors propagate instead of becoming empty lists. Catalog failures also produce a failing exit. Covered 401, 403, 500, malformed data and genuinely empty connections. | Retest installed npm release. |
| Workflow initialization requires provider for native models | Native `agenticflow/...` LLM nodes work without provider connections, including nested branches. External/unresolved models retain prerequisites. Discovery errors are not reported as absent connections. Dry-runs are offline. | Optional live create/run in the designated QA project. |
| Model defaults and `--model` | Agent/workforce defaults and pinned router slots use `agenticflow/gpt-5-nano`. Shared bundled catalog omits retired defaults. Overrides reach generated payloads; explicit blueprint slot pinning remains authoritative. | Server-side rewriting of a supplied model requires backend request/readback evidence; not reproduced here. |
| Workforce API-key 400 | SDK-thrown backend error now maps to `workforce_run_api_key_unsupported`. The CLI no longer suggests publishing private work as an automatic workaround. | API-key support itself is a backend issue and remains unresolved by this repository. |
| A02/A15 DEV | Added consistent `--base-url` / `AGENTICFLOW_BASE_URL` routing for SDK and generic CLI paths. | Need confirmed MCP/API DEV URLs, deployment version and separate DEV fixtures/credentials. |
| A19/A21 release/cold start | Gateway behaviors and negative auth paths have regression coverage. | Publish SDK/CLI separately, install from npm, then replay the continuous cold-start and paid pending/resume fixture tests. No new cold-start score is claimed. |

## Additional confirmed defects fixed

- Login no longer echoes API keys, creates/updates credentials with mode `0600`, activates the selected profile, and emits valid JSON. Noninteractive missing input and terminal cancellation stop cleanly.
- Invalid polling/timeout flags fail before requests that create paid work. Failed, truncated, timed-out and pending executions do not report successful completion. Read-only status queries can still return exit zero for a correctly reported pending run.
- Agent streams preserve partial output and identifiers; explicit errors and premature EOF do not become completed responses. History polling correlates the current user message and uses its final assistant reply. Gateway jobs are not automatically resent by default.
- Webhook Gateway acknowledges pending tool jobs with HTTP 202 and identifiers, without publishing provisional text or resending. An aborted client upload no longer terminates the server.
- SDK deadlines include response bodies, and stream cancellation releases the underlying reader. Explicit authorization headers override configured credentials case-insensitively.
- `pixelml tools try` creates a fresh scratch workflow instead of overwriting an unrelated same-name workflow. Poll errors preserve workflow/run IDs and read-only recovery guidance. Scratch workflows remain available for explicit cleanup.
- Workflow connection repair requires its opt-in flag and an interactive non-JSON session.
- Workforce SSE output handles framing, multiline data, EOF and error events.
- Corrected cooked JavaScript regexes in phishing/review blueprints; tests compile every bundled JavaScript node and execute representative fixtures.
- Node 18 runtime compatibility: use `node:crypto` UUIDs and Commander 13, whose declared engine supports Node 18. Development checks use supported modern Node versions.
- Published package compatibility: CLI 1.12.0 resolved SDK 1.7.0, whose tarball omitted the `withMessageIds` export used during CLI startup. A clean consumer install therefore crashed for every command, including `--version` and `doctor`. CLI 1.12.1 pairs with corrected SDK 1.7.1; release checks now pack both workspaces, install only those tarballs in an isolated consumer, assert the SDK export, and require `af doctor` to exit zero.

## Verification method

Each confirmed behavior change has regression tests observed failing before its fix. External services are replaced only at the HTTP boundary where practical. No production fixtures were modified.

Fresh isolated profiles against the public API verified both fake-key and no-key variants of `bootstrap --compact --strict --json`, `doctor --strict --json`, and `pixelml status --json`: all exit 1; bootstrap reports `authenticated:false` and `data_fresh:false`; PixelML reports auth failure instead of missing connection.

Packed SDK and CLI tarballs are installed into a clean consumer with `--engine-strict --omit=dev`. The smoke test asserts the SDK compatibility export, checks the CLI version, and runs `doctor` with a fresh HOME and CLI state directory. It is required by CI and both release jobs so a mismatched package pair cannot be staged silently.

Run `npm run check` for lint, TypeScript build and both full Vitest suites. CI runs this on Node 20/22/24. Existing skipped/TODO cases remain explicit; this audit does not claim exhaustive proof that no other defect exists.

## Hardening found while checking the wider surface

These were not QA #211 failures, but they were confirmed defects or unsafe behaviours in code the QA flows exercise:

- Pack install now stages to a temporary location and swaps atomically, so a failed or interrupted install cannot leave a half-written pack. Pack metadata cannot spoof another pack identity, and traversal, absolute paths, symlinks and unsafe YAML/subpaths are rejected.
- Git error output redacts credentials and token formats before it reaches logs.
- Policy is evaluated before any credentialed generic call, and malformed policy fails closed.
- Credential files are written with private permissions and symlink targets are refused.
- The release workflow validates SemVer input and avoids unsafe shell interpolation.
- Gateway callbacks resolve DNS and reject private/loopback/link-local destinations (SSRF), pin the socket to the validated address, block redirects, cap inbound bodies and runtime responses during streaming, enforce exact routes, and require webhook authentication. Direct `createGatewayHandler()` deploys fail closed unless a shared secret or provider signature is configured.
- Runtime timeouts return HTTP 202 with `pending`, `thread_id` and `message_id` instead of a false completion. Provider errors are mapped to safe callback errors.
- Linear verifies HMAC signatures, checks delivery freshness and rejects replayed deliveries; gateway-written comments are marked so they cannot start an agent loop.
- Skill and script resolution rejects traversal and symlinks.
- API-key resolution prefers `AGENTICFLOW_API_KEY` and falls back to `AGENTICFLOW_PUBLIC_API_KEY`, and a blank exported value is treated as absent instead of blocking the fallback or sending an empty bearer token. The SDK applies the same rule to keys and workspace/project values.
- The Gateway health endpoint no longer discloses the configured runtime base URL.

## Final results

- Node 22.17.0 on macOS: `npm run lint`, `npm run build` and `npm test` passed. CLI: 905 passed, 7 skipped, 4 todo. SDK: 268 passed, 3 todo. Targeted Gateway, pack, policy and skill suites: 195 passed.
- `npm audit --omit=dev`: 0 vulnerabilities.
- `bash scripts/release_readiness.sh --skip-install`: passed (lint, build, both test suites, production dependency audit and built-CLI smoke).
- Native mock smoke harness: 8/8 passed (fake-key bootstrap/doctor rejection, PixelML 401 propagation, Gateway public-bind refusal, health, unsigned webhook, suffix routing, private callback blocking).
- `git diff --check` passed. Existing deferred cases remain 7 skipped CLI, 4 CLI todo and 3 SDK todo; no new skips were added to hide failures.
- Stale agent-facing docs that referenced an old Python CLI or a different absolute workspace were corrected or marked historical.

The branch is ready for review. Publishing to npm, the designated production QA account, backend model rewriting and the DEV MCP endpoint remain external checks; this run did not perform them.
