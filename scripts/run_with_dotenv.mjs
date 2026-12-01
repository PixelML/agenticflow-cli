#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parse } from "dotenv";

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const args = process.argv.slice(2);
let envFile = null;
const required = [];
let commandIndex = -1;

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--env-file") {
    envFile = args[index + 1] ?? null;
    if (!envFile) fail("--env-file requires a path.");
    index += 1;
  } else if (arg === "--require-env") {
    const name = args[index + 1];
    if (!name) fail("--require-env requires a variable name.");
    required.push(name);
    index += 1;
  } else if (arg === "--") {
    commandIndex = index + 1;
    break;
  } else {
    fail(`Unknown argument: ${arg}`);
  }
}

if (commandIndex < 0 || commandIndex >= args.length) {
  fail("Expected -- <command> [args...].");
}

let fileEnv = {};
if (envFile) {
  try {
    fileEnv = parse(readFileSync(envFile));
  } catch {
    fail(`Unable to read env file: ${envFile}`);
  }
}

// Ambient values win over the file. This lets CI inject overrides without
// mutating the checked-in or operator-provided file.
const env = { ...fileEnv, ...process.env };
for (const name of required) {
  if (!env[name]) fail(`Required environment variable is missing: ${name}`);
}

const [command, ...commandArgs] = args.slice(commandIndex);
const result = spawnSync(command, commandArgs, {
  env,
  shell: false,
  stdio: "inherit",
});

if (result.error) {
  fail(`Unable to start command: ${result.error.message}`);
}
process.exit(result.status ?? 1);
