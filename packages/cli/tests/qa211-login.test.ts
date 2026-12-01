import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createProgram } from "../src/cli/main.js";

let directory: string;
let messages: string[];
let originalArgv: string[];
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "qa211-login-"));
  for (const key of Object.keys(process.env).filter(key => key.startsWith("AGENTICFLOW_"))) vi.stubEnv(key, undefined);
  vi.stubEnv("AGENTICFLOW_CLI_DIR", directory);
  messages = [];
  originalArgv = process.argv;
  process.argv = ["node", "af", "--json"];
  vi.spyOn(console, "log").mockImplementation(value => { messages.push(String(value)); });
  vi.spyOn(console, "error").mockImplementation(value => { messages.push(String(value)); });
  vi.spyOn(process, "exit").mockImplementation(code => { throw new Error(`EXIT:${code}`); });
});
afterEach(() => {
  process.argv = originalArgv;
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});
const configPath = () => join(directory, "auth.json");
const readConfig = () => JSON.parse(readFileSync(configPath(), "utf8"));
async function cli(...args: string[]) {
  await createProgram().exitOverride().parseAsync([...args, "--json"], { from: "user" });
  return messages.at(-1)!;
}
async function login(profile = "default") {
  return cli("--api-key", "fake-qa-key", "--workspace-id", `ws-${profile}`, "--project-id", `project-${profile}`, "login", "--profile", profile);
}

it("login creates a private credential file and returns JSON without credentials", async () => {
  const result = JSON.parse(await login());
  expect(result).toMatchObject({ profile: "default", saved: true });
  expect(JSON.stringify(result)).not.toContain("fake-qa-key");
  expect(readConfig().profiles.default.api_key).toBe("fake-qa-key");
  if (process.platform !== "win32") expect(statSync(configPath()).mode & 0o777).toBe(0o600);
});

it("login tightens existing permissions and activates the selected profile", async () => {
  await login("first");
  chmodSync(configPath(), 0o644);
  await login("second");
  const who = JSON.parse(await cli("whoami"));
  expect(who).toMatchObject({ profile: "second", workspace_id: "ws-second", project_id: "project-second" });
  expect(readConfig().profiles.first.api_key).toBe("fake-qa-key");
  if (process.platform !== "win32") expect(statSync(configPath()).mode & 0o777).toBe(0o600);
});

it("imports private credentials with a JSON result and activates the imported profile", async () => {
  await login("old");
  chmodSync(configPath(), 0o644);
  const envFile = join(directory, "input.env");
  writeFileSync(envFile, "AGENTICFLOW_API_KEY=fake-imported-key\nAGENTICFLOW_WORKSPACE_ID=imported-workspace\nAGENTICFLOW_PROJECT_ID=imported-project\n");
  const result = JSON.parse(await cli("auth", "import-env", "--file", envFile, "--profile", "imported"));
  expect(result).toMatchObject({ profile: "imported", saved: true });
  expect(JSON.stringify(result)).not.toContain("fake-imported-key");
  expect(JSON.parse(await cli("whoami"))).toMatchObject({ profile: "imported", workspace_id: "imported-workspace" });
  if (process.platform !== "win32") expect(statSync(configPath()).mode & 0o777).toBe(0o600);
});

it("logout returns JSON for profile removal and already-logged-out states", async () => {
  await login("first"); await login("second");
  chmodSync(configPath(), 0o644);
  expect(JSON.parse(await cli("logout", "--profile", "second", "--yes"))).toMatchObject({ removed: true, profile: "second" });
  expect(JSON.parse(await cli("whoami"))).toMatchObject({ profile: "first" });
  if (process.platform !== "win32") expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await cli("logout", "--yes"))).toMatchObject({ removed: true });
  expect(existsSync(configPath())).toBe(false);
  expect(JSON.parse(await cli("logout", "--yes"))).toMatchObject({ removed: false });
});

it("uses legacy API-key env configuration for non-interactive login", async () => {
  vi.stubEnv("AGENTICFLOW_PUBLIC_API_KEY", "legacy-fake-key");
  const input = new PassThrough();
  vi.spyOn(process, "stdin", "get").mockReturnValue(input as typeof process.stdin);
  const work = cli("login");
  input.end();
  const result = await Promise.race([work.then(() => "saved"), new Promise(resolve => setTimeout(() => resolve("pending"), 100))]);
  expect(result).toBe("saved");
  expect(readConfig().profiles.default.api_key).toBe("legacy-fake-key");
});

it("fails promptly on non-interactive login without credentials instead of silently exiting on EOF", async () => {
  const input = new PassThrough();
  vi.spyOn(process, "stdin", "get").mockReturnValue(input as typeof process.stdin);
  const work = cli("login").then(() => "saved", () => "failed");
  input.end();
  expect(await Promise.race([work, new Promise(resolve => setTimeout(() => resolve("pending"), 100))])).toBe("failed");
  expect(existsSync(configPath())).toBe(false);
});

function terminal() {
  const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: vi.fn() });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
  let text = "";
  output.on("data", chunk => { text += String(chunk); });
  vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
  vi.spyOn(process, "stdout", "get").mockReturnValue(output as unknown as typeof process.stdout);
  vi.spyOn(process, "stderr", "get").mockReturnValue(output as unknown as typeof process.stderr);
  return { input, output, text: () => text };
}

it("masks typed API keys while supporting backspace", async () => {
  const tty = terminal();
  const work = cli("--workspace-id", "ws", "--project-id", "p", "login");
  tty.input.write("fake-secretX\u007f\r");
  await work;
  expect(readConfig().profiles.default.api_key).toBe("fake-secret");
  expect(tty.text()).not.toContain("fake-secret");
  expect(tty.input.setRawMode).toHaveBeenLastCalledWith(false);
  expect(tty.input.isPaused()).toBe(true);
});

it("cancels secret input on Ctrl-C and restores terminal state without saving", async () => {
  const tty = terminal();
  const work = cli("--workspace-id", "ws", "--project-id", "p", "login");
  const assertion = expect(work).rejects.toThrow();
  tty.input.write("fake-secret\u0003");
  await assertion;
  expect(existsSync(configPath())).toBe(false);
  expect(tty.text()).not.toContain("fake-secret");
  expect(tty.input.setRawMode).toHaveBeenLastCalledWith(false);
});
