/**
 * Paperclip channel connector (thin).
 *
 * Translates Paperclip heartbeat POST → AF runtime call.
 * All execution logic lives in the AF runtime.
 */

import { PaperclipResource } from "@pixelml/agenticflow-sdk";
import type { ChannelConnector, InboundTask } from "../connector.js";

export interface PaperclipConnectorConfig {
  paperclipUrl: string;
}

const resourceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Paperclip payload IDs are interpolated into Paperclip API paths. Keep them
 * to a single path segment so a heartbeat cannot address unrelated endpoints.
 */
function requireResourceId(value: unknown, field: string): string {
  if (typeof value !== "string" || !resourceIdPattern.test(value) || value === "." || value === "..") {
    throw new Error(`Invalid ${field}: expected a single resource identifier.`);
  }
  return value;
}

export class PaperclipConnector implements ChannelConnector {
  readonly name = "paperclip";
  private pc: PaperclipResource;

  constructor(config: PaperclipConnectorConfig) {
    this.pc = new PaperclipResource({ baseUrl: config.paperclipUrl });
  }

  async parseWebhook(
    _headers: Record<string, string | string[] | undefined>,
    body: string,
  ): Promise<InboundTask | null> {
    const payload = JSON.parse(body) as {
      agentId?: string;
      runId?: string;
      context?: Record<string, unknown>;
    };

    if (!payload.agentId) throw new Error("Missing agentId in payload");
    const paperclipAgentId = requireResourceId(payload.agentId, "agentId");

    // Look up AF agent ID from Paperclip agent metadata
    const pcAgent = await this.pc.getAgent(paperclipAgentId);
    const meta = (pcAgent.metadata ?? {}) as Record<string, unknown>;
    const afAgentId = meta.af_agent_id as string | undefined;
    const afStreamUrl = meta.af_stream_url as string | undefined;

    if (!afAgentId) {
      throw new Error(`Agent ${payload.agentId} has no af_agent_id. Deploy via "af paperclip deploy" first.`);
    }

    // Build message from Paperclip context — handle missing/partial context
    const ctx = payload.context ?? {};
    const rawIssueId = (ctx.issueId ?? ctx.taskId ?? ctx.taskKey) as string | undefined;
    const issueId = rawIssueId ? requireResourceId(rawIssueId, "issueId") : undefined;
    const parts: string[] = [];

    if (ctx.wakeReason) parts.push(`Reason: ${ctx.wakeReason}`);

    if (issueId) {
      try {
        const issue = await this.pc.getIssue(issueId);
        const i = issue as unknown as Record<string, unknown>;
        parts.push(`Task: ${i.identifier ?? ""} — ${i.title}`);
        parts.push(`Priority: ${i.priority ?? "medium"} | Status: ${i.status ?? "unknown"}`);
        if (i.description) parts.push(`Description: ${i.description}`);
      } catch { /* issue fetch failed — continue without */ }
    }

    if (parts.length === 0) parts.push("Heartbeat triggered. Check your inbox for work.");

    // Use issueId as threadId so repeated heartbeats for the same task
    // reuse the same AF conversation thread (continuity, not duplication)
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const stableThreadId = issueId && uuidRe.test(issueId) ? issueId : undefined;

    return {
      afAgentId,
      afStreamUrl,
      message: parts.join("\n"),
      threadId: stableThreadId,
      label: (ctx.taskKey as string) ?? issueId ?? "heartbeat",
      replyContext: { issueId, agentId: paperclipAgentId },
    };
  }

  async postResult(task: InboundTask, resultText: string): Promise<void> {
    const issueId = task.replyContext.issueId as string | undefined;
    if (issueId && resultText) {
      await this.pc.addComment(requireResourceId(issueId, "issueId"), {
        body: `**Agent Response:**\n\n${resultText}`,
      });
    }
  }
}
