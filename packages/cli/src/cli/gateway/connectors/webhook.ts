/**
 * Generic webhook channel connector (thin).
 *
 * Accepts: { agent_id, message, thread_id?, task_id?, callback_url? }
 * The simplest way to send a task to an AF agent from any system.
 */

import type { ChannelConnector, InboundTask } from "../connector.js";
import { postJsonToSafeCallback } from "../url-safety.js";

export interface WebhookConnectorConfig {
  /** Allow callbacks to loopback/private addresses (opt-in, for local dev). */
  allowPrivateCallbacks?: boolean;
}

export class WebhookConnector implements ChannelConnector {
  readonly name = "webhook";
  private config: WebhookConnectorConfig;

  constructor(config: WebhookConnectorConfig = {}) {
    this.config = config;
  }

  async parseWebhook(
    _headers: Record<string, string | string[] | undefined>,
    body: string,
  ): Promise<InboundTask | null> {
    const p = JSON.parse(body) as {
      agent_id: string;
      message: string;
      task_id?: string;
      thread_id?: string;
      callback_url?: string;
    };

    if (!p.agent_id || !p.message) throw new Error("Required: agent_id, message");
    if (p.callback_url) {
      let callback: URL;
      try {
        callback = new URL(p.callback_url);
      } catch {
        throw new Error("Required: callback_url must be an absolute http(s) URL");
      }
      if (callback.protocol !== "https:" && callback.protocol !== "http:") {
        throw new Error("Required: callback_url must be an absolute http(s) URL");
      }
    }

    return {
      afAgentId: p.agent_id,
      message: p.message,
      threadId: p.thread_id,
      label: p.task_id ?? "webhook",
      replyContext: { callbackUrl: p.callback_url },
    };
  }

  async postResult(task: InboundTask, resultText: string): Promise<void> {
    const raw = task.replyContext.callbackUrl as string | undefined;
    if (raw) {
      await postJsonToSafeCallback(
        raw,
        {
          task: task.label,
          agent_id: task.afAgentId,
          thread_id: task.threadId,
          result: resultText,
        },
        { allowPrivate: this.config.allowPrivateCallbacks === true },
      );
    }
  }
}
