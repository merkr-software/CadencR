import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { ciProblems, followCi, REQUIRED_WORKFLOWS } from "./release-ci-status.mjs";
import { copyInto, versionTree } from "./release-test-tree.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const VERSION = JSON.parse(readFileSync("packages/desktop/package.json", "utf8")).version;
const TAG = `v${VERSION}`;

const run = (workflow, overrides = {}) => ({
  id: 1,
  path: `.github/workflows/${workflow}`,
  event: "push",
  head_branch: "main",
  status: "completed",
  conclusion: "success",
  html_url: `https://example.com/${workflow}`,
  ...overrides,
});
const GREEN = REQUIRED_WORKFLOWS.map((workflow) => run(workflow));

/** A repository whose HEAD is ready to be tagged, with an origin beside it. */
function releasable(t) {
  const root = versionTree(t);
  copyInto(root, [
    "scripts/cargo-workspace.mjs",
    "scripts/github-api.mjs",
    "scripts/release-ci-status.mjs",
    "scripts/release-notes.sh",
    "scripts/release-tools.mjs",
    "scripts/release-versions.mjs",
    "scripts/release.sh",
    "scripts/rerun-unassigned-jobs.mjs",
    "scripts/scan-secrets.mjs",
    "scripts/trufflehog-allowlist.txt",
    "scripts/trufflehog-exclude-paths.txt",
  ]);
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  mkdirSync(join(root, "packages/landing/src/content/news"), { recursive: true });
  writeFileSync(join(root, "packages/landing/src/content/news/post.mdx"), `${TAG}\n`);
  writeFileSync(
    join(root, "CHANGELOG.md"),
    `# Changelog\n\n## [${TAG}] - 2026-01-01\n\n### Added\n\n- Something.\n\n## [v0.0.1] - 2025-01-01\n\n- First.\n`,
  );
  const outside = testTempDir(t, "cadencr-release-preflight-");
  const origin = join(outside, "origin.git");
  const bin = join(outside, "bin");
  mkdirSync(bin);
  // `gh release view` fails: the release does not exist yet.
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo merkr-software/CadencR ;;
  "release view") exit 1 ;;
  "api "*) cat "$GH_RUNS" ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
`,
    { mode: 0o700 },
  );
  // Like the real one, it hides a failed scan unless it is told not to.
  writeFileSync(
    join(bin, "trufflehog"),
    `#!/bin/sh
[ -z "$FINDING" ] || echo "$FINDING"
case " $* " in *" --fail-on-scan-errors "*) exit "$SCAN_STATUS" ;; esac
`,
    { mode: 0o700 },
  );
  const { BASH_ENV: _ignored, ...inherited } = process.env;
  const env = {
    ...inherited,
    PATH: `${bin}:${process.env.PATH}`,
    GH_RUNS: join(outside, "runs.json"),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("init", "-q", "--bare", origin);
  git("remote", "add", "origin", origin);
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("tag", "v0.0.1");
  git("add", ".");
  git("commit", "-q", "-m", "ready");
  git("push", "-q", "origin", "main", "v0.0.1");
  const release = (args = [TAG], { runs = GREEN, finding = "", scanStatus = 0 } = {}) => {
    writeFileSync(env.GH_RUNS, JSON.stringify({ workflow_runs: runs }));
    const result = spawnSync("bash", ["scripts/release.sh", ...args], {
      cwd: root,
      env: { ...env, FINDING: finding, SCAN_STATUS: String(scanStatus) },
      encoding: "utf8",
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  return { root, bin, env, git, release, tags: () => git("tag", "--list", TAG) };
}

const refused = (repo, result, reason) => {
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, reason);
  assert.equal(repo.tags(), "", "no tag may be left behind");
};

test("a green commit of main is tagged, and nothing is pushed", (t) => {
  const repo = releasable(t);
  const result = repo.release();
  assert.equal(result.status, 0, result.output);
  assert.equal(repo.git("rev-parse", `${TAG}^{commit}`), repo.git("rev-parse", "HEAD"));
  assert.equal(repo.git("ls-remote", "--tags", "origin", TAG), "");
});

test("a commit whose CI is not green is tagged only on an explicit decision", (t) => {
  const repo = releasable(t);
  const runs = [run("ci.yml", { status: "in_progress", conclusion: null }), ...GREEN.slice(1)];
  refused(repo, repo.release([TAG], { runs }), /ci\.yml is in_progress.*\n.*--accept-red-ci/);
  refused(repo, repo.release([TAG, "--force"], { runs }), /Usage/);
  const accepted = repo.release([TAG, "--accept-red-ci"], { runs });
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /continuing without a green CI/);
  assert.equal(repo.tags(), TAG);
});

test("a commit that is not on main is never tagged", (t) => {
  const repo = releasable(t);
  repo.git("commit", "-q", "--allow-empty", "-m", "local only");
  refused(repo, repo.release([TAG, "--accept-red-ci"]), /is not on origin\/main/);
});

test("a branch named like the tag stops the release, here or on origin", (t) => {
  const repo = releasable(t);
  repo.git("branch", TAG);
  refused(repo, repo.release(), /a local branch is named v/);
  repo.git("push", "-q", "origin", `refs/heads/${TAG}`);
  repo.git("branch", "-D", TAG);
  refused(repo, repo.release(), /a branch of origin is named v/);
});

test("a forgotten version record stops the release", (t) => {
  const repo = releasable(t);
  const file = join(repo.root, "packages/brand/package.json");
  writeFileSync(file, readFileSync(file, "utf8").replace(VERSION, "0.0.1"));
  repo.git("commit", "-qam", "forgotten");
  repo.git("push", "-q", "origin", "main");
  refused(repo, repo.release(), /packages\/brand\/package\.json is 0\.0\.1.*\n.*release:prepare/);
});

test("a secret stops the release without being printed", (t) => {
  const repo = releasable(t);
  const finding = JSON.stringify({
    DetectorName: "URI",
    Raw: "hunter2",
    SourceMetadata: { Data: { Git: { commit: "c", file: "a.rs", line: 3 } } },
  });
  const result = repo.release([TAG], { finding });
  refused(repo, result, /URI in "a\.rs":3/);
  assert.doesNotMatch(result.output, /hunter2/);
});

test("a scan that could not read everything stops the release", (t) => {
  const repo = releasable(t);
  refused(repo, repo.release([TAG], { scanStatus: 1 }), /trufflehog stopped with 1/);
});

test("an origin that does not answer is not read as an available tag", (t) => {
  const repo = releasable(t);
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(repo.bin, "git"),
    `#!/bin/sh\n[ "$1" != ls-remote ] || exit 128\nexec "${real}" "$@"\n`,
    { mode: 0o700 },
  );
  refused(repo, repo.release(), /could not read refs\/tags\/v.* on origin/);
});

