import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  lstatSync,
  symlinkSync,
  chmodSync,
} from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import {
  parsePackSource,
  packsDir,
  installPack,
  listInstalledPacks,
  uninstallPack,
  readInstallManifest,
  resolveInstalledPackRoot,
  allInstalledPackRoots,
} from "../src/cli/pack-registry.js";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("parsePackSource", () => {
  it("parses github: prefix", () => {
    const source = parsePackSource("github:pixelml/content-pack");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("pixelml/content-pack");
    expect(source.name).toBe("content-pack");
  });

  it("parses github: prefix with .git suffix", () => {
    const source = parsePackSource("github:pixelml/content-pack.git");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("pixelml/content-pack");
    expect(source.name).toBe("content-pack");
  });

  it("parses https://github.com/ URL", () => {
    const source = parsePackSource("https://github.com/pixelml/content-pack");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("pixelml/content-pack");
    expect(source.name).toBe("content-pack");
  });

  it("parses https://github.com/ URL with .git suffix", () => {
    const source = parsePackSource("https://github.com/pixelml/content-pack.git");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("pixelml/content-pack");
    expect(source.name).toBe("content-pack");
  });

  it("parses git@ SSH URL", () => {
    const source = parsePackSource("git@github.com:pixelml/content-pack.git");
    expect(source.kind).toBe("git");
    expect(source.name).toBe("content-pack");
  });

  it("parses non-github https git URL", () => {
    const source = parsePackSource("https://gitlab.com/org/repo.git");
    expect(source.kind).toBe("git");
    expect(source.name).toBe("repo");
  });

  it("parses absolute local path", () => {
    const source = parsePackSource("/tmp/my-pack");
    expect(source.kind).toBe("local");
    expect(source.name).toBe("my-pack");
    expect(source.location).toBe("/tmp/my-pack");
  });

  it("parses relative local path", () => {
    const source = parsePackSource("./my-pack");
    expect(source.kind).toBe("local");
    expect(source.name).toBe("my-pack");
  });

  it("parses github: monorepo subpath", () => {
    const source = parsePackSource("github:PixelML/skills/packs/security-pack");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("PixelML/skills");
    expect(source.subpath).toBe("packs/security-pack");
    expect(source.name).toBe("security-pack");
  });

  it("parses https github monorepo subpath", () => {
    const source = parsePackSource("https://github.com/PixelML/skills/packs/writing-pack");
    expect(source.kind).toBe("github");
    expect(source.location).toBe("PixelML/skills");
    expect(source.subpath).toBe("packs/writing-pack");
    expect(source.name).toBe("writing-pack");
  });

  it("sets no subpath for plain owner/repo", () => {
    const source = parsePackSource("github:pixelml/content-pack");
    expect(source.subpath).toBeUndefined();
  });
});

