import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { lspFixture, lspTag } from "./official-plugin-lsp-fixtures.mjs";
import { fixture as trackedFixture } from "./official-plugin-fixtures.mjs";
import { trackFiles } from "./official-plugin-mock-git.mjs";
import {
  fixture as authorFixture,
  offerBuild,
  useRealPreparer,
} from "./official-plugin-author-fixtures.mjs";

const inspection = "0".repeat(64);

test("official LSP closed archive, tag, policy and packaging boundaries", () => {
  const result = spawnSync("python3", ["-B", "scripts/test_official_plugin_lsp.py"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("LSP reconstruction joins tracked data and built archives into the three qualified assets", (t) => {
  const fixture = lspFixture(t);
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const release = JSON.parse(readFileSync(join(result.output, "release.json")));
  assert.equal(release.plugin, "lsp-typescript-language-server");
  assert.equal(release.tag, lspTag);
  assert.equal(release.archives.length, 3);
  assert.deepEqual(
    JSON.parse(readFileSync(join(result.output, "package.json"))),
    JSON.parse(fixture.files[fixture.entry.package]),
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
    assert.equal(archive.sha256, fixture.archive.digest);
    assert.equal(archive.size, fixture.archive.bytes.length);
    assert.deepEqual(readFileSync(join(result.output, archive.name)), fixture.archive.bytes);
  }
  fixture.entry.release_notes += " source-only drift";
  fixture.files["plugins/release-policy.json"] = JSON.stringify(fixture.policy);
  // Candidate Git policy changes while the trusted checkout policy remains fixed.
  trackFiles(fixture.root, fixture.files, fixture.modes);
  const rejected = fixture.run();
  assert.notEqual(rejected.status, 0);
  assert.equal(existsSync(rejected.output), false);
  assert.match(rejected.stderr, /differs from the trusted release policy/);
});

test("a build store holds exactly the reviewed bytes, and Git never tracks them", (t) => {
  const fixture = lspFixture(t);
  const { digest, path } = fixture.archive;
  const refused = (from, message) => {
    const result = fixture.run(from);
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(result.output), false);
    assert.match(result.stderr, message);
  };
  const altered = (change) => {
    const store = join(fixture.root, "store-" + Math.random());
    cpSync(fixture.store, store, { recursive: true });
    change(store);
    return store;
  };
  refused(null, /needs the files its CI build produced/);
  refused(
    altered((store) => rmSync(join(store, digest))),
    /store differs from the reviewed digests/,
  );
  refused(
    altered((store) => writeFileSync(join(store, "b".repeat(64)), "extra")),
    /store differs from the reviewed digests/,
  );
  refused(
    altered((store) => {
      rmSync(join(store, digest));
      symlinkSync(join(fixture.store, digest), join(store, digest));
    }),
    /must contain only regular files/,
  );
  refused(
    altered((store) => writeFileSync(join(store, digest), "unreviewed bytes")),
    /content mismatch/,
  );

  fixture.files[path] = { base64: fixture.archive.bytes.toString("base64") };
  fixture.save();
  refused(fixture.store, /built payload file must not be tracked/);
  delete fixture.files[path];

  for (const payload of Object.values(fixture.entry.payloads))
    payload.files["bundle.tar.gz"].built = "true";
  fixture.save();
  refused(fixture.store, /invalid reviewed built payload file/);
});

test("a store is refused for a plugin whose payload is entirely tracked", (t) => {
  const tracked = trackedFixture(t);
  const store = join(tracked.root, "store");
  mkdirSync(store);
  const result = tracked.run(undefined, {}, true, undefined, store);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /store differs from the reviewed digests/);
});

/** An approved author checkout over the real preparer and the built LSP package. */
function approvedAuthor(t) {
  const author = authorFixture(t);
  author.approve();
  const source = lspFixture(t);
  source.policy.publication = "APPROVED";
  source.save();
  useRealPreparer(author, source);
  return { author, source };
}

test("protected author reconstruction admits only the policy-bound flat LSP tag and reviewed notes", (t) => {
  const { author, source } = approvedAuthor(t);
  offerBuild(author, source.store);
  const first = author.stage(inspection, lspTag, "77");
  assert.equal(first.status, 0, first.stderr);
  const request = JSON.parse(readFileSync(join(first.output, "request.json")));
  assert.equal(request.tag, lspTag);
  assert.equal(request.release_notes, source.entry.release_notes);
  assert.equal(request.archive.sha256, source.archive.digest);
  const expectedMedia = source.entry.media ? Object.keys(source.entry.media.files).length - 1 : 0;
  assert.equal(request.additional_archives.length, 2 + expectedMedia);
  const repeated = author.stage(first.stdout.trim(), lspTag, "77");
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(repeated.stdout, first.stdout);
  assert.equal(readFileSync(join(author.root, "downloads"), "utf8"), "77\n77\n");
  assert.notEqual(author.stage(inspection, "lsp-other-v0.1.0", "77").status, 0);
});

test("protected author reconstruction downloads only from the reviewed build of the tag's commit", (t) => {
  const { author, source } = approvedAuthor(t);
  const refused = (code, buildRun, offer) => {
    offerBuild(author, source.store, offer);
    const result = author.stage(inspection, lspTag, buildRun);
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr.trim(), code);
    assert.equal(existsSync(result.output), false);
  };
  refused("AUTHOR_BUILD_RUN_REQUIRED");
  refused("AUTHOR_BUILD_RUN_REQUIRED", "");
  for (const buildRun of ["0", "77/../78", "77 ", "latest"])
    refused("AUTHOR_BUILD_INVALID", buildRun);
  for (const run of [
    { head_sha: "b".repeat(40) },
    { status: "in_progress" },
    { conclusion: "failure" },
    { path: ".github/workflows/ci.yml" },
    { event: "pull_request" },
    { repository: { id: 43 } },
    { head_repository: { id: 43 } },
  ])
    refused("AUTHOR_BUILD_INVALID", "77", { run });
  for (const artifact of [
    { name: "lsp-qualification-handoff" },
    { expired: true },
    { size_in_bytes: 0 },
    { size_in_bytes: 256 * 1024 * 1024 + 1 },
  ])
    refused("AUTHOR_BUILD_INVALID", "77", { artifact });
  const duplicate = { name: `official-plugin-built-${"a".repeat(40)}`, expired: false };
  refused("AUTHOR_BUILD_INVALID", "77", { extra: [duplicate] });
  assert.equal(existsSync(join(author.root, "downloads")), false);

  // Bytes other than the reviewed ones stop at the preparer, whoever built them.
  writeFileSync(join(source.store, source.archive.digest), "unreviewed bytes");
  refused("AUTHOR_STAGE_FAILED", "77");
});

test("protected author reconstruction refuses a build run that no payload needs", (t) => {
  const author = authorFixture(t);
  author.approve();
  const result = author.stage(inspection, undefined, "77");
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr.trim(), "AUTHOR_INPUT_INVALID");
});
