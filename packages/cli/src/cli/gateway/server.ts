/**
 * Thin webhook gateway.
 *
 * Routes platform webhooks to the AgenticFlow runtime API.
 * The runtime does ALL the work. This is just a protocol translator.
 *
 * Flow:
 *   1. Connector parses platform webhook → { afAgentId, message }
 *   2. Gateway POSTs to /v1/agents/{id}/stream
 *   3. Reads thread_id from first streamed line
 *   4. Waits for stream to finish, then GETs /v1/agent-threads/{thread_id}/messages
 *   5. Connector posts result back to platform
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { parseStreamLine } from "@pixelml/agenticflow-sdk";
import type { ChannelConnector, InboundTask } from "./connector.js";

export interface GatewayConfig {
  port: number;
  afBaseUrl: string;
  afApiKey: string;
  verbose: boolean;
  /** Interface to bind. Defaults to loopback so a local gateway is not public. */
  listenHost?: string;
  /**
   * Shared secret for gateway-authenticated webhooks. Mandatory for public
   * binds unless every connector verifies its provider signature instead.
   */
  webhookSecret?: string;
  /** Maximum inbound request body size in bytes. */
  maxBodyBytes?: number;
  /** Maximum runtime stream/history response size in bytes. */
  maxRuntimeResponseBytes?: number;
  /** Maximum duration of each runtime request. Defaults to ten minutes. */
  runtimeTimeoutMs?: number;
}

export interface GatewayHandlerOptions {
  /**
   * Allow a loopback-only handler without a shared secret. `startGateway`
   * supplies this for its default local bind; direct serverless handlers do
   * not get this exemption and must configure authentication.
   */
  allowUnauthenticatedLoopback?: boolean;
}

const DEFAULT_BODY_LIMIT = 1024 * 1024;
const DEFAULT_RUNTIME_RESPONSE_LIMIT = 8 * 1024 * 1024;
const DEFAULT_RUNTIME_TIMEOUT_MS = 10 * 60 * 1000;

function bodyLimit(config: GatewayConfig): number {
  return config.maxBodyBytes ?? DEFAULT_BODY_LIMIT;
}

function runtimeLimit(config: GatewayConfig): number {
  return config.maxRuntimeResponseBytes ?? DEFAULT_RUNTIME_RESPONSE_LIMIT;
}

function runtimeTimeout(config: GatewayConfig): number {
  return config.runtimeTimeoutMs ?? DEFAULT_RUNTIME_TIMEOUT_MS;
}

function gatewaySecretRequired(connector: ChannelConnector): boolean {
  return connector.webhookAuth !== "provider-signature";
}

class GatewayHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "GatewayHttpError";
  }
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" || normalized.startsWith("127.");
}

function secretsEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Check the shared gateway secret supplied as bearer token or X-Gateway-Secret. */
function hasValidGatewaySecret(headers: Headers, secret: string): boolean {
  const direct = headers.get("x-gateway-secret");
  if (direct && secretsEqual(direct, secret)) return true;
  const authorization = headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return Boolean(match && secretsEqual(match[1], secret));
}

function log(config: GatewayConfig, ...args: unknown[]) {
  if (config.verbose) console.error("[gateway]", ...args);
}

function authHeaders(config: GatewayConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(config.afApiKey ? { Authorization: `Bearer ${config.afApiKey}` } : {}),
  };
}

const agentIdPattern = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Resolve the runtime stream endpoint.
 *
 * Paperclip metadata is publisher-writable, so it must never be allowed to
 * redirect the operator's bearer token to another origin. Cross-origin
 * overrides are ignored in favour of the configured AgenticFlow base URL.
 */
function resolveStreamUrl(config: GatewayConfig, task: InboundTask): string {
  const baseUrl = config.afBaseUrl.replace(/\/+$/, "");
  if (!agentIdPattern.test(task.afAgentId)) {
    throw new GatewayHttpError("Required: invalid agent_id", 400);
  }
  const fallback = `${baseUrl}/v1/agents/${encodeURIComponent(task.afAgentId)}/stream`;
  if (!task.afStreamUrl) return fallback;

  let candidate: URL;
  try {
    candidate = new URL(task.afStreamUrl);
  } catch {
    return fallback;
  }
  const configured = new URL(baseUrl);
  const expected = new URL(fallback);
  if (
    candidate.origin !== configured.origin ||
    candidate.username ||
    candidate.password ||
    candidate.pathname !== expected.pathname
  ) {
    log(config, "Ignoring af_stream_url outside the configured runtime stream endpoint.");
    return fallback;
  }
  return candidate.toString();
}

