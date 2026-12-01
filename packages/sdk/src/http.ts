/**
 * Deterministic HTTP transport layer used by the SDK core.
 */

import { NetworkError, RequestTimeoutError } from "./exceptions.js";

export type Timeout = number;

export class DeterministicHTTPClient {
  private timeout: Timeout;

  constructor(options?: { timeout?: Timeout }) {
    this.timeout = options?.timeout ?? 120_000;
  }

  async request(options: {
    method: string;
    url: string;
    params?: Record<string, unknown> | null;
    headers?: Record<string, string> | null;
    json?: unknown;
    data?: unknown;
    timeout?: Timeout | null;
  }): Promise<Response> {
    const effectiveHeaders = normalizeHeaders(options.headers);
    const effectiveTimeout = options.timeout ?? this.timeout;

    let url = options.url;
    const normalizedParams = normalizeParams(options.params);
    if (normalizedParams) {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(normalizedParams)) {
        if (Array.isArray(value)) {
          for (const v of value) searchParams.append(key, v);
        } else {
          searchParams.append(key, value);
        }
      }
      const qs = searchParams.toString();
      if (qs) url += (url.includes("?") ? "&" : "?") + qs;
    }

    let body: string | undefined;
    if (options.json !== undefined && options.json !== null) {
      body = JSON.stringify(options.json);
      if (!Object.keys(effectiveHeaders).some(key => key.toLowerCase() === "content-type")) {
        effectiveHeaders["content-type"] = "application/json";
      }
    } else if (typeof options.data === "string") {
      body = options.data;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const response = await fetch(url, {
        method: options.method,
        headers: effectiveHeaders,
        body,
        signal: controller.signal,
      });
      return withBodyDeadline(response, controller, timer);
    } catch (err: unknown) {
      clearTimeout(timer);
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new RequestTimeoutError("Request timed out.", { cause: err });
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new NetworkError(`Network request failed for ${url}: ${message}`, {
        cause: err instanceof Error ? err : undefined,
      });
    }
  }

  /**
   * Make an HTTP request and return the raw Response without consuming the body.
   * Used for streaming responses where the caller needs to read the body
   * as a stream.
   */
  async requestRaw(options: {
    method: string;
    url: string;
    params?: Record<string, unknown> | null;
    headers?: Record<string, string> | null;
    json?: unknown;
    timeout?: Timeout | null;
  }): Promise<Response> {
    const effectiveHeaders = normalizeHeaders(options.headers);
    const effectiveTimeout = options.timeout ?? this.timeout;

    let url = options.url;
    const normalizedParams = normalizeParams(options.params);
    if (normalizedParams) {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(normalizedParams)) {
        if (Array.isArray(value)) {
          for (const v of value) searchParams.append(key, v);
        } else {
          searchParams.append(key, value);
        }
      }
      const qs = searchParams.toString();
      if (qs) url += (url.includes("?") ? "&" : "?") + qs;
    }

    let body: string | undefined;
    if (options.json !== undefined && options.json !== null) {
      body = JSON.stringify(options.json);
      if (!Object.keys(effectiveHeaders).some(key => key.toLowerCase() === "content-type")) {
        effectiveHeaders["content-type"] = "application/json";
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const response = await fetch(url, {
        method: options.method,
        headers: effectiveHeaders,
        body,
        signal: controller.signal,
      });
      return withBodyDeadline(response, controller, timer);
    } catch (err: unknown) {
      clearTimeout(timer);
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new RequestTimeoutError("Request timed out.", { cause: err });
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new NetworkError(`Network request failed for ${url}: ${message}`, {
        cause: err instanceof Error ? err : undefined,
      });
    }
  }
}

/** Retain the deadline until the body completes, errors, or is cancelled. */
function withBodyDeadline(response: Response, controller: AbortController, timer: ReturnType<typeof setTimeout>): Response {
  if (!response.body) {
    clearTimeout(timer);
    return response;
  }
  const reader = response.body.getReader();
  let onAbort: () => void;
  const cleanup = () => {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      onAbort = () => {
        cleanup();
        stream.error(new RequestTimeoutError("Request timed out while reading the response body."));
        void reader.cancel().catch(() => {});
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      if (controller.signal.aborted) onAbort();
    },
    async pull(stream) {
      try {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) return;
        if (done) {
          cleanup();
          stream.close();
          reader.releaseLock();
        } else {
          stream.enqueue(value);
        }
      } catch (error) {
        cleanup();
        stream.error(controller.signal.aborted
          ? new RequestTimeoutError("Request timed out while reading the response body.")
          : error);
      }
    },
    async cancel(reason) {
      cleanup();
      await reader.cancel(reason);
    },
  });
  const wrapped = new Response(body, {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
  // Response's constructor cannot set network metadata. Preserve it for SDK
  // diagnostics while exposing the deadline-aware body as a native Response.
  Object.defineProperties(wrapped, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type },
  });
  return wrapped;
}

function normalizeHeaders(
  headers: Record<string, string> | null | undefined,
): Record<string, string> {
  if (!headers) return {};
  const normalized: Record<string, string> = {};
  for (const key of Object.keys(headers).sort()) {
    const value = headers[key];
    if (value != null) {
      normalized[key] = String(value);
    }
  }
  return normalized;
}

function normalizeParams(
  params: Record<string, unknown> | null | undefined,
): Record<string, string | string[]> | null {
  if (!params) return null;
  const normalized: Record<string, string | string[]> = {};
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value == null) continue;
    if (Array.isArray(value)) {
      normalized[key] = value.map(scalarToQuery);
    } else {
      normalized[key] = scalarToQuery(value);
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

function scalarToQuery(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}
