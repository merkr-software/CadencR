// A12 Leak, pure parts: which process of the app tree a byte belongs to, and
// the drift of a series as ADEMark computes it (bench/tracks/a-weight/shared.ts
// at the pinned commit): one median per full minute, a least-squares line
// through those medians in MB/h, and its 95 % interval (slope ± 1.96 SE).
import path from "node:path";
import { identityOf, psArgs } from "./app.mjs";
import { median } from "./sampler.mjs";

const MB = 1024 * 1024;
const MINUTE_MS = 60_000;

/** Process roles reported per tick; `agents` (CLI subtrees) stays outside the `app` sum. */
export const ROLES = [
  "main",
  "renderer",
  "gpu",
  "network",
  "utility",
  "service",
  "service-children",
  "other",
];

function hasServiceAncestor(proc, byPid) {
  let cursor = byPid.get(proc.ppid);
  while (cursor) {
    if (path.basename(cursor.path) === "cadencr-service") return true;
    cursor = byPid.get(cursor.ppid);
  }
  return false;
}

/**
 * The role of one app process: the Electron main (`rootPid`), its renderer,
 * GPU and network helpers, other utility helpers, the sidecar service and what
 * it spawned. `argsOf(pid)` is only asked for the plain helper, whose `--type`
 * and `--utility-sub-type` tell the GPU process and the network service apart.
 */
export function processRole(proc, { byPid, rootPid, argsOf }) {
  if (proc.pid === rootPid) return "main";
  const name = path.basename(proc.path);
  if (name === "cadencr-service") return "service";
  if (hasServiceAncestor(proc, byPid)) return "service-children";
  if (name.endsWith(" Helper (Renderer)")) return "renderer";
  if (name.endsWith(" Helper (GPU)")) return "gpu";
  if (name.endsWith(" Helper (Plugin)")) return "utility";
  if (!name.endsWith(" Helper")) return "other";
  // The plain helper runs the GPU process and every utility; its --type tells them apart.
  const args = argsOf(proc.pid);
  if (/--type=gpu-process/.test(args)) return "gpu";
  if (/--utility-sub-type=network\.mojom\.NetworkService/.test(args)) return "network";
  return "utility";
}

/** `processRole` with each helper's command line read once (keyed by pid and start time). */
export function makeRoleOf({ rootPid, argsOf = psArgs }) {
  const cache = new Map();
  return (proc, byPid) => {
    const key = identityOf(proc);
    const cachedArgs = () => {
      if (!cache.has(key)) cache.set(key, argsOf(proc.pid));
      return cache.get(key);
    };
    return processRole(proc, { byPid, rootPid, argsOf: cachedArgs });
  };
}

/** Points of `series` ({ t ms, bytes }) in the first `minutes` after its first point. */
export function firstWindow(series, minutes) {
  if (series.length === 0) return [];
  const limit = series[0].t + minutes * MINUTE_MS;
  return series.filter((point) => point.t <= limit);
}

/**
 * One point per full minute: the median of that minute's points, at its
 * midpoint. 4 Hz ticks are autocorrelated; the minute median is the unit
 * the interval is fitted on. A trailing minute that does not reach its end is dropped.
 */
export function minuteMedians(series) {
  if (series.length === 0) return [];
  const t0 = series[0].t;
  const buckets = new Map();
  for (const point of series) {
    const minute = Math.floor((point.t - t0) / MINUTE_MS);
    if (!buckets.has(minute)) buckets.set(minute, []);
    buckets.get(minute).push(point.bytes);
  }
  const end = series.at(-1).t;
  const points = [];
  for (const minute of [...buckets.keys()].sort((a, b) => a - b)) {
    const start = t0 + minute * MINUTE_MS;
    if (end < start + MINUTE_MS) break;
    points.push({ t: start + MINUTE_MS / 2, bytes: median(buckets.get(minute)) });
  }
  return points;
}