/** Read a fetch body with a hard byte cap so a runtime cannot exhaust memory. */
async function readLimitedResponse(resp: Response, limit: number): Promise<string> {
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(`Runtime response was larger than the allowed ${limit} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf-8");
}

/**
 * Call the AF runtime: stream → extract thread_id → wait → fetch messages.
 * Returns the assistant's last message text.
 */
async function callRuntime(
  config: GatewayConfig,
  task: InboundTask,
): Promise<{ text: string; threadId: string; pending?: boolean; messageId?: string }> {
  const baseUrl = config.afBaseUrl.replace(/\/+$/, "");
  const streamUrl = resolveStreamUrl(config, task);

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const requestThreadId = task.threadId && uuidRe.test(task.threadId)
    ? task.threadId
    : randomUUID();
  const messageId = randomUUID();

  const streamSignal = AbortSignal.timeout(runtimeTimeout(config));
  let historySignal: AbortSignal | undefined;
  let threadId = requestThreadId;
  const runtimeError = (
    message: string,
    status = 502,
    details: Record<string, unknown> = {},
  ) => new GatewayHttpError(message, status, {
    thread_id: threadId,
    message_id: messageId,
    ...details,
  });

  try {
    // 1. POST to stream endpoint
    log(config, `Streaming to ${streamUrl} (thread: ${requestThreadId})`);

    const resp = await fetch(streamUrl, {
      method: "POST",
      headers: authHeaders(config),
      signal: streamSignal,
      body: JSON.stringify({
        id: requestThreadId,
        messages: [{ id: messageId, role: "user", content: task.message }],
      }),
    });

    if (!resp.ok) {
      throw runtimeError(`Runtime stream failed with HTTP ${resp.status}.`);
    }

    // 2. Read stream — extract thread_id from first data line, collect text
    let raw: string;
    try {
      raw = await readLimitedResponse(resp, runtimeLimit(config));
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Runtime response was larger")) {
        throw runtimeError(err.message);
      }
      throw err;
    }
    const textParts: string[] = [];
    let finishReason: string | undefined;
    const pendingGatewayCalls = new Set<string>();

    for (const line of raw.split("\n")) {
      const part = parseStreamLine(line);
      if (!part) continue;
      if (part.type === "error") {
        throw runtimeError("Runtime stream reported an error.");
      }
      if (part.type === "finish" && part.value && typeof part.value === "object" && "finishReason" in part.value) {
        finishReason = String(part.value.finishReason);
      }
      if (part.type === "data" && Array.isArray(part.value)) {
        const info = part.value.find(item => item?.type === "thread_info");
        if (typeof info?.data?.thread_id === "string") threadId = info.data.thread_id;
      }
      if ((part.type === "toolCall" || part.type === "toolResult") && part.value && typeof part.value === "object") {
        const tool = part.value as Record<string, unknown>;
        if (part.type === "toolCall" && typeof tool.toolName === "string" && tool.toolName.startsWith("pixelml_") && typeof tool.toolCallId === "string") {
          pendingGatewayCalls.add(tool.toolCallId);
        } else if (part.type === "toolResult") {
          const result = tool.result;
          const status = result && typeof result === "object" ? (result as Record<string, unknown>).status : undefined;
          if (!["pending", "queued", "running", "processing", "in_progress"].includes(String(status))) {
            pendingGatewayCalls.delete(String(tool.toolCallId));
          }
        }
      }
      if (part.type === "textDelta" && typeof part.value === "string") textParts.push(part.value);
    }

    if (finishReason === "error" || finishReason === "length") {
      throw runtimeError(`Runtime stream did not complete successfully (${finishReason}).`);
    }
    if (pendingGatewayCalls.size > 0) return { text: "", threadId, pending: true, messageId };

    // 3. If we got text from the stream, use it directly (faster)
    if (textParts.length > 0) {
      if (finishReason !== "stop") {
        throw runtimeError("Runtime stream ended without a successful completion event.");
      }
      return { text: textParts.join(""), threadId };
    }

    // 4. Fallback: fetch messages from thread API (works even if stream parsing fails)
    log(config, `Fetching messages from thread ${threadId}`);
    historySignal = AbortSignal.timeout(runtimeTimeout(config));
    const msgResp = await fetch(`${baseUrl}/v1/agent-threads/${encodeURIComponent(threadId)}/messages`, {
      headers: authHeaders(config),
      signal: historySignal,
    });
    if (!msgResp.ok) {
      throw runtimeError(`Runtime message history failed with HTTP ${msgResp.status}.`);
    }
    let historyBody: string;
    try {
      historyBody = await readLimitedResponse(msgResp, runtimeLimit(config));
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Runtime response was larger")) {
        throw runtimeError(err.message);
      }
      throw err;
    }
    const history = JSON.parse(historyBody) as { messages?: Array<{ id?: string; role: string; content: string }> };
    const messages = Array.isArray(history?.messages) ? history.messages : [];
    const current = messages.findIndex(message => message.id === messageId && message.role === "user");
    if (current >= 0) {
      let answer: string | undefined;
      for (const message of messages.slice(current + 1)) {
        if (message.role === "user") break;
        if (message.role === "assistant" && typeof message.content === "string") answer = message.content;
      }
      if (answer !== undefined) return { text: answer, threadId };
    }
    throw runtimeError("Runtime returned no completed answer for this message.");
  } catch (err) {
    if (err instanceof GatewayHttpError) throw err;
    const timedOut = streamSignal.aborted || historySignal?.aborted === true;
    throw new GatewayHttpError(
      timedOut
        ? "Runtime is still pending after the request timeout."
        : "Runtime request failed after it was sent.",
      timedOut ? 202 : 502,
      {
        status: timedOut ? "pending" : "indeterminate",
        thread_id: threadId,
        message_id: messageId,
      },
    );
  }
}

/**
 * Web-standard Request → Response handler.
 * Deploy to: Vercel, Lambda, Cloudflare Workers, or `af gateway serve`.
 */
export function createGatewayHandler(
  config: GatewayConfig,
  connectors: ChannelConnector[],
  options: GatewayHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const connectorMap = new Map(connectors.map((c) => [c.name, c]));

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
      return json({
        status: "ok",
        gateway: "agenticflow",
        connectors: connectors.map((c) => c.name),
      });
    }

    const match = url.pathname.match(/^\/webhook\/([a-z0-9_-]+)\/?$/);
    if (req.method === "POST" && match) {
      const name = match[1];
      const connector = connectorMap.get(name);
      if (!connector) {
        return json({ error: `Unknown channel: ${name}`, available: [...connectorMap.keys()] }, 404);
      }
      if (gatewaySecretRequired(connector)) {
        if (!config.webhookSecret && !options.allowUnauthenticatedLoopback) {
          return json({ error: "Gateway webhook authentication is not configured." }, 503);
        }
        if (config.webhookSecret && !hasValidGatewaySecret(req.headers, config.webhookSecret)) {
          return json({ error: "Unauthorized" }, 401);
        }
      }

      try {
        const declaredLength = Number(req.headers.get("content-length") ?? "0");
        if (Number.isFinite(declaredLength) && declaredLength > bodyLimit(config)) {
          return json({ error: "Request body too large" }, 413);
        }
        const body = await readLimitedText(req, bodyLimit(config));

        // Validate JSON before passing to connector
        if (!body || !body.trim()) {
          return json({ error: "Empty request body" }, 400);
        }
        try { JSON.parse(body); } catch {
          return json({ error: "Invalid JSON in request body" }, 400);
        }

        const headers: Record<string, string | string[] | undefined> = {};
        req.headers.forEach((v, k) => { headers[k] = v; });

        let task: InboundTask | null;
        try {
          task = await connector.parseWebhook(headers, body);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          log(config, `[${name}] Webhook rejected: ${msg}`);
          const status = msg.includes("Unauthorized") ? 401
            : msg.includes("Required") || msg.includes("Missing") ||
                msg.includes("missing") || msg.includes("Invalid") ||
                msg.includes("too large") || msg.includes("Refusing callback") ||
                msg.includes("callback_url")
              ? 400
              : 502;
          return json({ error: status === 502 ? "Webhook processing failed." : msg }, status);
        }
        if (!task) return json({ status: "skipped", channel: name });

        log(config, `[${name}] ${task.label} → agent ${task.afAgentId}`);

        const result = await callRuntime(config, task);

        // A stopped model stream can still have a paid tool job in progress.
        // Acknowledge the webhook without posting provisional text or resending.
        if (result.pending) {
          return json({ status: "pending", channel: name, task: task.label, af_agent_id: task.afAgentId, thread_id: result.threadId, message_id: result.messageId }, 202);
        }

        log(config, `[${name}] ${result.text.length} chars, thread ${result.threadId}`);

        if (result.text) {
          try {
            await connector.postResult(task, result.text);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            log(config, `[${name}] Result delivery failed: ${msg}`);
            const safeDeliveryError = msg.includes("Refusing callback") || msg.includes("callback_url");
            return json({
              error: safeDeliveryError
                ? msg
                : "Gateway completed the run but could not deliver its result.",
              status: "indeterminate",
              channel: name,
              task: task.label,
              af_agent_id: task.afAgentId,
              thread_id: result.threadId,
            }, 502);
          }
        }

        return json({
          status: "completed",
          channel: name,
          task: task.label,
          af_agent_id: task.afAgentId,
          thread_id: result.threadId,
          response_length: result.text.length,
          response: result.text,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(config, `[${name}] Error: ${msg}`);
        if (err instanceof Error && (err as NodeJS.ErrnoException).code === "BODY_TOO_LARGE") {
          return json({ error: "Request body too large" }, 413);
        }
        if (err instanceof GatewayHttpError) {
          return json({ error: msg, ...err.details }, err.status);
        }
        return json({ error: "Gateway request failed." }, 502);
      }
    }

    return json({ error: "POST /webhook/<channel> or GET /health" }, 404);
  };
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buffer.byteLength;
    if (total > limit) {
      throw Object.assign(new Error("Request body too large"), { code: "BODY_TOO_LARGE" });
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

/**
 * Read a web `Request` body with a hard byte cap. Unlike `req.text()`, this
 * stops a serverless handler from buffering an oversized body that omitted
 * `Content-Length` before the size check runs.
 */
async function readLimitedText(req: Request, limit: number): Promise<string> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overLimit = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        overLimit = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (overLimit) throw Object.assign(new Error("Request body too large"), { code: "BODY_TOO_LARGE" });
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf-8");
}

export function startGateway(
  config: GatewayConfig,
  connectors: ChannelConnector[],
): ReturnType<typeof createServer> {
  const listenHost = config.listenHost ?? "127.0.0.1";
  const allUseProviderAuth = connectors.length > 0 &&
    connectors.every((connector) => !gatewaySecretRequired(connector));
  if (!isLoopbackHost(listenHost) && !config.webhookSecret && !allUseProviderAuth) {
    throw new Error(
      `Refusing to bind the gateway to ${listenHost} without a shared secret. ` +
      "Pass --gateway-secret (or AF_GATEWAY_SECRET), or enable only connectors " +
      "that verify a provider signature.",
    );
  }

  const handler = createGatewayHandler(config, connectors, {
    allowUnauthenticatedLoopback: isLoopbackHost(listenHost),
  });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const body = req.method === "POST" ? await readBody(req, bodyLimit(config)) : "";
      // Only the path is consumed downstream, so the internal origin is
      // irrelevant. Avoid config.port here because `listen(0)` picks its own.
      const url = `http://localhost${req.url ?? "/"}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v) headers.set(k, Array.isArray(v) ? v[0] : v);
      }

      const webReq = new Request(url, {
        method: req.method ?? "GET",
        headers,
        body: req.method === "POST" ? body : undefined,
      });

      const webResp = await handler(webReq);
      const responseBody = await webResp.text();
      if (res.destroyed) return;
      res.writeHead(webResp.status, { "Content-Type": "application/json" });
      res.end(responseBody);
    } catch (error) {
      // Node does not await async request listeners. An aborted upload must
      // terminate only its request, not become an unhandled rejection that
      // shuts down the gateway serving all other clients.
      log(config, "Request failed:", error instanceof Error ? error.message : String(error));
      if (req.aborted || res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const tooLarge = error instanceof Error && (error as NodeJS.ErrnoException).code === "BODY_TOO_LARGE";
      if (tooLarge) {
        res.writeHead(413, { "Content-Type": "application/json", Connection: "close" });
        res.end(JSON.stringify({ error: "Request body too large" }));
        return;
      }
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Gateway request failed." }));
    }
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Error: Port ${config.port} is already in use.`);
      console.error(`Hint: Try --port ${config.port + 1} or kill the existing process.`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(config.port, listenHost, () => {
    const displayHost = isLoopbackHost(listenHost) ? "localhost" : listenHost;
    console.log(`AgenticFlow Gateway on http://${displayHost}:${config.port}`);
    console.log(`  Runtime: ${config.afBaseUrl}`);
    connectors.forEach((c) => console.log(`  ${c.name}: POST /webhook/${c.name}`));
    console.log(`  Health: GET /health`);
  });
  return server;
}
