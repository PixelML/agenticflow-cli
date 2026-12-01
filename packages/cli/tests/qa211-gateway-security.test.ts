import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { assertSafeCallbackUrl, createPinnedLookup, isPrivateAddress, postJsonToSafeCallback } from "../src/cli/gateway/url-safety.js";
import { WebhookConnector } from "../src/cli/gateway/connectors/webhook.js";
import { AGENT_COMMENT_MARKER, LinearConnector } from "../src/cli/gateway/connectors/linear.js";
import { PaperclipConnector } from "../src/cli/gateway/connectors/paperclip.js";
import { createGatewayHandler, startGateway } from "../src/cli/gateway/server.js";
import type { ChannelConnector, InboundTask } from "../src/cli/gateway/connector.js";

const baseConfig = {
  port: 4100,
  afBaseUrl: "https://api.example.test",
  afApiKey: "operator-key",
  verbose: false,
};

function streamResponse(text = "Done"): Response {
  return new Response(`0:${JSON.stringify(text)}\nd:{"finishReason":"stop"}\n`);
}

function makeConnector(task: InboundTask | null = { afAgentId: "agent-1", message: "Hi", label: "test", replyContext: {} }): ChannelConnector {
  return {
    name: "test",
    async parseWebhook() { return task; },
    async postResult() {},
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("callback URL safety", () => {
  it.each([
    "127.0.0.1",
    "127.10.0.5",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "198.18.0.1",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd12:3456::1",
    "ff02::1",
    "2001:db8::1",
    "2001:2::1",
    "2002:c000:0201::1",
    "3fff::1",
    "5f00::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:0a00:1",
    "64:ff9b::c000:0201",
  ])("classifies %s as non-public", address => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
    "classifies %s as public",
    address => expect(isPrivateAddress(address)).toBe(false),
  );

  it("accepts a public HTTPS callback", async () => {
    await expect(assertSafeCallbackUrl("https://93.184.216.34/af?x=1"))
      .resolves.toBe("https://93.184.216.34/af?x=1");
  });

  it.each([
    "http://127.0.0.1:8080/cb",
    "http://[::1]/cb",
    "http://localhost:3000/cb",
    "http://metadata.local/cb",
    "http://10.0.0.5/cb",
    "http://169.254.169.254/latest/meta-data",
  ])("rejects private destination %s", async raw => {
    await expect(assertSafeCallbackUrl(raw)).rejects.toThrow(/private|local/i);
  });

  it("rejects credentials embedded in the URL", async () => {
    await expect(assertSafeCallbackUrl("https://user:pass@hooks.example.test/cb"))
      .rejects.toThrow(/credentials/i);
  });

  it.each(["file:///etc/passwd", "gopher://example.test/", "not-a-url"])(
    "rejects unsupported or relative URL %s",
    async raw => expect(assertSafeCallbackUrl(raw)).rejects.toThrow(/absolute|http/i),
  );

  it("rejects a hostname that resolves to a private address", async () => {
    await expect(assertSafeCallbackUrl("https://rebind.example.test/cb", {
      resolveHost: async () => ["127.0.0.1"],
    })).rejects.toThrow(/private address 127\.0\.0\.1/);
  });

  it("rejects when any resolved address is private", async () => {
    await expect(assertSafeCallbackUrl("https://mixed.example.test/cb", {
      resolveHost: async () => ["8.8.8.8", "10.0.0.1"],
    })).rejects.toThrow(/private address 10\.0\.0\.1/);
  });

  it("allows private destinations only with an explicit opt-in", async () => {
    await expect(assertSafeCallbackUrl("http://127.0.0.1:8080/cb", { allowPrivate: true }))
      .resolves.toBe("http://127.0.0.1:8080/cb");
  });

  it("pins the socket lookup to the address that passed validation", async () => {
    const result = await new Promise<{ address: string | unknown[]; family?: number }>((resolve, reject) => {
      createPinnedLookup("8.8.8.8")("rebind.example.test", {}, (error, address, family) => {
        if (error) reject(error);
        else resolve({ address, family });
      });
    });
    expect(result).toEqual({ address: "8.8.8.8", family: 4 });
  });
});

describe("generic webhook connector", () => {
  it("rejects a non-HTTP callback during parsing", async () => {
    const connector = new WebhookConnector();
    await expect(connector.parseWebhook({}, JSON.stringify({
      agent_id: "agent-1",
      message: "hi",
      callback_url: "file:///etc/passwd",
    }))).rejects.toThrow(/http/i);
  });

  it("does not send to a private callback", async () => {
    const connector = new WebhookConnector();
    await expect(connector.postResult({
      afAgentId: "agent-1",
      message: "hi",
      label: "t",
      replyContext: { callbackUrl: "http://169.254.169.254/latest/meta-data" },
    }, "secret answer")).rejects.toThrow(/private/i);
  });

  it("rejects redirect responses instead of forwarding the payload", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(302, { Location: "http://169.254.169.254/" });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      await expect(postJsonToSafeCallback(
        `http://127.0.0.1:${port}/cb`,
        { task: "t" },
        { allowPrivate: true },
      )).rejects.toThrow(/HTTP 302/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("can opt in to private callbacks for local development", async () => {
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        bodies.push(Buffer.concat(chunks).toString("utf-8"));
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const connector = new WebhookConnector({ allowPrivateCallbacks: true });
    try {
      await connector.postResult({
        afAgentId: "agent-1",
        message: "hi",
        label: "t",
        replyContext: { callbackUrl: `http://127.0.0.1:${port}/cb` },
      }, "answer");
      expect(JSON.parse(bodies[0])).toMatchObject({ agent_id: "agent-1", result: "answer" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("gateway request hardening", () => {
  it("fails closed when a serverless handler has no webhook secret", async () => {
    const connector = makeConnector();
    const parse = vi.spyOn(connector, "parseWebhook");
    const response = await createGatewayHandler(baseConfig, [connector])(
      new Request("https://gateway.test/webhook/test", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(503);
    expect(parse).not.toHaveBeenCalled();
  });

  it("rejects agent IDs that could escape the stream path", async () => {
    const fetchMock = vi.fn(async () => streamResponse());
    vi.stubGlobal("fetch", fetchMock);
    const task: InboundTask = { afAgentId: "../../admin", message: "hi", label: "t", replyContext: {} };
    const response = await createGatewayHandler(baseConfig, [makeConnector(task)], { allowUnauthenticatedLoopback: true })(
      new Request("https://gateway.test/webhook/test", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects request bodies over the configured limit", async () => {
    const connector = makeConnector();
    const parse = vi.spyOn(connector, "parseWebhook");
    const response = await createGatewayHandler({ ...baseConfig, maxBodyBytes: 16 }, [connector], { allowUnauthenticatedLoopback: true })(
      new Request("https://gateway.test/webhook/test", { method: "POST", body: "x".repeat(64) }),
    );
    expect(response.status).toBe(413);
    expect(parse).not.toHaveBeenCalled();
  });

  it("stops reading a streamed body as soon as it exceeds the limit", async () => {
    const connector = makeConnector();
    const parse = vi.spyOn(connector, "parseWebhook");
    let chunksProduced = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1;
        if (chunksProduced > 1000) {
          controller.close();
          return;
        }
        controller.enqueue(new TextEncoder().encode("x".repeat(1024)));
      },
    });
    const response = await createGatewayHandler({ ...baseConfig, maxBodyBytes: 4096 }, [connector], { allowUnauthenticatedLoopback: true })(
      new Request("https://gateway.test/webhook/test", {
        method: "POST",
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(parse).not.toHaveBeenCalled();
    expect(chunksProduced).toBeLessThan(1000);
  });

  it("does not disclose the runtime base URL from the health endpoint", async () => {
    const response = await createGatewayHandler(baseConfig, [makeConnector()])(
      new Request("https://gateway.test/health", { method: "GET" }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ status: "ok", gateway: "agenticflow" });
    expect(body).not.toHaveProperty("runtime");
    expect(JSON.stringify(body)).not.toContain("api.example.test");
  });

  it("requires the shared secret when one is configured", async () => {
    const fetchMock = vi.fn(async () => streamResponse());
    vi.stubGlobal("fetch", fetchMock);
    const handler = createGatewayHandler({ ...baseConfig, webhookSecret: "s3cret" }, [makeConnector()]);
    const denied = await handler(new Request("https://gateway.test/webhook/test", { method: "POST", body: "{}" }));
    expect(denied.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();

    const accepted = await handler(new Request("https://gateway.test/webhook/test", {
      method: "POST",
      body: "{}",
      headers: { Authorization: "Bearer s3cret" },
    }));
    expect(accepted.status).toBe(200);
  });

  it("lets a provider-signature connector authenticate without the shared secret", async () => {
    const fetchMock = vi.fn(async () => streamResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = { ...makeConnector(), webhookAuth: "provider-signature" as const };
    const handler = createGatewayHandler({ ...baseConfig, webhookSecret: "gateway-only" }, [connector]);
    const response = await handler(new Request("https://gateway.test/webhook/test", {
      method: "POST",
      body: "{}",
    }));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows a public bind when every connector verifies a provider signature", async () => {
    const connector = { ...makeConnector(), webhookAuth: "provider-signature" as const };
    const server = startGateway({ ...baseConfig, port: 0, listenHost: "0.0.0.0" }, [connector]);
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("refuses a public bind without a shared secret", () => {
    expect(() => startGateway({ ...baseConfig, listenHost: "0.0.0.0" }, []))
      .toThrow(/shared secret/i);
  });

  it("caps runtime responses instead of buffering them without limit", async () => {
    vi.stubGlobal("fetch", async () => new Response("x".repeat(4096)));
    const response = await createGatewayHandler({ ...baseConfig, maxRuntimeResponseBytes: 128 }, [makeConnector()], { allowUnauthenticatedLoopback: true })(
      new Request("https://gateway.test/webhook/test", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatch(/larger than the allowed/i);
  });

  it("does not route webhook suffixes to a connector", async () => {
    const response = await createGatewayHandler(baseConfig, [makeConnector()])(
      new Request("https://gateway.test/webhook/test/extra", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(404);
  });

  it("does not deliver a completed result to a private callback", async () => {
    const fetchMock = vi.fn(async () => streamResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new WebhookConnector();
    const response = await createGatewayHandler(baseConfig, [connector], { allowUnauthenticatedLoopback: true })(
      new Request("https://gateway.test/webhook/webhook", {
        method: "POST",
        body: JSON.stringify({
          agent_id: "agent-1",
          message: "hi",
          callback_url: "http://169.254.169.254/latest/meta-data",
        }),
      }),
    );
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatch(/private/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("paperclip connector", () => {
  const agentResponse = () => Response.json({
    id: "agent-1",
    metadata: { af_agent_id: "af-1" },
  });

  it("rejects an agent ID that could escape the Paperclip API path", async () => {
    const fetchMock = vi.fn(async () => agentResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new PaperclipConnector({ paperclipUrl: "https://paperclip.example.test" });
    await expect(connector.parseWebhook({}, JSON.stringify({ agentId: "../../api/companies" })))
      .rejects.toThrow(/Invalid agentId/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a traversal issue ID before the issue lookup", async () => {
    const fetchMock = vi.fn(async () => agentResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new PaperclipConnector({ paperclipUrl: "https://paperclip.example.test" });
    await expect(connector.parseWebhook({}, JSON.stringify({
      agentId: "agent-1",
      context: { issueId: "../../agents/other" },
    }))).rejects.toThrow(/Invalid issueId/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a traversal issue ID when posting a result", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const connector = new PaperclipConnector({ paperclipUrl: "https://paperclip.example.test" });
    await expect(connector.postResult({
      afAgentId: "af-1",
      message: "hi",
      label: "t",
      replyContext: { issueId: "../../api/companies" },
    }, "answer")).rejects.toThrow(/Invalid issueId/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("linear connector", () => {
  let deliveryCounter = 0;
  const payload = JSON.stringify({
    action: "create",
    type: "Issue",
    data: { id: "issue-1" },
    webhookTimestamp: Date.now(),
    webhookId: "delivery-invalid-signature",
  });
  const freshPayload = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    action: "create",
    type: "Issue",
    data: { id: "issue-1" },
    webhookTimestamp: Date.now(),
    webhookId: `delivery-fresh-${++deliveryCounter}`,
    ...overrides,
  });
  const signedHeaders = (body: string) => ({
    "linear-signature": createHmac("sha256", "whsec").update(body).digest("hex"),
  });
  const issueResponse = () => new Response(JSON.stringify({
    data: { issue: { id: "issue-1", identifier: "ENG-1", title: "Task", team: { key: "ENG" } } },
  }), { headers: { "Content-Type": "application/json" } });

  it("rejects an invalid webhook signature before calling Linear", async () => {
    const fetchMock = vi.fn(async () => issueResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new LinearConnector({
      linearApiKey: "lin-key",
      agentMapping: { ENG: "af-1" },
      webhookSecret: "whsec",
    });
    await expect(connector.parseWebhook({ "linear-signature": "deadbeef" }, payload))
      .rejects.toThrow(/Unauthorized/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a valid webhook signature", async () => {
    vi.stubGlobal("fetch", async () => issueResponse());
    const connector = new LinearConnector({
      linearApiKey: "lin-key",
      agentMapping: { ENG: "af-1" },
      webhookSecret: "whsec",
    });
    const body = freshPayload();
    const task = await connector.parseWebhook(signedHeaders(body), body);
    expect(task?.afAgentId).toBe("af-1");
  });

  it("rejects a stale signed delivery before calling Linear", async () => {
    const fetchMock = vi.fn(async () => issueResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new LinearConnector({
      linearApiKey: "lin-key",
      agentMapping: { ENG: "af-1" },
      webhookSecret: "whsec",
    });
    const body = freshPayload({ webhookTimestamp: Date.now() - 61_000 });
    await expect(connector.parseWebhook(signedHeaders(body), body))
      .rejects.toThrow(/stale/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a replayed delivery before calling Linear twice", async () => {
    const fetchMock = vi.fn(async () => issueResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new LinearConnector({
      linearApiKey: "lin-key",
      agentMapping: { ENG: "af-1" },
      webhookSecret: "whsec",
    });
    const body = freshPayload({ webhookId: "delivery-replayed" });
    const headers = signedHeaders(body);
    await expect(connector.parseWebhook(headers, body)).resolves.toMatchObject({ afAgentId: "af-1" });
    await expect(connector.parseWebhook(headers, body)).rejects.toThrow(/duplicate/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ignores comments written by the gateway to avoid an agent loop", async () => {
    const fetchMock = vi.fn(async () => issueResponse());
    vi.stubGlobal("fetch", fetchMock);
    const connector = new LinearConnector({ linearApiKey: "lin-key", agentMapping: { ENG: "af-1" } });
    const ownComment = JSON.stringify({
      action: "create",
      type: "Comment",
      data: { issueId: "issue-1", body: `**Agent Response:**\n\nhello\n\n${AGENT_COMMENT_MARKER}` },
    });
    expect(await connector.parseWebhook({}, ownComment)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks gateway comments when posting results", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
      bodies.push(String(init.body));
      return new Response(JSON.stringify({ data: { commentCreate: { success: true } } }));
    });
    const connector = new LinearConnector({ linearApiKey: "lin-key", agentMapping: { ENG: "af-1" } });
    await connector.postResult({
      afAgentId: "af-1",
      message: "hi",
      label: "ENG-1",
      replyContext: { issueId: "issue-1" },
    }, "answer");
    expect(bodies.join("\n")).toContain(AGENT_COMMENT_MARKER);
  });
});
