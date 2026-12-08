// The control of ADEMark ("Bare CLI"): the user's `claude` in a terminal with
// no app around it, started the way the bare-cli adapter types it. A
// pseudo-terminal (pty_run.py) stands in for Ghostty.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { nowMs } from "./cdp.mjs";

const PTY_RUN = fileURLToPath(new URL("./pty_run.py", import.meta.url));
export const CLAUDE_ARGS = [
  "--model",
  "claude-opus-5-5",
  "--effort",
  "high",
  "--dangerously-skip-permissions",
];
// The footer once the CLI takes input (Claude Code 2.1.3xx: "bypass permissions on").
export const READY = /bypass/i;
// CSI, OSC and two-byte escape sequences.
const ANSI = new RegExp(
  String.raw`\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]`,
  "g",
);

/** Terminal variables of a plain macOS terminal, added to the bench environment. */
export const TERMINAL_ENV = {
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
  CLAUDE_CODE_NO_FLICKER: "1",
};

/**
 * Starts `claude` in a 200 x 50 terminal in `cwd` (`noEcho`: the terminal does
 * not echo keys itself, so only what the CLI draws shows). `output()` is the text so
 * far without escape sequences; `waitFor(re)` resolves with the time (epoch ms)
 * the matching output arrived.
 */
export function startCli({ cwd, env, cols = 200, rows = 50, noEcho = false }) {
  const size = [String(cols), String(rows), ...(noEcho ? ["--no-echo"] : [])];
  const child = spawn(
    "/usr/bin/python3",
    ["-I", PTY_RUN, ...size, "--", "claude", ...CLAUDE_ARGS],
    {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let text = "";
  let stderr = "";
  const waiters = new Set();
  const check = (at) => {
    for (const waiter of waiters) {
      if (!waiter.re.test(text.slice(waiter.from))) continue;
      waiters.delete(waiter);
      waiter.resolve(at);
    }
  };
  child.stdout.on("data", (chunk) => {
    const at = nowMs();
    text += chunk.toString("utf8").replace(ANSI, "");
    check(at);
  });
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
  });
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  child.once("exit", () => {
    for (const waiter of waiters)
      waiter.reject(new Error(`claude exited before ${waiter.re}: ${stderr.trim()}`));
    waiters.clear();
  });
  return {
    pid: child.pid,
    output: () => text,
    /** Resolves when `re` matches output that arrived after this call (or after `from` chars). */
    waitFor: (re, timeoutMs, from = text.length) =>
      new Promise((resolve, reject) => {
        const waiter = { re, from, resolve, reject };
        waiters.add(waiter);
        check(nowMs());
        setTimeout(() => {
          if (!waiters.delete(waiter)) return;
          reject(
            new Error(
              `no ${re} in the terminal within ${timeoutMs} ms; last output: ${text.slice(-300)}`,
            ),
          );
        }, timeoutMs);
      }),
    write: (data) => child.stdin.write(data),
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return exited;
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      const result = await exited;
      clearTimeout(timer);
      return result;
    },
  };
}
