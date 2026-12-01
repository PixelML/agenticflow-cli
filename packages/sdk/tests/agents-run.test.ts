import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgenticFlowSDK } from "../src/core.js";
import { AgentsResource } from "../src/resources/agents.js";

const ids = { threadId: "thread-qa", messageId: "message-qa" };
const streamResponse = (text: string) => new Response(text, { headers: { "content-type": "text/plain" } });
let requests: { path: string; body: any }[];
let streamBody: string;
let pollStatus: number;
let history: { messages: { id: string; role: string; content: string }[] };
let agents: AgentsResource;
beforeEach(() => {
  vi.useFakeTimers();
  requests = []; pollStatus = 200; streamBody = '';
  history = { messages: [{ id: "old", role: "assistant", content: "Previous answer" }] };
  agents = new AgentsResource(new AgenticFlowSDK({ apiKey: "fake", baseUrl: "https://qa.invalid/" }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (path.endsWith('/stream')) return streamResponse(streamBody);
    if (pollStatus !== 200) return Response.json({ detail: "unauthorized" }, { status: pollStatus });
    return Response.json(path.endsWith('/messages') ? history : { status: "processed" });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const run = () => agents.run("agent-qa", { ...ids, message: "Hello", timeoutMs: 25, pollIntervalMs: 5 });

describe("agent run outcome and resume safety", () => {
  it("preserves partial text but reports an explicit stream error as failed", async () => {
    streamBody = '0:"Partial answer"\n3:"Provider failed"\nd:{"finishReason":"error"}\n';
    expect(await run()).toMatchObject({ response: "Partial answer", status: "failed", error: "Provider failed" });
  });
  it("reports token-limit truncation instead of completed", async () => {
    streamBody = '0:"Partial answer"\nd:{"finishReason":"length"}\n';
    expect(await run()).toMatchObject({ response: "Partial answer", status: "truncated", finishReason: "length" });
  });
  it.each([401, 403, 500])("preserves HTTP %s during fallback polling", async status => {
    pollStatus = status;
    const result = run();
    const settled = result.then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    await vi.advanceTimersByTimeAsync(100);
    expect((await settled).error).toMatchObject({ statusCode: status });
  });
  it("does not report an earlier turn's assistant message as this run's response", async () => {
    const result = run();
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toMatchObject({ status: "timeout", response: "" });
  });
  it("returns the assistant reply following this run's message when polling", async () => {
    history.messages.push({ id: ids.messageId, role: "user", content: "Hello" }, { id: "answer", role: "assistant", content: "Current answer" });
    expect(await run()).toMatchObject({ status: "completed", response: "Current answer" });
  });
  it("returns pending Gateway jobs without resending paid work by default", async () => {
    streamBody = '9:{"toolCallId":"tool-1","toolName":"pixelml_search","args":{}}\na:{"toolCallId":"tool-1","result":{"status":"pending","job_id":"job-1"}}\nd:{"finishReason":"tool-calls"}\n';
    const result = run();
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toMatchObject({ ...ids, status: "pending", resumes: 0 });
    expect(requests.filter(r => r.path.endsWith('/stream'))).toHaveLength(1);
  });
  it("does not treat provisional text before a pending tool result as completed", async () => {
    streamBody = '0:"Searching..."\n9:{"toolCallId":"tool-1","toolName":"pixelml_search","args":{}}\na:{"toolCallId":"tool-1","result":{"status":"pending"}}\nd:{"finishReason":"tool-calls"}\n';
    expect(await run()).toMatchObject({ status: "pending", response: "Searching..." });
  });
  it("requires the original thread when resuming with a message id", async () => {
    await expect(agents.run("agent-qa", { message: "Hello", messageId: "resume", timeoutMs: 10 })).rejects.toThrow(/threadId/);
    expect(requests).toHaveLength(0);
  });
});

it("an explicitly requested resume keeps the original message and resolved thread", async () => {
  let attempt = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
    attempt++;
    return streamResponse(attempt === 1
      ? '2:[{"type":"thread_info","data":{"thread_id":"resolved-thread"}}]\n9:{"toolCallId":"tool-1","toolName":"pixelml_search","args":{}}\na:{"toolCallId":"tool-1","result":{"status":"pending"}}\n'
      : '0:"Done"\nd:{"finishReason":"stop"}\n');
  });
  const result = agents.run("agent-qa", { ...ids, message: "Hello", maxResumes: 1, timeoutMs: 20_000 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await result).toMatchObject({ status: "completed", response: "Done", threadId: "resolved-thread", messageId: ids.messageId, resumes: 1 });
  expect(requests.map(r => r.body)).toEqual([
    { id: ids.threadId, messages: [{ id: ids.messageId, role: "user", content: "Hello" }] },
    { id: "resolved-thread", messages: [{ id: ids.messageId, role: "user", content: "Hello" }] },
  ]);
});

it("does not resend once the deadline expires during resume backoff", async () => {
  streamBody = '9:{"toolCallId":"tool-1","toolName":"pixelml_search","args":{}}\n';
  const result = agents.run("agent-qa", { ...ids, message: "Hello", maxResumes: 1, timeoutMs: 25 });
  await vi.advanceTimersByTimeAsync(100);
  expect(await result).toMatchObject({ status: "timeout", resumes: 0 });
  expect(requests).toHaveLength(1);
});

it.each([
  { timeoutMs: 0 }, { timeoutMs: Number.NaN }, { pollIntervalMs: -1 }, { maxResumes: -1 }, { maxResumes: 0.5 },
])("rejects invalid timing options before sending work: %j", async invalid => {
  await expect(agents.run("agent-qa", { message: "Hello", ...invalid })).rejects.toThrow(/positive|non-negative/);
  expect(requests).toHaveLength(0);
});

it("reports text-only EOF as incomplete rather than completed", async () => {
  streamBody = '0:"Partial answer"\n';
  expect(await run()).toMatchObject({ status: "failed", response: "Partial answer", error: expect.stringMatching(/completion|finish/i) });
});

it("preserves received text and the resolved thread when the body times out", async () => {
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('2:[{"type":"thread_info","data":{"thread_id":"server-thread"}}]\n0:"Partial answer"\n'));
    },
  })));
  const outcome = run().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
  await vi.advanceTimersByTimeAsync(100);
  expect((await outcome).value).toMatchObject({ status: "timeout", threadId: "server-thread", messageId: ids.messageId, response: "Partial answer" });
});

