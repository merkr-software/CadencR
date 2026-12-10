import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkpointTable,
  drift,
  firstWindow,
  leakSlope,
  makeRoleOf,
  minuteMedians,
  processRole,
  restOf,
  samplesCsv,
  seriesOf,
} from "./lib/leak.mjs";
import { isThreadRoute } from "./lib/cadencr.mjs";
import { flatten, leaders, writeReport } from "./lib/report.mjs";
import { selectTests } from "./lib/run.mjs";
import { startSampler } from "./lib/sampler.mjs";
import { leakResult } from "./lib/track-a-leak.mjs";

const MB = 1024 * 1024;
const APP = "/Apps/Cadencr Bench.app";
const FW = `${APP}/Contents/Frameworks`;
const procs = [
  { pid: 10, ppid: 1, started: 1, path: `${APP}/Contents/MacOS/Cadencr Bench` },
  {
    pid: 11,
    ppid: 10,
    started: 2,
    path: `${FW}/Cadencr Bench Helper (Renderer).app/x/Cadencr Bench Helper (Renderer)`,
  },
  {
    pid: 12,
    ppid: 10,
    started: 3,
    path: `${FW}/Cadencr Bench Helper (GPU).app/x/Cadencr Bench Helper (GPU)`,
  },
  { pid: 13, ppid: 10, started: 4, path: `${FW}/Cadencr Bench Helper.app/x/Cadencr Bench Helper` },
  { pid: 14, ppid: 10, started: 5, path: `${FW}/Cadencr Bench Helper.app/x/Cadencr Bench Helper` },
  { pid: 15, ppid: 10, started: 6, path: `${APP}/Contents/Resources/cadencr-service` },
  { pid: 16, ppid: 15, started: 7, path: "/usr/bin/git" },
  { pid: 17, ppid: 10, started: 8, path: "/bin/zsh" },
  { pid: 18, ppid: 10, started: 9, path: `${FW}/Cadencr Bench Helper.app/x/Cadencr Bench Helper` },
];
const byPid = new Map(procs.map((proc) => [proc.pid, proc]));
const ARGS = {
  13: "Helper --type=utility --utility-sub-type=network.mojom.NetworkService --lang=en-US",
  14: "Helper --type=utility --utility-sub-type=storage.mojom.StorageService",
  18: "Helper --type=gpu-process --user-data-dir=x",
};

test("processRole: main, helpers by type, service and what it spawned", () => {
  const argsOf = (pid) => ARGS[pid] ?? "";
  const roles = procs.map((proc) => processRole(proc, { byPid, rootPid: 10, argsOf }));
  assert.deepEqual(roles, [
    "main",
    "renderer",
    "gpu",
    "network",
    "utility",
    "service",
    "service-children",
    "other",
    "gpu",
  ]);
});

test("makeRoleOf reads a helper's command line once per process identity", () => {
  const asked = [];
  const roleOf = makeRoleOf({ rootPid: 10, argsOf: (pid) => (asked.push(pid), ARGS[pid] ?? "") });
  for (let index = 0; index < 3; index += 1) roleOf(procs[3], byPid);
  roleOf(procs[1], byPid);
  roleOf({ ...procs[3], started: 99 }, byPid);
  assert.deepEqual(asked, [13, 13]);
});

/** `minutes` of 4 Hz points growing by `mbPerH`, with a ±`noise` MB square wave. */
const synthetic = (minutes, mbPerH, { base = 500, noise = 0, t0 = 1_000_000 } = {}) =>
  Array.from({ length: minutes * 240 + 1 }, (_, index) => ({
    t: t0 + index * 250,
    bytes: (base + (mbPerH * index * 250) / 3_600_000 + (index % 2 ? noise : -noise)) * MB,
  }));

test("minuteMedians: one point per full minute at its midpoint, a partial last minute dropped", () => {
  const series = synthetic(3, 60).slice(0, 3 * 240 - 10);
  const points = minuteMedians(series);
  assert.equal(points.length, 2);
  assert.equal(points[0].t, 1_000_000 + 30_000);
  assert.ok(Math.abs(points[1].bytes / MB - 501.5) < 0.01);
});

test("leakSlope: a clean line gives its slope and a zero-width interval", () => {
  const slope = leakSlope(minuteMedians(synthetic(10, 120)));
  assert.ok(Math.abs(slope.mbPerH - 120) < 1e-6);
  assert.ok(Math.abs(slope.hi - slope.lo) < 1e-6);
  assert.equal(slope.points, 10);
  assert.equal(leakSlope([{ t: 0, bytes: 1 }]), null);
});

