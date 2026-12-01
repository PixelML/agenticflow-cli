/**
 * Pack registry — install, uninstall, and list installed packs.
 *
 * Installed packs live under `~/.agenticflow/packs/<name>/`.
 * Each installed pack has a `.install.json` manifest tracking
 * provisioned workflow IDs and metadata.
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { resolve, join, basename, relative, isAbsolute, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import type { AgenticFlowClient } from "@pixelml/agenticflow-sdk";
import { validatePackAtPath, loadPackManifest, type PackManifest } from "./pack.js";
import {
  findSkillsInPack,
  buildWorkflowFromSkill,
  type SkillDefinition,
} from "./skill.js";

// ───────────────────────────────────────────────────────────────────
// Types
// ───────────────────────────────────────────────────────────────────

export type PackSourceKind = "github" | "git" | "local";

export interface PackSource {
  kind: PackSourceKind;
  raw: string;
  /** For github: "owner/repo", for git: URL, for local: absolute path */
  location: string;
  /** Derived pack name (last path segment) */
  name: string;
  /** Subdirectory within the repo (e.g. "packs/security-pack" for github:org/repo/packs/security-pack) */
  subpath?: string;
}

export interface PackInstallManifest {
  schema: "agenticflow.pack.install.v1";
  name: string;
  version: string;
  source: PackSource;
  installed_at: string;
  /** Workflow IDs created for atomic skills */
  provisioned_skills: Record<string, string>;
  /** Workflow IDs created for pack entrypoints */
  provisioned_entrypoints: Record<string, string>;
  /** Skill definitions found in the pack */
  skill_count: number;
  skill_names: string[];
}

export interface InstalledPackSummary {
  name: string;
  version: string;
  path: string;
  installed_at: string;
  skill_count: number;
  skill_names: string[];
  entrypoint_count: number;
}

export interface PackInstallOptions {
  force?: boolean;
  skipProvision?: boolean;
  workspaceId?: string;
  projectId?: string;
}

export interface PackUninstallResult {
  name: string;
  path: string;
  deleted_cloud_workflows: string[];
}

// ───────────────────────────────────────────────────────────────────
// Packs directory
// ───────────────────────────────────────────────────────────────────

/**
 * Return the root packs directory. Honors AGENTICFLOW_CLI_DIR.
 */
export function packsDir(): string {
  const envDir = process.env["AGENTICFLOW_CLI_DIR"];
  const base = envDir ?? resolve(homedir(), ".agenticflow");
  const dir = resolve(base, "packs");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** File the installer owns inside an installed pack. Never trusted from a source. */
const INSTALL_METADATA_FILE = ".install.json";

/**
 * Pack names become a single directory under `packsDir`. Reject anything that
 * could resolve to another path (e.g. `..`, `a/b`) before touching the disk.
 */
export function assertValidPackName(name: string): string {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.startsWith(".") ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new Error(
      `Invalid pack name '${String(name)}': expected a single directory name, not a path.`,
    );
  }
  return name;
}

/** Resolve an installed pack directory, requiring a strict child of packsDir. */
export function installedPackPath(name: string): string {
  assertValidPackName(name);
  const root = packsDir();
  const dir = resolve(root, name);
  const rel = relative(root, dir);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes(sep)) {
    throw new Error(`Invalid pack name '${name}': it resolves outside the packs directory.`);
  }
  return dir;
}

/** True when `candidate` is the directory `root` or a descendant of it. */
function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel.length === 0 || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** True when the path exists as any entry, including a dangling symbolic link. */
function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/** Recursively list symlinked entries under `root`. Never follows links. */
function findSymlinkEntries(root: string): string[] {
  const found: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      let entryStat;
      try {
        entryStat = lstatSync(full);
      } catch {
        continue;
      }
      if (entryStat.isSymbolicLink()) {
        found.push(relative(root, full));
        continue;
      }
      if (entryStat.isDirectory()) stack.push(full);
    }
  }
  return found.sort();
}

/**
 * Reject any pack tree containing symbolic links. Installed pack files are read
 * later (pack.yaml, workflows, skills), so a link could redirect those reads or
 * writes outside the pack directory.
 */
export function assertSafePackTree(root: string): void {
  const links = findSymlinkEntries(root);
  if (links.length === 0) return;
  const preview = links.slice(0, 5).join(", ");
  const suffix = links.length > 5 ? ` (+${links.length - 5} more)` : "";
  throw new Error(
    `Pack contains symbolic links, which are not supported: ${preview}${suffix}`,
  );
}

