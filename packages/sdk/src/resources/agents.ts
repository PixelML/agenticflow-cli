import { randomUUID } from "node:crypto";
import type { AgenticFlowSDK } from "../core.js";
import { AgentStream, type StreamRequest, type StreamPart } from "../streaming.js";
import { NotFoundError, RequestTimeoutError } from "../exceptions.js";

/**
 * Fill the conversation id and per-message ids. PixelML-backed agents
 * (pml_run_tool plugins, pixelml/* models) reject messages without an id:
 * the id makes paid tool calls idempotent when a request is retried.
 */
export function withMessageIds(payload: StreamRequest): StreamRequest {
  return {
    ...payload,
    id: payload.id ?? randomUUID(),
    messages: payload.messages.map((m) => (m.id ? m : { ...m, id: randomUUID() })),
  };
}

/** Result of a non-streaming agent run. */
export interface AgentRunResult {
  /** Agent response text. */
  response: string;
  /** Thread ID for conversation continuity. */
  threadId: string;
  /** "completed" | "timeout" | "failed" | "truncated" | "pending" */
  status: string;
  /** Terminal finish reason reported by the provider. */
  finishReason?: string;
  /** User message id. Resend it with the same thread id and content to resume a pending tool job. */
  messageId?: string;
  /** Last error text the stream reported, if any. */
  error?: string;
  /** Tool names the agent called (Gateway tools start with "pixelml_"). */
  toolCalls?: string[];
  /** How many times the request was resent to resume a pending Gateway tool job. */
  resumes?: number;
}

/** Options for `agents.run()`. */
export interface AgentRunOptions {
  /** Message to send. */
  message: string;
  /** User message id. Pass the id from an earlier run (same thread and content) to resume it. */
  messageId?: string;
  /** Explicit opt-in to resend a pending Gateway tool job (default 0). */
  maxResumes?: number;
  /** Thread ID to continue a conversation. Auto-generated if omitted. */
  threadId?: string;
  /** Max milliseconds to wait. Default 120000 (2 min). */
  timeoutMs?: number;
  /** Milliseconds between poll attempts. Default 2000. */
  pollIntervalMs?: number;
}

export class AgentsResource {
  constructor(private client: AgenticFlowSDK) { }

