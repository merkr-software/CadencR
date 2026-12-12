import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkArchiveResult,
  checkArchiveTarget,
  snapshotProject,
} from "./electron-qa/archive-git.mjs";
import { runGit } from "./git-worktrees.mts";
import { createRunDir, RUN_MARKER, STATE_VERSION } from "./isolated-qa/run.mjs";
import { createScratchProject } from "./isolated-qa/up.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "archive qa "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runId = "archive";
  const { runDir, project, data } = createRunDir(root, runId);
  createScratchProject(project);
  const state = {
    runDir,
    runId,
    marker: RUN_MARKER,
    version: STATE_VERSION,
    project: { path: project },
  };
  const parent = join(data, "worktrees", "qa-project");
  mkdirSync(parent, { recursive: true });
  const path = join(parent, "new-session");
  return { state, project, parent, path };
}

test("archive accepts a new clean checkout but refuses existing branches, worktrees and edits", (t) => {
  const { state, project, path } = fixture(t);
  runGit(project, ["branch", "another-session"]);
  const before = snapshotProject(state);
  runGit(project, ["worktree", "add", "-b", "disposable", path]);
  checkArchiveTarget(before, path, "disposable");
  assert.throws(() => checkArchiveTarget(before, path, "main"), /pre-existing branch/);
  assert.throws(() => checkArchiveTarget(before, path, "another-session"), /pre-existing branch/);
  assert.throws(() => checkArchiveTarget(before, path, "wrong-branch"), assert.AssertionError);
  assert.throws(
    () => checkArchiveTarget(snapshotProject(state), path, "disposable"),
    /pre-existing worktree/,
  );
  writeFileSync(join(path, "local edit"), "keep");
  assert.throws(() => checkArchiveTarget(before, path, "disposable"), /dirty worktree/);
  assert.throws(() => checkArchiveResult(state, before, path), /still on disk/);
});

test("archive refuses sibling roots, symlinks and checkouts of another repository", (t) => {
  const { state, project, parent, path } = fixture(t);
  const before = snapshotProject(state);
  const sibling = join(
    state.runDir,
    "app",
    "data",
    "worktrees-backup",
    "qa-project",
    "new-session",
  );
  runGit(project, ["worktree", "add", "-b", "outside", sibling]);
  assert.throws(
    () => checkArchiveTarget(before, sibling, "outside"),
    /outside the QA worktree root/,
  );
  const alias = join(parent, "alias");
  symlinkSync(sibling, alias);
  assert.throws(() => checkArchiveTarget(before, alias, "outside"), /non-canonical/);
  const foreign = join(state.runDir, "other");
  createScratchProject(foreign);
  runGit(foreign, ["worktree", "add", "-b", "foreign", path]);
  assert.throws(() => checkArchiveTarget(before, path, "foreign"), /foreign repository/);
  assert.throws(
    () => snapshotProject({ ...state, project: { path: foreign } }),
    assert.AssertionError,
  );
});

test("a missing directory alone cannot prove cleanup or preservation of other branches", (t) => {
  const { state, project, path } = fixture(t);
  const before = snapshotProject(state);
  runGit(project, ["branch", "left-behind"]);
  assert.throws(() => checkArchiveResult(state, before, path), assert.AssertionError);
});
