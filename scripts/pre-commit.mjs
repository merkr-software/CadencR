// Scoped pre-commit: run only the checks the staged files can affect.
//
//   node scripts/pre-commit.mjs            # what .husky/pre-commit runs
//   node scripts/pre-commit.mjs --dry-run  # print the plan, run nothing
//   CADENCR_PRECOMMIT_FULL=1 git commit    # force the full workspace check
//
// `buildPrecommitPlan` (scripts/pre-commit-plan.mjs) is pure (staged paths in,
// ordered steps out) and unit-tested in scripts/pre-commit.test.mjs and
// scripts/pre-commit-complexity.test.mjs.
import { spawnSync } from "node:child_process";
import { constants as osConstants } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rustTestThreads } from "./cargo-env.mjs";
import { requireDiskSpace } from "./disk-space.mjs";
import {
  buildPrecommitPlan,
  classifyPath,
  isComplexitySource,
  isComplexityToolFile,
  parseNameStatus,
} from "./pre-commit-plan.mjs";
import { toolchainEnv } from "./toolchain-env.mjs";

export {
  buildPrecommitPlan,
  classifyPath,
  isComplexitySource,
  isComplexityToolFile,
  parseNameStatus,
};

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));

const HOOK_GIT_VARS = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"];

/** Child env for the checks: drop the variables git exports to hooks. */
export function checkEnv(env) {
  const next = { ...env };
  // GIT_INDEX_FILE and friends point at this commit's index; a test that runs
  // git in a scratch repository would otherwise read and write the wrong one.
  for (const key of [...HOOK_GIT_VARS, "GIT_PREFIX"]) delete next[key];
  return next;
}

/** Re-attach the hook's git index/dir variables for checks that inspect the commit's staged index. */
export function withHookGitEnv(env, hookEnv = {}) {
  const next = { ...env };
  for (const key of HOOK_GIT_VARS) {
    if (hookEnv[key] !== undefined) next[key] = hookEnv[key];
  }
  return next;
}

export function formatCommand(command) {
  return command
    .map((arg) => (/^[\w@%+=:,./*-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`))
    .join(" ");
}

function git(args, cwd = repoRoot) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout.split("\0").filter(Boolean);
}

function stagedEntries() {
  return parseNameStatus(git(["diff", "--cached", "--name-status", "--no-renames", "-z"]));
}

/** First parent SHA of `commit`, or null for a root commit. */
export function commitParent(commit, cwd = repoRoot) {
  const [, firstParent] = git(["rev-list", "--parents", "-n", "1", commit], cwd)[0]
    .trim()
    .split(" ");
  return firstParent ?? null;
}

/** The paths `commit` changed against its first parent (everything for a root commit). */
export function commitEntries(commit, cwd = repoRoot) {
  const firstParent = commitParent(commit, cwd);
  const diff = firstParent
    ? ["diff", "--name-status", "--no-renames", "-z", firstParent, commit]
    : [
        "diff-tree",
        "--root",
        "-r",
        "--no-commit-id",
        "--name-status",
        "--no-renames",
        "-z",
        commit,
      ];
  return parseNameStatus(git(diff, cwd));
}

/**
 * The environment the plan's checks run in: git's hook variables dropped, a
 * compatible python3 and node (scripts/toolchain-env.mjs), and enough disk for
 * heavy steps. Throws with the fix when the machine can't run the plan.
 */
export function prepareChecks(
  plan,
  { env = process.env, root = repoRoot, diskPath = root, log = console.log } = {},
) {
  if (plan.steps.some((planned) => planned.heavy)) {
    requireDiskSpace(`pre-commit (${plan.mode})`, { path: diskPath, env });
  }
  // A docs-only plan only checks AGENTS.md, which runs on any Node and no Python.
  if (plan.mode === "docs" || plan.mode === "empty") return checkEnv(env);
  const prepared = toolchainEnv(checkEnv(env), { root });
  for (const note of prepared.notes) log(`  toolchain: ${note}`);
  // Heavy steps are the ones that run the Rust tests (scripts/cargo-env.mjs applies the same value).
  if (plan.steps.some((planned) => planned.heavy)) {
    // Fixed here so the value printed is the one every step uses.
    const threads = rustTestThreads(env);
    prepared.env.RUST_TEST_THREADS = threads.value;
    log(
      `  Rust tests: ${threads.value} test threads (${threads.source}; RUST_TEST_THREADS overrides)`,
    );
  }
  return prepared.env;
}

function printPlan(plan) {
  console.log(`pre-commit plan (${plan.mode}):`);
  for (const reason of plan.reasons) console.log(`  - ${reason}`);
  plan.steps.forEach(({ label, command }, index) => {
    console.log(`  ${index + 1}. ${label}\n       ${formatCommand(command)}`);
  });
}

/** A child's exit status; 128 + the signal number when a signal ended it (130 for SIGINT). */
export function exitStatus({ status, signal }) {
  if (status !== null) return status;
  return 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0) || 1;
}

export function runPlan(plan, { env = checkEnv(process.env), hookEnv = {}, cwd = repoRoot } = {}) {
  for (const [index, { label, command, preserveGitIndex }] of plan.steps.entries()) {
    console.log(`\n==> [${index + 1}/${plan.steps.length}] ${label}`);
    const stepEnv = preserveGitIndex ? withHookGitEnv(env, hookEnv) : env;
    const result = spawnSync(command[0], command.slice(1), {
      cwd,
      env: stepEnv,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      console.error(`\npre-commit: "${label}" failed (exit ${result.status ?? result.signal}).`);
      console.error(`rerun with:\n  ${formatCommand(command)}`);
      console.error("see the whole plan with: node scripts/pre-commit.mjs --dry-run");
      return exitStatus(result);
    }
  }
  console.log(`\npre-commit: ${plan.steps.length} check(s) passed.`);
  return 0;
}

function main() {
  const unknown = process.argv.slice(2).filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) {
    console.error(`pre-commit: unknown argument(s): ${unknown.join(" ")}`);
    console.error(
      "usage: node scripts/pre-commit.mjs [--dry-run]  (CADENCR_PRECOMMIT_FULL=1 for all)",
    );
    return 2;
  }
  const dryRun = process.argv.includes("--dry-run");
  const full = process.env.CADENCR_PRECOMMIT_FULL === "1";
  const plan = buildPrecommitPlan(stagedEntries(), { full });
  printPlan(plan);
  if (dryRun) return 0;
  return runPlan(plan, { env: prepareChecks(plan), hookEnv: process.env });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`pre-commit: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