  // ── List ───────────────────────────────────────────────────────────
  async list(options: {
    projectId?: string;
    searchQuery?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<unknown> {
    const projectId = options.projectId ?? this.client.projectId;
    const queryParams: Record<string, unknown> = {};
    if (projectId != null) queryParams["project_id"] = projectId;
    if (options.searchQuery != null) queryParams["search_query"] = options.searchQuery;
    if (options.limit != null) queryParams["limit"] = options.limit;
    if (options.offset != null) queryParams["offset"] = options.offset;
    return (await this.client.get("/v1/agents/", { queryParams })).data;
  }

  // ── Create ─────────────────────────────────────────────────────────
  async create(payload: unknown): Promise<unknown> {
    return (await this.client.post("/v1/agents/", { json: payload })).data;
  }

  // ── Get by ID ──────────────────────────────────────────────────────
  async get(agentId: string): Promise<unknown> {
    return (await this.client.get(`/v1/agents/${agentId}`)).data;
  }

  // ── Update ─────────────────────────────────────────────────────────
  async update(agentId: string, payload: unknown): Promise<unknown> {
    return (await this.client.put(`/v1/agents/${agentId}`, { json: payload })).data;
  }

  /**
   * Partial update: fetch current agent, merge `partial` over it, PUT the result.
   * Emulates PATCH semantics on a PUT-only endpoint. Caller is responsible for
   * stripping server-rejected-null fields (see utils/patch.ts#stripNullFields
   * in the CLI package) if their partial could contain them.
   */
  async patch(
    agentId: string,
    partial: Record<string, unknown>,
    options: {
      /** Optional hook to transform the merged payload before PUT (e.g. strip nulls). */
      prepare?: (merged: Record<string, unknown>) => Record<string, unknown>;
    } = {},
  ): Promise<unknown> {
    const current = (await this.get(agentId)) as Record<string, unknown>;
    const merged = { ...current, ...partial };
    // Deep-merge for nested objects
    for (const key of Object.keys(partial)) {
      const baseVal = current[key];
      const patchVal = partial[key];
      if (
        baseVal !== null && typeof baseVal === "object" && !Array.isArray(baseVal) &&
        patchVal !== null && typeof patchVal === "object" && !Array.isArray(patchVal)
      ) {
        merged[key] = { ...(baseVal as Record<string, unknown>), ...(patchVal as Record<string, unknown>) };
      }
    }
    const body = options.prepare ? options.prepare(merged) : merged;
    return this.update(agentId, body);
  }

  // ── Delete ─────────────────────────────────────────────────────────
  async delete(agentId: string): Promise<unknown> {
    return (await this.client.delete(`/v1/agents/${agentId}`)).data;
  }

  // ── Get Anonymous ──────────────────────────────────────────────────
  async getAnonymous(agentId: string): Promise<unknown> {
    return (await this.client.get(`/v1/agents/anonymous/${agentId}`)).data;
  }

  // ── Stream (authenticated) ─────────────────────────────────────────
  async stream(agentId: string, payload: StreamRequest, options: { timeoutMs?: number } = {}): Promise<AgentStream> {
    const body = withMessageIds(payload);
    const response = await this.client.requestStream("POST", `/v1/agents/${agentId}/stream`, {
      json: body,
      timeout: options.timeoutMs,
    });
    return new AgentStream(response);
  }

  // ── Stream Anonymous ───────────────────────────────────────────────
  async streamAnonymous(agentId: string, payload: StreamRequest): Promise<AgentStream> {
    const body = withMessageIds(payload);
    const response = await this.client.requestStream("POST", `/v1/agents/anonymous/${agentId}/stream`, {
      json: body,
    });
    return new AgentStream(response);
  }

  // ── Run (non-streaming, fire → collect → return) ───────────────────

  /**
   * Send a message to an agent and return the full response.
   * Non-streaming — blocks until the agent finishes, then returns text.
   *
   * Ideal for AI agents calling the SDK programmatically:
   * ```ts
   * const result = await client.agents.run("agent-id", { message: "Analyze this" });
   * console.log(result.response);   // agent's answer
   * console.log(result.threadId);   // for follow-up
   * ```
   *
   * Internally: streams to get thread_id + text. If stream returns empty,
   * falls back to polling GET /agent-threads/{id}/messages.
   */
  async run(agentId: string, options: AgentRunOptions): Promise<AgentRunResult> {
    if (options.messageId && !options.threadId) {
      throw new Error("threadId is required when resuming a messageId.");
    }
    const threadId = options.threadId ?? randomUUID();
    const messageId = options.messageId ?? randomUUID();
    const timeoutMs = options.timeoutMs ?? 120_000;
    const pollIntervalMs = options.pollIntervalMs ?? 2_000;
    const maxResumes = options.maxResumes ?? 0;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
        !Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0 ||
        !Number.isInteger(maxResumes) || maxResumes < 0) {
      throw new Error("timeoutMs and pollIntervalMs must be positive; maxResumes must be a non-negative integer.");
    }
    const start = Date.now();
    const streamReq: StreamRequest = {
      id: threadId,
      messages: [{ id: messageId, role: "user", content: options.message }],
    };
    let resolvedThreadId = threadId;
    const toolCalls: string[] = [];
    let resumes = 0;
    const result = (status: string, response = "", extra: Partial<AgentRunResult> = {}): AgentRunResult => ({
      response, threadId: resolvedThreadId, messageId, status, toolCalls, resumes, ...extra,
    });

    for (let attempt = 0; ; attempt++) {
      const timeLeft = timeoutMs - (Date.now() - start);
      if (timeLeft <= 0) return result("timeout");
      resumes = attempt;
      const parts: StreamPart[] = [];
      try {
        const stream = await this.stream(agentId, streamReq, { timeoutMs: timeLeft });
        for await (const part of stream) {
          parts.push(part);
          resolvedThreadId = stream.threadId ?? resolvedThreadId;
        }
      } catch (error) {
        if (!(error instanceof RequestTimeoutError)) throw error;
        const partial = parts.filter(p => p.type === "textDelta").map(p => p.value as string).join("");
        return result("timeout", partial, { error: error.message });
      }
      streamReq.id = resolvedThreadId;
      const text = parts.filter(p => p.type === "textDelta").map(p => p.value as string).join("");
      const errors = parts.filter(p => p.type === "error").map(p => typeof p.value === "string" ? p.value : JSON.stringify(p.value));
      const finish = parts.filter(p => p.type === "finish").at(-1)?.value;
      const finishReason = finish && typeof finish === "object" && "finishReason" in finish
        ? String(finish.finishReason) : undefined;
      const gatewayCalls = new Set<string>();
      for (const part of parts) {
        if (part.type !== "toolCall" || !part.value || typeof part.value !== "object") continue;
        const call = part.value as Record<string, unknown>;
        if (typeof call.toolName !== "string") continue;
        if (!toolCalls.includes(call.toolName)) toolCalls.push(call.toolName);
        if (call.toolName.startsWith("pixelml_") && typeof call.toolCallId === "string") gatewayCalls.add(call.toolCallId);
      }
      for (const part of parts) {
        if (part.type !== "toolResult" || !part.value || typeof part.value !== "object") continue;
        const call = part.value as Record<string, unknown>;
        const toolResult = call.result;
        const status = toolResult && typeof toolResult === "object" ? (toolResult as Record<string, unknown>).status : undefined;
        if (!["pending", "queued", "running", "processing", "in_progress"].includes(String(status))) {
          gatewayCalls.delete(String(call.toolCallId));
        }
      }
      if (errors.length || finishReason === "error") {
        return result("failed", text, { error: errors.at(-1) ?? "Agent stream failed.", finishReason });
      }
      if (finishReason === "length") return result("truncated", text, { finishReason });
      if (gatewayCalls.size > 0) {
        const remaining = timeoutMs - (Date.now() - start);
        if (attempt >= maxResumes || remaining <= 0) return result("pending", text, { finishReason });
        await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 5_000 * (attempt + 1))));
        continue;
      }
      if (finishReason === "stop") return result("completed", text, { finishReason });
      if (text.trim()) {
        return result("failed", text, { error: "Agent stream ended without a successful completion event.", finishReason });
      }
      break;
    }

    // Only correlate a polled answer with this run's user message. A previous
    // assistant reply in an existing thread is not evidence of completion.
    while (Date.now() - start < timeoutMs) {
      try {
        const timeout = Math.max(1, timeoutMs - (Date.now() - start));
        const thread = (await this.client.get(`/v1/agent-threads/${resolvedThreadId}`, { timeout })).data as Record<string, unknown> | null;
        if (thread?.status === "failed") return result("failed");
        if (thread?.status === "processed" || thread?.status === "idle") {
          const history = (await this.client.get(`/v1/agent-threads/${resolvedThreadId}/messages`, {
            timeout: Math.max(1, timeoutMs - (Date.now() - start)),
          })).data as { messages?: Array<{ id?: string; role: string; content: string }> };
          const messages = history.messages ?? [];
          const current = messages.findIndex(m => m.id === messageId && m.role === "user");
          if (current >= 0) {
            let finalAnswer: string | undefined;
            for (const message of messages.slice(current + 1)) {
              if (message.role === "user") break;
              if (message.role === "assistant") finalAnswer = message.content;
            }
            if (finalAnswer !== undefined) return result("completed", finalAnswer);
          }
        }
      } catch (error) {
        // Newly-created threads may briefly be absent. Auth, network and server
        // errors must remain actionable instead of being disguised as a timeout.
        if (error instanceof RequestTimeoutError) return result("timeout", "", { error: error.message });
        if (!(error instanceof NotFoundError)) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(pollIntervalMs, Math.max(0, timeoutMs - (Date.now() - start)))));
    }
    return result("timeout");
  }

  // ── Upload File (authenticated) ────────────────────────────────────
  async uploadFile(agentId: string, payload: unknown): Promise<unknown> {
    return (await this.client.post(`/v1/agents/${agentId}/upload-file`, { json: payload })).data;
  }

  // ── Get Upload Session ─────────────────────────────────────────────
  async getUploadSession(agentId: string, sessionId: string): Promise<unknown> {
    return (await this.client.get(`/v1/agents/${agentId}/upload-sessions/${sessionId}`)).data;
  }

  // ── Upload File Anonymous ──────────────────────────────────────────
  async uploadFileAnonymous(agentId: string, payload: unknown): Promise<unknown> {
    return (await this.client.post(`/v1/agents/anonymous/${agentId}/upload-file`, { json: payload })).data;
  }

  // ── Get Upload Session Anonymous ───────────────────────────────────
  async getUploadSessionAnonymous(agentId: string, sessionId: string): Promise<unknown> {
    return (await this.client.get(`/v1/agents/anonymous/${agentId}/upload-sessions/${sessionId}`)).data;
  }
}