/** Resolve an existing directory and return its real (symlink-free) path. */
function requireRealDirectory(candidate: string, label: string): string {
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    throw new Error(`${label} '${candidate}' does not exist.`);
  }
  if (!lstatSync(real).isDirectory()) {
    throw new Error(`${label} '${candidate}' is not a directory.`);
  }
  return real;
}

/** Resolve `candidate` and require its real path to stay inside `root`. */
function resolveContainedPath(root: string, candidate: string, label: string): string {
  const realRoot = realpathSync(root);
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    throw new Error(`${label} '${candidate}' does not exist.`);
  }
  if (!isInside(realRoot, realCandidate)) {
    throw new Error(`${label} '${candidate}' resolves outside ${realRoot}.`);
  }
  return realCandidate;
}

// ───────────────────────────────────────────────────────────────────
// Source parsing
// ───────────────────────────────────────────────────────────────────

/**
 * Parse a pack source string into a structured PackSource.
 *
 * Supported formats:
 *   github:owner/repo
 *   https://github.com/owner/repo.git
 *   git@github.com:owner/repo.git
 *   /absolute/local/path
 *   ./relative/path
 */
/**
 * Parse a GitHub slug that may contain a subpath beyond owner/repo.
 * e.g. "PixelML/skills/packs/security-pack" → repo "PixelML/skills", subpath "packs/security-pack"
 */
function parseGitHubSlug(slug: string, raw: string): PackSource {
  const parts = slug.replace(/\/+$/, "").split("/");
  if (parts.length < 2) {
    throw new Error(`Invalid pack source '${raw}': expected a GitHub owner/repo path.`);
  }
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.includes("\\") || part.includes("\0")) {
      throw new Error(
        `Invalid pack source '${raw}': GitHub paths may not contain empty, '.', '..' or backslash segments.`,
      );
    }
  }
  const repo = parts.slice(0, 2).join("/");
  const subpath = parts.length > 2 ? parts.slice(2).join("/") : undefined;
  const name = assertValidPackName(parts[parts.length - 1]);
  return {
    kind: "github",
    raw,
    location: repo,
    name,
    subpath,
  };
}

export function parsePackSource(raw: string): PackSource {
  if (raw.startsWith("github:")) {
    const slug = raw.slice("github:".length).replace(/\.git$/, "");
    return parseGitHubSlug(slug, raw);
  }

  // Check GitHub HTTPS URLs before generic git URLs so
  // "https://github.com/org/repo.git" is classified as "github"
  if (raw.startsWith("https://github.com/")) {
    const slug = raw.replace("https://github.com/", "").replace(/\.git$/, "").replace(/\/$/, "");
    return parseGitHubSlug(slug, raw);
  }

  if (raw.startsWith("git@") || (raw.startsWith("https://") && raw.includes(".git"))) {
    const name = assertValidPackName(basename(raw).replace(/\.git$/, ""));
    return {
      kind: "git",
      raw,
      location: raw,
      name,
    };
  }

  // Local path
  const absPath = resolve(raw);
  const name = assertValidPackName(basename(absPath));
  return {
    kind: "local",
    raw,
    location: absPath,
    name,
  };
}

// ───────────────────────────────────────────────────────────────────
// Install
// ───────────────────────────────────────────────────────────────────

const GIT_CLONE_TIMEOUT_MS = 120_000;

/**
 * Remove credentials from git output before it reaches a terminal, log, or an
 * error returned to an agent. Git commonly includes the full remote URL in
 * its authentication errors.
 */
