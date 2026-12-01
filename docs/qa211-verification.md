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

## Verification method

Each confirmed behavior change has regression tests observed failing before its fix. External services are replaced only at the HTTP boundary where practical. No production fixtures were modified.

Fresh isolated profiles against the public API verified both fake-key and no-key variants of `bootstrap --compact --strict --json`, `doctor --strict --json`, and `pixelml status --json`: all exit 1; bootstrap reports `authenticated:false` and `data_fresh:false`; PixelML reports auth failure instead of missing connection.

Packed SDK and CLI tarballs installed into a clean consumer with Node 18 and `--engine-strict --omit=dev`. Version and agent/workforce dry-run commands passed.

Run `npm run check` for lint, TypeScript build and both full Vitest suites. CI runs this on Node 20/22/24. Existing skipped/TODO cases remain explicit; this audit does not claim exhaustive proof that no other defect exists.

## Final results

- Node 20.20.2, 22.23.5 and 24.23.0: `npm run check` passed (lint, build, 784 CLI tests and 266 SDK tests per runtime).
- Existing deferred cases: 7 skipped CLI tests, 4 CLI TODO and 3 SDK TODO; no new skips were added to conceal failures.
- Independent final review: 57 targeted Gateway/run regressions passed; no remaining blocking findings in the reviewed scope.
- `git diff --check` passed. The branch is ready for review; publishing and backend/DEV checks remain separate.
