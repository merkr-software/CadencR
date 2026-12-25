import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { defaultLaneCount, planLanes, remainingWork, runPlan } from "./pre-commit-run.mjs";
import { scratchRepo } from "./test-scratch-repo.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const node = (source) => [process.execPath, "-e", source];
const writes = (path) => `require("fs").writeFileSync(${JSON.stringify(path)}, "")`;

/** A record in memory, standing in for the one in Git's directory. */
function memoryRecord() {
  const keys = new Map();
  return { keys, has: (key) => keys.has(key), add: (key, label) => keys.set(key, label) };
}

function captured() {
  const lines = [];
  return { lines, log: (line) => lines.push(line), text: () => lines.join("\n") };
}

test("steps are grouped by lane, in plan order", () => {
  const steps = [
    { label: "a" },
    { label: "b", lane: "js" },
    { label: "c" },
    { label: "d", lane: "js" },
  ];
  assert.deepEqual(
    planLanes(steps).map((lane) => lane.map(({ label }) => label)),
    [
      ["a", "c"],
      ["b", "d"],
    ],
  );
  assert.deepEqual([1, 4, 8, 14, 64].map(defaultLaneCount), [1, 1, 2, 4, 4]);
});

test("the first failure ends its lane, stops the other ones and gives the exit code", async (t) => {
  const dir = testTempDir(t, "cadencr-precommit-");
  const output = captured();
  const started = performance.now();
  const status = await runPlan(
    {
      steps: [
        {
          label: "fails",
          command: node(`console.log("✔ a passed test\\nthe reason"); process.exit(3)`),
        },
        { label: "never starts", command: node(writes(join(dir, "ran"))) },
        { label: "long", lane: "other", command: node(`setTimeout(() => {}, 60000)`) },
        { label: "never starts either", lane: "other", command: node(writes(join(dir, "ran"))) },
      ],
    },
    { log: output.log, record: memoryRecord(), lanes: 2 },
  );
  assert.equal(status, 3);
  assert.ok(performance.now() - started < 20_000, "the long step was stopped");
  assert.equal(existsSync(join(dir, "ran")), false);
  assert.match(output.text(), /---- fails ----\nthe reason/);
  assert.match(output.text(), /"fails" failed \(exit 3\)/);
  assert.match(output.text(), /stopped before the end: long/);
});

test("stopping a step ends the processes it started", async (t) => {
  const dir = testTempDir(t, "cadencr-precommit-");
  const pidFile = join(dir, "pid");
  // The parent ends at the first signal; its child ignores it.
  const child = `process.on("SIGTERM", () => {});
    require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setTimeout(() => {}, 60000);`;
  const parent = `require("child_process").spawn(process.execPath,
      ["-e", ${JSON.stringify(child)}], { stdio: "ignore" });
    setTimeout(() => {}, 60000);`;
  const waitThenFail = `const wait = setInterval(() => {
      if (require("fs").existsSync(${JSON.stringify(pidFile)})) setTimeout(() => process.exit(1), 100);
    }, 20);`;
  await runPlan(
    {
      steps: [
        { label: "fails", command: node(waitThenFail) },
        { label: "parent", lane: "other", command: node(parent) },
      ],
    },
    { log: () => {}, record: memoryRecord(), lanes: 2 },
  );
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      assert.equal(error.code, "ESRCH");
      return false;
    }
  };
  // Killed just before the plan returned: it may take a moment to go.
  for (let attempt = 0; attempt < 20 && alive(); attempt += 1) await sleep(50);
  assert.equal(alive(), false);
});

test("a pass that cannot be recorded is still a pass", async (t) => {
  const output = captured();
  const add = () => {
    throw new Error("disk full");
  };
  const step = { label: "check", command: node(""), inputs: "rustTests" };
  const { repo: cwd } = scratchRepo(t);
  const options = { cwd, log: output.log, record: { has: () => false, add } };
  assert.equal(await runPlan({ steps: [step] }, options), 0);
  assert.match(output.text(), /could not remember that check passed: disk full/);
});