test("leakSlope: the interval widens with noise around the same slope", () => {
  const points = minuteMedians(synthetic(20, 30)).map((point, index) => ({
    ...point,
    bytes: point.bytes + (index % 3 === 0 ? 8 : -4) * MB,
  }));
  const slope = leakSlope(points);
  assert.ok(slope.lo < 30 && slope.hi > 30);
  assert.ok(slope.hi - slope.lo > 1);
});

test("drift: ADEMark's window is the first 30 min; under 3 full minutes is invalid", () => {
  // Flat for 30 min, then +600 MB/h: the 30-min slope sees none of it.
  const flat = synthetic(30, 0);
  const rising = synthetic(30, 600, { t0: flat.at(-1).t + 250 });
  const series = [...flat, ...rising];
  assert.ok(Math.abs(drift(series, 30).mbPerH) < 1e-6);
  assert.ok(drift(series, 60).mbPerH > 100);
  // From minute 30 on, only the rising half is fitted.
  const late = drift(series, 60, 30);
  assert.ok(Math.abs(late.mbPerH - 600) < 1e-6);
  assert.equal(late.from, 30);
  assert.equal(firstWindow(series, 30).at(-1).t, series[0].t + 30 * 60_000);
  assert.deepEqual(drift(synthetic(2, 10), 30), { invalid: "fewer than 3 minutes of samples" });
});

/** Sampler-like ticks: the app sum split as 1/2 renderer, 1/4 GPU, 1/4 main. */
const ticksOf = (series) =>
  series.map((point) => ({
    t: point.t,
    app: point.bytes,
    agents: 100 * MB,
    agentCount: 2,
    roles: { renderer: point.bytes / 2, gpu: point.bytes / 4, main: point.bytes / 4 },
  }));

test("leakResult: the app slope, each role's share, and a row every 5 min", () => {
  const ticks = ticksOf(synthetic(60, 40));
  const result = leakResult([...ticks, { t: 0, error: "native helper exited" }], 60);
  assert.ok(Math.abs(result.A12.mbPerH - 40) < 1e-6);
  assert.ok(Math.abs(result.whole.mbPerH - 40) < 1e-6);
  assert.ok(Math.abs(result.steady.mbPerH - 40) < 1e-6);
  assert.equal(result.rolesFrom, 15);
  assert.equal(result.roles.renderer.from, 15);
  assert.ok(Math.abs(result.roles.renderer.mbPerH - 20) < 1e-6);
  assert.ok(Math.abs(result.roles.agents.mbPerH) < 1e-6);
  assert.equal(result.roles.network.mbPerH, 0);
  assert.deepEqual(
    result.table.map((row) => row.minute),
    [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60],
  );
  // The minute ending at the 60-min mark has a median 59.5 min in: 500 + 40 × 59.5 / 60.
  assert.ok(Math.abs(result.table.at(-1).app - (500 + (40 * 59.5) / 60)) < 0.01);
});

test("leakResult: the climb to the working set is in the ADEMark slope, not the steady one", () => {
  // +2,000 MB/h for 15 min (the five streams starting), then flat for 45 min.
  const climb = synthetic(15, 2_000);
  const plateau = synthetic(45, 0, { base: 1_000, t0: climb.at(-1).t + 250 });
  const result = leakResult(ticksOf([...climb, ...plateau]), 60);
  assert.ok(result.A12.mbPerH > 500);
  assert.ok(Math.abs(result.steady.mbPerH) < 1e-6);
  assert.ok(Math.abs(result.roles.renderer.mbPerH) < 1e-6);
  // A short window has no steady part: its roles cover the whole of it.
  assert.equal(leakResult(ticksOf(synthetic(10, 0)), 10).rolesFrom, 0);
});

test("restOf: medians of the app, the agents and every role", () => {
  const rest = restOf(ticksOf(synthetic(1, 0, { base: 200 })));
  assert.equal(rest.app, 200);
  assert.equal(rest.agents, 100);
  assert.equal(rest.roles.renderer, 100);
  assert.equal(rest.roles.service, 0);
  assert.equal(restOf([]).app, null);
});

test("seriesOf and samplesCsv skip failed ticks and write MB from the window start", () => {
  const ticks = [...ticksOf(synthetic(1, 0).slice(0, 2)), { t: 5, error: "x" }];
  assert.equal(seriesOf(ticks).app.length, 2);
  const csv = samplesCsv(ticks, 1_000_000).trim().split("\n");
  assert.equal(csv.length, 3);
  assert.match(csv[0], /^t_s,app_mb,agents_mb,agent_count,main_mb,renderer_mb/);
  assert.match(csv[2], /^0\.25,500\.00,100\.00,2,125\.00,250\.00,/);
});

