import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { followGates, gatesTable, runPath, runState } from "./release-gates.mjs";
import { TOOLS } from "./release-tools.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const CRATE = "repos/{owner}/{repo}/actions/runs/1";
const CLI = "repos/{owner}/{repo}/actions/runs/2";

const queued = { status: "queued", conclusion: null };
const building = { status: "in_progress", conclusion: null };
const atGate = { status: "waiting", conclusion: null };
const published = { status: "completed", conclusion: "success" };
const failed = { status: "completed", conclusion: "failure" };
/** Red only because GitHub had no runner: another attempt follows by itself. */
const unassigned = { ...failed, unassigned: true };

/** Runs that take one more of their states at each pause, and stay on the last. */
function fakeGithub(states, approvals = []) {
  let turn = 0;
  const reads = [];
  return {
    reads,
    pauses: () => turn,
    pause: async () => {
      turn += 1;
      assert.ok(turn < 20, "the wait never ends");
    },
    awaitsRerun: async (run) => run.unassigned === true,
    read: async (path) => {
      reads.push(path);
      if (path.endsWith("/pending_deployments")) return [{ environment: { name: "crates-io" } }];
      if (path.endsWith("/approvals")) return approvals;
      const steps = states[path];
      return {
        display_title: `Release ${path.at(-1)}`,
        html_url: `https://example.com/${path.at(-1)}`,
        ...steps[Math.min(turn, steps.length - 1)],
      };
    },
  };
}

const follow = async (states, options, approvals) => {
  const github = fakeGithub(states, approvals);
  const result = await followGates(Object.keys(states), github, options);
  const { reads } = github;
  return {
    ...result,
    reads,
    states: result.gates.map(({ state }) => state),
    pauses: github.pauses(),
  };
};

test("a run is named by its URL, in any repository, or by its id", () => {
  assert.equal(
    runPath("https://github.com/merkr-software/cadencr-registry/actions/runs/52833513123"),
    "repos/merkr-software/cadencr-registry/actions/runs/52833513123",
  );
  assert.equal(runPath("1"), CRATE);
  for (const other of ["", "12a", "https://example.com/a/b/actions/runs/1", "../../user"]) {
    assert.throws(() => runPath(other), /not a workflow run/);
  }
});

test("only GitHub's own waiting status is a gate", () => {
  assert.equal(runState(atGate), "waiting");
  for (const status of ["queued", "in_progress", "pending", "requested"]) {
    assert.equal(runState({ status, conclusion: null }), "running");
  }
  assert.equal(runState(published), "succeeded");
  for (const conclusion of ["failure", "cancelled", "timed_out", "startup_failure"]) {
    assert.equal(runState({ status: "completed", conclusion }), "failed");
  }
});

test("waiting for the gate lasts until the last run is there", async () => {
  const result = await follow(
    { [CRATE]: [queued, atGate], [CLI]: [queued, building, building, atGate] },
    { goal: "gate", wait: true },
  );
  assert.deepEqual(result.states, ["waiting", "waiting"]);
  assert.equal(result.pauses, 3);
  assert.equal(result.reached, true);
  assert.equal(result.gates[0].detail, "waiting for approval: `crates-io`");
});

test("a failed run never hides the others, and is not a gate reached", async () => {
  const result = await follow(
    { [CRATE]: [failed], [CLI]: [building, atGate] },
    { goal: "gate", wait: true },
  );
  assert.deepEqual(result.states, ["failed", "waiting"]);
  assert.equal(result.reached, false);
});

test("a run about to be rerun for lack of a runner is still on its way", async () => {
  const result = await follow({ [CLI]: [unassigned, queued, atGate] }, { wait: true });
  assert.deepEqual(result.states, ["waiting"]);
  assert.equal(result.pauses, 2);
});

test("waiting for the end lasts through the approval", async () => {
  const states = { [CRATE]: [atGate, building, published], [CLI]: [atGate, atGate, published] };
  const result = await follow(states, { goal: "end", wait: true });
  assert.deepEqual(result.states, ["succeeded", "succeeded"]);
  assert.equal(result.pauses, 2);
  assert.equal(result.reached, true);
});

