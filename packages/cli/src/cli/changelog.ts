/**
 * Changelog for AI agents and humans.
 *
 * Shown on `af changelog`, included in `af bootstrap --json`,
 * and displayed after upgrade.
 */

export interface ChangelogEntry {
  version: string;
  date: string;
  highlights: string[];
  for_ai: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "1.12.1",
    date: "2026-12-01",
    highlights: [
      "FIX the CLI release dependency so npm installs the corrected SDK security and authentication changes",
      "FIX the published SDK runtime by releasing the current source as 1.7.1 after 1.7.0 was occupied by an older staged artifact",
    ],
    for_ai: [
      "Install @pixelml/agenticflow-cli@1.12.1 or newer; it resolves the corrected @pixelml/agenticflow-sdk@1.7.1",
    ],
  },
  {
    version: "1.12.0",
    date: "2026-11-17",
    highlights: [
      "NEW Pixel ML AI Gateway support: ~3,000 tools (web search and scraping, company and people enrichment, work email, SEO, ad libraries, TikTok/Instagram/YouTube/Reddit, Amazon/Shopify/Google Maps, stocks, image/video/audio) through one optional PixelML connection",
      "NEW af pixelml status: checks the PixelML connection and catalog, gives setup steps (platform.pixelml.com → Connections → PixelML) and built-in fallbacks when it is missing",
      "NEW af pixelml tools list | describe | try: --connection now defaults to the project PixelML connection; try runs one tool once and returns its output",
      "NEW 9 Gateway blueprints (af blueprints list --gateway): gateway-company-brief, gateway-seo-content-brief, gateway-social-trend-brief, gateway-local-market-scan, gateway-amazon-product-research, gateway-competitor-ads-scan, gateway-research-agent, gateway-growth-agent, gateway-lead-researcher",
      "NEW af bootstrap reports providers (connected categories, PixelML status); blueprints carry uses_pixelml_gateway",
      "NEW af bootstrap --compact (~10 KB instead of ~160 KB), af workflow run-status --compact, list-runs --fields, positional id on af blueprints get/show, 429 hints with retry_after_seconds",
      "NEW --help and af context lead with the blueprint path; af pixelml tools list retries long phrases word by word and suggests matching Gateway blueprints; af workflow run waits and retries once on a short 429; agent init lists every agent blueprint and defaults to agenticflow/gpt-5-nano",
      "FIX connection lookup pages through every connection (was the first 10 rows; two paths sent limit 200 and got HTTP 422)",
      "FIX af agent run sends message ids (PixelML agents rejected runs with HTTP 400), shows the real stream error, and resumes a pending Gateway tool call; new --message-id flag",
    ],
    for_ai: [
      "PixelML is optional, like openai or anthropic. Run af pixelml status --json first; connected:false is not an error — use built-in blueprints or ask the user to add the connection",
      "Search by the job, not the vendor: af pixelml tools list --search \"company by domain\" --json, then describe, then try once before you build",
      "Gateway tools return {data, artifacts}; in workflows read {{<step>.data}}",
      "A pending Gateway job keeps running on the server. Never start it again for the same input (that can create another paid job); poll the run id, or resume an agent with the same --thread-id/--message-id/--message",
    ],
  },
  {
    version: "1.11.1",
    date: "2026-09-22",
    highlights: [
      "FIX npm CLI release publication to use the repository's configured npm Trusted Publishing OIDC flow",
    ],
    for_ai: [
      "Install @pixelml/agenticflow-cli@1.11.1 or newer to use the Jev decision and switch blueprints with the corrected release metadata",
    ],
  },
  {
    version: "1.11.0",
    date: "2026-09-22",
    highlights: [
      "NEW typed ai_decision and ai_switch workflow nodes with Jev 1.13.0 choice, score, and noul questions, nested branch/fallback workflows, decision reuse, and local validation",
      "NEW Jev blueprints: customer-support-triage-reply, jev-ordered-exception-routing, and jev-score-quality-gate for draft-only support routing, exception review, and quality gates",
      "NEW agent and workforce examples: jev-review-assistant and jev-review-workforce, with explicit PixelML connection resolution and human-review fallbacks",
    ],
    for_ai: [
      "Use af workflow init --blueprint customer-support-triage-reply --name \"Support triage\" --json for a draft-only support workflow; provide a pixelml connection before deployment",
      "Use one ai_decision to answer typed Jev questions, then configure ai_switch with decision_source: existing to route on the recorded result without a second inference request",
      "Treat uncertain, low-confidence, unsupported, and policy-sensitive cases as explicit fallback/manual-review paths; never infer that a draft was sent or an account action occurred",
    ],
  },
  {
    version: "1.10.8",
    date: "2026-07-07",
    highlights: [
      "NEW blueprint `batch-research-desk` — the first loop-topology workforce: a Planner splits any multi-target mission into targets[], a loop node runs a web-equipped Researcher once per target, and an Editor composes the comparative digest. Verified end-to-end against live production runs",
      "`af workforce init` now putSchemas TWICE for graphs with parented nodes (loop bodies) — the bulk endpoint resolves parent_node_name against pre-existing nodes only, so parent+child created in one pass would otherwise lose the link",
      "Playbook `mas-graph-building` gains Rule 8: loop-node contract (body subgraphs need >=2 nodes + internal edge, loop→child entry / child→loop exit edges, {{loop_item.*}} + loop variables seed + loop_output collection, NO_CYCLES warnings are cosmetic for loop bodies)",
    ],
    for_ai: [
      "For multi-target missions ('brief me on each of N competitors/tickers/prospects'), deploy `af workforce init --blueprint batch-research-desk --json` — the loop primitive is pre-wired",
      "Hand-authoring a loop: body nodes carry parent_node_name; add an edge loop→first_child (becomes START) and last_child→loop (becomes END); pass global context via the loop's `variables` seed because subgraphs cannot see root nodes; collect per-iteration results via loop_output and read them at {{nodes.<loop>.output.loop_results.<key>}}",
      "If a hand-deployed loop graph errors 'Workforce has no nodes'/'no edges' at RUN time despite a clean deploy, the parent link was dropped — run `af workforce deploy` with the same body twice",
      "`af workforce validate` reporting NO_CYCLES on exactly the loop entry/internal/exit edges is expected for loop bodies — the engine rewrites those edges as START/END in the nested graph",
    ],
  },
  {
    version: "1.10.7",
    date: "2026-07-07",
    highlights: [
      "NEW blueprint `autonomous-desk` — the first desk-topology workforce: Planner → route gate → (deterministic workflow | web Researcher) → Critic QA gate → automatic revision pass → Editor. Deploys 4 agents + a fully wired graph in one `af workforce init` call, verified end-to-end against live production runs",
      "`af workforce init` gains `--tool-workflow-id`, `--tool-workflow-purpose`, and `--tool-workflow-input` (desk topology only) — attach a deployed workflow as the desk's deterministic execution route. The workflow must be public_runnable",
      "NEW playbook `mas-graph-building` — the field-verified rulebook for hand-authored workforce graphs: templating (`.output` hop, silent empty-string failure mode), condition/branch_index edges, state_modifier branch merging, structured-output schema contract, workflow-in-workforce invocation via plugin/call_other_workflow",
      "Blueprint slots can now pin models (`modelOverride`), carry verbatim system prompts (`systemPromptOverride`), and declare structured output (`responseFormat`) — desk routers ship pinned to gpt-4o-mini with strict JSON schemas",
    ],
    for_ai: [
      "For any mission-with-quality-control ask ('research X and verify it', 'self-correcting team'), deploy `af workforce init --blueprint autonomous-desk --json` instead of hand-authoring the graph — every field-verified MAS rule is already applied",
      "BEFORE hand-authoring or editing any workforce graph, read `af playbook mas-graph-building`. The #1 trap: node refs need the `.output` hop ({{nodes.X.output.last_message}}) — wrong refs render as EMPTY STRINGS, not errors, so smoke-run once and check node_start.node_input in the event stream",
      "Structured-output agents: response_format.schema needs the {name, strict, schema} wrapper AND additionalProperties:false on every object level, or the agent fails at runtime inside MAS runs. Pin router agents to gpt-4o-mini-class models",
      "To invoke a deployed workflow from a workforce graph, use a plugin node wrapping call_other_workflow (workflow_input is a JSON STRING; target workflow must be public_runnable) — prefer it over the raw tool node",
    ],
  },
  {
    version: "1.10.5",
    date: "2026-04-18",
    highlights: [
      "HOTFIX — npm-installed CLI now fails cleanly on unsupported Node versions instead of crashing with a raw ESM SyntaxError. The published bin now points to a CommonJS launcher that checks for Node.js 18+ before dispatching to the ESM CLI",
      "Packaging fix — release tarballs now include `dist/bin/agenticflow.cjs` with executable mode, so both `agenticflow` and `af` work through the guarded launcher after install",
    ],
    for_ai: [
      "If the CLI exits with `AgenticFlow CLI requires Node.js 18+`, treat it as an environment problem, not a command-syntax problem. Upgrade Node before retrying",
      "On supported runtimes, invoke the CLI normally. The launcher now handles the ESM handoff, so you should no longer see `Unexpected token {` from the published npm package",
    ],
  },
  {
    version: "1.10.4",
    date: "2026-04-14",
    highlights: [
      "HOTFIX — `af workflow init` now returns `_links.workflow` with the correct Web UI URL. 3 separate fresh-agent tests all printed WRONG Web UI URLs when the runbook asked them to surface the link (one truncated, one used wrong host, one used singular `/workflow/` path). Now AIs don't have to guess — the canonical URL is in the response",
      "HOTFIX — blueprint responses no longer mis-report `tier: 3` for workflow-kind blueprints. Previously `af bootstrap --json` and `af blueprints list/get` fell back to `tier: 3` when a blueprint had no explicit `tier`, which made AI operators call `summarize-url` a \"Tier 3 workflow blueprint\" in their reports (incorrect — it's rung 2 workflow). Now returns `tier: null` for anything without an explicit tier, so AIs rely on the canonical `kind` + `complexity` fields",
    ],
    for_ai: [
      "When deploying a workflow via `af workflow init --blueprint <id> --json`, use the returned `_links.workflow` field verbatim. Don't construct URLs from workspace_id + workflow_id — the CLI does it for you now",
      "Ignore the legacy `tier` field on blueprint responses if you're on v1.10.4+. `kind` (workflow/agent/workforce) and `complexity` (0-6 ladder rung) are the canonical fields. `tier` is kept only for backward compat with scripts from earlier versions",
    ],
  },
  {
    version: "1.10.3",
    date: "2026-04-14",
    highlights: [
      "`af bootstrap --json` now includes an `invocation` block — tells any AI operator that lands on bootstrap how to call the CLI correctly (prefer `agenticflow`, fall back to `npx --yes @pixelml/agenticflow-cli`, avoid `npx af` which fetches an unrelated package). Fixes a real user incident where Claude Code hit a `ModuleNotFoundError` from an unrelated `af` on the user's system, then tried `npx af` and fetched a wrong package",
    ],
    for_ai: [
      "When you first run `af bootstrap --json`, check the new `invocation` field and use the form it recommends for all subsequent commands. If `agenticflow` is on PATH, use it (collision-safe). Otherwise use `npx --yes @pixelml/agenticflow-cli <subcommand>` with the FULL package name. Never shorten to `npx af` — that's a different, unrelated package on npm",
    ],
  },
  {
    version: "1.10.2",
    date: "2026-04-14",
    highlights: [
      "HOTFIX — parallel-research workforce no longer returns 'awaiting Researcher B's report'. PDCA revealed the Researcher B slot bailed in 0.8s with 'I will await...' because the generic 'defer to another role' hint in the system prompt encouraged waiting. Fixes: (1) Researcher B slot description is now explicit about acting independently and finding its own angle from the coordinator's split; (2) plugin-equipped slot system prompts drop the 'defer' rule and add a FORBIDDEN PHRASES block; (3) coordinator no longer has web_search attached (prevents it from doing research itself instead of splitting); (4) synthesizer description rewritten as prose (previous IF/THEN structure caused the model to output Python code). Verified end-to-end: both researchers now fire tools, synthesizer produces prose with (Researcher A)/(Researcher B) attribution",
      "HOTFIX — `af workforce publish` now returns correct URLs. Backend returns `/api/mas_workforces/public/...` paths that 404; CLI now overrides with the correct `/v1/workforce/public/...` paths plus adds `_links.workforce_canvas` (Web UI) and `_links.public_run_curl` (ready-to-paste curl command)",
      "HOTFIX — `af workflow init` next_steps show the CORRECT flat body shape. Previously suggested `--body '{\"input\":{...}}'` which the server rejected with 400; now shows `--body '{\"<first-field>\":\"<your value>\"}'` using the blueprint's actual input field name. Added second hint showing `--wait` usage",
      "`af workflow run --wait` — polls run-status until terminal and returns the final output inline. Default is still async (queued, exits) but `--wait --timeout 180 --poll-interval 3` makes workflow-run feel like a synchronous call. Exits non-zero (code 2) if the final status is failed/cancelled/error. Solves the 'output: null, did it fail?' confusion from PDCA",
      "`af workflow run` also auto-unwraps `{\"input\":{...}}` to flat body when the top-level object contains only that key — so both shapes now work. Matches the forgiving pattern already used by `af workforce run --trigger-data`",
    ],
    for_ai: [
      "parallel-research now produces real demo-quality output — the synthesizer writes prose with attribution instead of 'awaiting Researcher B's report'. Safe to use in customer demos",
      "For workflow runs, use `af workflow run --workflow-id <id> --body '<flat_json>' --wait --json` to get the result in one call. `run-status` is only needed if you want to decouple kick-off from polling",
      "Workforce publish now returns `_links.public_run_curl` with a pre-formatted curl command — copy-paste it directly, just fill in the message text",
    ],
  },
  {
    version: "1.10.1",
    date: "2026-04-14",
    highlights: [
      "Blueprint agents ship with `recursion_limit: 100` by default (was 25). Customer-demo setup showed a 2-part research query hit recursion exhaustion at 25, returning `completed_empty` on first try. 100 is the server-side cap and clears every realistic multi-step investigation / research / content-create loop on first attempt. Applies to both Tier 1 (`af agent init --blueprint ...`) and Tier 3 workforce slots (`af workforce init --blueprint ...`)",
      "`af workforce runs get` and `runs stop` now accept `--workforce-id` as an optional flag for parity with `runs list` (the id was already accepted by the backend — this is purely an ergonomic CLI-flag fix so AI operators don't hit `cli_parse_error` when they reach for the same flag across subcommands)",
    ],
    for_ai: [
      "If you patched an older agent's recursion_limit up to dodge `completed_empty`, you no longer need to — fresh `af agent init --blueprint` + `af workforce init --blueprint` deploys now bake in 100 by default",
      "On existing agents that still exhibit `completed_empty`: `af agent update --agent-id <id> --patch --body '{\"recursion_limit\":100}' --json` raises in place without replacing anything else",
    ],
  },
  {
    version: "1.10.0",
    date: "2026-04-14",
    highlights: [
      "**Composition ladder** — AgenticFlow's workflow/agent/workforce primitives are now surfaced as a 7-rung complexity ladder. Blueprints span rungs 0-3 + 6. CompanyBlueprint gained `kind` (workflow|agent|workforce) and `complexity` (0-6) fields; `tier` remains for backward compat",
      "**`af workflow init --blueprint <id>`** — new command for rungs 0-2. Deploys deterministic multi-node workflows with auto-discovered LLM-provider connection",
      "4 new workflow blueprints: `llm-hello` (rung 0), `llm-chain` (rung 1), `summarize-url` (rung 2), `api-summary` (rung 2) — all live-verified end-to-end with real data",
      "**Bug fix — `af workforce run` with API-key auth returns a helpful error.** Backend rejects API-key auth on that path (400 `Failed to retrieve user info`); CLI now detects the specific failure and prints a clear 3-step workaround (publish + public SSE run + runs list)",
      "**Regression fix — Tier 3 workforce slot system prompts.** PDCA showed `general` / `researcher` role slots with web_search plugins sometimes didn't call tools. Tool-calling is now MANDATORY at the top of the system prompt for any slot with plugins — fires unconditionally for current-events/post-cutoff questions",
      "`af blueprints list --kind workflow|agent|workforce --complexity 0-6` + `af playbook composition-ladder` — dedicated discovery for the ladder",
      "20 total blueprints now (4 workflow + 3 agent + 13 workforce)",
      "Flag ergonomics (from PDCA): `af blueprints show` (alias for `get`), `af workflow run --body` (alias for `--input`), `af workflow run-status --run-id` (alias for `--workflow-run-id`) — fresh users reach for these variants by analogy; both now work",
    ],
    for_ai: [
      "ROUTING RULE: pick the LOWEST rung that solves the user's problem. Workflow (rung 0-2) for deterministic pipelines. Agent (rung 3) for flexible tool-picking. Workforce (rung 6) only when explicit multi-agent coordination is needed. Anti-pattern: deploying a workforce when one agent suffices",
      "Workflow blueprints need one LLM-provider connection (straico/openai/anthropic/etc.) in the workspace — `af workflow init` auto-discovers. If missing, the error tells the user exactly what connection to create",
      "Agent blueprints (rung 3) don't need any workspace-level connection. They use AgenticFlow-native models via `agenticflow/gpt-4o-mini` directly",
      "Workforce blueprints (rung 6): the 5 batteries-included ones (research-pair, content-duo, api-pipeline, fact-check-loop, parallel-research) have plugins pre-attached to every agent. The 8 vertical teams (dev-shop, etc.) need MCP clients attached post-deploy",
      "If `af workforce run` fails with 'api_key:' in the error, use the printed 3-step workaround (publish + public SSE run). This is a known backend-auth limitation",
    ],
  },
  {
    version: "1.9.0",
    date: "2026-04-14",
    highlights: [
      "5 new built-in-plugin workforce blueprints (`research-pair`, `content-duo`, `api-pipeline`, `fact-check-loop`, `parallel-research`) — each assembles AgenticFlow-native plugins (web_search, web_retrieval, api_call, agenticflow_generate_image, string_to_json) into 2-4 agent patterns. Batteries included: `af workforce init --blueprint <id>` now produces a workforce where every agent has its plugins pre-attached — no post-deploy tool-attachment step",
      "Synthesizer topology: `AgentSlot.isSynthesizer: true` triggers a fan-out → fan-in DAG (coordinator → parallel workers → synthesizer → output). `parallel-research` uses this — users now see the synthesizer's unified answer, not the coordinator's plan. Regression-tested end-to-end",
      "Tier 3 blueprints also default to `agenticflow/gpt-4o-mini` (matching Tier 1) — PDCA confirmed gemini-2.0-flash refuses tool calls on 'latest X' prompts even with explicit system-prompt rules",
      "Deprecated commands (`af pack`, `af paperclip`, `af company`) now HIDDEN from default `af --help` output — reduces first-touch cognitive load. Still work. Unhide with `AF_SHOW_DEPRECATED=1`",
      "New playbook: `af playbook ready-prompts` — 8 copy-paste user prompts for common scenarios. Hand to any AI with `af` access; it discovers + deploys via `bootstrap + blueprints list + marketplace list`",
      "16 total blueprints now: 3 Tier 1 + 13 Tier 3 (5 new batteries-included + 8 legacy vertical teams). `af blueprints list --tier 1|3 --json` filters by tier",
    ],
    for_ai: [
      "If the user asks for a 'parallel research' or 'compare X vs Y' workforce, use `af workforce init --blueprint parallel-research --json`. The topology now routes correctly: coordinator splits the question, 2 researchers work in parallel, a synthesizer merges and feeds the output node",
      "The 5 new blueprints (research-pair, content-duo, api-pipeline, fact-check-loop, parallel-research) have plugins pre-attached to every agent slot — users don't need any follow-up `af agent update --patch` to add tools. Validated via live end-to-end runs",
      "All Tier 3 blueprints default to gpt-4o-mini. Use `--model agenticflow/gemini-2.0-flash` only when you accept that the agents will sometimes refuse 'latest X' questions citing their cutoff",
      "Deprecated commands are still in the CLI but hidden from `--help`. If a user asks 'how do I do X with `af pack`', suggest `af workforce init --blueprint <id>` instead — `af pack` sunset is 2026-10-14",
    ],
  },
  {
    version: "1.8.2",
    date: "2026-04-14",
    highlights: [
      "HOTFIX: `af agent run` now detects silent-empty completion. PDCA round 2 (2026-04-14) showed the backend sometimes returns `{status: \"completed\", response: \"\"}` when the agent exhausts its recursion_limit in a tool loop — a non-interactive caller had no signal anything went wrong. Fix: reclassify as `status: \"completed_empty\"`, add a `warning` field with remediation (inspect thread messages, raise recursion_limit, or refine prompt), and exit non-zero (code 2) so `&&`-chained scripts halt",
    ],
    for_ai: [
      "When `af agent run` returns `status: \"completed_empty\"`, the response text is empty and you MUST NOT treat it as success. The `warning` field names the thread id — fetch with `af agent-threads messages --thread-id <id>` to see where the agent got stuck, then either tighten the prompt or raise the agent's recursion_limit. The exit code is 2 so bash `&&` chains halt automatically",
      "Real successes still return `status: \"completed\"` (no `_empty` suffix). Only treat `completed` as done",
    ],
  },
  {
    version: "1.8.1",
    date: "2026-04-14",
    highlights: [
      "HOTFIX: Tier 1 blueprints now default to `agenticflow/gpt-4o-mini` instead of `agenticflow/gemini-2.0-flash`. PDCA round (2 fresh subagents) showed Gemini 2.0 Flash refuses `web_search` on 'latest X' prompts citing its cutoff — even when the system prompt explicitly forbids cutoff-based refusals. gpt-4o-mini follows the system prompt, calls web_search, returns real post-cutoff URLs + dates. Override via `af agent init --model <other>`",
      "Strengthened the Tier 1 system prompt: per-plugin guidance (web_search routing, query construction, web_retrieval follow-ups, api_call specifics), explicit 'NEVER refuse from knowledge cutoff' rule, and 'call a tool FIRST, then answer' default",
      "New dedicated discovery surface: `af blueprints list [--tier 1|3] [--fields ...]` + `af blueprints get --id <slug>`. Previously blueprints were only discoverable via `agent init --help` text or `bootstrap --json > blueprints[]` — fresh users kept looking for a dedicated catalog command",
      "`af agent get` now accepts `--id <id>` as alias for `--agent-id <id>` (consistency with `marketplace get --id` and `mcp-clients get --id`), and supports `--fields <list>` for response projection",
    ],
    for_ai: [
      "The default model for Tier 1 agent init is now gpt-4o-mini. Pass `--model agenticflow/gemma-4-31b-it` or similar only when you have a specific reason — the default was chosen because it reliably follows the 'call tools first, don't refuse from cutoff' rule",
      "Use `af blueprints list --tier 1 --json` to find Tier 1 blueprints without a backend roundtrip. Prior 'scattered discovery' friction eliminated",
      "Mix-and-match ID flag patterns: `--id` works on agent get, marketplace get, marketplace try, mcp-clients get, blueprints get. `--agent-id` still the canonical on agent-specific commands. When in doubt pass both won't hurt — the CLI prefers --agent-id if both given",
    ],
  },
  {
    version: "1.8.0",
    date: "2026-04-14",
    highlights: [
      "Tier 1 blueprints — 3 new single-agent blueprints (`research-assistant`, `content-creator`, `api-helper`) that deploy via `af agent init --blueprint <id>`. Each creates ONE agent pre-wired with AgenticFlow-native plugins (web_search, web_retrieval, api_call, agenticflow_generate_image, string_to_json). Works in any workspace — no MAS Workforce feature, no external connections. Existing 8 workforce blueprints are tagged `tier: 3`",
      "`af marketplace *` — live backend catalog surfaced. `marketplace list --type agent_template|workflow_template|mas_template` browses /v1/marketplace/items (discovered undocumented endpoint in the live backend), `marketplace get --id <id>` fetches full detail with embedded template snapshot, `marketplace try --id <id>` auto-detects type and clones into your workspace. Complements blueprints (offline, version-locked); does not replace them",
      "`af templates duplicate workforce` — parity with the agent/workflow duplicate flow for MAS templates. Accepts --template-id (marketplace mas item), --template-file, or --workforce-id (latest version of a source workforce). Warns about cross-workspace agent_id references that will 400 on runs",
      "New playbook `marketplace-vs-blueprint` — decision table, command reference, cross-workspace caveats. Plus `af bootstrap --json > blueprints[]` now carries `tier` + `deploy_command` so AI operators pick the right surface without reading descriptions",
      "SDK 1.6.0 adds MarketplaceResource, AgentTemplatesResource, WorkflowTemplatesResource, MasTemplatesResource",
    ],
    for_ai: [
      "Pick the right deploy surface by `blueprint.tier`: tier 1 → `af agent init --blueprint <id>`; tier 3 → `af workforce init --blueprint <id>`. `af bootstrap --json > blueprints[]` returns both fields plus a ready `deploy_command`",
      "When the user wants something the 11 blueprints don't cover, browse the live catalog: `af marketplace list --type <kind> --search <q> --json`. Clone with `af marketplace try --id <item_id> --json` — it auto-detects agent vs workflow vs MAS",
      "MAS template clones (tier 3 marketplace items) reference source-workspace agent_ids. Check the `warnings` field on the try response and duplicate source agents separately, or the workforce will 400 on runs",
      "Tier 1 agent init is ~2 seconds and needs no workspace-ID body injection (regular agent create path). Tier 3 workforce init still needs project_id — same as v1.7",
    ],
  },
  {
    version: "1.7.1",
    date: "2026-04-14",
    highlights: [
      "HOTFIX: workforces created via `af workforce init --blueprint <id>` now actually RUN. Previously, the generated graph deployed successfully and validated with 0 errors but all agent nodes failed at runtime with `TypeError: expected string or buffer` because the trigger payload never reached them — the agent node `input.message` was omitted, defaulting to null",
      "Agent nodes in blueprint-generated graphs now include templated input: coordinator gets `message: \"{{trigger.message}}\"`, workers get `message: \"{{nodes.<coordinator>.output.last_message}}\"`, output returns the coordinator's final response. Verified via the public-endpoint runtime (workforce publish → public run URL)",
    ],
    for_ai: [
      "If you deployed a workforce via `af workforce init` on v1.7.0 and your users reported the run returns only a hardcoded output string, re-deploy on v1.7.1 — the graph structure is the same but the input wiring is now correct",
      "When hand-authoring a workforce graph via `af workforce deploy --body @file`, every agent node needs `input.message` — use `{{trigger.<field>}}` for the first agent and `{{nodes.<upstream>.output.last_message}}` for downstream agents. The MAS runtime substitutes at execution time",
    ],
  },
  {
    version: "1.7.0",
    date: "2026-04-14",
    highlights: [
      "Two new workforce blueprints — `tutor` (5 agents: Tutor Business Manager, Parent Communication Specialist, Curriculum Designer, Student Progress Tracker, Quiz & Assessment Creator) and `freelancer` (5 agents: Business Development Manager, Client Communication Agent, Project Scope Writer, Client Research Analyst, Invoice & Contract Generator). Both available via `af workforce init --blueprint tutor|freelancer`",
      "`af pack *` deprecated. The legacy pack concept is collapsed into blueprints — the 3 old packs (amazon-seller-pack, tutor-pack, freelancer-pack) are all now native workforce blueprints. `af pack *` still works (stderr warning per subcommand per session) but will be removed on 2026-10-14. Silence with AF_SILENCE_DEPRECATIONS=1 while migrating",
      "Concept consolidation: AgenticFlow now has ONE way to deploy a pre-made team — `af workforce init --blueprint <id>` — not three (pack vs blueprint vs paperclip). Reduces vocabulary from 3 nouns to 2 (blueprint, playbook)",
    ],
    for_ai: [
      "When a user asks you to set up a business on AgenticFlow, check the 8 blueprints first (dev-shop, marketing-agency, sales-team, content-studio, support-center, amazon-seller, tutor, freelancer). If there's a match, use `af workforce init --blueprint <id>`. Only fall back to `af agent create` when no blueprint fits",
      "Tutoring and freelancer businesses now have dedicated blueprints — do NOT use `af pack install tutor-pack`; use `af workforce init --blueprint tutor --name \"<name>\" --json` instead",
      "All 8 blueprints support --dry-run, --skeleton-only, --include-optional-slots, and --model as documented",
    ],
  },
  {
    version: "1.6.4",
    date: "2026-04-14",
    highlights: [
      "`af bootstrap` now surfaces a `data_fresh` boolean and `data_fresh_hint` when the backend health check fails — empty `agents`/`workforces` arrays no longer look identical to 'workspace is empty'. Also added `auth.health_error` with the underlying fetch error message",
      "`af bootstrap --strict` exits non-zero when backend health is false — use in CI to prevent downstream mutations against a degraded workspace",
      "`af workforce list --name-contains <substr> --fields id,name --json` — same client-side filter + projection as `af agent list` and `af mcp-clients list`. Closes a documentation lie where the flag was advertised but not implemented",
      "`af workforce init --blueprint --help` no longer references the deprecated `af paperclip blueprints` as the canonical list source. Points at `af bootstrap --json > blueprints[]` with inline slug names",
      "README + CONTEXT.md + the gitbook-hosted `docs/09-developers/cli/` pages updated to v1.6 surface (native workforce lead, `--patch`, MCP inspect, paperclip deprecation notice, error-envelope shape)",
    ],
    for_ai: [
      "After `af bootstrap --json`, check `data_fresh`. If false, the empty lists are UNVERIFIED — don't assume the workspace is empty. Fix network/auth before mutating",
      "In CI, run `af bootstrap --strict` instead of the bare form — non-zero exit guards the rest of the pipeline",
      "`af workforce list --fields id,name --name-contains <substr> --json` now works (was documented but broken in prior versions) — use it to find your own test workforces before bulk delete",
    ],
  },
  {
    version: "1.6.3",
    date: "2026-04-14",
    highlights: [
      "`af schema agent --field suggested_messages` now shows the real shape: `array of { title, label, action }` (object, not strings). Previously the CLI doc said 'array of strings' and the server 422'd — verified against the AgenticFlow `AgentSuggestedMessage` pydantic model in workflow_chef",
      "New agent-vs-workforce decision table added to README (top-of-page) + CONTEXT.md + `af context` invariants. A single customer-facing bot should be `af agent create` with rules in the system prompt — not a `support-center` workforce",
      "`af playbook first-touch` STEP 2 fixed: no longer references `af paperclip blueprints` (was a stale leak from the v1.6.1 playbook pass). Points at `af bootstrap > blueprints[]` instead",
    ],
    for_ai: [
      "If you need `suggested_messages` on an agent, each item is `{title: string, label: string, action: string}` — `title` shows as the button text, `action` is the message sent on click",
      "DECISION HEURISTIC: one chat endpoint → `af agent create`. Multiple agents with hand-off → `af workforce init --blueprint <id>`. When in doubt, start with agent — you can always graduate to a workforce later",
      "`af context --json` invariants now include the agent-vs-workforce choice explicitly — it used to over-rotate operators toward workforce",
    ],
  },
  {
    version: "1.6.2",
    date: "2026-04-14",
    highlights: [
      "README.md rewritten for v1.6 — leads with `af workforce init`, documents `--patch`, `af mcp-clients inspect`, schema `--field` drilldown, new env vars (AF_SILENCE_DEPRECATIONS, AF_INSECURE_TLS), and marks paperclip surface deprecated with sunset 2026-10-14. Synced to the `README.md` shown on npm",
      "CONTEXT.md rewritten for AI-agent operators — new 'The journey' section walks from orient → learn → shape → preview → build → test → iterate → ship → cleanup",
      "`af context --json` updated: invariants now surface --patch preference, MCP inspect-before-attach, and hint/details.payload recovery pattern. New `journey` + `bootstrap_sequence` arrays replace the old `af doctor` lead",
      "Env-var inventory in context now includes AF_SILENCE_DEPRECATIONS and AF_INSECURE_TLS",
    ],
    for_ai: [
      "If your onboarding stalls on Paperclip docs, pull the latest README — v1.6.2 leads with `af workforce init`, paperclip is clearly demoted with a 2026-10-14 sunset",
      "`af context --json` now returns a `journey` array with the 9-step build→ship flow the CLI is designed to support",
      "The invariants list is updated — start with `af bootstrap --json` (not `af doctor`), prefer `--patch` for iteration, inspect MCPs before attach",
    ],
  },
  {
    version: "1.6.1",
    date: "2026-04-14",
    highlights: [
      "Playbook freshness pass — three onboarding playbooks (`first-touch`, `amazon-seller`, `company-from-scratch`) now lead with `af workforce init` (v1.6 native deploy) and show the deprecated `af paperclip init` path as a secondary option with a sunset date",
      "`deploy-to-paperclip` playbook got a prominent `⚠️ DEPRECATED` header pointing at `af playbook migrate-from-paperclip` and the sunset 2026-10-14",
      "`amazon-seller` playbook expanded: shows `--include-optional-slots` to create all 5 agents, attach-MCP-per-agent recipe pointing at `mcp-client-quirks`, and smoke-run/publish commands",
      "Verified: all 6 blueprints translate cleanly through `--dry-run` (node/edge math correct). Full e2e `content-studio` deploy creates + wires + validates + tears down cleanly",
    ],
    for_ai: [
      "When `af bootstrap --json` returns workforces=0 and the user wants a team, the FIRST thing to show them is `af workforce init --blueprint <id> --dry-run --json` — the playbooks now lead with this, no longer with paperclip",
      "For Amazon Singapore sellers, run `af playbook amazon-seller` — it shows the one-command native deploy path first, with `--include-optional-slots` for the full 5-agent team",
      "`af playbook deploy-to-paperclip` now explicitly flags itself deprecated and points at `migrate-from-paperclip` — follow that path unless the user has an existing Paperclip instance",
    ],
  },
  {
    version: "1.6.0",
    date: "2026-04-14",
    highlights: [
      "`af workforce init --blueprint <slug>` now deploys a RUNNABLE TEAM by default — creates one real agent per non-optional blueprint slot, then wires them into a DAG (trigger → coordinator → worker agents → output). Previously it produced a skeleton the user had to finish manually",
      "Atomic rollback on failure: if workforce init fails at any step, every agent created so far is deleted and the workforce is removed. No orphans",
      "`--skeleton-only` preserves the v1.5 behavior for users who want to wire agents manually (e.g. re-use existing agents rather than auto-create)",
      "`--model` flag lets you pick the model for all auto-created agents (default: agenticflow/gemini-2.0-flash). `--include-optional-slots` fills every slot, not just the required ones",
      "`--dry-run` shows both the agent-create plan AND the graph shape without touching the workspace — preview the full team before committing",
    ],
    for_ai: [
      "NEW DEFAULT FLOW: `af workforce init --blueprint amazon-seller --name \"My Team\" --json` gives you a fully runnable workforce in one command. Returns {workforce_id, agents:[{slot_role, agent_id, title}], node_count, edge_count, next_steps}",
      "Each auto-created agent starts with tools:[] — attach MCP clients or tools with `af agent update --agent-id <id> --patch --body '{\"mcp_clients\":[...]}'` after init",
      "If init fails, the error details carry `rolled_back_agents` and `rolled_back_workforce` so you know what was undone. If rollback itself fails, `rollback_errors` lists what needs manual cleanup",
      "Use `--dry-run` first to preview: you'll see the model per slot, a preview of each agent's system prompt, and the estimated node/edge count — no side effects",
      "Set `--project-id` explicitly if your shell doesn't have AGENTICFLOW_PROJECT_ID — full init needs it for agent creation (server doesn't auto-inject for agent endpoints)",
    ],
  },
  {
    version: "1.5.3",
    date: "2026-04-14",
    highlights: [
      "Model preflight on `af agent create/update` — invalid model strings (typos, missing slash) fail fast BEFORE the agent gets created with a broken config. Unknown-but-plausible models warn but proceed (so new models work between CLI releases)",
      "Structured error hints on 401/403/404/409/422/429 — every common HTTP failure now carries an actionable `hint` in --json output pointing at the right recovery command (`af whoami`, `af agent list`, fetch-and-reconcile, etc.)",
      "`af agent update` emits a stderr `[info]` line naming which null-valued fields got auto-stripped. Closes the footgun where bots thought they'd cleared a field but the server never saw null. Silenced with --json (keeps stdout clean for piping)",
    ],
    for_ai: [
      "If you're iterating on an agent's system prompt with `--patch`, don't also clear optional fields by sending null — the CLI strips them and the stderr info line tells you which ones were dropped",
      "When a command fails, check the `hint` field in the error envelope before retrying — 404s point you at the matching `list` command, 422s point you at `details.payload` for field-level errors",
      "Pass only models from `af bootstrap --json > models[]` — typos fail at validation time, not at next `agent run`. If you're trying a brand-new model and hit a warning, you can proceed (CLI is conservative — warns but doesn't block)",
    ],
  },
  {
    version: "1.5.2",
    date: "2026-04-14",
    highlights: [
      "`af workforce run --trigger-data '{...}'` now auto-wraps in the server's required `{trigger_data: ...}` envelope. Previously you had to pass `{\"trigger_data\":{\"topic\":\"AI\"}}` which felt like a CLI bug. Explicit wrapping still works (pass-through)",
      "`af workforce delete` returns the consistent `agenticflow.delete.v1` envelope instead of bare `null`. Scripts now get the same shape as `af agent delete`",
      "`af mcp-clients list --name-contains <substr> --fields id,name` — same filter + projection flags as `af agent list`. Essential for workspaces with dozens of MCP clients",
      "`af mcp-clients inspect` surfaces the underlying `fetch_error` + `classification_reason` when tools can't be enumerated. Stops returning a misleading `pattern: unknown` that callers might treat as 'safe to attach'",
      "`af schema <resource> --field <name>` now resolves against top-level schema keys too (not just create.optional). Lets you drill into `schema`, `update`, `stream` subtrees — e.g. `af schema workforce --field schema --json` returns the node_shape + edge_shape + agent_node_input docs",
      "`af schema agent` clarifies that `project_id` is REQUIRED on create (server does NOT auto-inject for agents, unlike workforces). Separates the contract per resource",
    ],
    for_ai: [
      "When you hit a 422 `body.trigger_data missing` on `workforce run`, upgrade to 1.5.2 — the CLI now auto-wraps",
      "If `mcp-clients inspect` returns `classification_reason: 'fetch_failed'` or `'unauthenticated'`, DO NOT attach that client to an agent — re-auth in the web UI first",
      "Filter MCP clients with `af mcp-clients list --name-contains 'google docs' --fields id,name --json` — no more grep-piping",
      "Drill into any schema subtree: `af schema workforce --field schema --json` returns graph shape; `af schema agent --field mcp_clients --json` returns attach shape",
      "Consistent delete envelope: every `af <resource> delete` returns `{schema:'agenticflow.delete.v1', deleted:true, id, resource}` on success",
    ],
  },
  {
    version: "1.5.1",
    date: "2026-04-14",
    highlights: [
      "CLI unsets inherited NODE_TLS_REJECT_UNAUTHORIZED=0 at startup — fixes the noisy TLS warning that leaked to every invocation AND restores certificate verification for the CLI's HTTPS calls. Opt back in with AF_INSECURE_TLS=1 if you're running a local dev backend with a self-signed cert",
      "`af agent list --name-contains <substr>` — client-side case-insensitive name filter. Stop grep-piping in busy workspaces",
      "`af schema <resource> --field <name>` — drill into a single field's documented shape (useful for nested fields like mcp_clients, response_format, task_management_config)",
      "`af schema agent` now documents the 12 previously-undocumented optional fields (mcp_clients, code_execution_tool_config, response_format, knowledge, skills_config, etc.) with shape hints, plus the `update` block + null_rejected_fields list (matches what `af agent update --patch` auto-strips)",
      "`af schema workforce` — new schema entry explaining workforce create + bulk PUT /schema shape. Covers node types, edge connection_type enum (next_step | condition | ai_condition), and the agent_id requirement on type='agent' nodes",
      "`af bootstrap --json` commands cheat-sheet now surfaces delete_agent, delete_workforce, list_agents_filtered, and get_schema_field — closes the 'how do I clean up' discoverability gap",
    ],
    for_ai: [
      "Expected journey for a fresh agent operator:  (1) af whoami  →  (2) af bootstrap --json  →  (3) af playbook first-touch (or migrate-from-paperclip if coming from Paperclip)  →  (4) af schema <resource> --field <name> for any unclear payload shape  →  (5) build with --dry-run, then live  →  (6) cleanup with af <resource> delete",
      "Use `af agent list --name-contains <substr> --fields id,name --json` to find your own test agents in a populated workspace before bulk delete",
      "`af schema agent --field mcp_clients --json` returns the documented attach-shape with run_behavior + per-tool allow map — no more guessing",
      "If you hit TLS cert errors against a self-signed backend, set AF_INSECURE_TLS=1 (do NOT set NODE_TLS_REJECT_UNAUTHORIZED directly — CLI now unsets it at startup)",
    ],
  },
  {
    version: "1.5.0",
    date: "2026-04-14",
    highlights: [
      "`af workforce *` — new AgenticFlow-native multi-agent deploy target. Full CRUD + schema bulk-PUT + SSE run + versions (publish/restore) + public key generation",
      "`af workforce init --blueprint <slug>` — deploys any existing company blueprint natively as a workforce DAG (no Paperclip needed)",
      "`af bootstrap --json` now includes a `workforces` array and highlights native deploy commands (`run_workforce`, `publish_workforce`, `update_agent_patch`)",
      "`af paperclip *` deprecated with a one-line stderr warning per subcommand per session. Silence with `AF_SILENCE_DEPRECATIONS=1`. Sunset: 2026-10-14",
      "New playbook `migrate-from-paperclip` maps every `af paperclip X` command to its `af workforce Y` equivalent",
      "SDK `WorkforcesResource` exposes all ~30 `mas_workforce` endpoints with versions + public sub-resources",
    ],
    for_ai: [
      "NEW DEPLOY FLOW: for a multi-agent team, prefer `af workforce init --blueprint <slug> --json` over `af paperclip init`. It returns `{workforce_id, next_steps}` with the exact follow-up commands",
      "Use `af workforce schema --workforce-id <id> --json` to read the full graph, then `af workforce deploy --workforce-id <id> --body @file --json` to atomically replace it (PUT /schema)",
      "Use `af workforce run --workforce-id <id> --trigger-data '{...}'` — streams SSE events as NDJSON lines",
      "Use `af workforce publish --workforce-id <id>` to generate a public key + URL for iframe embed",
      "When scripting against legacy Paperclip commands, set `AF_SILENCE_DEPRECATIONS=1` while you migrate — but migrate by 2026-10-14",
      "Blueprints in bootstrap output now carry `native_target: 'workforce'` — use that as the source of truth for intended deploy target",
    ],
  },
  {
    version: "1.4.0",
    date: "2026-04-14",
    highlights: [
      "`af agent update --patch` — partial update (fetch → merge → PUT); pass only the fields you want to change",
      "`af agent update` now auto-strips nulls on fields the backend rejects when null (knowledge, recursion_limit, task_management_config, etc.), so `af agent get | af agent update --body @-` round-trips cleanly",
      "HTTP errors now surface `status_code`, `request_id`, and the full server response `payload` under `details` in `af ... --json` output — no more opaque `500 An unexpected error occurred`",
      "`af mcp-clients inspect --id <id>` — diagnose an MCP client's tool-schema pattern (Pipedream vs Composio) and flag known quirks before attaching",
      "`af mcp-clients list --verify-auth` — reconcile `is_authenticated` discrepancies by calling get() per row",
      "`af mcp-clients get --id <id>` alias (matches the `id` field from list output; `--client-id` still works)",
      "New playbook `mcp-client-quirks` documents the Pipedream 2-phase configure→execute failure mode and Composio as the preferred alternative for parametric writes",
      "`af company diff <file>` (from Phase 7) for field-level comparison between a local export and the live workspace",
      "`af company import --merge <file>` (from Phase 8) with `--conflict-strategy local|remote|skip` for safe merge imports",
    ],
    for_ai: [
      "Prefer `af agent update --agent-id <id> --patch --body '{\"system_prompt\":\"...\"}'` over full-body PUT — lets you omit fields you don't want to change and avoids the null-rejection 422s",
      "If an API call fails with 422/500, re-read the structured `details.payload` in the CLI error output — it carries the server's original response and usually names the offending field",
      "Before attaching an MCP client to an agent, run `af mcp-clients inspect --id <id> --json`. If `pattern == \"pipedream\"` and `write_capable_tools` is non-empty, writes will likely get stuck in a configure-only loop; switch to a Composio-backed client",
      "Available MCP tool patterns: `pipedream` (single `instruction: string` arg, 2-phase), `composio` (structured schemas, reliable writes), `mixed`, or `unknown`",
      "`af company diff <file> --json` exits 0 in sync / 1 on differences; use for drift detection before import",
    ],
  },
  {
    version: "1.3.0",
    date: "2026-04-04",
    highlights: [
      "Gemma 4 31B and 26B models now available (agenticflow/gemma-4-31b-it)",
      "Amazon Seller Pack v3: 5-agent company blueprint with 8 skills + 4 data workflows",
      "`af paperclip init --blueprint amazon-seller` deploys a full seller team in one command",
      "`af bootstrap --json` — single command returns auth, agents, schemas, commands",
      "`af agent scaffold` — generate valid create payloads from schema",
      "`af agent run` — non-streaming task execution, returns structured JSON with thread_id",
      "Non-interactive `af login` (works with env vars, no TTY needed)",
      "Gateway returns actual response text + thread_id in webhook responses",
      "Paperclip heartbeat spam fix (intervalSec=0 by default)",
      "Thread reuse per issue (same task = same conversation)",
      "12 playbooks including AI-executable company-from-scratch and amazon-seller",
      "6 company blueprints: dev-shop, marketing-agency, sales-team, content-studio, support-center, amazon-seller",
    ],
    for_ai: [
      "Run `af bootstrap --json` to get auth status, agent list, schemas, and commands in ONE call",
      "Use `af agent run --agent-id <id> --message <msg> --json` for non-streaming (returns { response, thread_id })",
      "Use `af schema <resource> --json` to learn payload formats before constructing them",
      "Use `--fields id,name,model` on list commands to save 96% of context window",
      "Use `--dry-run` on create commands to validate without side effects",
      "Available models: gemma-4-31b-it, gemma-4-26b-a4b-it, gemini-2.0-flash, gpt-4o-mini, deepseek-v3.2, qwen-3.5-flash",
      "To deploy a Paperclip company: `af paperclip init --blueprint <id> --json` then `af paperclip connect`",
      "Blueprints: dev-shop, marketing-agency, sales-team, content-studio, support-center, amazon-seller",
    ],
  },
  {
    version: "1.2.0",
    date: "2026-04-02",
    highlights: [
      "Paperclip integration: deploy AF agents to Paperclip companies",
      "Webhook gateway: receive tasks from Paperclip, Linear, or any webhook",
      "AI-agent UX: context, schema, --fields, --dry-run",
      "10 playbooks for onboarding and deployment",
    ],
    for_ai: [
      "Use `af context --json` for bootstrap guide",
      "Use `af playbook <topic>` for step-by-step execution guides",
    ],
  },
  {
    version: "1.1.0",
    date: "2026-03-31",
    highlights: [
      "Initial Paperclip deploy command",
      "Gateway with paperclip and webhook channels",
      "CONTEXT.md skill file for AI agents",
    ],
    for_ai: [
      "Run `af --help` to discover all commands",
    ],
  },
];

export function getLatestChangelog(): ChangelogEntry {
  return CHANGELOG[0];
}

export function getChangelogSince(version: string): ChangelogEntry[] {
  const idx = CHANGELOG.findIndex((e) => e.version === version);
  if (idx <= 0) return [CHANGELOG[0]];
  return CHANGELOG.slice(0, idx);
}
