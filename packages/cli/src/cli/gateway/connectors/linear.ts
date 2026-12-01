/**
 * Linear channel connector (thin).
 *
 * Translates Linear webhooks → AF runtime call.
 * Linear webhook events: issue.create, issue.update, comment.create.
 */

import type { ChannelConnector, InboundTask } from "../connector.js";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Marker on comments written by the gateway. Used to break the feedback loop. */
export const AGENT_COMMENT_MARKER = "<!-- af-gateway -->";
const LINEAR_DELIVERY_MAX_AGE_MS = 60_000;
const DELIVERY_CACHE_LIMIT = 4096;

export interface LinearConnectorConfig {
  linearApiKey: string;
  /** Team key → AF agent ID. e.g. { "ENG": "af-uuid" } */
  agentMapping: Record<string, string>;
  /** Linear webhook signing secret. Recommended whenever the gateway is reachable. */
  webhookSecret?: string;
}

function verifyLinearSignature(secret: string, body: string, signature: string): boolean {
  const expected = createHmac("sha256", secret).update(body, "utf-8").digest();
  const received = Buffer.from(signature.trim(), "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const seenDeliveries = new Map<string, number>();

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Enforce Linear's freshness check and reject repeated delivery IDs. */
function assertFreshLinearDelivery(
  headers: Record<string, string | string[] | undefined>,
  webhookTimestamp: unknown,
  webhookId: unknown,
): void {
  const timestamp = typeof webhookTimestamp === "number"
    ? webhookTimestamp
    : Number.NaN;
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > LINEAR_DELIVERY_MAX_AGE_MS) {
    throw new Error("Unauthorized: stale Linear webhook timestamp.");
  }

  const rawDeliveryId = headerValue(headers, "linear-delivery") ?? webhookId;
  if (typeof rawDeliveryId !== "string" || rawDeliveryId.trim().length === 0 || rawDeliveryId.length > 200) {
    throw new Error("Unauthorized: missing Linear delivery ID.");
  }
  const deliveryId = rawDeliveryId.trim();
  const now = Date.now();
  for (const [id, seenAt] of seenDeliveries) {
    if (now - seenAt <= LINEAR_DELIVERY_MAX_AGE_MS) break;
    seenDeliveries.delete(id);
  }
  if (seenDeliveries.has(deliveryId)) {
    throw new Error("Unauthorized: duplicate Linear webhook delivery.");
  }
  seenDeliveries.set(deliveryId, now);
  while (seenDeliveries.size > DELIVERY_CACHE_LIMIT) {
    const oldest = seenDeliveries.keys().next().value as string | undefined;
    if (!oldest) break;
    seenDeliveries.delete(oldest);
  }
}

async function linearGql(apiKey: string, query: string, variables?: Record<string, unknown>): Promise<unknown> {
  const resp = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: apiKey },
    body: JSON.stringify({ query, variables }),
  });
  if (!resp.ok) throw new Error(`Linear API ${resp.status}`);
  const result = (await resp.json()) as { data?: unknown; errors?: unknown[] };
  if (result.errors) throw new Error(JSON.stringify(result.errors));
  return result.data;
}

export class LinearConnector implements ChannelConnector {
  readonly name = "linear";

  constructor(private config: LinearConnectorConfig) {}

  get webhookAuth(): "gateway-secret" | "provider-signature" {
    return this.config.webhookSecret ? "provider-signature" : "gateway-secret";
  }

  async parseWebhook(
    headers: Record<string, string | string[] | undefined>,
    body: string,
  ): Promise<InboundTask | null> {
    if (this.config.webhookSecret) {
      const rawSignature = headers["linear-signature"];
      const signature = Array.isArray(rawSignature) ? rawSignature[0] : rawSignature;
      if (!signature || !verifyLinearSignature(this.config.webhookSecret, body, signature)) {
        throw new Error("Unauthorized: invalid Linear webhook signature.");
      }
    }

    const payload = JSON.parse(body) as {
      action: string;
      type: string;
      data: Record<string, unknown>;
      webhookTimestamp?: number;
      webhookId?: string;
    };

    if (this.config.webhookSecret) {
      assertFreshLinearDelivery(headers, payload.webhookTimestamp, payload.webhookId);
    }

    const isIssue = payload.type === "Issue" && ["create", "update"].includes(payload.action);
    const isComment = payload.type === "Comment" && payload.action === "create";
    if (!isIssue && !isComment) return null;

    // The gateway writes comments back to Linear; those comments raise another
    // webhook event. Ignore our own output instead of re-running the agent.
    if (isComment) {
      const commentBody = String(payload.data.body ?? "");
      if (commentBody.includes(AGENT_COMMENT_MARKER) || commentBody.startsWith("**Agent Response:**")) {
        return null;
      }
    }

    const issueId = isComment ? payload.data.issueId as string : payload.data.id as string;

    // Fetch issue for context
    const data = (await linearGql(this.config.linearApiKey, `
      query($id: String!) {
        issue(id: $id) {
          id identifier title description priorityLabel
          state { name }
          team { key }
        }
      }
    `, { id: issueId })) as { issue: Record<string, unknown> };

    const issue = data.issue;
    const team = issue.team as Record<string, unknown> | undefined;
    const teamKey = (team?.key as string) ?? "";
    const afAgentId = this.config.agentMapping[teamKey];
    if (!afAgentId) return null; // No agent for this team

    const state = issue.state as Record<string, unknown> | undefined;
    const parts = [
      `Task: ${issue.identifier} — ${issue.title}`,
      `Priority: ${issue.priorityLabel ?? "medium"} | Status: ${state?.name ?? "unknown"}`,
    ];
    if (issue.description) parts.push(`Description: ${issue.description}`);
    if (isComment && payload.data.body) parts.push(`New comment: ${payload.data.body}`);

    return {
      afAgentId,
      message: parts.join("\n"),
      threadId: issueId,
      label: (issue.identifier as string) ?? issueId,
      replyContext: { issueId, teamKey },
    };
  }

  async postResult(task: InboundTask, resultText: string): Promise<void> {
    const issueId = task.replyContext.issueId as string;
    if (issueId && resultText) {
      await linearGql(this.config.linearApiKey, `
        mutation($issueId: String!, $body: String!) {
          commentCreate(input: { issueId: $issueId, body: $body }) { success }
        }
      `, { issueId, body: `**Agent Response:**\n\n${resultText}\n\n${AGENT_COMMENT_MARKER}` });
    }
  }
}
