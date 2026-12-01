import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createGatewayHandler } from "../src/cli/gateway/server.js";
import type { ChannelConnector, InboundTask } from "../src/cli/gateway/connector.js";

const config = { port: 3000, afBaseUrl: "https://api.example.test", afApiKey: "fake-key", verbose: false };
let task: InboundTask;
let posted: string[];
let requests: { url: string; body?: Record<string, any> }[];
let reply: (url: string) => Response;
beforeEach(() => {
  task = { afAgentId: "agent-1", message: "Hello", label: "test", replyContext: {} };
  posted = []; requests = [];
  reply = () => new Response('0:"Current answer"\nd:{"finishReason":"stop"}\n');
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    requests.push({ url: String(url), body: options.body ? JSON.parse(String(options.body)) : undefined });
    return reply(String(url));
  });
});
afterEach(() => vi.unstubAllGlobals());

async function invoke() {
  const connector: ChannelConnector = {
    name: "test",
    async parseWebhook() { return task; },
    async postResult(_task, text) { posted.push(text); },
  };
  const handler = createGatewayHandler(config, [connector]);
  return handler(new Request("https://gateway.example.test/webhook/test", { method: "POST", body: "{}" }));
}

it("generates conversation and message IDs without a global crypto object on Node 18", async () => {
  vi.stubGlobal("crypto", undefined);
  const response = await invoke();
  expect(response.status).toBe(200);
  const body = requests[0]?.body;
  expect(body?.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(body?.messages).toEqual([{ id: expect.stringMatching(/^[0-9a-f-]{36}$/), role: "user", content: "Hello" }]);
  expect(posted).toEqual(["Current answer"]);
});

it("includes a message ID and preserves explicit thread and stream URL overrides", async () => {
  task.threadId = "00000000-0000-4000-8000-000000000001";
  task.afStreamUrl = "https://custom.example.test/runtime";
  const response = await invoke();
  expect(response.status).toBe(200);
  expect(requests[0].url).toBe(task.afStreamUrl);
  expect(requests[0].body?.id).toBe(task.threadId);
  expect(requests[0].body?.messages[0].id).toMatch(/^[0-9a-f-]{36}$/);
});

it.each([
  '0:"Partial answer"\n3:"Provider failed"\nd:{"finishReason":"error"}\n',
  '0:"Partial answer"\nd:{"finishReason":"error"}\n',
  '0:"Partial answer"\nd:{"finishReason":"length"}\n',
  '0:"Partial answer"\n',
])("does not publish partial or failed stream output: %s", async stream => {
  reply = () => new Response(stream);
  const response = await invoke();
  expect(response.status).toBe(502);
  expect(await response.json()).toHaveProperty("error");
  expect(posted).toEqual([]);
  expect(requests).toHaveLength(1);
});

it("does not publish a previous conversation answer after an empty run", async () => {
  reply = url => url.endsWith("/stream") ? new Response("") : Response.json({ messages: [{ role: "assistant", content: "Old answer" }] });
  const response = await invoke();
  expect(response.status).toBe(502);
  expect(posted).toEqual([]);
});

it("surfaces failed history reads instead of reporting an empty completed run", async () => {
  reply = url => url.endsWith("/stream") ? new Response("") : Response.json({ detail: "expired credentials" }, { status: 401 });
  const response = await invoke();
  expect(response.status).toBe(502);
  expect((await response.json()).error).toContain("401");
  expect(posted).toEqual([]);
});

it("accepts fallback history only when the answer follows this run's user message", async () => {
  reply = url => url.endsWith("/stream") ? new Response("") : Response.json({ messages: [
    { role: "assistant", content: "Old answer" },
    { id: requests[0].body?.messages[0].id, role: "user", content: "Hello" },
    { role: "assistant", content: "Current answer" },
  ] });
  const response = await invoke();
  expect(response.status).toBe(200);
  expect(posted).toEqual(["Current answer"]);
});

it.each(["pending", "queued", "running", "processing", "in_progress", undefined])("does not publish provisional text while a Gateway tool is %s", async status => {
  const toolResult = status === undefined ? "" : `a:${JSON.stringify({ toolCallId: "tool-1", result: { status, job_id: "job-1" } })}\n`;
  reply = () => new Response('0:"Searching..."\n9:{"toolCallId":"tool-1","toolName":"pixelml_search"}\n' + toolResult + 'd:{"finishReason":"stop"}\n');
  const response = await invoke();
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({ status: "pending", thread_id: requests[0].body?.id, message_id: requests[0].body?.messages[0].id });
  expect(posted).toEqual([]);
  expect(requests).toHaveLength(1);
});

it("publishes the final answer when the Gateway tool result is complete", async () => {
  reply = () => new Response('9:{"toolCallId":"tool-1","toolName":"pixelml_search"}\na:{"toolCallId":"tool-1","result":{"status":"success"}}\n0:"Final answer"\nd:{"finishReason":"stop"}\n');
  const response = await invoke();
  expect(response.status).toBe(200);
  expect(posted).toEqual(["Final answer"]);
});
