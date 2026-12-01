import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgenticFlowSDK } from "../src/core.js";
import { DeterministicHTTPClient } from "../src/http.js";
import { RequestTimeoutError } from "../src/exceptions.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each(["request", "requestRaw"] as const)("%s keeps the deadline active while consuming the body", async method => {
  const cancel = vi.fn();
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({ cancel })));
  const http = new DeterministicHTTPClient({ timeout: 50 });
  const response = await http[method]({ method: "GET", url: "https://qa.invalid" });
  const result = response.text().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
  await vi.advanceTimersByTimeAsync(51);
  // Race with a marker lets the pre-fix implementation fail immediately, rather
  // than hanging until Vitest's timeout because it abandoned the deadline.
  const settled = await Promise.race([result, Promise.resolve({ error: undefined })]);
  expect(settled.error).toBeInstanceOf(RequestTimeoutError);
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("clears the request deadline after a complete body", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
  const sdk = new AgenticFlowSDK({ baseUrl: "https://qa.invalid", timeout: 50 });
  expect((await sdk.get('/fixture')).data).toEqual({ ok: true });
  expect(vi.getTimerCount()).toBe(0);
});

it("clears the request deadline when a caller cancels a stream", async () => {
  const cancel = vi.fn();
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({ cancel })));
  const http = new DeterministicHTTPClient({ timeout: 50 });
  const response = await http.requestRaw({ method: "GET", url: "https://qa.invalid" });
  await response.body!.cancel();
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["request", "requestRaw"] as const)("%s respects an existing Content-Type regardless of header case", async method => {
  let sent: Headers | undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent = new Headers(init.headers);
    return new Response(null, { status: 204 });
  });
  await new DeterministicHTTPClient()[method]({ method: "POST", url: "https://qa.invalid", json: { ok: true }, headers: { "Content-Type": "application/vnd.test+json" } });
  expect(sent!.get("content-type")).toBe("application/vnd.test+json");
});