test("the CI of origin/main is that of its current tip, not of the last one fetched", (t) => {
  const { root, env, git } = releasable(t);
  git("commit", "-q", "--allow-empty", "-m", "newer");
  git("push", "-q", "origin", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD~1");
  writeFileSync(env.GH_RUNS, JSON.stringify({ workflow_runs: GREEN }));
  const args = ["scripts/release-ci-status.mjs", "origin/main"];
  const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8" });
  assert.equal(result.stdout, `CI is green on ${git("rev-parse", "HEAD")}.\n`, result.stderr);
});

test("the latest push run of each workflow decides", () => {
  assert.deepEqual(ciProblems(GREEN), []);
  assert.deepEqual(ciProblems(GREEN.slice(1)), ["ci.yml never ran on this commit"]);
  for (const other of [{ event: "schedule" }, { head_branch: "release/0.19" }]) {
    assert.match(ciProblems([run("ci.yml", other), ...GREEN.slice(1)])[0], /never ran/);
  }
  const red = run("ci.yml", { conclusion: "failure" });
  assert.match(ciProblems([red, ...GREEN.slice(1)])[0], /ci\.yml ended in failure/);
  assert.deepEqual(ciProblems([red, ...GREEN, run("ci.yml", { id: 2 })]), []);
  assert.match(ciProblems([...GREEN, { ...red, id: 2 }])[0], /failure/);
});

test("waiting for the CI ends when it is green, or at the first real failure", async () => {
  const wait = async (turns) => {
    let turn = 0;
    const problems = await followCi({
      runs: async () => turns[Math.min(turn, turns.length - 1)],
      awaitsRerun: async (candidate) => candidate.unassigned === true,
      pause: async () => {
        turn += 1;
        assert.ok(turn < 20, "the wait never ends");
      },
    });
    return { problems, pauses: turn };
  };
  const others = GREEN.slice(1);
  const building = run("ci.yml", { status: "in_progress", conclusion: null });
  const red = run("ci.yml", { conclusion: "failure" });
  const unassigned = { ...red, unassigned: true };

  assert.deepEqual(await wait([[], [building], [building, ...others], GREEN]), {
    problems: [],
    pauses: 3,
  });
  assert.deepEqual(await wait([[unassigned, ...others], GREEN]), { problems: [], pauses: 1 });
  const slow = run("codeql.yml", { status: "in_progress", conclusion: null });
  const failed = await wait([[red, slow, GREEN[2]]]);
  assert.match(failed.problems[0], /ci\.yml ended in failure/);
  assert.equal(failed.pauses, 0, "a failure is not left waiting for the others");
  const never = await wait([others]);
  assert.deepEqual(never.problems, ["ci.yml never ran on this commit"]);
  assert.equal(never.pauses, 9);
});

test("every required workflow runs on each push to main", async () => {
  const { parse } = await import("yaml");
  for (const workflow of REQUIRED_WORKFLOWS) {
    const { push } = parse(readFileSync(`.github/workflows/${workflow}`, "utf8")).on;
    assert.ok(push.branches.includes("main"), workflow);
    assert.equal(push.paths ?? push["paths-ignore"], undefined, `${workflow} may skip a push`);
  }
});
