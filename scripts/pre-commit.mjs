// Scoped pre-commit: run only the checks the staged files can affect.
//
//   node scripts/pre-commit.mjs            # what .husky/pre-commit runs
//   node scripts/pre-commit.mjs --dry-run  # print the plan, run nothing
//   CADENCR_PRECOMMIT_FULL=1 git commit    # force the full workspace check
//
// `buildPrecommitPlan` (scripts/pre-commit-plan.mjs) is pure: staged paths in,
// steps out. `runPlan` (scripts/pre-commit-run.mjs) runs the steps that have not
// already passed on the same files (scripts/passed-checks.mjs), several at once.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rustTestThreads } from "./cargo-env.mjs";
import { requireDiskSpace } from "./disk-space.mjs";
import { checkEnv } from "./git-hook-env.mjs";
import { withoutGitSigning } from "./git-test-env.mjs";
import {
  buildPrecommitPlan,
  classifyPath,
  isComplexitySource,
  isComplexityToolFile,
  parseNameStatus,
} from "./pre-commit-plan.mjs";
import { formatCommand, runPlan } from "./pre-commit-run.mjs";
import { toolchainEnv } from "./toolchain-env.mjs";

export {
  buildPrecommitPlan,
  classifyPath,
  isComplexitySource,
  isComplexityToolFile,
  parseNameStatus,
  runPlan,
};

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));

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

// pnpm looks at node_modules before every command, and installs when a manifest or
// the lockfile has changed. Steps that run side by side would all install at once.
const PNPM_VERIFY_DEPS = "pnpm_config_verify_deps_before_run";

/**
 * The environment the plan's checks run in: git's hook variables dropped, commit
 * signing off (tests commit in scratch repositories), a compatible python3 and
 * node (scripts/toolchain-env.mjs), no install by pnpm, and enough disk for heavy
 * steps. Throws with the fix when the machine can't run the plan.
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
  const prepared = toolchainEnv(withoutGitSigning(checkEnv(env)), { root });
  for (const note of prepared.notes) log(`  toolchain: ${note}`);
  prepared.env[PNPM_VERIFY_DEPS] = "false";
  // Heavy steps are the ones that run the Rust tests (scripts/cargo-env.mjs applies the same value).
  if (plan.steps.some((planned) => planned.heavy)) {
    // Fixed here, before the plan's own steps load the machine.
    const threads = rustTestThreads(env);
    prepared.env.RUST_TEST_THREADS = threads.value;
    log(
      `  Rust tests: ${threads.value} test threads (${threads.source}; RUST_TEST_THREADS overrides)`,
    );
  }
  return prepared.env;
}

/** Lets pnpm bring node_modules up to date once, before the steps of `plan` that need it. */
export function settleDependencies(plan, env, { cwd = repoRoot, setting = "install" } = {}) {
  if (!plan.steps.some(({ command }) => command[0] === "pnpm")) return;
  const result = spawnSync("pnpm", ["exec", "node", "--version"], {
    cwd,
    env: { ...env, [PNPM_VERIFY_DEPS]: setting },
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error("node_modules is not up to date and pnpm could not fix it: run `pnpm install`");
  }
}

function printPlan(plan) {
  console.log(`pre-commit plan (${plan.mode}):`);
  for (const reason of plan.reasons) console.log(`  - ${reason}`);
  plan.steps.forEach(({ label, command }, index) => {
    console.log(`  ${index + 1}. ${label}\n       ${formatCommand(command)}`);
  });
}

async function main() {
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
  const env = prepareChecks(plan);
  settleDependencies(plan, env, { setting: process.env[PNPM_VERIFY_DEPS] });
  return runPlan(plan, { env, hookEnv: process.env });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`pre-commit: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