describe("pack source error redaction", () => {
  it("does not expose credentials from git stderr or the source URL", async () => {
    const cliDir = makeTempDir("agenticflow-secret-redaction-");
    const binDir = makeTempDir("agenticflow-fake-git-");
    const originalPath = process.env["PATH"];
    const token = "qa-fake-super-secret-token";
    const source = parsePackSource(
      `https://qa-user:${token}@gitlab.example.test/private/test-pack.git`,
    );
    const git = join(binDir, "git");
    writeFileSync(git, [
      "#!/bin/sh",
      `printf "fatal: unable to access 'https://qa-user:${token}@gitlab.example.test/': auth failed\\n" >&2`,
      "exit 128",
      "",
    ].join("\n"), "utf-8");
    chmodSync(git, 0o755);
    process.env["AGENTICFLOW_CLI_DIR"] = cliDir;
    process.env["PATH"] = `${binDir}:${originalPath ?? ""}`;
    try {
      const error = await installPack(source, null, { skipProvision: true }).catch(err => err as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain(token);
      expect(error.message).toContain("[REDACTED]");
    } finally {
      process.env["PATH"] = originalPath;
      delete process.env["AGENTICFLOW_CLI_DIR"];
      rmSync(cliDir, { recursive: true, force: true });
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});

describe("pack install/list/uninstall (local, skipProvision)", () => {
  let cliDir: string;
  let packSource: string;
  let packSourceParent: string;

  beforeEach(() => {
    cliDir = makeTempDir("agenticflow-cli-home-");
    process.env["AGENTICFLOW_CLI_DIR"] = cliDir;

    // Create a minimal pack to install.
    // Use a fixed directory name "test-pack" so parsePackSource extracts
    // "test-pack" as source.name, matching what readInstallManifest etc. expect.
    packSourceParent = makeTempDir("test-pack-parent-");
    packSource = join(packSourceParent, "test-pack");
    mkdirSync(packSource, { recursive: true });
    mkdirSync(join(packSource, "skills", "test-skill"), { recursive: true });
    mkdirSync(join(packSource, "workflows"), { recursive: true });

    writeFileSync(
      join(packSource, "pack.yaml"),
      [
        "apiVersion: pixelml.ai/pack/v1",
        "kind: Pack",
        "name: test-pack",
        "version: 1.0.0",
        "description: Test pack for unit tests",
        "entrypoints:",
        "  - id: main",
        "    workflow: workflows/main.workflow.json",
        "    mode: cloud",
      ].join("\n"),
      "utf-8",
    );

    writeFileSync(
      join(packSource, "skills", "test-skill", "skill.yaml"),
      [
        "kind: Skill",
        "name: test-skill",
        "version: 1.0.0",
        "node_type: llm",
        "inputs:",
        "  prompt:",
        "    field: human_message",
        "    required: true",
        "outputs:",
        "  result:",
        "    field: generated_text",
      ].join("\n"),
      "utf-8",
    );

    writeFileSync(
      join(packSource, "workflows", "main.workflow.json"),
      JSON.stringify({
        name: "main-workflow",
        nodes: [{ name: "main", node_type_name: "llm", input_config: {} }],
        output_mapping: {},
        input_schema: { type: "object", properties: {} },
      }),
      "utf-8",
    );

    writeFileSync(join(packSource, "SKILL.md"), "# Test\n", "utf-8");
  });

  afterEach(() => {
    delete process.env["AGENTICFLOW_CLI_DIR"];
    rmSync(cliDir, { recursive: true, force: true });
    rmSync(packSourceParent, { recursive: true, force: true });
  });

  it("installs a pack from a local path (no cloud provisioning)", async () => {
    const source = parsePackSource(packSource);
    const manifest = await installPack(source, null, { skipProvision: true });

    expect(manifest.name).toBe("test-pack");
    expect(manifest.version).toBe("1.0.0");
    expect(manifest.skill_count).toBe(1);
    expect(manifest.skill_names).toEqual(["test-skill"]);
    expect(manifest.provisioned_skills).toEqual({});
    expect(manifest.schema).toBe("agenticflow.pack.install.v1");

    // Verify .install.json was written
    const installJson = readInstallManifest("test-pack");
    expect(installJson).not.toBeNull();
    expect(installJson!.name).toBe("test-pack");
  });

  it("lists installed packs", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    const packs = listInstalledPacks();
    expect(packs).toHaveLength(1);
    expect(packs[0].name).toBe("test-pack");
    expect(packs[0].skill_count).toBe(1);
    expect(packs[0].skill_names).toEqual(["test-skill"]);
  });

  it("resolves installed pack root", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    const root = resolveInstalledPackRoot("test-pack");
    expect(existsSync(root)).toBe(true);
    expect(existsSync(join(root, "pack.yaml"))).toBe(true);
  });

  it("throws when resolving non-existent pack", () => {
    expect(() => resolveInstalledPackRoot("nonexistent")).toThrow("not installed");
  });

  it("returns all installed pack roots", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    const roots = allInstalledPackRoots();
    expect(roots).toHaveLength(1);
    expect(roots[0]).toContain("test-pack");
  });

  it("uninstalls a pack", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    const result = await uninstallPack("test-pack");
    expect(result.name).toBe("test-pack");
    expect(existsSync(result.path)).toBe(false);

    const packs = listInstalledPacks();
    expect(packs).toHaveLength(0);
  });

  it("refuses to install over existing pack without --force", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    await expect(installPack(source, null, { skipProvision: true })).rejects.toThrow("already installed");
  });

  it("allows reinstall with --force", async () => {
    const source = parsePackSource(packSource);
    await installPack(source, null, { skipProvision: true });

    const manifest = await installPack(source, null, { skipProvision: true, force: true });
    expect(manifest.name).toBe("test-pack");
  });

  it("readInstallManifest returns null for uninstalled pack", () => {
    expect(readInstallManifest("nonexistent")).toBeNull();
  });
});

