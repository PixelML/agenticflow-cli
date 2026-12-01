import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProgram } from "../src/cli/main.js";
import { writePrivateAuthFile } from "../src/cli/auth-input.js";

const operationPath = "/v1/qa211-policy-probe";
const operationId = "post_v1_qa211-policy-probe";

let directory: string;
let output: unknown[];
let fetchMock: ReturnType<typeof vi.fn>;
let originalArgv: string[];
let originalExitCode: typeof process.exitCode;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "qa211-cli-hardening-"));
  for (const key of Object.keys(process.env).filter((key) => key.startsWith("AGENTICFLOW_"))) {
    vi.stubEnv(key, undefined);
  }
  vi.stubEnv("AGENTICFLOW_CLI_DIR", directory);
  vi.stubEnv("AGENTICFLOW_API_KEY", "fake-key");
  output = [];
  originalArgv = process.argv;
  originalExitCode = process.exitCode;
  process.argv = ["node", "af", "--json"];
  process.exitCode = undefined;
  vi.spyOn(console, "log").mockImplementation((value) => output.push(JSON.parse(String(value))));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`EXIT:${code}`);
  });
  fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

async function runCli(...args: string[]): Promise<void> {
  await createProgram().exitOverride().parseAsync([...args, "--json"], { from: "user" });
}

function writePolicy(policy: Record<string, unknown>): void {
  writeFileSync(join(directory, "policy.json"), JSON.stringify(policy), "utf-8");
}

describe("generic call policy enforcement", () => {
  it.each([
    ["blocklist", { allowlist: [], blocklist: [operationId] }],
    ["allowlist", { allowlist: ["another_operation"], blocklist: [] }],
    ["spend ceiling", { allowlist: [], blocklist: [], spend_ceiling: 0.5 }],
  ])("rejects %s violations before fetch", async (_label, policy) => {
    writePolicy({ version: 1, ...policy });
    await expect(runCli("call", "--method", "POST", "--path", operationPath))
      .rejects.toThrow("EXIT:1");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(output.at(-1)).toMatchObject({ code: expect.any(String) });
  });

  it("rejects malformed policy before fetch", async () => {
    writePolicy({ version: 1, blocklist: "not-an-array" });
    await expect(runCli("call", "--method", "POST", "--path", operationPath))
      .rejects.toThrow("EXIT:1");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(output.at(-1)).toMatchObject({ code: "policy_invalid" });
  });

  it("keeps dry-run offline without requiring a valid policy", async () => {
    writeFileSync(join(directory, "policy.json"), "{invalid", "utf-8");
    await runCli("call", "--method", "POST", "--path", operationPath, "--dry-run");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(output.at(-1)).toMatchObject({ dry_run: true, operation_id: operationId });
  });
});

describe("credential file hardening", () => {
  it("refuses to follow a symlink and leaves its target unchanged", () => {
    const victim = join(directory, "victim.json");
    const credentialPath = join(directory, "auth.json");
    writeFileSync(victim, "do-not-touch", "utf-8");
    symlinkSync(victim, credentialPath);

    expect(() => writePrivateAuthFile(credentialPath, { api_key: "fake" })).toThrow();
    expect(readFileSync(victim, "utf-8")).toBe("do-not-touch");
  });
});

describe("release workflow input safety", () => {
  it("validates release tags and avoids direct step-output interpolation in shell", () => {
    const workflow = readFileSync(
      new URL("../../../.github/workflows/release-node.yaml", import.meta.url),
      "utf-8",
    );
    expect(workflow).toContain("Release tag must carry a SemVer version after cli-v.");
    expect(workflow).toContain("Release tag must carry a SemVer version after sdk-v.");
    expect(workflow.match(/VERSION: \$\{\{ steps\.meta\.outputs\.version \}\}/g)).toHaveLength(4);
    expect(workflow).not.toContain('npm version "${{ steps.meta.outputs.version }}');
    expect(workflow).not.toContain('echo "## CLI v${{ steps.meta.outputs.version }}');
    expect(workflow).not.toContain('echo "## SDK v${{ steps.meta.outputs.version }}');
  });
});