/** Least-squares slope in MB/h with its 95 % interval; `null` under 2 points. */
export function leakSlope(points) {
  const n = points.length;
  if (n < 2) return null;
  const t0 = points[0].t;
  const xs = points.map((point) => (point.t - t0) / 3_600_000);
  const ys = points.map((point) => point.bytes / MB);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let index = 0; index < n; index += 1) {
    sxy += (xs[index] - mx) * (ys[index] - my);
    sxx += (xs[index] - mx) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = my - slope * mx;
  let sse = 0;
  for (let index = 0; index < n; index += 1)
    sse += (ys[index] - (intercept + slope * xs[index])) ** 2;
  // Two points fit exactly: no interval can be estimated from their residuals.
  const se = n > 2 && sxx > 0 ? Math.sqrt(sse / (n - 2) / sxx) : 0;
  return { mbPerH: slope, lo: slope - 1.96 * se, hi: slope + 1.96 * se, points: n };
}

/**
 * The drift of one series between `fromMinute` and `minutes` after its first
 * point, or why there is none (under 3 full minutes).
 */
export function drift(series, minutes, fromMinute = 0) {
  const start = series.length ? series[0].t + fromMinute * MINUTE_MS : 0;
  const window = firstWindow(series, minutes).filter((point) => point.t >= start);
  const points = minuteMedians(window);
  if (points.length < 3) return { invalid: "fewer than 3 minutes of samples" };
  const slope = leakSlope(points);
  return {
    ...slope,
    from: fromMinute,
    minutes: (window.at(-1).t - window[0].t) / MINUTE_MS,
    startMb: points[0].bytes / MB,
    endMb: points.at(-1).bytes / MB,
  };
}

/** The app at rest over `ticks`: medians of the app sum, the agents and each role, in MB. */
export function restOf(ticks) {
  const series = seriesOf(ticks);
  const mb = (points) => (points.length ? median(points.map((point) => point.bytes)) / MB : null);
  return {
    app: mb(series.app),
    agents: mb(series.agents),
    roles: Object.fromEntries(ROLES.map((role) => [role, mb(series[role])])),
  };
}

/** The `app` sum, the agents and each role of sampler ticks, as `{ t, bytes }` series. */
export function seriesOf(ticks) {
  const out = { app: [], agents: [] };
  for (const role of ROLES) out[role] = [];
  for (const tick of ticks) {
    if (tick.error) continue;
    out.app.push({ t: tick.t, bytes: tick.app });
    out.agents.push({ t: tick.t, bytes: tick.agents });
    for (const role of ROLES) out[role].push({ t: tick.t, bytes: tick.roles?.[role] ?? 0 });
  }
  return out;
}

/**
 * One row every `everyMs` from the first tick: the median of each series over
 * the minute that ends at that mark (the first row: the minute that starts there).
 */
export function checkpointTable(series, everyMs) {
  const app = series.app;
  if (app.length === 0) return [];
  const t0 = app[0].t;
  const rows = [];
  for (let mark = t0; mark <= app.at(-1).t; mark += everyMs) {
    const from = mark === t0 ? t0 : mark - MINUTE_MS;
    const to = mark === t0 ? t0 + MINUTE_MS : mark;
    const row = { minute: Math.round((mark - t0) / MINUTE_MS) };
    for (const [name, points] of Object.entries(series)) {
      const inside = points.filter((point) => point.t >= from && point.t <= to);
      row[name] = inside.length ? median(inside.map((point) => point.bytes)) / MB : null;
    }
    rows.push(row);
  }
  return rows;
}

/** CSV of the ticks: time from the window start, the app and agent sums, then each role, in MB. */
export function samplesCsv(ticks, t0) {
  const header = ["t_s", "app_mb", "agents_mb", "agent_count", ...ROLES.map((r) => `${r}_mb`)];
  const lines = [header.join(",")];
  for (const tick of ticks) {
    if (tick.error) continue;
    const mb = (bytes) => ((bytes ?? 0) / MB).toFixed(2);
    lines.push(
      [
        ((tick.t - t0) / 1000).toFixed(2),
        mb(tick.app),
        mb(tick.agents),
        tick.agentCount,
        ...ROLES.map((role) => mb(tick.roles?.[role])),
      ].join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}
