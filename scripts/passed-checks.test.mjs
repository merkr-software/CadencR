import assert from "node:assert/strict";
import { chmodSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkKey, inputsId, openPassedChecks, snapshot } from "./passed-checks.mjs";
import { git, scratchRepo } from "./test-scratch-repo.mjs";

const rustId = (repo) => inputsId(snapshot(repo), "rustTests");

test("the same content has the same id edited, staged and committed", (context) => {
  const { repo, write } = scratchRepo(context);
  const base = rustId(repo);
  write("packages/service/src/a.rs", "fn a() { b() }\n");
  write("packages/service/src/new file.rs", "fn b() {}\n");
  symlinkSync("a.rs", join(repo, "packages/service/src/link.rs"));
  const edited = rustId(repo);
  assert.notEqual(edited, base);
  git(repo, "add", "packages/service/src/a.rs");
  assert.equal(rustId(repo), edited, "one file staged");
  git(repo, "commit", "--quiet", "-m", "feat: a");
  assert.equal(rustId(repo), edited, "one file committed");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "feat: b");
  assert.equal(rustId(repo), edited, "everything committed");
});

test("an edit, a new file, a deletion and a mode change each change the id", (context) => {
  const { repo, write } = scratchRepo(context);
  const source = "packages/service/src/a.rs";
  const seen = new Set([rustId(repo)]);
  const changed = (what) => {
    const id = rustId(repo);
    assert.ok(!seen.has(id), what);
    seen.add(id);
  };
  write(source, "fn a() { 1 }\n");
  changed("edit");
  write("packages/service/tests/fixture.json", "{}");
  changed("new file");
  chmodSync(join(repo, source), 0o755);
  changed("mode");
  write("packages/service/.env", "A=1\n");
  changed("the environment file git ignores");
  rmSync(join(repo, source));
  changed("deletion");
});

test("files the check never reads, and files git ignores, leave the id alone", (context) => {
  const { repo, write } = scratchRepo(context);
  const before = rustId(repo);
  write("packages/desktop/src/b.ts", "export const b = 1;\n");
  write("ignored/build.rs", "fn c() {}\n");
  assert.equal(rustId(repo), before);
  assert.notEqual(inputsId(snapshot(repo), "repository"), before);
});

test("the working tree counts, not the index a hook points to", (context) => {
  const { repo } = scratchRepo(context);
  const before = rustId(repo);
  process.env.GIT_INDEX_FILE = join(repo, "no-such-index");
  try {
    assert.equal(rustId(repo), before);
  } finally {
    delete process.env.GIT_INDEX_FILE;
  }
});

test("a pass is found again from any worktree, for this command and these files only", (context) => {
  const { repo } = scratchRepo(context);
  const id = rustId(repo);
  const key = checkKey(id, ["cargo", "test"]);
  const record = openPassedChecks(repo);
  assert.equal(record.has(key), false);
  record.add(key, "Rust tests");
  assert.equal(record.has(key), true);
  assert.equal(record.has(checkKey(id, ["cargo", "clippy"])), false);
  assert.equal(record.has(checkKey("other files", ["cargo", "test"])), false);

  const worktree = join(repo, "..", "worktree");
  git(repo, "worktree", "add", "--detach", "--quiet", worktree);
  // As scripts/verify-commits.mjs prepares its checkout.
  symlinkSync(join(repo, "ignored"), join(worktree, "target"));
  assert.equal(openPassedChecks(worktree).has(checkKey(rustId(worktree), ["cargo", "test"])), true);
  assert.equal(openPassedChecks(repo, { fresh: true }).has(key), false);
});

test("a worktree's own ports and token only repeat the checks that load them", (context) => {
  const { repo, write } = scratchRepo(context);
  const ids = () =>
    ["rustSources", "repository", "rustTests"].map((rule) => inputsId(snapshot(repo), rule));
  const [sources, repository, tests] = ids();
  write("packages/service/.env", "CADENCR_RUST_PORT=5010\n");
  const after = ids();
  assert.deepEqual(after.slice(0, 2), [sources, repository]);
  assert.notEqual(after[2], tests);
});

test("a pass expires after two weeks and is then removed", (context) => {
  const { repo } = scratchRepo(context);
  openPassedChecks(repo).add("old", "Rust tests");
  const later = () => Date.now() + 15 * 24 * 60 * 60 * 1000;
  const record = openPassedChecks(repo, { now: later });
  assert.equal(record.has("old"), false);
  assert.equal(existsSync(join(repo, ".git/cadencr-checks/old")), true, "reading writes nothing");
  record.add("new", "Rust tests");
  assert.equal(existsSync(join(repo, ".git/cadencr-checks/old")), false);
});
