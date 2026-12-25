// Runs a child with its output held in memory, so several can run side by side
// without mixing their lines.
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";

// A process the child left behind can hold the pipe open after the child has exited.
const PIPE_GRACE_MS = 500;

/** What ends a run: Ctrl-C, a plain `kill`, the terminal closing. */
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/** A child's exit status; 128 + the signal number when a signal ended it (130 for SIGINT). */
export function exitStatus({ status, signal }) {
  if (status !== null) return status;
  return 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0) || 1;
}

/** Calls `onLine` for each complete line of `stream`, and keeps all of its text in `chunks`. */
function readLines(stream, chunks, onLine) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    chunks.push(text);
    const lines = (pending + text).split("\n");
    pending = lines.pop();
    lines.forEach(onLine);
  });
  stream.on("end", () => {
    if (pending) onLine(pending);
  });
}

/**
 * Starts `command`. `done` always resolves, to `{ status, signal, seconds,
 * output }`: a command that cannot start has status 127 and says why in `output`.
 */
export function startCaptured(command, { cwd, env, detached = false, onLine = () => {} }) {
  const started = performance.now();
  const chunks = [];
  const child = spawn(command[0], command.slice(1), {
    cwd,
    env,
    detached,
    stdio: ["ignore", "pipe", "pipe"],
  });
  readLines(child.stdout, chunks, onLine);
  readLines(child.stderr, chunks, onLine);
  const done = new Promise((resolve) => {
    let settled = false;
    let grace;
    const finish = (status, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      const seconds = (performance.now() - started) / 1000;
      resolve({ status, signal, seconds, output: chunks.join("") });
    };
    child.on("error", (error) => {
      chunks.push(`${error.message}\n`);
      finish(127, null);
    });
    child.on("close", finish);
    child.on("exit", (status, signal) => {
      grace = setTimeout(finish, PIPE_GRACE_MS, status, signal);
    });
  });
  return { child, done };
}
