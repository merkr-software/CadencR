#!/usr/bin/env node
// Whether a commit of `main` passed the workflows a release relies on.
//
//   node scripts/release-ci-status.mjs [--wait] [<commit>]      # default: HEAD
//
// Exit status: 0 when every one of them succeeded, 3 when one failed, is still
// running or never ran, 1 when the commit is not on origin/main or the state
// cannot be read. `--wait` returns once they all succeeded, or one of them ended in
// a real failure: a job without a runner is rerun on its own, so it waits for it.
// `scripts/release.sh` runs this, because pushing a tag spends its version for
// good: v0.18.0 was tagged two hours before its CI turned green.
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { read, sleep } from "./github-api.mjs";
import { awaitsRerun, githubRun } from "./rerun-unassigned-jobs.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** The workflows every push to `main` runs, by file: a display name can change. */
export const REQUIRED_WORKFLOWS = ["ci.yml", "codeql.yml", "dependency-audit.yml"];
const POLL_MS = 60_000;
/** Reads after which a workflow that did not start is not going to. */
const START_READS = 10;

/** The run that counts for a workflow: a scheduled or pull request run tests something else. */
function runOf(runs, workflow) {
  return runs
    .filter((candidate) => candidate.path.split("@")[0] === `.github/workflows/${workflow}`)
    .filter(({ event, head_branch: branch }) => event === "push" && branch === "main")
    .sort((a, b) => b.id - a.id)[0];
}

/** What keeps the commit from being green, given its workflow runs. */
export function ciProblems(runs, required = REQUIRED_WORKFLOWS) {
  return required.flatMap((workflow) => {
    const run = runOf(runs, workflow);
    if (!run) return [`${workflow} never ran on this commit`];
    if (run.status !== "completed") return [`${workflow} is ${run.status}: ${run.html_url}`];
    if (run.conclusion !== "success")
      return [`${workflow} ended in ${run.conclusion}: ${run.html_url}`];
    return [];
  });
}

/** Waits until the commit is green or cannot become so. Returns what is wrong then. */
export async function followCi(github, required = REQUIRED_WORKFLOWS) {
  for (let reads = 1; ; reads += 1) {
    const runs = await github.runs();
    const problems = ciProblems(runs, required);
    const moving = await Promise.all(
      required.map(async (workflow) => {
        const run = runOf(runs, workflow);
        if (!run) return reads < START_READS;
        if (run.status !== "completed" || run.conclusion === "success") return true;
        return github.awaitsRerun(run);
      }),
    );
    if (problems.length === 0 || moving.includes(false)) return problems;
    await github.pause();
  }
}

const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });

function isOnMain(commit) {
  try {
    git("merge-base", "--is-ancestor", commit, "refs/remotes/origin/main");
    return true;
  } catch (error) {
    // 1 answers "no"; anything else is a failure to answer.
    if (error.status === 1) return false;
    throw error;
  }
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { wait: { type: "boolean" } },
    allowPositionals: true,
  });
  if (positionals.length > 1) {
    throw new Error("usage: node scripts/release-ci-status.mjs [--wait] [<commit>]");
  }
  // Before the commit is resolved: it may be `origin/main` itself.
  git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
  const commit = git("rev-parse", "--verify", `${positionals[0] ?? "HEAD"}^{commit}`).trim();
  if (!isOnMain(commit)) {
    throw new Error(`${commit} is not on origin/main: push it there and let its CI finish first`);
  }
  const endpoint = `repos/{owner}/{repo}/actions/runs?head_sha=${commit}&event=push&per_page=100`;
  const github = {
    runs: async () => (await read(endpoint)).workflow_runs,
    awaitsRerun: (run) => awaitsRerun(run, githubRun(run.id)),
    pause: () => sleep(POLL_MS),
  };
  const problems = values.wait ? await followCi(github) : ciProblems(await github.runs());
  if (problems.length === 0) {
    console.log(`CI is green on ${commit}.`);
    return 0;
  }
  console.error(`release: CI is not green on ${commit}`);
  for (const problem of problems) console.error(`  ${problem}`);
  return 3;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  }
}
