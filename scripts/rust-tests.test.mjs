import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  longestFirst,
  readRecords,
  readTimes,
  RECORDS_VAR,
  recordArguments,
  targetsByExecutable,
  writeTimes,
} from "./rust-tests/plan.mjs";
import {
  countTests,
  defaultLanes,
  report,
  runBinaries,
  withoutPassedTests,
} from "./rust-tests/run.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const temporaryDirectory = (context) => testTempDir(context, "cadencr-rust-tests-test-");

/** A stand-in for a test binary: `node -e <source>`. */
const binary = (name, source) => ({
  name,
  command: [process.execPath, "-e", source],
  cwd: process.cwd(),
  env: process.env,
  rerun: `rerun ${name}`,
});

const RESULT = "test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out";

test("the recorder keeps a binary's arguments, directory and environment", (context) => {
  const directory = temporaryDirectory(context);
  const records = join(directory, "records");
  const cwd = join(directory, "crate with a space");
  mkdirSync(records);
  mkdirSync(cwd);
  const argument = recordArguments().find((value) => value.includes("runner="));
  const [recorder] = JSON.parse(argument.slice(argument.indexOf("runner=") + "runner=".length));
  const outer = { PATH: process.env.PATH, SHLVL: "7" };
  const { status, stderr } = spawnSync(recorder, ["/target/deps/api-1", "--nocapture", "a b"], {
    cwd,
    env: {
      ...outer,
      CARGO_PKG_NAME: "my-crate",
      CARGO_PKG_AUTHORS: "One\nTwo=2",
      [RECORDS_VAR]: records,
    },
    encoding: "utf8",
  });
  assert.equal(status, 0, stderr);

  const targets = new Map([["/target/deps/api-1", { name: "api", kind: "test" }]]);
  const [record, ...others] = readRecords(records, targets, outer);
  assert.equal(others.length, 0);
  assert.equal(record.name, "my-crate/api");
  assert.deepEqual(record.command, ["/target/deps/api-1", "--nocapture", "a b"]);
  assert.equal(resolve(record.cwd).endsWith("crate with a space"), true);
  assert.equal(record.rerun, "pnpm rust -- test -p my-crate --test api");
  // Cargo's variables arrive whole; the recorder's shell leaves no trace of its own.
  assert.deepEqual(record.env, {
    ...outer,
    CARGO_PKG_NAME: "my-crate",
    CARGO_PKG_AUTHORS: "One\nTwo=2",
  });
});

test("only test executables are read from Cargo's messages", () => {
  const artifact = (executable, isTest, kind) =>
    JSON.stringify({
      reason: "compiler-artifact",
      executable,
      profile: { test: isTest },
      target: { name: "t", kind: [kind] },
    });
  const messages = [
    artifact("/deps/lib-1", true, "lib"),
    artifact("/debug/service", false, "bin"),
    artifact(null, false, "lib"),
    JSON.stringify({ reason: "build-finished", success: true }),
    "a line a build script printed",
  ].join("\n");
  assert.deepEqual(
    [...targetsByExecutable(messages)],
    [["/deps/lib-1", { name: "t", kind: "lib" }]],
  );
});

test("the longest binaries of the previous run start first, after the unknown ones", (context) => {
  const targetDir = join(temporaryDirectory(context), "target");
  assert.deepEqual(readTimes(targetDir), {});
  writeTimes(targetDir, [
    { name: "short", seconds: 1 },
    { name: "long", seconds: 60 },
  ]);
  const order = longestFirst(
    [{ name: "short" }, { name: "new" }, { name: "long" }],
    readTimes(targetDir),
  );
  assert.deepEqual(
    order.map(({ name }) => name),
    ["new", "long", "short"],
  );
});

test("lanes follow the thread count within fixed bounds", () => {
  assert.deepEqual([1, 4, 7, 14, 64].map(defaultLanes), [2, 2, 3, 6, 6]);
});

test("every binary runs, at most `lanes` at once, and a failure stops none", async () => {
  const running = new Map();
  let peak = 0;
  const watcher = setInterval(() => {
    peak = Math.max(peak, running.size);
  }, 5);
  const wait = "setTimeout(() => {}, 150);";
  const lines = [];
  const results = await runBinaries(
    [
      binary("a", `${wait} console.log(${JSON.stringify(RESULT)})`),
      binary("b", `console.log("test x ... FAILED"); process.exit(101)`),
      binary("c", `${wait} console.log(${JSON.stringify(RESULT)})`),
      binary("d", `process.kill(process.pid, "SIGKILL")`),
      { ...binary("e", ""), command: ["/no/such/binary"] },
    ],
    { lanes: 2, running, log: (line) => lines.push(line) },
  );
  clearInterval(watcher);
  assert.equal(peak, 2);
  assert.equal(running.size, 0);
  const statuses = Object.fromEntries(results.map(({ name, status }) => [name, status]));
  assert.deepEqual(statuses, { a: 0, b: 101, c: 0, d: "SIGKILL", e: 127 });
  assert.match(lines.join("\n"), /ok {6}a: 2 passed/);
  assert.match(lines.join("\n"), /FAILED {2}d: exit SIGKILL/);
});

test("a process left behind with the output open does not hold the run", async () => {
  const leak = `require("node:child_process").spawn(process.execPath,
    ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit", detached: true }).unref();`;
  const started = performance.now();
  const [result] = await runBinaries(
    [binary("leaky", `${leak} console.log(${JSON.stringify(RESULT)})`)],
    { lanes: 1, log: () => {} },
  );
  assert.equal(result.status, 0);
  assert.equal(result.passed, 2);
  assert.ok(performance.now() - started < 10_000);
});

test("output is held except for a test that hangs; a live run prints it as it comes", async () => {
  const source = `console.log("hello");
    console.log("test slow has been running for over 60 seconds");
    process.stdout.write("no newline")`;
  const held = [];
  await runBinaries([binary("a", source)], { lanes: 1, log: (line) => held.push(line) });
  assert.deepEqual(held, ["[a] test slow has been running for over 60 seconds"]);
  const live = [];
  await runBinaries([binary("a", source)], {
    lanes: 1,
    live: true,
    log: (line) => live.push(line),
  });
  assert.deepEqual(live, [
    "[a] hello",
    "[a] test slow has been running for over 60 seconds",
    "[a] no newline",
  ]);
});

test("the report shows what failed, without the tests that passed, and fails", () => {
  const output = [
    "test one ... ok",
    "test two ... ignored, needs a network",
    "test three ... FAILED",
    "thread 'three' panicked at src/lib.rs:1:1:",
    "test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out",
  ].join("\n");
  const failure = { name: "b", status: 101, rerun: "rerun b", output, ...countTests(output) };
  const success = { name: "a", status: 0, output: RESULT, ...countTests(RESULT) };
  const lines = [];
  const code = report([success, failure], { seconds: 3, log: (line) => lines.push(line) });
  assert.equal(code, 1);
  const text = lines.join("\n");
  assert.match(text, /thread 'three' panicked/);
  assert.match(text, /rerun with:\n {2}rerun b/);
  assert.doesNotMatch(text, /test one|test two/);
  assert.match(text, /3 passed, 1 failed, 2 ignored in 2 binaries, 3 s, 1 binaries FAILED/);
  assert.equal(report([success], { seconds: 3, log: () => {} }), 0);
});

test("counts add up over several result lines, and passed tests are dropped", () => {
  assert.deepEqual(countTests(`${RESULT}\n${RESULT}\n`), { passed: 4, failed: 0, ignored: 2 });
  assert.equal(withoutPassedTests("test a - should panic ... ok\nkept\n"), "kept");
});