test("an error of the runner stops the other lanes before it is thrown", async (t) => {
  const dir = testTempDir(t, "cadencr-precommit-");
  const has = () => {
    throw new Error("unreadable record");
  };
  const steps = [
    { label: "long", command: node(`setTimeout(() => {}, 60000)`) },
    { label: "never starts", command: node(writes(join(dir, "ran"))) },
    { label: "breaks", lane: "other", command: node(""), inputs: "rustTests" },
  ];
  const started = performance.now();
  const { repo: cwd } = scratchRepo(t);
  const options = { cwd, log: () => {}, record: { has, add: () => {} }, lanes: 2 };
  await assert.rejects(runPlan({ steps }, options), /unreadable record/);
  assert.ok(performance.now() - started < 20_000, "the long step was stopped");
  assert.equal(existsSync(join(dir, "ran")), false);
});

test("a step that passed is not repeated on the same files; a failure always is", async (t) => {
  const { repo: cwd } = scratchRepo(t);
  const record = memoryRecord();
  const run = async (code) => {
    const output = captured();
    const step = { label: "check", command: node(`process.exit(${code})`), inputs: "rustTests" };
    const status = await runPlan({ steps: [step] }, { cwd, log: output.log, record });
    return { status, text: output.text() };
  };
  assert.equal((await run(1)).status, 1);
  assert.equal(record.keys.size, 0);
  assert.match((await run(0)).text, /ok {6}check/);
  assert.deepEqual([...record.keys.values()], ["check"]);
  const again = await run(0);
  assert.equal(again.status, 0);
  assert.match(again.text, /same {4}check: passed before on the same files/);
});

test("a file edited while its check runs is not recorded as checked", async (t) => {
  const { repo, write } = scratchRepo(t);
  const source = "packages/service/src/a.rs";
  write(source, "fn a() {}\n");
  const record = memoryRecord();
  const edit = `require("fs").writeFileSync(${JSON.stringify(join(repo, source))}, "fn b() {}\\n")`;
  const step = { label: "check", command: node(edit), inputs: "rustTests" };
  assert.equal(await runPlan({ steps: [step] }, { cwd: repo, log: () => {}, record }), 0);
  assert.equal(record.keys.size, 0);
});

test("a step that traces files only traces those that have not passed", () => {
  const files = new Map([["packages/desktop/src/a.ts", "100644 1"]]);
  const record = memoryRecord();
  const step = (...traced) => ({
    label: "related",
    command: ["vitest", "related", ...traced],
    inputs: "desktopTests",
    files: traced,
  });
  const first = remainingWork(step("a.ts", "b.ts"), files, record);
  assert.deepEqual(first.command, ["vitest", "related", "a.ts", "b.ts"]);
  for (const key of first.keys) record.add(key, "related");
  assert.deepEqual(remainingWork(step("b.ts", "c.ts"), files, record).command, [
    "vitest",
    "related",
    "c.ts",
  ]);
  assert.equal(remainingWork(step("b.ts", "a.ts"), files, record), null);
  files.set("packages/desktop/src/a.ts", "100644 2");
  assert.equal(remainingWork(step("a.ts"), files, record).keys.length, 1);
});

test("a step without an inputs rule always runs", () => {
  const step = { label: "quick", command: ["true"] };
  assert.deepEqual(remainingWork(step, new Map(), memoryRecord()), { command: ["true"], keys: [] });
});

test("a signal stops the steps and gives 128 + its number", async (t) => {
  const dir = testTempDir(t, "cadencr-precommit-");
  const runner = join(dir, "runner.mjs");
  const started = join(dir, "started");
  const url = pathToFileURL(join(import.meta.dirname, "pre-commit-run.mjs")).href;
  const step = node(`${writes(started)}; setTimeout(() => {}, 60000)`);
  writeFileSync(
    runner,
    `import { runPlan } from ${JSON.stringify(url)};
process.exitCode = await runPlan({ steps: [{ label: "long", command: ${JSON.stringify(step)} }] });
`,
  );
  for (const [signal, expected] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ]) {
    const child = spawn(process.execPath, [runner], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    const exited = new Promise((resolve) => child.on("close", resolve));
    for (let attempt = 0; attempt < 200 && !existsSync(started); attempt += 1) await sleep(50);
    child.kill(signal);
    assert.equal(await exited, expected, signal);
    assert.match(output, new RegExp(`interrupted by ${signal}`));
    rmSync(started);
  }
});
