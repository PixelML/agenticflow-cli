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
import { randomUUID } from "node:crypto";
import { parseStreamLine } from "@pixelml/agenticflow-sdk";
import type { ChannelConnector, InboundTask } from "./connector.js";

export interface GatewayConfig {
  port: number;
  afBaseUrl: string;
  afApiKey: string;
  verbose: boolean;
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

/**
 * Call the AF runtime: stream → extract thread_id → wait → fetch messages.
 * Returns the assistant's last message text.
 */
async function callRuntime(
  config: GatewayConfig,
  task: InboundTask,
): Promise<{ text: string; threadId: string; pending?: boolean; messageId?: string }> {
  const baseUrl = config.afBaseUrl.replace(/\/+$/, "");
  const streamUrl = task.afStreamUrl ?? `${baseUrl}/v1/agents/${task.afAgentId}/stream`;

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const requestThreadId = task.threadId && uuidRe.test(task.threadId)
    ? task.threadId
    : randomUUID();
  const messageId = randomUUID();

  // 1. POST to stream endpoint
  log(config, `Streaming to ${streamUrl} (thread: ${requestThreadId})`);

  const resp = await fetch(streamUrl, {
    method: "POST",
    headers: authHeaders(config),
    body: JSON.stringify({
      id: requestThreadId,
      messages: [{ id: messageId, role: "user", content: task.message }],
    }),
  });

  if (!resp.ok) {
    const err = await resp.text().catch(() => "");
    throw new Error(`Runtime ${resp.status}: ${err.slice(0, 300)}`);
  }

  // 2. Read stream — extract thread_id from first data line, collect text
  const raw = await resp.text();
  let threadId = requestThreadId;
  const textParts: string[] = [];
  let finishReason: string | undefined;
  const pendingGatewayCalls = new Set<string>();

  for (const line of raw.split("\n")) {
    const part = parseStreamLine(line);
    if (!part) continue;
    if (part.type === "error") {
      throw new Error(`Runtime stream failed: ${typeof part.value === "string" ? part.value : JSON.stringify(part.value)}`);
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
    throw new Error(`Runtime stream did not complete successfully (${finishReason}).`);
  }
  if (pendingGatewayCalls.size > 0) return { text: "", threadId, pending: true, messageId };

  // 3. If we got text from the stream, use it directly (faster)
  if (textParts.length > 0) {
    if (finishReason !== "stop") throw new Error("Runtime stream ended without a successful completion event.");
    return { text: textParts.join(""), threadId };
  }

  // 4. Fallback: fetch messages from thread API (works even if stream parsing fails)
  log(config, `Fetching messages from thread ${threadId}`);
  const msgResp = await fetch(`${baseUrl}/v1/agent-threads/${encodeURIComponent(threadId)}/messages`, {
    headers: authHeaders(config),
  });
  if (!msgResp.ok) throw new Error(`Runtime message history failed with HTTP ${msgResp.status}.`);
  const history = (await msgResp.json()) as { messages?: Array<{ id?: string; role: string; content: string }> };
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
  throw new Error("Runtime returned no completed answer for this message.");
}

/**
 * Web-standard Request → Response handler.
 * Deploy to: Vercel, Lambda, Cloudflare Workers, or `af gateway serve`.
 */
export function createGatewayHandler(
  config: GatewayConfig,
  connectors: ChannelConnector[],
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
        runtime: config.afBaseUrl,
      });
    }

    const match = url.pathname.match(/^\/webhook\/([a-z0-9_-]+)/);
    if (req.method === "POST" && match) {
      const name = match[1];
      const connector = connectorMap.get(name);
      if (!connector) {
        return json({ error: `Unknown channel: ${name}`, available: [...connectorMap.keys()] }, 404);
      }

      try {
        const body = await req.text();

        // Validate JSON before passing to connector
        if (!body || !body.trim()) {
          return json({ error: "Empty request body" }, 400);
        }
        try { JSON.parse(body); } catch {
          return json({ error: "Invalid JSON in request body" }, 400);
        }

        const headers: Record<string, string | string[] | undefined> = {};
        req.headers.forEach((v, k) => { headers[k] = v; });

        const task = await connector.parseWebhook(headers, body);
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
          await connector.postResult(task, result.text);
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
        // Distinguish client errors from runtime errors
        const isValidation = msg.includes("Required") || msg.includes("Missing") || msg.includes("missing");
        const isNotFound = msg.includes("404") || msg.includes("not found") || msg.includes("Not Found");
        const status = isValidation ? 400 : isNotFound ? 404 : 502;
        return json({ error: msg }, status);
      }
    }

    return json({ error: "POST /webhook/<channel> or GET /health" }, 404);
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

export function startGateway(
  config: GatewayConfig,
  connectors: ChannelConnector[],
): void {
  const handler = createGatewayHandler(config, connectors);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const body = req.method === "POST" ? await readBody(req) : "";
      const url = `http://localhost:${config.port}${req.url ?? "/"}`;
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

  server.listen(config.port, () => {
    console.log(`AgenticFlow Gateway on http://localhost:${config.port}`);
    console.log(`  Runtime: ${config.afBaseUrl}`);
    connectors.forEach((c) => console.log(`  ${c.name}: POST /webhook/${c.name}`));
    console.log(`  Health: GET /health`);
  });
}