test("checkpointTable: the first row is the first minute, later rows the minute before the mark", () => {
  const rows = checkpointTable(seriesOf(ticksOf(synthetic(10, 60))), 5 * 60_000);
  assert.equal(rows.length, 3);
  assert.ok(Math.abs(rows[0].app - 500.5) < 0.01);
  assert.ok(Math.abs(rows[1].app - 504.5) < 0.01);
});

test("startSampler with roleOf splits the app group by role, agents apart", async () => {
  const tree = [procs[0], procs[1], { pid: 20, ppid: 15, started: 9, path: "/x/claude" }, procs[5]];
  const native = {
    call: async (cmd) =>
      cmd === "procs"
        ? { procs: tree }
        : {
            t: Date.now(),
            usage: tree.map((proc) => ({
              pid: proc.pid,
              footprint: proc.pid * MB,
              lifetime_max: proc.pid * MB,
              cpu_ns: 0,
            })),
          },
  };
  const sampler = startSampler({
    native,
    root: procs[0],
    appPath: APP,
    isAgent: (proc) => proc.path.endsWith("/claude"),
    roleOf: makeRoleOf({ rootPid: 10, argsOf: () => "" }),
    intervalMs: 5,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const [tick] = await sampler.stop();
  assert.deepEqual(tick.roles, { main: 10 * MB, renderer: 11 * MB, service: 15 * MB });
  assert.equal(tick.app, 36 * MB);
  assert.equal(tick.agents, 20 * MB);
});

test("A12 runs with --tracks C or --tests A12, never in a plain Track A run", () => {
  assert.deepEqual(selectTests({ tracks: "C" }), ["A12"]);
  assert.ok(!selectTests({ tracks: "A,B" }).includes("A12"));
  assert.deepEqual(selectTests({ tests: "A12" }), ["A12"]);
});

test("report: A12 slopes come from a valid block and have no leader", () => {
  const block = (result) => ({ app: { A12: { result } }, bare: {} });
  const { app } = flatten(
    block({
      A12: { mbPerH: 12.5 },
      whole: { mbPerH: 8 },
      steady: { mbPerH: -3 },
      rest: { before: { app: 220 }, after: { app: 260 } },
      invalid: null,
    }),
  );
  assert.equal(app["A12/slope"], 12.5);
  assert.equal(app["A12/slope-whole"], 8);
  assert.equal(app["A12/slope-steady"], -3);
  assert.equal(app["A12/rest-delta"], 40);
  const hidden = flatten(block({ A12: { mbPerH: 1 }, whole: { mbPerH: 1 }, invalid: "hidden" }));
  assert.equal(hidden.app["A12/slope"], undefined);
  const best = leaders({
    apps: { x: { tests: { "A12/slope": { m: -700 }, "A5/app": { m: 1 } } } },
  });
  assert.equal(best["A12/slope"], undefined);
  assert.equal(best["A5/app"].m, 1);
});

test("isThreadRoute matches the conversation, not one sharing its digits", () => {
  const route = "#/ws-session/ws-feature-7?cwd=%2Ftmp%2Farena-17&featureId=7&projectId=17";
  assert.ok(isThreadRoute(route, 7));
  assert.ok(isThreadRoute("#/ws-session/ws-feature-7", "7"));
  assert.ok(!isThreadRoute(route, 1));
  assert.ok(!isThreadRoute(route, 17));
  assert.ok(!isThreadRoute("#/ws-session/ws-feature-71", 7));
  // The route the bench sets before the app redirects it does not count yet.
  assert.ok(!isThreadRoute("#/projects/17/features/7", 7));
});

test("report: an invalid A12 says why instead of dropping its rows silently", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "a12-report-"));
  try {
    const results = {
      meta: {
        ref: "main",
        sha: "0123456789abcdef",
        ademark: { commit: "eb03592b4bd6", pinned: true },
        claude: "2.1",
        host: { cpus: 14, memory_gb: 48 },
        build: { differences: [] },
      },
      bare: {},
      app: {
        A12: {
          load_before: { loadavg: [1, 1, 1] },
          load_after: { loadavg: [1, 1, 1] },
          result: { invalid: "the work stopped: 3 failures in a row", rest: null },
        },
      },
    };
    writeFileSync(path.join(dir, "results.json"), JSON.stringify(results));
    const ademark = path.join(dir, "ademark");
    mkdirSync(path.join(ademark, "site", "src", "data"), { recursive: true });
    writeFileSync(path.join(ademark, "site", "src", "data", "results.json"), '{"apps":{}}');
    const text = writeReport(dir, ademark);
    assert.match(text, /- A12: invalid: the work stopped: 3 failures in a row/);
    assert.doesNotMatch(text, /\| A12\/slope \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
