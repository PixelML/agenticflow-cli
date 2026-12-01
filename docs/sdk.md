# AgenticFlow TypeScript SDK

`@pixelml/agenticflow-sdk` is the typed JavaScript/TypeScript client for the
AgenticFlow API. It is a separate npm package from the CLI.

## Install

```bash
npm install @pixelml/agenticflow-sdk
```

Node.js 18 or newer is required.

## Quick start

```typescript
import { createClient } from "@pixelml/agenticflow-sdk";

const client = createClient({
  apiKey: process.env.AGENTICFLOW_API_KEY,
  workspaceId: process.env.AGENTICFLOW_WORKSPACE_ID,
  projectId: process.env.AGENTICFLOW_PROJECT_ID,
  baseUrl: process.env.AGENTICFLOW_BASE_URL,
});

const agents = await client.agents.list();
const workflow = await client.workflows.get("workflow-id");
```

If `apiKey` is omitted, the SDK reads `AGENTICFLOW_API_KEY`. Pass an explicit key
for CLI configuration precedence or multi-tenant processes.

## Resources

The client exposes typed resource objects for agents, workflows, connections,
node types, PixelML tools, uploads, agent threads, knowledge, databases, MCP
clients, triggers, workforces, marketplace packages and templates. Resource
methods return the parsed response data.

For endpoints without a typed helper, use the low-level client:

```typescript
const response = await client.sdk.get("/v1/health");
const result = await client.sdk.post("/v1/custom", {
  json: { key: "value" },
});
```

## Errors and timeouts

Non-2xx responses throw structured SDK errors such as `AuthenticationError`,
`NotFoundError`, `RateLimitError` and `ServerError`. Configure request deadlines
with `timeout` on `createClient` and inspect the error's status, payload and
request ID when available.

The full package reference and streaming examples are in
`packages/sdk/README.md`.