test("waiting for the end stops at a failure, whatever is still to approve", async () => {
  const states = { [CRATE]: [atGate, building, failed], [CLI]: [atGate] };
  const result = await follow(states, { goal: "end", wait: true });
  assert.deepEqual(result.states, ["failed", "waiting"]);
  assert.equal(result.pauses, 2);
  assert.equal(result.reached, false);
  assert.match(gatesTable(result.gates), /\*\*failed\*\* \(failure\)/);
  // The names of the gates are for the table: a poll of hours reads the runs only.
  assert.equal(result.reads.filter((path) => path.endsWith("/pending_deployments")).length, 1);
});

test("a refusal is not shown as a failure to repair", async () => {
  const refusal = [{ state: "approved" }, { state: "rejected" }];
  const result = await follow({ [CLI]: [failed] }, { goal: "end", wait: true }, refusal);
  assert.match(gatesTable(result.gates), /\| \*\*refused\*\* \|/);
  assert.equal(result.reached, false);
});

test("without a wait, the state is read once", async () => {
  const result = await follow({ [CRATE]: [building, atGate] });
  assert.deepEqual(result.states, ["running"]);
  assert.equal(result.pauses, 0);
  assert.equal(result.reached, false);
});

test("the table starts with what is to approve", async () => {
  const { gates } = await follow({ [CRATE]: [published], [CLI]: [atGate] });
  assert.equal(
    gatesTable(gates),
    `| Run | State |
| --- | --- |
| [Release 2](https://example.com/2) | waiting for approval: \`crates-io\` |
| [Release 1](https://example.com/1) | succeeded |`,
  );
});

test("from any folder, a run is read in its own repository, and the exit status tells", (t) => {
  const outside = testTempDir(t, "cadencr-release-gates-");
  const bin = join(outside, "bin");
  mkdirSync(bin);
  const log = join(outside, "calls");
  // A run left without a runner, so that its jobs and annotations are read too.
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
echo "$(pwd -P) $2" >> "${log}"
case "$2" in
  */annotations*) echo '[{"message":"The job was not acquired by Runner"}]' ;;
  */jobs*) echo '{"total_count":1,"jobs":[{"id":7,"name":"macOS","conclusion":"cancelled","steps":[]}]}' ;;
  */runs/2) echo '{"status":"completed","conclusion":"success"}' ;;
  *) echo '{"status":"completed","conclusion":"cancelled","run_attempt":1,"path":".github/workflows/ci.yml","updated_at":"${new Date().toISOString()}"}' ;;
esac
`,
    { mode: 0o700 },
  );
  const run = (...args) =>
    spawnSync(process.execPath, [resolve("scripts/release-gates.mjs"), ...args], {
      cwd: outside,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
  const url = "https://github.com/acme/registry/actions/runs";
  assert.equal(run(`${url}/2`).status, 0);
  const unassigned = run(`${url}/1`);
  assert.equal(unassigned.status, 3, unassigned.stderr);
  assert.match(unassigned.stdout, /no runner, about to be rerun/);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(calls.length, 4);
  for (const call of calls)
    assert.ok(call.startsWith(`${realpathSync(".")} repos/acme/registry/`), call);
});

test("a wrong call says how to use it, without reading anything", () => {
  for (const args of [[], ["--wait", "later", "1"], ["not-a-run"], ["--approve", "1"]]) {
    const result = spawnSync(process.execPath, ["scripts/release-gates.mjs", ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: "" },
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /usage: node scripts\/release-gates\.mjs/);
  }
});

// The release skill dispatches these for real, without a dry run first: the gate
// has to come after the same checks, and nothing may publish before it.
test("every tool is checked before its gate, whether or not it is a dry run", () => {
  for (const name of new Set(TOOLS.map(({ workflow }) => workflow))) {
    const { jobs, permissions } = parse(readFileSync(`.github/workflows/${name}`, "utf8"));
    const { publish, ...checks } = jobs;
    assert.ok(publish.environment, `${name} publishes behind an environment`);
    assert.deepEqual([publish.needs].flat(), Object.keys(checks), name);
    assert.equal(publish.if, "${{ !inputs.dry_run && github.ref == 'refs/heads/main' }}", name);
    assert.doesNotMatch(JSON.stringify(checks), /dry_run/, `${name}: the checks ignore dry_run`);
    // Without a secret or a right to write, a check cannot publish.
    assert.doesNotMatch(JSON.stringify([permissions, checks]), /secrets\.|"write"/, name);
  }
});
