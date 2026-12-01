import { afterEach, expect, it, vi } from "vitest";
import { AgenticFlowSDK } from "../src/core.js";

afterEach(() => vi.unstubAllGlobals());
it.each([false, true])("replaces Authorization case-insensitively for streaming=%s", async streaming => {
  let received: Headers | undefined;
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    received = new Headers(options.headers);
    return new Response(null, { status: 204 });
  });
  const sdk = new AgenticFlowSDK({ apiKey: "default-key", baseUrl: "https://qa.invalid" });
  const options = { headers: { authorization: "Bearer override-key" } };
  if (streaming) await sdk.requestStream("POST", "/fixture", options);
  else await sdk.get("/fixture", options);
  expect(received!.get("authorization")).toBe("Bearer override-key");
});