function redactSecrets(text: string): string {
  return text
    .replace(/\b(https?:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(Bearer|token|password|passwd|secret)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED]");
}

function describeCommandFailure(err: unknown): string {
  if (err && typeof err === "object") {
    const rec = err as { stderr?: unknown; message?: unknown };
    if (rec.stderr instanceof Buffer) {
      const text = rec.stderr.toString("utf-8").trim();
      if (text) return redactSecrets(text.split("\n").slice(-5).join(" ")).slice(0, 500);
    }
    if (typeof rec.stderr === "string" && rec.stderr.trim()) {
      return redactSecrets(rec.stderr.trim().split("\n").slice(-5).join(" ")).slice(0, 500);
    }
    if (typeof rec.message === "string") return redactSecrets(rec.message);
  }
  return redactSecrets(String(err));
}

function cloneRepository(url: string, destination: string): void {
  try {
    execFileSync("git", ["clone", "--depth", "1", "--", url, destination], {
      stdio: "pipe",
      timeout: GIT_CLONE_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (err) {
    throw new Error(
      `git clone failed for '${redactSecrets(url)}': ${describeCommandFailure(err)}`,
      { cause: err },
    );
  }
}

/**
 * Materialize a pack source into `destination` (which must not exist yet).
 * Arguments are passed to git as an argv array so shell metacharacters in a
 * path or URL are always treated literally.
 */
function fetchPackInto(destination: string, source: PackSource): void {
  if (source.kind === "local") {
    const sourceDir = requireRealDirectory(source.location, "Pack source");
    const packsRoot = requireRealDirectory(packsDir(), "Packs directory");
    if (isInside(packsRoot, sourceDir) || isInside(sourceDir, packsRoot)) {
      throw new Error(
        `Refusing to install from '${source.location}': it overlaps the packs directory.`,
      );
    }
    cpSync(sourceDir, destination, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      errorOnExist: true,
    });
    return;
  }

  if (source.kind === "github") {
    const url = `https://github.com/${source.location}.git`;
    if (!source.subpath) {
      cloneRepository(url, destination);
      return;
    }
    const cloneRoot = mkdtempSync(join(tmpdir(), "agenticflow-pack-clone-"));
    try {
      const repoDir = join(cloneRoot, "repo");
      cloneRepository(url, repoDir);
      const candidate = resolve(repoDir, source.subpath);
      if (!isInside(repoDir, candidate)) {
        throw new Error(`Pack subpath '${source.subpath}' resolves outside the repository.`);
      }
      const sourceDir = resolveContainedPath(repoDir, candidate, "Pack subpath");
      if (!lstatSync(sourceDir).isDirectory()) {
        throw new Error(`Pack subpath '${source.subpath}' is not a directory in the repository.`);
      }
      cpSync(sourceDir, destination, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        errorOnExist: true,
      });
    } finally {
      rmSync(cloneRoot, { recursive: true, force: true });
    }
    return;
  }

  cloneRepository(source.location, destination);
}

/**
 * Install a pack from a source (git or local).
 *
 * 1. Parse source → clone/copy to ~/.agenticflow/packs/<name>/
 * 2. Validate pack.yaml
 * 3. If client provided: provision workflows on cloud
 * 4. Write .install.json
 */
export async function installPack(
  source: PackSource,
  client?: AgenticFlowClient | null,
  options?: PackInstallOptions,
): Promise<PackInstallManifest> {
  const name = assertValidPackName(source.name);
  const root = packsDir();
  const targetDir = installedPackPath(name);

  if (pathExists(targetDir) && !options?.force) {
    throw new Error(
      `Pack '${name}' is already installed at ${targetDir}. Use --force to overwrite.`,
    );
  }
  if (pathExists(targetDir) && lstatSync(targetDir).isSymbolicLink()) {
    throw new Error(`Refusing to install over '${targetDir}': it is a symbolic link.`);
  }

  // Stage the install so a rejected source cannot overwrite an existing pack,
  // leave a half-installed directory, or supply its own `.install.json`.
  const workDir = mkdtempSync(join(root, ".staging-"));
  const stagingDir = join(workDir, "pack");
  try {
    fetchPackInto(stagingDir, { ...source, name });
    assertSafePackTree(stagingDir);
    // The installer owns .install.json. Drop any publisher-authored copy so it
    // can never be a symlink or spoof provisioned workflow IDs.
    rmSync(join(stagingDir, INSTALL_METADATA_FILE), { force: true });

    // Validate
    const validation = validatePackAtPath(stagingDir);
    if (!validation.valid) {
      const errSummary = validation.errors.map((e) => e.message).join("; ");
      throw new Error(`Pack validation failed: ${errSummary}`);
    }

    // Load manifest
    const { manifest } = loadPackManifest(stagingDir);

    // Check required tools
    const missingTools: string[] = [];
    for (const tool of manifest.requirements?.tools ?? []) {
      if (!tool?.name) continue;
      if (!isToolOnPath(tool.name)) {
        missingTools.push(tool.name);
      }
    }
    if (missingTools.length > 0) {
      console.error(`Warning: Required tools not found on PATH: ${missingTools.join(", ")}`);
    }

    // Discover skills
    const skills = findSkillsInPack(stagingDir);

    // Provision workflows on cloud
    const provisionedSkills: Record<string, string> = {};
    const provisionedEntrypoints: Record<string, string> = {};

    if (client && !options?.skipProvision) {
      // Fetch connections for auto-resolution during provisioning
      let connections: Record<string, unknown>[] = [];
      try {
        const connResult = await client.connections.list({
          workspaceId: options?.workspaceId,
          projectId: options?.projectId,
          limit: 200,
        });
        if (Array.isArray(connResult)) {
          connections = connResult as Record<string, unknown>[];
        }
      } catch {
        // connections unavailable — proceed without
      }

      // Provision each atomic skill as a workflow
      for (const skill of skills) {
        if (skill.kind !== "Skill" || !skill.node_type) continue;
        try {
          // Auto-resolve connection for this skill
          let connectionId: string | undefined;
          if (skill.connection_category && connections.length > 0) {
            const category = skill.connection_category.toLowerCase();
            const match = connections.find((c) => {
              const cat = ((c["category"] as string) ?? "").toLowerCase();
              return cat === category || cat.includes(category) || category.includes(cat);
            });
            if (match) connectionId = match["id"] as string;
          }
          const workflowPayload = buildWorkflowFromSkill(skill, options?.projectId, connectionId);
          const created = await client.workflows.create(
            workflowPayload,
            options?.workspaceId,
          ) as Record<string, unknown>;
          const workflowId = extractId(created);
          if (workflowId) {
            provisionedSkills[skill.name] = workflowId;
          }
        } catch (err) {
          console.error(`Warning: Failed to provision skill '${skill.name}': ${err instanceof Error ? err.message : err}`);
        }
      }

      // Provision pack entrypoints
      for (const entry of manifest.entrypoints ?? []) {
        if (!entry.workflow) continue;
        const workflowFile = resolve(stagingDir, entry.workflow);
        if (!isInside(stagingDir, workflowFile) || !existsSync(workflowFile)) continue;
        try {
          const body = JSON.parse(readFileSync(workflowFile, "utf-8"));
          const created = await client.workflows.create(
            body,
            options?.workspaceId,
          ) as Record<string, unknown>;
          const workflowId = extractId(created);
          if (workflowId) {
            provisionedEntrypoints[entry.id] = workflowId;
          }
        } catch (err) {
          console.error(`Warning: Failed to provision entrypoint '${entry.id}': ${err instanceof Error ? err.message : err}`);
        }
      }
    }

    // Write .install.json
    const installManifest: PackInstallManifest = {
      schema: "agenticflow.pack.install.v1",
      name: manifest.name ?? source.name,
      version: manifest.version ?? "0.0.0",
      source,
      installed_at: new Date().toISOString(),
      provisioned_skills: provisionedSkills,
      provisioned_entrypoints: provisionedEntrypoints,
      skill_count: skills.length,
      skill_names: skills.map((s) => s.name),
    };

    writeFileSync(
      join(stagingDir, INSTALL_METADATA_FILE),
      JSON.stringify(installManifest, null, 2),
      { encoding: "utf-8", flag: "wx" },
    );

    // Swap the validated staging tree into place. The previous installation is
    // only discarded after the new tree is active, and restored if the swap fails.
    const backupDir = join(workDir, "previous");
    let hadPrevious = false;
    if (pathExists(targetDir)) {
      renameSync(targetDir, backupDir);
      hadPrevious = true;
    }
    try {
      renameSync(stagingDir, targetDir);
    } catch (err) {
      if (hadPrevious) renameSync(backupDir, targetDir);
      throw err;
    }

    return installManifest;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// ───────────────────────────────────────────────────────────────────
// List installed packs
// ───────────────────────────────────────────────────────────────────

/**
 * Scan ~/.agenticflow/packs/ and return summaries of all installed packs.
 */
export function listInstalledPacks(): InstalledPackSummary[] {
  const dir = packsDir();
  if (!existsSync(dir)) return [];

  const entries = readdirSync(dir);
  const result: InstalledPackSummary[] = [];

  for (const entry of entries) {
    // Hidden directories are installer scratch space, never installed packs.
    if (entry.startsWith(".")) continue;
    const entryPath = join(dir, entry);
    let entryStat;
    try {
      entryStat = lstatSync(entryPath);
    } catch {
      continue;
    }
    if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) continue;

    const installFile = join(entryPath, ".install.json");
    if (!pathExists(installFile) || lstatSync(installFile).isSymbolicLink()) {
      // Try to build summary from pack.yaml directly
      try {
        const { manifest } = loadPackManifest(entryPath);
        const skills = findSkillsInPack(entryPath);
        result.push({
          name: manifest.name ?? entry,
          version: manifest.version ?? "unknown",
          path: entryPath,
          installed_at: "unknown",
          skill_count: skills.length,
          skill_names: skills.map((s) => s.name),
          entrypoint_count: manifest.entrypoints?.length ?? 0,
        });
      } catch {
        // skip invalid directories
      }
      continue;
    }

    try {
      const manifest = JSON.parse(readFileSync(installFile, "utf-8")) as PackInstallManifest;
      // Load pack manifest for entrypoint count
      let entrypointCount = 0;
      try {
        const { manifest: packManifest } = loadPackManifest(entryPath);
        entrypointCount = packManifest.entrypoints?.length ?? 0;
      } catch {
        // ignore
      }

      result.push({
        name: manifest.name,
        version: manifest.version,
        path: entryPath,
        installed_at: manifest.installed_at,
        skill_count: manifest.skill_count,
        skill_names: manifest.skill_names,
        entrypoint_count: entrypointCount,
      });
    } catch {
      // skip broken install manifests
    }
  }

  return result;
}

// ───────────────────────────────────────────────────────────────────
// Resolve installed pack root
// ───────────────────────────────────────────────────────────────────

/**
 * Get the root directory of an installed pack by name.
 */
export function resolveInstalledPackRoot(name: string): string {
  const dir = installedPackPath(name);
  if (!pathExists(dir)) {
    throw new Error(`Pack '${name}' is not installed. Run \`agenticflow pack install\` first.`);
  }
  const entryStat = lstatSync(dir);
  if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) {
    throw new Error(`Pack '${name}' at ${dir} is not a regular directory.`);
  }
  return dir;
}

// ───────────────────────────────────────────────────────────────────
// Read install manifest
// ───────────────────────────────────────────────────────────────────

/**
 * Read the .install.json from an installed pack.
 */
export function readInstallManifest(name: string): PackInstallManifest | null {
  const packRoot = installedPackPath(name);
  const installFile = join(packRoot, ".install.json");
  if (!pathExists(installFile)) return null;
  if (lstatSync(installFile).isSymbolicLink()) return null;
  try {
    return JSON.parse(readFileSync(installFile, "utf-8")) as PackInstallManifest;
  } catch {
    return null;
  }
}

// ───────────────────────────────────────────────────────────────────
// Uninstall
// ───────────────────────────────────────────────────────────────────

/**
 * Uninstall a pack by name.
 * Optionally delete provisioned workflows from the cloud.
 */
export async function uninstallPack(
  name: string,
  client?: AgenticFlowClient | null,
  options?: { deleteCloudWorkflows?: boolean; workspaceId?: string },
): Promise<PackUninstallResult> {
  const packRoot = resolveInstalledPackRoot(name);
  const deletedWorkflows: string[] = [];

  // Optionally delete provisioned cloud workflows
  if (client && options?.deleteCloudWorkflows) {
    const manifest = readInstallManifest(name);
    if (manifest) {
      const allIds = [
        ...Object.values(manifest.provisioned_skills),
        ...Object.values(manifest.provisioned_entrypoints),
      ];
      for (const id of allIds) {
        try {
          await client.workflows.delete(id, options.workspaceId);
          deletedWorkflows.push(id);
        } catch {
          // ignore deletion errors (workflow may already be deleted)
        }
      }
    }
  }

  // Remove directory
  rmSync(packRoot, { recursive: true, force: true });

  return {
    name,
    path: packRoot,
    deleted_cloud_workflows: deletedWorkflows,
  };
}

// ───────────────────────────────────────────────────────────────────
// Get all installed pack roots (for skill resolution)
// ───────────────────────────────────────────────────────────────────

/**
 * Return absolute paths for all installed pack directories.
 */
export function allInstalledPackRoots(): string[] {
  const dir = packsDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((entry) => !entry.startsWith("."))
    .map((entry) => join(dir, entry))
    .filter((p) => {
      try {
        const entryStat = lstatSync(p);
        return entryStat.isDirectory() && !entryStat.isSymbolicLink();
      } catch {
        return false;
      }
    });
}

// ───────────────────────────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────────────────────────

function extractId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  for (const key of ["id", "workflow_id"]) {
    const val = rec[key];
    if (typeof val === "string" && val.trim().length > 0) return val;
  }
  return null;
}

function isToolOnPath(toolName: string): boolean {
  if (!process.env.PATH) return false;
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of process.env.PATH.split(sep)) {
    if (!dir) continue;
    const unix = resolve(dir, toolName);
    const win = resolve(dir, `${toolName}.exe`);
    if (existsSync(unix) || existsSync(win)) return true;
  }
  return false;
}
