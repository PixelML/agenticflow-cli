import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPackManifest,
  packTemplateFiles,
  scaffoldPack,
  validatePackAtPath,
} from "../src/cli/pack.js";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("pack helpers", () => {
  it("scaffoldPack creates and skips files based on --force behavior", () => {
    const dir = makeTempDir("agenticflow-pack-scaffold-");
    try {
      const files = packTemplateFiles("video-editing");
      const first = scaffoldPack(dir, files, false);
      expect(first.created.length).toBeGreaterThan(0);
      expect(first.skipped.length).toBe(0);

      const second = scaffoldPack(dir, files, false);
      expect(second.created.length).toBe(0);
      expect(second.skipped.length).toBeGreaterThan(0);

      const forced = scaffoldPack(dir, files, true);
      expect(forced.created.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validatePackAtPath validates a minimal pack layout", () => {
    const dir = makeTempDir("agenticflow-pack-validate-");
    try {
      mkdirSync(join(dir, "workflows"), { recursive: true });
      mkdirSync(join(dir, "inputs"), { recursive: true });
      mkdirSync(join(dir, "schemas"), { recursive: true });
      mkdirSync(join(dir, "tools"), { recursive: true });

      writeFileSync(
        join(dir, "pack.yaml"),
        [
          "apiVersion: pixelml.ai/pack/v1",
          "kind: Pack",
          "name: minimal-pack",
          "version: 0.1.0",
          "entrypoints:",
          "  - id: main",
          "    workflow: workflows/main.workflow.json",
          "    default_input: inputs/main.run.json",
          "    mode: hybrid",
          "artifacts:",
          "  contracts:",
          "    timeline: schemas/timeline.schema.json",
          "    report: schemas/report.schema.json",
          "",
        ].join("\n"),
        "utf-8",
      );

      writeFileSync(join(dir, "SKILL.md"), "# Minimal Pack\n", "utf-8");
      writeFileSync(
        join(dir, "workflows/main.workflow.json"),
        JSON.stringify(
          {
            name: "main-workflow",
            nodes: [],
            output_mapping: {},
            input_schema: { type: "object", properties: {} },
          },
          null,
          2,
        ),
        "utf-8",
      );
      writeFileSync(join(dir, "inputs/main.run.json"), JSON.stringify({ topic: "demo" }, null, 2), "utf-8");
      writeFileSync(join(dir, "schemas/timeline.schema.json"), JSON.stringify({ type: "object" }, null, 2), "utf-8");
      writeFileSync(join(dir, "schemas/report.schema.json"), JSON.stringify({ type: "object" }, null, 2), "utf-8");
      writeFileSync(
        join(dir, "tools/av.tool.yaml"),
        ["tool: av.ingest", "cmd:", "  - av", "  - ingest"].join("\n"),
        "utf-8",
      );

      const summary = validatePackAtPath(dir);
      expect(summary.valid).toBe(true);
      expect(summary.errors).toHaveLength(0);

      const { manifest } = loadPackManifest(dir);
      expect(manifest.name).toBe("minimal-pack");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps generated manifest names as YAML data", () => {
    const dir = makeTempDir("agenticflow-pack-name-");
    try {
      const name = "pack: injected\nmalicious: true";
      const result = scaffoldPack(dir, { "pack.yaml": packTemplateFiles(name)["pack.yaml"] });
      expect(result.created).toEqual(["pack.yaml"]);
      expect(loadPackManifest(dir).manifest.name).toBe(name);
      expect(loadPackManifest(dir).manifest).not.toHaveProperty("malicious");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses scaffold paths that resolve outside the target", () => {
    const dir = makeTempDir("agenticflow-pack-scaffold-escape-");
    try {
      expect(() => scaffoldPack(dir, { "../outside.txt": "no" })).toThrow(/outside/i);
      expect(() => scaffoldPack(dir, { "nested/file.txt": "ok" })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to scaffold through a symlinked parent directory", () => {
    const parent = makeTempDir("agenticflow-pack-scaffold-symlink-");
    const root = join(parent, "pack");
    const outside = join(parent, "outside");
    try {
      mkdirSync(root);
      mkdirSync(outside);
      symlinkSync(outside, join(root, "nested"));
      expect(() => scaffoldPack(root, { "nested/file.txt": "no" })).toThrow(/symbolic link/i);
      expect(existsSync(join(outside, "file.txt"))).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("rejects manifest paths that pass through a symlinked directory", () => {
    const parent = makeTempDir("agenticflow-pack-validate-symlink-");
    const root = join(parent, "pack");
    const outside = join(parent, "outside");
    try {
      mkdirSync(root);
      mkdirSync(outside);
      writeFileSync(join(outside, "main.workflow.json"), JSON.stringify({
        name: "outside", nodes: [], output_mapping: {}, input_schema: {},
      }));
      symlinkSync(outside, join(root, "workflows"));
      writeFileSync(join(root, "pack.yaml"), [
        "apiVersion: pixelml.ai/pack/v1",
        "kind: Pack",
        "name: linked-pack",
        "version: 0.1.0",
        "entrypoints:",
        "  - id: main",
        "    workflow: workflows/main.workflow.json",
      ].join("\n"));
      const summary = validatePackAtPath(root);
      expect(summary.valid).toBe(false);
      expect(summary.errors).toContainEqual(expect.objectContaining({
        code: "PACK_PATH_SYMLINK",
        path: "workflows",
      }));
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
