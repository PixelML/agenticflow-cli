import { closeSync, constants, fchmodSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";

/** Never write credential bytes before the file has private permissions. */
export function writePrivateAuthFile(path: string, config: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Refuse to follow a symlink planted at the credential path. O_NOFOLLOW is
  // unavailable on some platforms (notably Windows), where callers already
  // need elevated rights to create the link.
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC |
    (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(path, flags, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, JSON.stringify(config, null, 2) + "\n", "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Prompts go to stderr so --json retains a machine-readable stdout. */
export function readAuthInput(prompt: string, secret = false): Promise<string> {
  const input = process.stdin;
  const output = process.stderr;
  if (!input.isTTY) return Promise.reject(new Error("Interactive input requires a terminal. Supply credentials with flags or environment variables."));
  if (!secret) {
    return new Promise((resolve, reject) => {
      const rl = createInterface({ input, output });
      let answered = false;
      rl.on("close", () => { if (!answered) reject(new Error("Input closed before an answer was received.")); });
      rl.on("SIGINT", () => rl.close());
      rl.question(prompt, answer => { answered = true; rl.close(); resolve(answer.trim()); });
    });
  }

  return new Promise((resolve, reject) => {
    const wasRaw = Boolean(input.isRaw);
    const wasFlowing = input.readableFlowing;
    const decoder = new StringDecoder("utf8");
    const characters: string[] = [];
    let escape = false;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("close", onEnd);
      input.off("error", onError);
      input.setRawMode(wasRaw);
      if (wasFlowing !== true) input.pause();
      output.write("\n");
      if (error) reject(error);
      else resolve(characters.join("").trim());
    };
    const onEnd = () => finish(new Error("Input closed before an answer was received."));
    const onError = (error: Error) => finish(error);
    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
      for (const character of text) {
        if (escape) {
          // Ignore terminal navigation escape sequences rather than storing them in a key.
          if (/[A-Za-z~]/.test(character)) escape = false;
          continue;
        }
        if (character === "\u001b") { escape = true; continue; }
        if (character === "\u0003") { finish(new Error("Input cancelled.")); return; }
        if (character === "\u0004") { onEnd(); return; }
        if (character === "\r" || character === "\n") { finish(); return; }
        if (character === "\b" || character === "\u007f") {
          if (characters.length) { characters.pop(); output.write("\b \b"); }
        } else if (character >= " ") {
          characters.push(character);
          output.write("*");
        }
      }
    };
    input.setRawMode(true);
    input.on("data", onData);
    input.once("end", onEnd);
    input.once("close", onEnd);
    input.once("error", onError);
    output.write(prompt);
    input.resume();
  });
}
