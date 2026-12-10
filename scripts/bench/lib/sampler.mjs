// RAM and CPU of the measured app's process tree (TESTS.md §1.2): every
// process under the app's main pid or inside its bundle, split into the `app`
// group and the `agents` group (subtrees rooted at an agent CLI).
import path from "node:path";
import { treeOf } from "./app.mjs";

const MB = 1024 * 1024;

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

export const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Splits a tree into agent subtrees (rooted at an agent executable) and the rest. */
export function classify(tree, isAgent) {
  const byPid = new Map(tree.map((proc) => [proc.pid, proc]));
  const agentRoots = new Set();
  const group = new Map();
  for (const proc of tree) {
    let cursor = proc;
    let root = null;
    while (cursor) {
      if (isAgent(cursor)) root = cursor;
      cursor = byPid.get(cursor.ppid);
    }
    if (root) agentRoots.add(root.pid);
    group.set(proc.pid, root ? "agents" : "app");
  }
  return { group, agentCount: agentRoots.size };
}

/** Matches the agent CLI by its resolved binary, or by name for SDK-launched copies. */
export function agentMatcher(claudeBinary) {
  return (proc) => proc.path === claudeBinary || path.basename(proc.path) === "claude";
}

/**
 * Samples at `intervalMs` until `stop()`. Each tick: `{ t, app, agents,
 * appPeak, agentCount, cpuNs: { app, agents } }` in bytes and cumulative ns.
 * With `roleOf(proc, byPid)`, each tick also has `roles`: the footprint of the
 * app group split by the role of each process (agents stay in `agents`).
 */
export function startSampler({ native, root, appPath, isAgent, roleOf = null, intervalMs = 250 }) {
  const ticks = [];
  const seen = new Map();
  let tree = [];
  let classes = { group: new Map(), agentCount: 0 };
  let roleByPid = new Map();
  let lastProcs = 0;
  const cpuByPid = new Map();
  let stopped = false;
  const tick = async () => {
    if (Date.now() - lastProcs >= 1_000) {
      lastProcs = Date.now();
      const { procs } = await native.call("procs");
      tree = treeOf(procs, root, appPath);
      for (const proc of tree) seen.set(proc.pid, proc);
      classes = classify(tree, isAgent);
      if (roleOf) {
        const byPid = new Map(tree.map((proc) => [proc.pid, proc]));
        roleByPid = new Map(
          tree
            .filter((proc) => classes.group.get(proc.pid) === "app")
            .map((proc) => [proc.pid, roleOf(proc, byPid)]),
        );
      }
    }
    const { t, usage } = await native.call("rusage", { pids: tree.map((proc) => proc.pid) });
    const sums = { app: 0, agents: 0, appPeak: 0 };
    const roles = {};
    for (const entry of usage) {
      const group = classes.group.get(entry.pid) ?? "app";
      sums[group] += entry.footprint;
      if (roleOf && group === "app") {
        const role = roleByPid.get(entry.pid) ?? "other";
        roles[role] = (roles[role] ?? 0) + entry.footprint;
      }
      if (group === "app") sums.appPeak += entry.lifetime_max;
      cpuByPid.set(entry.pid, { group, cpu: entry.cpu_ns });
    }
    const cpuNs = { app: 0, agents: 0 };
    for (const { group, cpu } of cpuByPid.values()) cpuNs[group] += cpu;
    ticks.push({
      t,
      ...sums,
      agentCount: classes.agentCount,
      pids: usage.length,
      cpuNs,
      ...(roleOf ? { roles } : {}),
    });
  };
  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        await tick();
      } catch (error) {
        ticks.push({ t: Date.now(), error: String(error) });
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, intervalMs - (Date.now() - started))),
      );
    }
  })();
  return {
    ticks,
    seen,
    tree: () => tree,
    stop: async () => {
      stopped = true;
      await loop;
      return ticks;
    },
  };
}

/** Ticks of `ticks` inside [from, to] (ms), without failed ticks. */
export const between = (ticks, from, to) =>
  ticks.filter((tick) => !tick.error && tick.t >= from && tick.t <= to);

/** CPU of a group over a window, in % of one core (counts processes alive at both ends). */
export function cpuPercent(window, group) {
  if (window.length < 2) return null;
  const first = window[0];
  const last = window.at(-1);
  return ((last.cpuNs[group] - first.cpuNs[group]) / 1e6 / (last.t - first.t)) * 100;
}

/** Least-squares slope of the app group in MB per minute. */
export function slopeMbPerMin(window) {
  if (window.length < 2) return null;
  const xs = window.map((tick) => tick.t / 60_000);
  const ys = window.map((tick) => tick.app / MB);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  for (let index = 0; index < xs.length; index += 1) {
    num += (xs[index] - mx) * (ys[index] - my);
    den += (xs[index] - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** Waits until the app group's slope over the last 60 s is under 1 MB/min (cap 10 min). */
export async function waitSettled(sampler, { windowMs = 60_000, capMs = 600_000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < capMs) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    if (Date.now() - started < windowMs) continue;
    const window = between(sampler.ticks, Date.now() - windowMs, Date.now());
    const slope = slopeMbPerMin(window);
    if (slope !== null && Math.abs(slope) < 1)
      return { settled: true, ms: Date.now() - started, slope };
  }
  return { settled: false, ms: Date.now() - started };
}

export const toMb = (bytes) => (bytes === null ? null : bytes / MB);
