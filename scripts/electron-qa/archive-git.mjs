import assert from "node:assert/strict";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  gitCheckout,
  gitCommonDir,
  listGitWorktrees,
  parseWorktreeList,
  runGit,
} from "../git-worktrees.mts";
import { runLayout, validateState } from "../isolated-qa/run.mjs";

export function snapshotProject(state) {
  validateState(state, state.runDir);
  const { project, data } = runLayout(realpathSync(state.runDir));
  assert.equal(state.project.path, project);
  assert.equal(realpathSync(project), project);
  const common = join(project, ".git");
  assert.equal(realpathSync(common), common);
  assert.equal(gitCommonDir(project), common);
  assert.equal(runGit(project, ["branch", "--show-current"]).trim(), "main");
  return {
    project,
    worktreeRoot: join(data, "worktrees", "qa-project"),
    head: runGit(project, ["rev-parse", "HEAD"]).trim(),
    branches: runGit(project, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"]),
    worktrees: runGit(project, ["worktree", "list", "--porcelain", "-z"]),
    status: runGit(project, ["status", "--porcelain", "-z"]),
    readme: readFileSync(join(project, "README.md"), "utf8"),
  };
}

// The UI may remove only the new, clean checkout of this run's scratch repository.
export function checkArchiveTarget(before, path, branch) {
  const { project, head, branches, worktrees } = before;
  assert.equal(dirname(path), before.worktreeRoot, "outside the QA worktree root");
  assert.equal(realpathSync(path), path, "non-canonical worktree");
  assert(!parseWorktreeList(worktrees).includes(path), "pre-existing worktree");
  assert(
    !branches.split("\n").some((line) => line.startsWith(`refs/heads/${branch} `)),
    "pre-existing branch",
  );
  const checkout = gitCheckout(path);
  assert(checkout.linkedWorktree, "expected a linked worktree");
  assert.equal(checkout.commonDir, join(project, ".git"), "foreign repository");
  assert.equal(runGit(path, ["symbolic-ref", "HEAD"]).trim(), "refs/heads/" + branch);
  assert.equal(runGit(path, ["rev-parse", "HEAD"]).trim(), head, "unexpected branch tip");
  assert.equal(runGit(path, ["status", "--porcelain", "--ignored"]), "", "dirty worktree");
  assert(listGitWorktrees(project).includes(path), "unregistered worktree");
}

export function checkArchiveResult(state, before, path) {
  assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined, "worktree still on disk");
  assert.deepEqual(snapshotProject(state), before);
}