it("preserves generated IDs when response headers time out", async () => {
  let sent: any;
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
  });
  const outcome = agents.run("agent-qa", { message: "Hello", timeoutMs: 25 }).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
  await vi.advanceTimersByTimeAsync(100);
  expect((await outcome).value).toMatchObject({ status: "timeout", threadId: sent.id, messageId: sent.messages[0].id, response: "" });
});

it("returns the final assistant response in the current turn, excluding later turns", async () => {
  history.messages.push(
    { id: ids.messageId, role: "user", content: "Hello" },
    { id: "preamble", role: "assistant", content: "Let me search" },
    { id: "tool-result", role: "tool", content: "Found something" },
    { id: "answer", role: "assistant", content: "Current final answer" },
    { id: "later-user", role: "user", content: "Another question" },
    { id: "later-answer", role: "assistant", content: "Another answer" },
  );
  expect(await run()).toMatchObject({ status: "completed", response: "Current final answer" });
});

it("generates message IDs without the optional global Web Crypto API", async () => {
  vi.stubGlobal("crypto", undefined);
  streamBody = '0:"Done"\nd:{"finishReason":"stop"}\n';
  const result = await agents.run("agent-qa", { message: "Hello", timeoutMs: 25 });
  expect(result.status).toBe("completed");
  expect(result.threadId).toMatch(/^[0-9a-f-]{36}$/);
  expect(result.messageId).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[0]!.body.id).toBe(result.threadId);
  expect(requests[0]!.body.messages[0].id).toBe(result.messageId);
});

it("fills IDs for direct streaming without global Web Crypto", async () => {
  vi.stubGlobal("crypto", undefined);
  streamBody = '0:"Done"\nd:{"finishReason":"stop"}\n';
  const stream = await agents.stream("agent-qa", { messages: [{ role: "user", content: "Hello" }] });
  expect(await stream.text()).toBe("Done");
  expect(requests[0]!.body.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[0]!.body.messages[0].id).toMatch(/^[0-9a-f-]{36}$/);
});
