import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { pruneCaches, supersededCaches } from "./prune-ci-caches.mjs";

const workflowsDir = new URL("../.github/workflows/", import.meta.url);
const read = (name) => parse(readFileSync(new URL(name, workflowsDir), "utf8"));

const LOCK_A = "a".repeat(64);
const LOCK_B = "b".repeat(64);
const COMMIT_A = "c".repeat(40);
const COMMIT_B = "d".repeat(40);
let ids = 0;
/** A cache saved at `created`:00 and last read at `used`:00, on one day. */
const cache = (key, created, used = created, ref = "refs/heads/main") => ({
  id: (ids += 1),
  ref,
  key,
  size_in_bytes: 2 ** 30,
  created_at: `2026-12-30T${String(created).padStart(2, "0")}:00:00Z`,
  last_accessed_at: `2026-12-30T${String(used).padStart(2, "0")}:00:00.123456Z`,
});
const keys = (caches) => caches.map(({ key }) => key);

test("a cache is replaced by a newer one that serves the same purpose", () => {
  const codeql = (commit, run) =>
    `codeql-overlay-base-database-2-9af1d65f3980e190-javascript-2.27.7-${commit}-${run}-1`;
  const old = [
    cache("v0-rust-rust-Linux-x64-dd24c342-ae8be05c", 1, 3),
    cache(`turbo-desktop-1-Linux-${COMMIT_A}`, 1, 3),
    cache(`node-cache-Linux-x64-pnpm-${LOCK_A}`, 1, 3),
    cache(codeql(COMMIT_A, 52763667349), 1),
  ];
  const current = [
    // Another toolchain and lockfile, the same job.
    cache("v0-rust-rust-Linux-x64-8a63c635-1995a4f2", 4),
    cache(`turbo-desktop-1-Linux-${COMMIT_B}`, 4),
    cache(`node-cache-Linux-x64-pnpm-${LOCK_B}`, 4),
    cache(codeql(COMMIT_B, 52801935582), 4),
  ];
  assert.deepEqual(keys(supersededCaches([...current, ...old])), keys(old));
});

test("caches of different jobs, systems or branches never replace each other", () => {
  const caches = [
    cache("v0-rust-rust-Linux-x64-dd24c342-1995a4f2", 1),
    cache("v0-rust-electron-Linux-x64-dd24c342-1995a4f2", 2),
    cache("v0-rust-electron-Darwin-arm64-8a63c635-1995a4f2", 3),
    cache("v0-rust-desktop-release-macos-15-Darwin-arm64-8a63c635-1995a4f2", 4),
    cache("v0-rust-rust-Linux-x64-dd24c342-1995a4f2", 5, 5, "refs/heads/release/0.19"),
    cache(`turbo-desktop-1-Linux-${COMMIT_A}`, 6),
    cache(`turbo-desktop-2-Linux-${COMMIT_B}`, 7),
    cache(`node-cache-Linux-x64-npm-${LOCK_A}`, 8),
    cache(`node-cache-Linux-x64-pnpm-${LOCK_B}`, 9),
  ];
  assert.deepEqual(supersededCaches(caches), []);
});

test("an older cache still read since the newer one was saved is kept", () => {
  // Two versions of the runner image at once, or a branch on an older lockfile.
  const caches = [
    cache("v0-rust-rust-Linux-x64-dd24c342-ae8be05c", 1, 6),
    cache("v0-rust-rust-Linux-x64-dd24c342-1995a4f2", 4),
  ];
  assert.deepEqual(supersededCaches(caches), []);
});

test("a key of an unknown shape is never deleted", () => {
  const caches = [cache("something-1", 1), cache("something-2", 5), cache("rust-job-passed-1", 1)];
  assert.deepEqual(supersededCaches(caches), []);
});

test("a dry run reports without deleting", () => {
  const caches = [
    cache("v0-rust-rust-Linux-x64-dd24c342-ae8be05c", 1),
    cache("v0-rust-rust-Linux-x64-dd24c342-1995a4f2", 4),
  ];
  for (const dryRun of [true, false]) {
    const deleted = [];
    const lines = [];
    const github = { list: () => caches, delete: (id) => deleted.push(id) };
    pruneCaches(github, { dryRun, log: (line) => lines.push(line) });
    assert.deepEqual(deleted, dryRun ? [] : [caches[0].id]);
    assert.match(lines.at(-1), /^1 of 2 caches .*1\.0 GiB of 2\.0 GiB/);
  }
});

const SAVES_CACHES =
  /"uses":"(?:Swatinem\/rust-cache|actions\/cache(?:\/save)?|github\/codeql-action\/init)@/;
/** Whether a run of this workflow on a branch can leave a cache there. */
const savesOnBranches = ({ on, jobs }) =>
  on.push?.branches !== undefined &&
  (SAVES_CACHES.test(JSON.stringify(jobs)) || /"cache":"(?:npm|pnpm)"/.test(JSON.stringify(jobs)));

test("the workflow follows every workflow that saves caches on a branch", () => {
  const saving = readdirSync(workflowsDir)
    .filter((file) => file.endsWith(".yml"))
    .map(read)
    .filter(savesOnBranches)
    .map(({ name }) => name);
  assert.ok(saving.length > 0);
  assert.deepEqual(
    [...read("prune-ci-caches.yml").on.workflow_run.workflows].sort(),
    saving.sort(),
  );
});

test("the keys ci.yml saves per commit are ones the script knows", () => {
  const keys = Object.values(read("ci.yml").jobs)
    .flatMap(({ steps = [] }) => steps)
    .filter(({ uses }) => uses?.startsWith("actions/cache/save@"))
    .map((step) => step.with.key)
    .filter((key) => key.includes("${{ github.sha }}"));
  assert.ok(keys.length > 0);
  for (const key of keys) {
    const saved = (commit, at) =>
      cache(key.replace("${{ github.sha }}", commit).replaceAll(/\$\{\{.*?\}\}/g, "x"), at);
    assert.equal(supersededCaches([saved(COMMIT_A, 1), saved(COMMIT_B, 2)]).length, 1, key);
  }
});

test("the workflow gets a token for the caches only, and runs nothing of the finished run", () => {
  const workflow = read("prune-ci-caches.yml");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(workflow.concurrency, undefined, "a skipped run would replace a waiting one");
  const { concurrency, permissions, steps } = workflow.jobs.prune;
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.deepEqual(permissions, { actions: "write", contents: "read" });
  assert.equal(steps[0].with.ref, undefined);
  assert.equal(steps.at(-1).run, "node scripts/prune-ci-caches.mjs");
});
