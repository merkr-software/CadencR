#!/usr/bin/env node
// Reruns the jobs of a workflow run that GitHub never gave a runner.
//
//   node scripts/rerun-unassigned-jobs.mjs [--dry-run] <run id>
//
// macOS runners run short: after 15 minutes in the queue GitHub cancels the job
// ("not acquired by Runner"), and the run is red although nothing was tested.
// `.github/workflows/rerun-unassigned-jobs.yml` runs this for each such run. It
// follows the run until it ends another way, since a rerun started with the
// workflow token may not trigger that workflow again.
//
// A job that did start and failed is never rerun: that would hide a flaky test.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

/** Attempts of one run, the first included. v0.18.0 needed four. */
export const MAX_ATTEMPTS = 6;
/** Jobs that only report on the others (`ci.yml`): red because those are. */
export const AGGREGATORS = ["Pre-commit checks"];
const POLL_MS = 60_000;
const READ_ATTEMPTS = 5;
const RETRY_MS = 10_000;

const NEVER_ACQUIRED = /was not acquired by Runner/i;

/**
 * Splits the unsuccessful jobs of a finished attempt. `annotations` gives the
 * messages of a job. A superseded pull request run is also cancelled without a
 * step, so only GitHub's own message tells the two apart.
 */
export async function sortJobs(jobs, annotations) {
  const sorted = { unassigned: [], failed: [] };
  for (const job of jobs) {
    if (["success", "skipped", "neutral"].includes(job.conclusion)) continue;
    if (AGGREGATORS.includes(job.name)) continue;
    const idle = job.conclusion === "cancelled" && job.steps.length === 0;
    const unassigned =
      idle && (await annotations(job)).some((message) => NEVER_ACQUIRED.test(message));
    sorted[unassigned ? "unassigned" : "failed"].push(job.name);
  }
  return sorted;
}

// Quoted, so that no name can start a line and pass for a workflow command.
const list = (names) => names.map((name) => JSON.stringify(name)).join(", ");

/**
 * Reruns until the run ends for a reason a rerun cannot change. Returns the
 * exit status: 1 when the attempts are spent, so that it is noticed.
 */
export async function rerunUnassigned(github, { dryRun = false, log = console.log } = {}) {
  for (;;) {
    const run = await github.run();
    if (run.status !== "completed") {
      log(`Attempt ${run.run_attempt} is ${run.status}: nothing to do until it ends.`);
      return 0;
    }
    if (run.conclusion === "success") {
      log(`Attempt ${run.run_attempt} succeeded.`);
      return 0;
    }
    const { unassigned, failed } = await sortJobs(await github.jobs(run), github.annotations);
    if (unassigned.length === 0) {
      log(`Every job of attempt ${run.run_attempt} had a runner: ${list(failed)} did not succeed.`);
      return 0;
    }
    log(`Attempt ${run.run_attempt}: no runner for ${list(unassigned)}.`);
    if (failed.length > 0) {
      log(`Not rerun, because of the failure of ${list(failed)}: fix it first.`);
      return 0;
    }
    // Reruns share the concurrency group of the pull request: an old one would
    // cancel the run of the newer commit.
    if (run.event === "pull_request" && !(await github.isLatest(run))) {
      log("Not rerun: a newer run of this pull request exists.");
      return 0;
    }
    if (run.run_attempt >= MAX_ATTEMPTS) {
      log(`::error::No runner after ${MAX_ATTEMPTS} attempts. Rerun it by hand: ${run.html_url}`);
      return 1;
    }
    if (dryRun) {
      log("Dry run: its failed jobs would be rerun.");
      return 0;
    }
    await github.rerun();
    log(`Rerun as attempt ${run.run_attempt + 1}.`);
    await github.finished(run.run_attempt + 1);
  }
}

const execute = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function gh(...args) {
  const { stdout } = await execute("gh", ["api", ...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** A read of the API, tried again: one lost request must not end an hour of waiting. */
async function read(path) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return JSON.parse(await gh(path));
    } catch (error) {
      if (attempt === READ_ATTEMPTS) throw error;
      console.error(`Reading ${path} failed, trying again: ${error.message.trim()}`);
      await sleep(RETRY_MS);
    }
  }
}

function githubRun(id) {
  const repository = "repos/{owner}/{repo}";
  const runPath = `${repository}/actions/runs/${id}`;
  return {
    run: () => read(runPath),
    async jobs({ run_attempt: attempt }) {
      const { jobs, total_count: total } = await read(
        `${runPath}/attempts/${attempt}/jobs?per_page=100`,
      );
      if (jobs.length < total) throw new Error(`only ${jobs.length} of ${total} jobs were read`);
      return jobs;
    },
    // A job and its check run share their id.
    async annotations({ id: job }) {
      const found = await read(`${repository}/check-runs/${job}/annotations?per_page=100`);
      return found.map(({ message }) => message);
    },
    async isLatest({ workflow_id: workflow, head_branch: branch }) {
      const query = `event=pull_request&per_page=1&branch=${encodeURIComponent(branch)}`;
      const { workflow_runs: runs } = await read(
        `${repository}/actions/workflows/${workflow}/runs?${query}`,
      );
      return runs[0]?.id === Number(id);
    },
    rerun: () => gh("--method", "POST", `${runPath}/rerun-failed-jobs`),
    async finished(attempt) {
      for (;;) {
        await sleep(POLL_MS);
        const run = await read(runPath);
        if (run.run_attempt >= attempt && run.status === "completed") return;
      }
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    options: { "dry-run": { type: "boolean" } },
    allowPositionals: true,
  });
  if (positionals.length !== 1 || !/^\d+$/.test(positionals[0])) {
    console.error("usage: node scripts/rerun-unassigned-jobs.mjs [--dry-run] <run id>");
    process.exit(2);
  }
  process.exitCode = await rerunUnassigned(githubRun(positionals[0]), {
    dryRun: values["dry-run"],
  });
}
