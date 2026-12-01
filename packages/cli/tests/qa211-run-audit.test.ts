import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsResource } from "@pixelml/agenticflow-sdk";
import { createProgram } from "../src/cli/main.js";

class CliExit extends Error {
  constructor(readonly status: number) { super(`CLI exit ${status}`); }
}

describe("QA211 run command regressions", () => {
  let output: Record<string, unknown>[];
  let lines: string[];
  let argv: string[];
  let originalExitCode: typeof process.exitCode;
  let requests: Array<{ method: string; url: string }>;

  beforeEach(() => {
    output = [];
    lines = [];
    requests = [];
    argv = process.argv;
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    process.argv = ["node", "agenticflow", "--json"];
    vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      lines.push(String(value));
      try { output.push(JSON.parse(String(value))); } catch { /* non-JSON output */ }
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((status) => {
      throw new CliExit(Number(status ?? 0));
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ method: options?.method ?? "GET", url: String(url) });
      return Response.json({ detail: "Unexpected request" }, { status: 400 });
    }));
  });

  afterEach(() => {
    process.argv = argv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function cli(args: string[]) {
    let status = 0;
    try {
      await createProgram().exitOverride().parseAsync([
        "--api-key", "qa-fake-key", "--workspace-id", "qa-workspace", "--project-id", "qa-project", "--json", ...args,
      ], { from: "user" });
    } catch (error) {
      if (!(error instanceof CliExit)) throw error;
      status = error.status;
    }
    return status || Number(process.exitCode ?? 0);
  }

  it.each([
    ["--timeout", "abc"], ["--timeout", "0"], ["--timeout", "1s"],
    ["--poll-interval", "abc"], ["--poll-interval", "0"], ["--poll-interval", "-1"],
  ])("workflow run rejects %s=%s before creating a run", async (flag, value) => {
    expect(await cli(["workflow", "run", "--workflow-id", "w", "--wait", flag, value])).not.toBe(0);
    expect(requests).toEqual([]);
    expect(output[0]).toMatchObject({ code: "invalid_option_value" });
  });

  it.each([
    ["--timeout", "abc"], ["--timeout", "1s"],
    ["--poll-interval", "abc"], ["--poll-interval", "0"], ["--poll-interval", "-1"],
  ])("agent run rejects %s=%s before sending a message", async (flag, value) => {
    expect(await cli(["agent", "run", "--agent-id", "a", "--message", "hi", flag, value])).not.toBe(0);
    expect(requests).toEqual([]);
    expect(output[0]).toMatchObject({ code: "invalid_option_value" });
  });

  it.each([false, true])("missing workflow connection never prompts or repairs in JSON mode (opt-in=%s)", async optIn => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ method: options?.method ?? "GET", url: String(url) });
      return Response.json({ detail: "Connection 11111111-1111-1111-1111-111111111111 not found" }, { status: 400 });
    }));
    expect(await cli(["workflow", "run", "--workflow-id", "w", ...(optIn ? ["--auto-fix-connections"] : [])])).not.toBe(0);
    expect(requests).toHaveLength(1);
    expect(output[0]).toMatchObject({ code: "missing_connection" });
  });

  it.each([
    ['d:{"finishReason":"stop"}\n', "completed", true],
    ['d:{"finishReason":"length"}\n', "truncated", false],
    ['3:{"error":"provider failed"}\nd:{"finishReason":"stop"}\n', "failed", false],
    ['d:{"finishReason":"error"}\n', "failed", false],
    ['9:{"toolCallId":"tool-1","toolName":"pixelml_search","args":{}}\nd:{"finishReason":"tool-calls"}\n', "pending", false],
    ["", "failed", false],
  ])("agent stream preserves partial text and reports terminal %s", async (ending, status, success) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      '2:[{"type":"thread_info","data":{"thread_id":"thread-1","user_message_id":"message-1"}}]\n0:"partial text"\n' + ending,
    )));
    const exit = await cli(["agent", "stream", "--agent-id", "a", "--body", '{"messages":[{"role":"user","content":"hi"}]}']);
    expect(output[0]).toMatchObject({ status, response: "partial text", thread_id: "thread-1", message_id: "message-1" });
    expect(exit === 0).toBe(success);
  });

  it.each([false, true])("run-status preserves failure diagnostics and exits nonzero (compact=%s)", async compact => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      id: "run-1", workflow_id: "w", status: "failed", error: "provider unavailable", state: { nodes_state: [] },
    })));
    expect(await cli(["workflow", "run-status", "--run-id", "run-1", ...(compact ? ["--compact"] : [])])).not.toBe(0);
    expect(output[0]).toMatchObject({ id: "run-1", status: "failed", error: "provider unavailable" });
  });

  it("run-status preserves pending state without posting another run", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({ method: options?.method ?? "GET", url: String(url) });
      return Response.json({ id: "run-1", workflow_id: "w", status: "pending", state: { nodes_state: [] } });
    }));
    await cli(["workflow", "run-status", "--run-id", "run-1", "--compact"]);
    expect(output[0]).toMatchObject({ id: "run-1", status: "pending" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
  });

  it("classifies backend workforce API-key user lookup rejection after SDK errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      detail: "Failed to retrieve user info for user_id: api_key:qa",
    }, { status: 400 })));
    expect(await cli(["workforce", "run", "--workforce-id", "w"])).not.toBe(0);
    expect(output[0]).toMatchObject({ code: "workforce_run_api_key_unsupported", details: { status_code: 400 } });
  });

  it("workforce run emits SSE data as JSON lines, excluding metadata and flushing the last event", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'event: progress\nid: 4\ndata: {"status":"running"}\n\nevent: done\ndata: {"status":"success"}',
      { headers: { "Content-Type": "text/event-stream" } },
    )));
    expect(await cli(["workforce", "run", "--workforce-id", "w"])).toBe(0);
    expect(lines.map(line => JSON.parse(line))).toEqual([{ status: "running" }, { status: "success" }]);
  });

  it("workforce run assembles multiline SSE data before emitting JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'data: {\ndata: "status":"success"\ndata: }\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    )));
    expect(await cli(["workforce", "run", "--workforce-id", "w"])).toBe(0);
    expect(lines.map(line => JSON.parse(line))).toEqual([{ status: "success" }]);
  });

  it("workforce run exits nonzero when an HTTP-200 SSE stream reports an error event", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'event: error\ndata: {"message":"provider unavailable"}\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    )));
    expect(await cli(["workforce", "run", "--workforce-id", "w"])).not.toBe(0);
    expect(output[0]).toMatchObject({ message: "provider unavailable" });
  });

  it("rejects resume message ID without its original thread before network", async () => {
    expect(await cli(["agent", "run", "--agent-id", "a", "--message", "hi", "--message-id", "previous-message"])).not.toBe(0);
    expect(requests).toEqual([]);
  });

  it.each(["pending", "truncated"])("agent run never reports exit success for SDK %s", async status => {
    vi.spyOn(AgentsResource.prototype, "run").mockResolvedValue({
      response: "partial response", threadId: "12345678-1234-1234-1234-123456789abc", messageId: "m-1", status,
      finishReason: status === "truncated" ? "length" : undefined,
      toolCalls: status === "pending" ? ["pixelml_search"] : [],
    });
    expect(await cli(["agent", "run", "--agent-id", "a", "--message", "hi"])).not.toBe(0);
    expect(JSON.stringify(output)).toContain("12345678-1234-1234-1234-123456789abc");
    expect(JSON.stringify(output)).toContain("m-1");
    if (status === "truncated") expect(output[0]?.details).toMatchObject({ finish_reason: "length" });
  });

  it.each(["abc", "0", "-1", "1s"])("tools try rejects timeout %s before creating a paid job", async timeout => {
    expect(await cli(["pixelml", "tools", "try", "--connection", "c", "--model", "pixelml.search", "--params", "{}", "--timeout", timeout])).not.toBe(0);
    expect(requests).toEqual([]);
    expect(output[0]).toMatchObject({ code: "invalid_option_value" });
  });

  it.each(["success", "failed", "pending"])("tools try keeps run identity and correctly reports %s exit status", async status => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const method = options?.method ?? "GET";
      requests.push({ method, url: String(url) });
      if (path.endsWith("/resolve_schema")) return Response.json({ model: "pixelml.search", schema_hash: "qa-hash", input_schema: { type: "object", properties: { parameters: { type: "object" } } }, output_schema: { type: "object" } });
      if (path.endsWith("/workflows") && method === "GET") return Response.json([]);
      if (path.endsWith("/workflows") && method === "POST") return Response.json({ id: "scratch-1" });
      if (path === "/v1/workflow_runs/" && method === "POST") return Response.json({ id: "run-1", status: "queued" });
      if (path === "/v1/workflow_runs/run-1") return Response.json({ id: "run-1", status, error: status === "failed" ? "provider unavailable" : null, state: { nodes_state: [] } });
      return Response.json({ detail: `Unexpected ${method} ${path}` }, { status: 400 });
    }));
    const result = cli(["pixelml", "tools", "try", "--connection", "c", "--model", "pixelml.search", "--params", "{}", "--timeout", "1"]);
    await vi.advanceTimersByTimeAsync(3000);
    const exit = await result;
    expect(output[0]).toMatchObject({ status, workflow_id: "scratch-1", run_id: "run-1" });
    expect(exit === 0).toBe(status === "success");
    if (status === "failed") expect(output[0]?.error).toBe("provider unavailable");
    expect(requests.filter(request => request.method === "POST" && new URL(request.url).pathname === "/v1/workflow_runs/")).toHaveLength(1);
  });

  it.each([401, 503, "network"])("tools try preserves the started job after polling %s", async failure => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const method = options?.method ?? "GET";
      requests.push({ method, url: String(url) });
      if (path.endsWith("/resolve_schema")) return Response.json({ model: "pixelml.search", schema_hash: "qa-hash", input_schema: { type: "object", properties: { parameters: { type: "object" } } }, output_schema: { type: "object" } });
      if (path.endsWith("/workflows") && method === "GET") return Response.json([]);
      if (path.endsWith("/workflows") && method === "POST") return Response.json({ id: "scratch-1" });
      if (path === "/v1/workflow_runs/" && method === "POST") return Response.json({ id: "run-started", status: "queued" });
      if (path === "/v1/workflow_runs/run-started") {
        if (failure === "network") throw new TypeError("connection reset");
        return Response.json({ detail: "QA poll failed" }, { status: failure });
      }
      return Response.json({ detail: `Unexpected ${method} ${path}` }, { status: 400 });
    }));
    const result = cli(["pixelml", "tools", "try", "--connection", "c", "--model", "pixelml.search", "--params", "{}", "--timeout", "1"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).not.toBe(0);
    expect(output[0]?.details).toMatchObject({ workflow_id: "scratch-1", run_id: "run-started" });
    expect(output[0]?.hint).toContain("workflow run-status --run-id run-started");
    expect(requests.filter(request => request.method === "POST" && new URL(request.url).pathname === "/v1/workflow_runs/")).toHaveLength(1);
  });

  it("tools try never overwrites an existing same-name workflow", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const method = options?.method ?? "GET";
      requests.push({ method, url: String(url) });
      if (path.endsWith("/resolve_schema")) return Response.json({ model: "pixelml.search", schema_hash: "qa-hash", input_schema: { type: "object", properties: { parameters: { type: "object" } } }, output_schema: { type: "object" } });
      if (path.endsWith("/workflows") && method === "GET") return Response.json([{ id: "user-workflow", name: "pixelml try · pixelml.search", description: "User production workflow" }]);
      if (path.endsWith("/workflows") && method === "POST") return Response.json({ id: "fresh-scratch" });
      if (path.endsWith("/user-workflow") && method === "PUT") return Response.json({ id: "user-workflow" });
      if (path === "/v1/workflow_runs/" && method === "POST") return Response.json({ id: "run-1", status: "queued" });
      if (path === "/v1/workflow_runs/run-1") return Response.json({ id: "run-1", status: "success", state: { nodes_state: [] } });
      return Response.json({ detail: `Unexpected ${method} ${path}` }, { status: 400 });
    }));
    const result = cli(["pixelml", "tools", "try", "--connection", "c", "--model", "pixelml.search", "--params", "{}", "--timeout", "1"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBe(0);
    expect(requests.some(request => request.method === "PUT")).toBe(false);
    expect(output[0]).toMatchObject({ workflow_id: "fresh-scratch", run_id: "run-1" });
  });
});
