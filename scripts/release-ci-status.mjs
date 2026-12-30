#!/usr/bin/env node
// Whether a commit of `main` passed the workflows a release relies on.
//
//   node scripts/release-ci-status.mjs [<commit>]      # default: HEAD
//
// Exit status: 0 when every one of them succeeded, 3 when one failed, is still
// running or never ran, 1 when the commit is not on origin/main or the state
// cannot be read. `scripts/release.sh` runs it, because pushing a tag spends its
// version for good: v0.18.0 was tagged two hours before its CI turned green.
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** The workflows every push to `main` runs, by file: a display name can change. */
export const REQUIRED_WORKFLOWS = ["ci.yml", "codeql.yml", "dependency-audit.yml"];

/**
 * What keeps the commit from being green, given its workflow runs. Only pushes
 * to `main` count: a scheduled or pull request run tests something else.
 */
export function ciProblems(runs, required = REQUIRED_WORKFLOWS) {
  return required.flatMap((workflow) => {
    const run = runs
      .filter((candidate) => candidate.path.split("@")[0] === `.github/workflows/${workflow}`)
      .filter(({ event, head_branch: branch }) => event === "push" && branch === "main")
      .sort((a, b) => b.id - a.id)[0];
    if (!run) return [`${workflow} never ran on this commit`];
    if (run.status !== "completed") return [`${workflow} is ${run.status}: ${run.html_url}`];
    if (run.conclusion !== "success")
      return [`${workflow} ended in ${run.conclusion}: ${run.html_url}`];
    return [];
  });
}

const read = (command, ...args) =>
  execFileSync(command, args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function isOnMain(commit) {
  try {
    read("git", "merge-base", "--is-ancestor", commit, "refs/remotes/origin/main");
    return true;
  } catch (error) {
    // 1 answers "no"; anything else is a failure to answer.
    if (error.status === 1) return false;
    throw error;
  }
}

function main(argv) {
  if (argv.length > 1) throw new Error("usage: node scripts/release-ci-status.mjs [<commit>]");
  const commit = read("git", "rev-parse", "--verify", `${argv[0] ?? "HEAD"}^{commit}`).trim();
  read("git", "fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
  if (!isOnMain(commit)) {
    throw new Error(`${commit} is not on origin/main: push it there and let its CI finish first`);
  }
  const endpoint = `repos/{owner}/{repo}/actions/runs?head_sha=${commit}&event=push&per_page=100`;
  const problems = ciProblems(JSON.parse(read("gh", "api", endpoint)).workflow_runs);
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
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  }
}
