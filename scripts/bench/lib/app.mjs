// Lifecycle of the measured app: launch (isolated HOME, own CDP port), first
// run seeding, window size, quit, and cleanup of exactly its own processes.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BENCH_APP_ID, BENCH_PRODUCT } from "./build.mjs";
import { api, clockOffset, connectPage, installProbe, waitForMainTarget } from "./cdp.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const WINDOW = { width: 1600, height: 1000 };

/** The bench app's Electron profile: its own folder, never the shipped app's. */
export function benchUserData() {
  const dir = path.join(os.homedir(), "Library", "Application Support", BENCH_PRODUCT);
  if (!dir.endsWith(`${path.sep}${BENCH_PRODUCT}`)) throw new Error(`refusing to touch ${dir}`);
  return dir;
}

/** Every running process as `{ pid, path }`, from `ps` (enough to spot a bench app). */
function runningProcesses() {
  const result = spawnSync("ps", ["-Ao", "pid=,comm="], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`ps exited with ${result.status}: ${result.stderr}`);
  return result.stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.+)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, executable]) => ({ pid: Number(pid), path: executable }));
}

/**
 * Forgets every Electron-side state of earlier bench runs (localStorage, zoom,
 * window). Refused while any bench app runs: it uses this same folder, and
 * another session may be measuring with it.
 */
export function resetUserData(procs = runningProcesses()) {
  assertNoBenchApp(procs, "its userData is left alone");
  rmSync(benchUserData(), { recursive: true, force: true });
  rmSync(
    path.join(os.homedir(), "Library", "Saved Application State", `${BENCH_APP_ID}.savedState`),
    {
      recursive: true,
      force: true,
    },
  );
}

/**
 * A process's identity: pid plus kernel start time (ms, as the native helper
 * reads it). A pid alone can name another process once the first one exits.
 */
export const identityOf = (proc) => `${proc.pid}@${proc.started}`;

/**
 * Processes started from the bench app bundle or below its main process.
 * `root` is the main process's identity from the launch: a process that
 * merely reuses its pid is not the root.
 */
export function treeOf(procs, root, appPath) {
  const children = new Map();
  for (const proc of procs) {
    if (!children.has(proc.ppid)) children.set(proc.ppid, []);
    children.get(proc.ppid).push(proc);
  }
  const found = new Map();
  const visit = (proc) => {
    if (found.has(proc.pid)) return;
    found.set(proc.pid, proc);
    for (const child of children.get(proc.pid) ?? []) visit(child);
  };
  for (const proc of procs) {
    if (identityOf(proc) === identityOf(root) || proc.path.startsWith(`${appPath}/`)) visit(proc);
  }
  return [...found.values()];
}

/** The command line of `pid`, or "" once it has exited. */
export function psArgs(pid) {
  const result = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  if (result.error) throw new Error(`ps for pid ${pid}: ${result.error.message}`);
  return result.stdout ?? "";
}

/** Adds the current tree to `seen` (keyed by identity): an identity seen once stays as first seen. */
export function rememberTree(seen, procs, root, appPath) {
  for (const proc of treeOf(procs, root, appPath)) {
    const key = identityOf(proc);
    if (!seen.has(key)) seen.set(key, proc);
  }
}

/** The processes of `seen` still running under the same identity. */
async function stillRunning(native, seen) {
  const { procs } = await native.call("procs");
  const live = new Set(procs.map(identityOf));
  return [...seen.values()].filter((proc) => live.has(identityOf(proc)));
}

/**
 * Starts the app the way LaunchServices does (NSWorkspace), with the bench
 * environment and a DevTools port (plus `extraArgs`). `t0` is read just before the open call.
 */
export async function launchApp({ native, build, env, cdpPort, extraArgs = [] }) {
  const launched = await native.call("launch", {
    app: build.appPath,
    args: [`--remote-debugging-port=${cdpPort}`, ...extraArgs],
    env,
  });
  if (typeof launched.started !== "number")
    throw new Error(`the launched app (pid ${launched.pid}) has no start time: it already exited`);
  return { root: { pid: launched.pid, started: launched.started }, t0: launched.t0 };
}

/** Connects to the main window, installs the DOM probe, measures the page clock offset. */
export async function attachMainWindow(cdpPort, timeoutMs) {
  const target = await waitForMainTarget(cdpPort, timeoutMs);
  const page = await connectPage(target);
  await installProbe(page);
  const clock = await clockOffset(page);
  return { page, clock, target };
}

