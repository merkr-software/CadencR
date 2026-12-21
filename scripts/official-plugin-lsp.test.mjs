import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { lspFixture, lspTag } from "./official-plugin-lsp-fixtures.mjs";
import { fixture as authorFixture, useRealPreparer } from "./official-plugin-author-fixtures.mjs";

test("official LSP closed archive, tag, policy and packaging boundaries", () => {
  const result = spawnSync("python3", ["-B", "scripts/test_official_plugin_lsp.py"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("LSP Git-blob reconstruction preserves qualified metadata and all three canonical archives", (t) => {
  const fixture = lspFixture(t);
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const release = JSON.parse(readFileSync(join(result.output, "release.json")));
  assert.equal(release.plugin, "lsp-typescript-language-server");
  assert.equal(release.tag, lspTag);
  assert.equal(release.archives.length, 3);
  assert.deepEqual(
    readFileSync(join(result.output, "package.json")),
    readFileSync(fixture.entry.package),
  );
  const calls = readFileSync(join(fixture.root, "calls"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(calls.filter((args) => args[1] === "pack-lsp").length, 6);
  const validations = calls.filter((args) => args[1] === "validate");
  assert.equal(validations.length, 3);
  assert.deepEqual(validations.map((args) => args[6]).sort(), [
    "darwin-aarch64",
    "darwin-x86_64",
    "linux-x86_64",
  ]);
  for (const archive of release.archives) {
    assert.equal(
      archive.sha256,
      "295472a5ede14af100e3a0fb0eb121d71d2818ee05399ffb3dac3290b0ec7286",
    );
    assert.equal(archive.size, 5014231);
  }
  fixture.entry.release_notes += " source-only drift";
  fixture.files["plugins/release-policy.json"] = JSON.stringify(fixture.policy);
  // Candidate Git policy changes while the trusted checkout policy remains fixed.
  writeFileSync(
    join(fixture.root, "files.json"),
    JSON.stringify({ files: fixture.files, modes: fixture.modes }),
  );
  const rejected = fixture.run();
  assert.notEqual(rejected.status, 0);
  assert.equal(existsSync(rejected.output), false);
  assert.match(rejected.stderr, /differs from the trusted release policy/);
});

test("protected author reconstruction admits only the policy-bound flat LSP tag and reviewed notes", (t) => {
  const author = authorFixture(t);
  author.approve();
  const source = lspFixture(t);
  source.policy.publication = "APPROVED";
  source.save();
  useRealPreparer(author, source);
  const first = author.stage("0".repeat(64), lspTag);
  assert.equal(first.status, 0, first.stderr);
  const request = JSON.parse(readFileSync(join(first.output, "request.json")));
  assert.equal(request.tag, lspTag);
  assert.equal(request.release_notes, source.entry.release_notes);
  const expectedMedia = source.entry.media ? Object.keys(source.entry.media.files).length - 1 : 0;
  assert.equal(request.additional_archives.length, 2 + expectedMedia);
  const repeated = author.stage(first.stdout.trim(), lspTag);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(repeated.stdout, first.stdout);
  assert.notEqual(author.stage("0".repeat(64), "lsp-other-v0.1.0").status, 0);
});
