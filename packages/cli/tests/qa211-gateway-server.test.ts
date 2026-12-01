import { expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer, createConnection, type AddressInfo } from "node:net";
import { once } from "node:events";

it("keeps serving health checks after a client aborts an incomplete upload", async () => {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const moduleUrl = new URL("../src/cli/gateway/server.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
    import { startGateway } from ${JSON.stringify(moduleUrl)};
    startGateway({port:${port}, afBaseUrl:'https://unused.example.test', afApiKey:'', verbose:false}, []);
  `], { stdio: ["ignore", "pipe", "pipe"] });
  let diagnostic = "";
  child.stderr.on("data", chunk => { diagnostic += String(chunk); });
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      child.stdout.on("data", chunk => {
        output += String(chunk);
        if (output.includes("AgenticFlow Gateway on")) resolve();
      });
      child.once("error", reject);
      child.once("exit", code => reject(new Error(`Gateway exited ${code}: ${diagnostic}`)));
    });
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.on("error", () => {});
    await once(socket, "connect");
    const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
    socket.resume();
    socket.end("POST /webhook/test HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{}");
    await closed;
    const response = await fetch(`http://127.0.0.1:${port}/health`).catch(error => {
      throw new Error(`Gateway stopped after an aborted upload: ${error.message}; ${diagnostic}`);
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", gateway: "agenticflow" });
    expect(child.exitCode).toBeNull();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
});