/** Waits until the renderer can reach the service and has mounted the app shell. */
export async function waitAppReady(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ready = await page.evaluate(
        "document.readyState === 'complete' && !!document.querySelector('#root > *')",
      );
      if (ready) {
        await api(page, "GET", "/api/projects");
        return;
      }
    } catch {
      // Not loaded or the service is still starting: poll again until the deadline.
    }
    await sleep(200);
  }
  throw new Error(`the app did not become ready within ${timeoutMs} ms`);
}

/** First-run state ADEMark seeds: onboarding done, telemetry off, the arena as the one project. */
export async function seedFirstRun(page, arena) {
  await api(page, "PUT", "/api/workspace/settings/onboarding_step", { value: "completed" });
  await api(page, "PUT", "/api/telemetry", {
    diagnostics_enabled: false,
    usage_enabled: false,
    audience_enabled: false,
  });
  const projects = await api(page, "GET", "/api/projects");
  const existing = (Array.isArray(projects) ? projects : (projects?.projects ?? [])).find(
    (project) => project.path === arena,
  );
  const project =
    existing ?? (await api(page, "POST", "/api/projects", { name: "arena", path: arena }));
  // Holiday season invite: answered once per device, like a user who saw it.
  await page.evaluate("localStorage.setItem('cadencr.seasonModeOffered', '2026'), true");
  return project;
}

/**
 * Sets the main window to 1600 x 1000 points through Accessibility. With the
 * screen locked macOS exposes no window to Accessibility: the size stays what
 * the app chose, and the result says so (the report flags it).
 */
export async function sizeWindow(native, pid, page) {
  const actual = () => page.evaluate("({ width: outerWidth, height: outerHeight })");
  try {
    await native.call("resize", { pid, x: 40, y: 40, ...WINDOW });
  } catch (error) {
    return { ...(await actual()), target: WINDOW, error: error.message };
  }
  const frame = await actual();
  const ok =
    Math.abs(frame.width - WINDOW.width) <= 1 && Math.abs(frame.height - WINDOW.height) <= 1;
  return { ...frame, target: WINDOW, error: ok ? null : "the window did not take the bench size" };
}

/**
 * Quits that one instance like a user (its Quit event, sent only while `root`
 * still names the launched process: another bench app with the same bundle id,
 * or a process that reuses its pid, is never touched), then waits for the
 * processes of `seen` to end. `onSlow` runs once if it is still up after 3 s (a quit dialog).
 */
export async function quitApp({ native, root, seen, onSlow = null, timeoutMs = 45_000 }) {
  const sent = await native.call("terminate", { pid: root.pid, started: root.started });
  const deadline = Date.now() + timeoutMs;
  const slowAt = Date.now() + 3_000;
  let slow = null;
  let left = [...seen.values()];
  while (Date.now() < deadline) {
    left = await stillRunning(native, new Map(left.map((proc) => [identityOf(proc), proc])));
    if (left.length === 0) return { clean: true, left: [], sent: sent.ok, slow };
    if (onSlow && slow === null && Date.now() > slowAt) slow = await onSlow();
    await sleep(250);
  }
  return {
    clean: false,
    left: left.map((proc) => `${proc.pid} ${path.basename(proc.path)}`),
    sent: sent.ok,
    slow,
  };
}

/** Running copies of any bench build: they would share this app's userData and instance lock. */
export function runningBenchApps(procs) {
  const suffix = `/${BENCH_PRODUCT}.app/Contents/MacOS/${BENCH_PRODUCT}`;
  return procs.filter((proc) => proc.path.endsWith(suffix));
}

/** Throws, saying `why` it matters, while any bench app runs. */
export function assertNoBenchApp(procs, why) {
  const others = runningBenchApps(procs);
  if (others.length) {
    throw new Error(
      `a bench app already runs (pid ${others.map((proc) => proc.pid).join(", ")}): ${why}`,
    );
  }
}

/**
 * Ends what a quit left of the bench app's own processes: only those still
 * running under the identity `seen` recorded (pid and start time).
 */
export async function killLeft(native, seen) {
  const killed = [];
  for (const proc of await stillRunning(native, seen)) {
    try {
      process.kill(proc.pid, "SIGKILL");
      killed.push(`${proc.pid} ${path.basename(proc.path)}`);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  return killed;
}
