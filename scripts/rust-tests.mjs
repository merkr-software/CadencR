// `cargo test --workspace`, with its test binaries run several at a time.
//
//   pnpm --filter @cadencr/service run test                    # what the hook and CI run
//   pnpm --filter @cadencr/service run test -- --nocapture     # print the output as it comes
//
// Cargo runs the workspace's hundred binaries one after another. Most hold a few
// tests that wait on a timer or a child process, so the machine idles. The same
// binaries run here with the same arguments, directory and environment
// (scripts/rust-tests/plan.mjs), and the doctests beside them.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exitStatus, STOP_SIGNALS } from "./captured-process.mjs";
import { createCargoEnv, markCargoUse } from "./cargo-env.mjs";
import { withoutGitSigning } from "./git-test-env.mjs";
import {
  buildArguments,
  longestFirst,
  readRecords,
  readTimes,
  RECORDS_VAR,
  recordArguments,
  targetsByExecutable,
  writeTimes,
} from "./rust-tests/plan.mjs";
import { defaultLanes, report, runBinaries } from "./rust-tests/run.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));

function cargo(args, options) {
  const result = spawnSync("cargo", args, { cwd: repoRoot, ...options });
  if (result.error) throw result.error;
  return result;
}

/** Every test binary Cargo would run, from a second pass over the finished build. */
function recordBinaries(testArgs, env) {
  const records = mkdtempSync(join(tmpdir(), "cadencr-rust-tests-"));
  try {
    const { status, stdout, stderr } = cargo(recordArguments(testArgs), {
      env: { ...env, [RECORDS_VAR]: records },
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    if (status !== 0) throw new Error(`Cargo could not list the test binaries:\n${stderr}`);
    const binaries = readRecords(records, targetsByExecutable(stdout), env);
    if (binaries.length === 0) throw new Error("Cargo listed no test binary.");
    return binaries;
  } finally {
    rmSync(records, { recursive: true, force: true });
  }
}

function doctests(testArgs, env) {
  const args = ["test", "--workspace", "--doc"];
  return {
    name: "doctests",
    command: ["cargo", ...args, "--", ...testArgs],
    cwd: repoRoot,
    env,
    rerun: `pnpm rust -- ${args.join(" ")}`,
  };
}

/** Ends the children with us, and says what was still running: that is where a hang is. */
function stopOnSignal(running) {
  for (const signal of STOP_SIGNALS) {
    process.once(signal, () => {
      console.error(`\nRust tests: ${signal} while running ${[...running.values()].join(", ")}`);
      for (const child of running.keys()) child.kill(signal);
      process.exit(exitStatus({ status: null, signal }));
    });
  }
}

async function main() {
  const [separator, ...testArgs] = process.argv.slice(2);
  if (separator !== undefined && separator !== "--") {
    console.error("usage: node scripts/rust-tests.mjs [-- <test binary arguments>]");
    console.error("for one crate or one test: pnpm rust -- test -p <crate> <filter>");
    return 2;
  }
  const env = withoutGitSigning(createCargoEnv(process.env));
  markCargoUse(env.CARGO_TARGET_DIR);
  const build = cargo(buildArguments(), { env, stdio: "inherit" });
  if (build.status !== 0) return exitStatus(build);

  const started = performance.now();
  const binaries = longestFirst(
    [...recordBinaries(testArgs, env), doctests(testArgs, env)],
    readTimes(env.CARGO_TARGET_DIR),
  );
  const lanes = defaultLanes(Number(env.RUST_TEST_THREADS));
  console.log(
    `Rust tests: ${binaries.length} binaries, ${lanes} at a time, ` +
      `${env.RUST_TEST_THREADS} test threads each`,
  );
  const live = testArgs.includes("--nocapture");
  const running = new Map();
  stopOnSignal(running);
  const results = await runBinaries(binaries, { lanes, live, running });
  writeTimes(env.CARGO_TARGET_DIR, results);
  return report(results, { live, seconds: (performance.now() - started) / 1000 });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`Rust tests: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
