import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fingerprint, latestRelease, parseAllowlist, unexpectedFindings } from "./scan-secrets.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const finding = (value, { commit = "c1", file = "a.rs", line = 1, ...rest } = {}) => ({
  DetectorName: "URI",
  Raw: value,
  RawV2: "",
  ...rest,
  SourceMetadata: { Data: { Git: { commit, file, line } } },
});

test("an allowed value stays allowed when it moves, and no other value is", () => {
  const allowed = new Set([fingerprint(finding("fixture"))]);
  const moved = [
    finding("fixture", { commit: "c2" }),
    finding("fixture", { line: 90 }),
    finding("fixture", { file: "b/renamed.rs" }),
  ];
  assert.deepEqual(unexpectedFindings(moved, allowed), []);
  assert.equal(unexpectedFindings([finding("other")], allowed).length, 1);
  assert.equal(
    unexpectedFindings([finding("fixture", { DetectorName: "Postgres" })], allowed).length,
    1,
    "the same text under another detector is another finding",
  );
  assert.equal(
    unexpectedFindings([finding("fixture", { RawV2: "fixture/with-its-path" })], allowed).length,
    1,
    "the longest form of the value counts",
  );
});

test("a value found in several commits is reported once per file, never printed", () => {
  const reported = unexpectedFindings(
    [
      finding("hunter2"),
      finding("hunter2", { commit: "c2" }),
      finding("hunter2", { file: "b.rs" }),
    ],
    new Set(),
  );
  assert.deepEqual(
    reported.map(({ file, commit }) => [file, commit]),
    [
      ["a.rs", "c1"],
      ["b.rs", "c1"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(reported), /hunter2/);
});

test("the allowlist holds fingerprints and comments only", () => {
  const allowed = parseAllowlist(readFileSync("scripts/trufflehog-allowlist.txt", "utf8"));
  assert.ok(allowed.size > 0);
  const id = "a".repeat(64);
  assert.deepEqual([...parseAllowlist(`# why\n\n${id} # URI, a.rs\n`)], [id]);
  assert.throws(() => parseAllowlist("not-a-hash"), /not a SHA-256 fingerprint/);
});

test("the range starts at the latest stable release HEAD descends from", (t) => {
  const cwd = testTempDir(t, "cadencr-secret-scan-");
  const git = (...args) => {
    const options = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
    const user = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    const result = spawnSync("git", [...options, ...user, ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  assert.throws(() => latestRelease("HEAD", cwd), /no release tag found/);
  git("tag", "v0.9.0");
  git("tag", "v0.10.0");
  git("tag", "v0.10.0-linux-alpha");
  // An integration branch once had the name of the next tag.
  git("branch", "v0.11.0");
  git("switch", "-q", "-c", "ahead");
  git("commit", "-q", "--allow-empty", "-m", "two");
  git("tag", "v0.12.0");
  git("switch", "-q", "main");
  assert.equal(latestRelease("HEAD", cwd), "refs/tags/v0.10.0");
});
