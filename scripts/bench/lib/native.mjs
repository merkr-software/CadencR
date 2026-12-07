// Client of cadencr-bench-native (scripts/bench/native/BenchNative.swift),
// compiled on first use into the bench root.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { repoRoot } from "./paths.mjs";

const SOURCE = path.join(repoRoot, "scripts", "bench", "native", "BenchNative.swift");

/** Builds the helper when its source changed since the last build. */
export function ensureNative(root) {
  const binDir = path.join(root, "bin");
  const binary = path.join(binDir, "cadencr-bench-native");
  const stamp = `${binary}.sha256`;
  const hash = createHash("sha256").update(readFileSync(SOURCE)).digest("hex");
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, "utf8") === hash)
    return binary;
  mkdirSync(binDir, { recursive: true });
  const result = spawnSync("swiftc", ["-O", SOURCE, "-o", binary], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("swiftc failed to build the bench helper");
  writeFileSync(stamp, hash);
  return binary;
}

/** A running helper: `call(cmd, args)` resolves with its answer; probe events stream to listeners. */
export function startNative(root) {
  const child = spawn(ensureNative(root), [], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  const listeners = new Map();
  let nextId = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.event) {
      listeners.get(message.id)?.(message);
      return;
    }
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (!waiter) return;
    if (message.error) waiter.reject(new Error(`native ${waiter.cmd}: ${message.error}`));
    else waiter.resolve(message);
  });
  child.on("exit", (code) => {
    for (const waiter of pending.values())
      waiter.reject(new Error(`native helper exited (${code})`));
    pending.clear();
  });
  const call = (cmd, args = {}) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      pending.set(nextId, { resolve, reject, cmd });
      child.stdin.write(`${JSON.stringify({ id: nextId, cmd, ...args })}\n`);
    });
  /** Starts a probe loop; `onEvent` gets every slot and the end. Returns a stop function. */
  const probe = (args, onEvent) => {
    nextId += 1;
    const id = nextId;
    listeners.set(id, (event) => {
      if (event.event === "probe-end") listeners.delete(id);
      onEvent(event);
    });
    child.stdin.write(`${JSON.stringify({ id, cmd: "probe", ...args })}\n`);
    return () => call("stop");
  };
  return {
    call,
    probe,
    close: () => {
      child.stdin.end();
      child.kill();
    },
  };
}
