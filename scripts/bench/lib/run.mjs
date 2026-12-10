// One bench run: the Bare CLI control, then the bench app of `--ref`, block by
// block. Every block records the load average before and after it, and its
// error if it failed; results.json is rewritten after each block so a run cut
// short keeps what it measured. The Claude token stays in memory.
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAdemark } from "./ademark.mjs";
import { appScale, appTrackA } from "./cadencr-a.mjs";
import { appTokens } from "./cadencr-b.mjs";
import { appLeak } from "./track-a-leak.mjs";
import { bareStart, bareTokens, bareWeighIn } from "./bare.mjs";
import { buildApp } from "./build.mjs";
import { readClaudeToken, resolveClaudeBinary } from "./home.mjs";
import { log } from "./log.mjs";
import { startNative } from "./native.mjs";
import { repoRoot, runDir } from "./paths.mjs";
import { ensureCertificates } from "./proxy.mjs";
import { writeReport } from "./report.mjs";
import { loadPrices } from "./tokens.mjs";

const TRACK_A = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A10", "A11"];
const TRACK_B = ["B1", "B2", "B3"];
// ADEMark measures A12 during Track C; here it is its own hour of replayed work.
const TRACK_C = ["A12"];

/** `vm.loadavg` as `[1 min, 5 min, 15 min]`, and whether the 1-minute load exceeds the core count. */
export function loadSample() {
  const [one, five, fifteen] = os.loadavg();
  return {
    at: new Date().toISOString(),
    loadavg: [one, five, fifteen],
    under_load: one > os.availableParallelism(),
  };
}

/** The tests a run covers: `--tests` if given, else every test of `--tracks`. */
export function selectTests({ tracks = "A,B", tests }) {
  if (tests)
    return tests
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  const wanted = tracks.split(",").map((name) => name.trim().toUpperCase());
  return [
    ...(wanted.includes("A") ? TRACK_A : []),
    ...(wanted.includes("B") ? TRACK_B : []),
    ...(wanted.includes("C") ? TRACK_C : []),
  ];
}

function makeRecorder(file, results) {
  const save = () => writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  return async (group, name, fn) => {
    const before = loadSample();
    log(`${group}.${name}: start (load ${before.loadavg[0].toFixed(1)})`);
    const block = { load_before: before };
    try {
      block.result = await fn();
    } catch (error) {
      block.error = error instanceof Error ? error.message : String(error);
      log(`${group}.${name} failed: ${block.error}`);
    }
    block.load_after = loadSample();
    block.under_load = before.under_load || block.load_after.under_load;
    results[group][name] = block;
    save();
    return block;
  };
}

async function bareBlocks({ record, context, tests, reps }) {
  const { root, ademark, dir, certs, token, prices, claude } = context;
  for (const test of ["B1", "B3"].filter((name) => tests.includes(name))) {
    await record("bare", test, () =>
      bareTokens({
        root,
        ademark,
        test,
        reps: reps ?? 3,
        dir: path.join(dir, `bare-${test}`),
        certs,
        token,
        prices,
      }),
    );
  }
  if (tests.includes("A5")) {
    await record("bare", "A5", () =>
      bareWeighIn({
        root,
        ademark,
        dir: path.join(dir, "bare-A5"),
        token,
        claudeBinary: claude.binary,
      }),
    );
  }
  if (tests.includes("A1"))
    await record("bare", "A1", () => bareStart({ root, ademark, token, runs: reps ?? 5 }));
}

async function appBlocks({ record, context, tests, reps, minutes }) {
  const { root, ademark, dir, certs, token, prices, claude, native, build } = context;
  const tokenTests = tests.filter((name) => TRACK_B.includes(name));
  if (tokenTests.length) {
    await record("app", "B", () =>
      appTokens({
        root,
        native,
        build,
        ademark,
        tests: tokenTests,
        reps,
        dir: path.join(dir, "app-B"),
        certs,
        token,
        prices,
      }),
    );
  }
  const speedTests = tests.filter((name) => TRACK_A.includes(name) && name !== "A10");
  if (speedTests.length) {
    await record("app", "A", () =>
      appTrackA({
        root,
        native,
        build,
        ademark,
        tests: speedTests,
        dir: path.join(dir, "app-A"),
        token,
        claudeBinary: claude.binary,
        runs: reps ?? 5,
      }),
    );
  }
  if (tests.includes("A10")) {
    await record("app", "A10", () =>
      appScale({
        root,
        native,
        build,
        ademark,
        dir: path.join(dir, "app-A10"),
        token,
        claudeBinary: claude.binary,
      }),
    );
  }
  if (tests.includes("A12")) {
    await record("app", "A12", () =>
      appLeak({
        root,
        native,
        build,
        ademark,
        dir: path.join(dir, "app-A12"),
        token,
        claudeBinary: claude.binary,
        minutes: minutes ?? 60,
      }),
    );
  }
}

/** Runs the bench for `options` (see bench.mjs) and writes `<run>/results.json` and `<run>/report.md`. */
export async function runBench({ root, options }) {
  const ademark = resolveAdemark(root, options.ademark);
  const build = buildApp({ repoRoot, root, ref: options.ref });
  const dir = runDir(root, build.sha);
  const tests = selectTests(options);
  const reps = options.reps ? Number(options.reps) : undefined;
  const minutes = options.minutes ? Number(options.minutes) : undefined;
  if (minutes !== undefined && !(minutes > 0))
    throw new Error(`--minutes must be a positive number, not ${options.minutes}`);
  const claude = resolveClaudeBinary();
  const results = {
    meta: {
      ref: options.ref,
      sha: build.sha,
      started: new Date().toISOString(),
      tests,
      reps: reps ?? "default",
      minutes: minutes ?? "default",
      ademark: { commit: ademark.commit, pinned: ademark.pinned },
      claude: claude.version,
      node: process.version,
      host: {
        cpus: os.availableParallelism(),
        memory_gb: Math.round(os.totalmem() / 2 ** 30),
        os: os.release(),
      },
      build: {
        bundleId: build.bundleId,
        version: build.version,
        port: build.port,
        differences: build.differencesFromShipped,
      },
    },
    bare: {},
    app: {},
  };
  const file = path.join(dir, "results.json");
  const record = makeRecorder(file, results);
  const native = startNative(root);
  const context = {
    root,
    ademark,
    dir,
    native,
    build,
    claude,
    token: readClaudeToken(),
    certs: ensureCertificates(root),
    prices: loadPrices(ademark.dir),
  };
  try {
    if (!options["skip-bare"]) await bareBlocks({ record, context, tests, reps });
    await appBlocks({ record, context, tests, reps, minutes });
  } finally {
    native.close();
  }
  results.meta.finished = new Date().toISOString();
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  writeReport(dir, ademark.dir);
  log(`results: ${file}`);
  log(`report: ${path.join(dir, "report.md")}`);
  return dir;
}
