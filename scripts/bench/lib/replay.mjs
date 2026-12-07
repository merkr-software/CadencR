// ADEMark's replay server (bench/replay/server.ts, run with bun): canned
// Anthropic answers at 80 tok/s, keyed by the `replay:<name>` prompt. Track A
// points the measured agent's ANTHROPIC_BASE_URL at the logging proxy in
// `replay` mode, which forwards here.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import net from "node:net";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A free local TCP port (closed again before returning). */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitHealthy(url, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = "no answer";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the replay server exited with ${child.exitCode}`);
    try {
      const answer = await fetch(`${url}/_ademark/health`);
      if (answer.ok) return;
      last = `HTTP ${answer.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(100);
  }
  throw new Error(`the replay server did not answer within ${timeoutMs} ms (${last})`);
}

/** Starts the replay server; its request log and output go to `dir`. */
export async function startReplay({ ademarkDir, dir, bun = "bun" }) {
  const port = await freePort();
  const out = createWriteStream(path.join(dir, "replay-server.log"));
  const child = spawn(
    bun,
    [
      path.join(ademarkDir, "bench", "replay", "server.ts"),
      "--port",
      String(port),
      "--sessions",
      path.join(ademarkDir, "bench", "replay", "sessions"),
      "--log",
      path.join(dir, "replay-requests.jsonl"),
    ],
    { cwd: ademarkDir, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  const spawned = new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(`cannot start bun: ${error.message}`)));
  });
  await spawned;
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitHealthy(url, child, 15_000);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  return {
    url,
    stats: async () => (await fetch(`${url}/_ademark/stats`)).json(),
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
      }),
  };
}