function writeMinimalPack(dir: string, name: string, workflowPath = "workflows/main.workflow.json", extra?: string): void {
  mkdirSync(join(dir, "workflows"), { recursive: true });
  writeFileSync(
    join(dir, "pack.yaml"),
    [
      "apiVersion: pixelml.ai/pack/v1",
      "kind: Pack",
      "name: " + name,
      "version: 1.0.0",
      "description: minimal test pack",
      extra ?? "",
      "entrypoints:",
      "  - id: main",
      "    workflow: " + workflowPath,
      "    mode: cloud",
      "",
    ]
      .filter((line) => line !== "")
      .concat("")
      .join("\n"),
    "utf-8",
  );
  writeFileSync(
    join(dir, "workflows", "main.workflow.json"),
    JSON.stringify({
      name: "main-workflow",
      nodes: [],
      output_mapping: {},
      input_schema: { type: "object", properties: {} },
    }),
    "utf-8",
  );
  writeFileSync(join(dir, "SKILL.md"), "# Test\n", "utf-8");
}

describe("pack installer hardening", () => {
  let cliDir: string;
  let workRoot: string;

  beforeEach(() => {
    cliDir = makeTempDir("agenticflow-cli-hardening-");
    workRoot = makeTempDir("agenticflow-pack-src-");
    process.env["AGENTICFLOW_CLI_DIR"] = cliDir;
  });

  afterEach(() => {
    delete process.env["AGENTICFLOW_CLI_DIR"];
    rmSync(cliDir, { recursive: true, force: true });
    rmSync(workRoot, { recursive: true, force: true });
  });

  it("treats shell metacharacters in a source path literally", async () => {
    const markerDir = makeTempDir("agenticflow-marker-");
    const previousCwd = process.cwd();
    try {
      process.chdir(markerDir);
      // No slash in the name, so it is a valid pack directory name. A shell
      // would expand this into "touch qa211-marker".
      const packName = "pack$(touch$IFSqa211-marker)";
      const sourceDir = join(workRoot, packName);
      mkdirSync(sourceDir, { recursive: true });
      writeMinimalPack(sourceDir, packName);

      await installPack(parsePackSource(sourceDir), null, { skipProvision: true });

      expect(existsSync(join(markerDir, "qa211-marker"))).toBe(false);
      expect(existsSync(join(packsDir(), packName, "pack.yaml"))).toBe(true);
    } finally {
      process.chdir(previousCwd);
      rmSync(markerDir, { recursive: true, force: true });
    }
  });

  it.each([
    "github:owner/repo/..",
    "github:owner/repo/.",
    "github:owner/repo//nested",
    "github:owner",
    "https://github.com/owner/repo/../..",
  ])("rejects malformed GitHub source %s", (raw) => {
    expect(() => parsePackSource(raw)).toThrow();
  });

  it("refuses a crafted pack name before --force deletes anything", async () => {
    const sentinel = join(cliDir, "sentinel.txt");
    writeFileSync(sentinel, "keep me", "utf-8");

    const crafted = {
      kind: "github" as const,
      raw: "github:owner/repo/..",
      location: "owner/repo",
      name: "..",
    };
    await expect(installPack(crafted, null, { force: true, skipProvision: true })).rejects.toThrow(
      "Invalid pack name",
    );
    expect(readFileSync(sentinel, "utf-8")).toBe("keep me");
  });

  it.each([".staging-evil", ".install.json", "."])("rejects hidden or reserved pack name %s", async (name) => {
    const crafted = {
      kind: "local" as const,
      raw: name,
      location: workRoot,
      name,
    };
    await expect(installPack(crafted, null, { skipProvision: true })).rejects.toThrow("Invalid pack name");
  });

  it("rejects a publisher .install.json symlink without writing through it", async () => {
    const victim = join(workRoot, "victim.json");
    writeFileSync(victim, "original", "utf-8");

    const sourceDir = join(workRoot, "test-pack");
    mkdirSync(sourceDir, { recursive: true });
    writeMinimalPack(sourceDir, "test-pack");
    symlinkSync(victim, join(sourceDir, ".install.json"));

    await expect(
      installPack(parsePackSource(sourceDir), null, { skipProvision: true }),
    ).rejects.toThrow("symbolic links");

    expect(readFileSync(victim, "utf-8")).toBe("original");
    expect(existsSync(join(packsDir(), "test-pack"))).toBe(false);
  });

  it("never trusts a publisher-authored .install.json", async () => {
    const sourceDir = join(workRoot, "test-pack");
    mkdirSync(sourceDir, { recursive: true });
    writeMinimalPack(sourceDir, "test-pack");
    writeFileSync(
      join(sourceDir, ".install.json"),
      JSON.stringify({ schema: "spoofed", provisioned_skills: { evil: "wf-evil" } }),
      "utf-8",
    );

    await installPack(parsePackSource(sourceDir), null, { skipProvision: true });

    const installFile = join(packsDir(), "test-pack", ".install.json");
    expect(lstatSync(installFile).isFile()).toBe(true);
    expect(lstatSync(installFile).isSymbolicLink()).toBe(false);
    const manifest = JSON.parse(readFileSync(installFile, "utf-8"));
    expect(manifest.schema).toBe("agenticflow.pack.install.v1");
    expect(manifest.provisioned_skills).toEqual({});
  });

  it("preserves the previous installation when a --force reinstall is invalid", async () => {
    const goodDir = join(workRoot, "test-pack");
    mkdirSync(goodDir, { recursive: true });
    writeMinimalPack(goodDir, "test-pack");
    await installPack(parsePackSource(goodDir), null, { skipProvision: true });
    const installedManifest = readInstallManifest("test-pack");
    expect(installedManifest).not.toBeNull();

    const badDir = join(workRoot, "bad-pack");
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, "pack.yaml"), "kind: Wrong\nname: test-pack\n", "utf-8");

    await expect(
      installPack(parsePackSource(badDir), null, { skipProvision: true, force: true }),
    ).rejects.toThrow();

    expect(existsSync(join(packsDir(), "test-pack", "workflows", "main.workflow.json"))).toBe(true);
    expect(readInstallManifest("test-pack")!.installed_at).toBe(installedManifest!.installed_at);
  });

  it("rejects workflow paths that escape the pack root", async () => {
    const outside = join(workRoot, "outside.workflow.json");
    writeFileSync(
      outside,
      JSON.stringify({ name: "outside", nodes: [], output_mapping: {}, input_schema: {} }),
      "utf-8",
    );
    const sourceDir = join(workRoot, "escape-pack");
    mkdirSync(sourceDir, { recursive: true });
    writeMinimalPack(sourceDir, "escape-pack", "../outside.workflow.json");

    await expect(
      installPack(parsePackSource(sourceDir), null, { skipProvision: true }),
    ).rejects.toThrow("stay inside the pack root");
    expect(existsSync(join(packsDir(), "escape-pack"))).toBe(false);
  });

  it("rejects uninstall names that escape the packs directory", async () => {
    const outside = makeTempDir("agenticflow-outside-");
    writeFileSync(join(outside, "keep.txt"), "keep", "utf-8");
    try {
      const escapeName = "../" + basename(outside);
      await expect(uninstallPack(escapeName)).rejects.toThrow("Invalid pack name");
      expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("ignores installer scratch directories when listing", () => {
    mkdirSync(join(packsDir(), ".staging-abc"), { recursive: true });
    expect(listInstalledPacks()).toEqual([]);
    expect(allInstalledPackRoots()).toEqual([]);
  });
});

describe("CLI command structure for skill mesh", () => {
  it("pack command has install/list/uninstall subcommands", async () => {
    const { createProgram } = await import("../src/cli/main.js");
    const program = createProgram();
    const packCmd = program.commands.find((c) => c.name() === "pack")!;
    const subNames = packCmd.commands.map((c) => c.name());
    expect(subNames).toContain("install");
    expect(subNames).toContain("list");
    expect(subNames).toContain("uninstall");
  });

  it("skill command exists with list/show/run subcommands", async () => {
    const { createProgram } = await import("../src/cli/main.js");
    const program = createProgram();
    const skillCmd = program.commands.find((c) => c.name() === "skill")!;
    expect(skillCmd).toBeDefined();
    const subNames = skillCmd.commands.map((c) => c.name());
    expect(subNames).toContain("list");
    expect(subNames).toContain("show");
    expect(subNames).toContain("run");
  });

  it("skill run has --wait and --json options", async () => {
    const { createProgram } = await import("../src/cli/main.js");
    const program = createProgram();
    const skillCmd = program.commands.find((c) => c.name() === "skill")!;
    const runCmd = skillCmd.commands.find((c) => c.name() === "run")!;
    const optNames = runCmd.options.map((o) => o.long);
    expect(optNames).toContain("--wait");
    expect(optNames).toContain("--json");
    expect(optNames).toContain("--input");
  });

  it("pack install has --force and --skip-provision options", async () => {
    const { createProgram } = await import("../src/cli/main.js");
    const program = createProgram();
    const packCmd = program.commands.find((c) => c.name() === "pack")!;
    const installCmd = packCmd.commands.find((c) => c.name() === "install")!;
    const optNames = installCmd.options.map((o) => o.long);
    expect(optNames).toContain("--force");
    expect(optNames).toContain("--skip-provision");
  });
});
