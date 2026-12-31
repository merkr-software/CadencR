import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  AGGREGATORS,
  awaitsRerun,
  FOLLOWED_WORKFLOWS,
  MAX_ATTEMPTS,
  rerunUnassigned,
  sortJobs,
} from "./rerun-unassigned-jobs.mjs";

const workflowsDir = new URL("../.github/workflows/", import.meta.url);
const read = (name) => parse(readFileSync(new URL(name, workflowsDir), "utf8"));
const workflow = read("rerun-unassigned-jobs.yml");

// The messages GitHub wrote on real jobs of this repository.
const NO_RUNNER = "The job was not acquired by Runner of type hosted even after multiple attempts";
const SUPERSEDED = "Canceling since a higher priority waiting request for ci-pr-428 exists";

const job = (name, conclusion, message = "", steps = conclusion === "cancelled" ? 0 : 3) => ({
  name,
  conclusion,
  message,
  steps: Array.from({ length: steps }, () => ({})),
});
const linux = job("Rust", "success");
const macos = job("Electron (macos-15)", "cancelled", NO_RUNNER);
const aggregator = job("Pre-commit checks", "failure", "Process completed with exit code 1.");

/** A run whose attempts end with these jobs, one list per attempt. */
function fakeRun(attempts, { event = "push", latest = true, from = 1 } = {}) {
  let attempt = from;
  const calls = [];
  return {
    calls,
    run: async () => {
      const jobs = attempts[attempt - from];
      const green = jobs.every(({ conclusion }) => conclusion === "success");
      return {
        event,
        path: ".github/workflows/ci.yml",
        run_attempt: attempt,
        status: "completed",
        conclusion: green ? "success" : "failure",
        html_url: "https://example.com/run",
      };
    },
    jobs: async () => attempts[attempt - from],
    annotations: async ({ message }) => [message],
    isLatest: async () => latest,
    rerun: async () => calls.push("rerun"),
    finished: async (expected) => {
      attempt = expected;
    },
  };
}

async function follow(github, options) {
  const lines = [];
  const status = await rerunUnassigned(github, { ...options, log: (line) => lines.push(line) });
  return { status, reruns: github.calls.length, output: lines.join("\n") };
}

test("only a job GitHub never gave a runner counts as unassigned", async () => {
  const sorted = await sortJobs(
    [
      linux,
      aggregator,
      job("skipped", "skipped", "", 0),
      macos,
      job("superseded", "cancelled", SUPERSEDED),
      job("stopped midway", "cancelled", NO_RUNNER, 4),
      job("red", "failure"),
      job("too long", "timed_out"),
    ],
    async ({ message }) => [message],
  );
  assert.deepEqual(sorted, {
    unassigned: [macos.name],
    failed: ["superseded", "stopped midway", "red", "too long"],
  });
});

test("a run is rerun until its jobs get a runner", async () => {
  const waiting = [linux, macos, aggregator];
  const result = await follow(fakeRun([waiting, waiting, [linux]]));
  assert.deepEqual([result.status, result.reruns], [0, 2], result.output);
});

test("a job that starts and fails after a rerun stays red", async () => {
  const red = [linux, job(macos.name, "failure"), aggregator];
  const result = await follow(fakeRun([[linux, macos], red]));
  assert.deepEqual([result.status, result.reruns], [0, 1], result.output);
});

test("a real failure beside the missing runner is not hidden by a rerun", async () => {
  const result = await follow(fakeRun([[job("Rust", "failure"), macos, aggregator]]));
  assert.deepEqual([result.status, result.reruns], [0, 0]);
  assert.match(result.output, /Not rerun, because of the failure of "Rust"/);
});

test("the attempts are bounded, and running out of them is an error", async () => {
  const always = Array.from({ length: MAX_ATTEMPTS }, () => [macos]);
  const result = await follow(fakeRun(always));
  assert.deepEqual([result.status, result.reruns], [1, MAX_ATTEMPTS - 1]);
  assert.match(result.output, /::error::No runner after/);
});

test("an outdated pull request run is left alone: its rerun would cancel the newer one", async () => {
  const old = await follow(fakeRun([[macos]], { event: "pull_request", latest: false }));
  assert.equal(old.reruns, 0);
  const current = await follow(fakeRun([[macos], [linux]], { event: "pull_request" }));
  assert.equal(current.reruns, 1);
});

test("a dry run changes nothing, and no job name can start a line", async () => {
  const hostile = job("x\n::add-mask::y", "cancelled", NO_RUNNER);
  const result = await follow(fakeRun([[hostile]]), { dryRun: true });
  assert.equal(result.reruns, 0);
  assert.doesNotMatch(result.output, /^::/m);
});

test("the workflow follows every workflow that has a macOS job", () => {
  const withMacos = readdirSync(workflowsDir)
    .filter((file) => file.endsWith(".yml"))
    .map(read)
    .filter(({ jobs }) => /"macos-/.test(JSON.stringify(jobs)))
    .map(({ name }) => name);
  assert.ok(withMacos.length > 0);
  const followed = [...workflow.on.workflow_run.workflows].sort();
  assert.deepEqual(followed, withMacos.sort());
  assert.deepEqual(FOLLOWED_WORKFLOWS.map((file) => read(file).name).sort(), followed);
});

test("a red run is about to be rerun only when nothing but runners was missing", async () => {
  const ended = "2026-01-01T10:00:00Z";
  const soon = Date.parse("2026-01-01T10:05:00Z");
  const awaits = async (jobs, { from = 1, now = soon, ...overrides } = {}) => {
    const github = fakeRun([jobs], { from });
    const run = { ...(await github.run()), updated_at: ended, ...overrides };
    return awaitsRerun(run, github, now);
  };
  assert.equal(await awaits([linux, macos, aggregator]), true);
  assert.equal(await awaits([linux]), false, "a green run");
  assert.equal(await awaits([macos], { status: "in_progress" }), false, "a run under way");
  assert.equal(await awaits([macos, job("Rust", "failure")]), false, "a real failure");
  assert.equal(await awaits([macos], { from: MAX_ATTEMPTS }), false, "no attempt left");
  const path = ".github/workflows/cli-release.yml";
  assert.equal(await awaits([macos], { path }), false, "a workflow nobody follows");
  const late = Date.parse("2026-01-01T11:00:00Z");
  assert.equal(await awaits([macos], { now: late }), false, "nobody reran it");
});

test("the workflow runs trusted code only, with the rights a rerun needs", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_run"]);
  const { rerun } = workflow.jobs;
  assert.deepEqual(rerun.permissions, { actions: "write", checks: "read", contents: "read" });
  const checkout = rerun.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["persist-credentials"], false);
  for (const input of ["ref", "repository"])
    assert.equal(checkout.with[input], undefined, "never the run's own code");
  assert.doesNotMatch(JSON.stringify(rerun.steps), /secrets\.|workflow_run\.head/);
  for (const { run = "" } of rerun.steps) assert.doesNotMatch(run, /\$\{\{/);
});

test("the aggregators are jobs of the CI", () => {
  const names = Object.values(read("ci.yml").jobs).map(({ name }) => name);
  for (const name of AGGREGATORS) assert.ok(names.includes(name), name);
});
