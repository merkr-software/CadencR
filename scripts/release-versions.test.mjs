import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  appVersionFiles,
  LOCKS,
  lockProblems,
  PLUGIN_FILES,
  readVersion,
  setVersions,
  TOOL_FILES,
  versionProblems,
  withVersion,
} from "./release-versions.mjs";
import { pagesToBump, plannedBumps } from "./release-prepare.mjs";
import { versionTree } from "./release-test-tree.mjs";

const appVersion = JSON.parse(readFileSync("packages/desktop/package.json", "utf8")).version;

test("the checkout's own records and lockfiles agree", () => {
  assert.deepEqual(versionProblems(appVersion), []);
});

test("every crate and package carries the app version, except the tools", () => {
  const files = appVersionFiles();
  // Forgotten by the hand-kept list this replaces.
  for (const file of [
    "packages/brand/package.json",
    "packages/app-paths-rs/Cargo.toml",
    "packages/plugin-core/Cargo.toml",
    "packages/registry-core/Cargo.toml",
    "packages/registry-publisher/Cargo.toml",
  ])
    assert.ok(files.includes(file), file);
  for (const file of Object.values(TOOL_FILES).flat()) assert.ok(!files.includes(file), file);
});

test("setting a version changes the version records and nothing else", (t) => {
  const root = versionTree(t);
  const files = appVersionFiles(root);
  assert.deepEqual(setVersions(files, "7.8.9", root), files);
  for (const file of files) {
    const [before, after] = [file, join(root, file)].map((path) =>
      readFileSync(path, "utf8").split("\n"),
    );
    const changed = after.filter((line, index) => line !== before[index]);
    assert.equal(changed.length, 1, file);
    assert.match(changed[0], /^\s*"?version"?\s*[=:]\s*"7\.8\.9",?$/, file);
  }
  assert.deepEqual(setVersions(files, "7.8.9", root), [], "a second run changes nothing");
});

test("a Cargo version is the package's, never a dependency's", () => {
  const manifest =
    '[package]\nname = "a"\n# version = "9.9.9"\nversion = "1.0.0"\n\n[dependencies.b]\nversion = "1.0.0"\n';
  const next = withVersion("packages/a/Cargo.toml", manifest, "2.0.0");
  assert.equal(next, manifest.replace('\nversion = "1.0.0"\n\n', '\nversion = "2.0.0"\n\n'));
  const inherited =
    '[package]\nname = "a"\nversion.workspace = true\n\n[dependencies.b]\nversion = "1.0.0"\n';
  assert.equal(readVersion("packages/a/Cargo.toml", inherited), null);
});

test("a tool bump leaves the port monitor's own lockfile to refresh, and says so", (t) => {
  const root = versionTree(t);
  setVersions(TOOL_FILES["cadencr-tab-backend"], "9.0.0", root);
  assert.deepEqual(
    lockProblems(root).map((problem) => problem.split(" has ")[0]),
    LOCKS.map(({ lock }) => lock),
  );
});

test("records that disagree within a tool or a plugin are reported", (t) => {
  const root = versionTree(t);
  setVersions([TOOL_FILES["tab-sdk"][0]], "9.0.0", root);
  setVersions([PLUGIN_FILES["provider-cursor"][1]], "9.0.0", root);
  const problems = versionProblems(appVersion, root);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0], /^tab-sdk: .*package\.json is 9\.0\.0, .*version\.ts is /);
  assert.match(problems[1], /^provider-cursor: .*package\.json is 9\.0\.0/);
});

test("every plugin and tool record can be rewritten", (t) => {
  const root = versionTree(t);
  for (const file of [...Object.values(PLUGIN_FILES), ...Object.values(TOOL_FILES)].flat()) {
    setVersions([file], "9.0.0", root);
    assert.equal(readVersion(file, readFileSync(join(root, file), "utf8")), "9.0.0", file);
  }
});

test("the plugin records are those of the release policy", () => {
  const { plugins } = JSON.parse(readFileSync("plugins/release-policy.json", "utf8"));
  const pages = Object.keys(plugins).filter((id) => plugins[id].kind === "page");
  for (const id of pages) {
    const [tab] = PLUGIN_FILES[id] ?? [];
    assert.ok(tab, `${id} has no version records in release-versions.mjs`);
    assert.equal(readVersion(tab, readFileSync(tab, "utf8")), plugins[id].version);
  }
});

test("the command line names what to prepare, and refuses anything else", () => {
  const app = ["packages/desktop/package.json"];
  assert.deepEqual(
    plannedBumps(["v1.2.3", "--tool", "cli=0.16.0", "--plugin", "provider-cursor=0.2.0"], app),
    [
      { label: "app", version: "1.2.3", files: app },
      { label: "tool cli", version: "0.16.0", files: TOOL_FILES.cli },
      {
        label: "plugin provider-cursor",
        version: "0.2.0",
        files: PLUGIN_FILES["provider-cursor"],
      },
    ],
  );
  assert.equal(plannedBumps(["--tool", "cli=0.16.0"], app).length, 1, "tools alone");
  for (const [argv, message] of [
    [[], /nothing to prepare/],
    [["v1.2"], /must be vX\.Y\.Z/],
    [["v1.2.3-beta"], /must be vX\.Y\.Z/],
    [["v1.2.3", "v1.2.4"], /only one app version/],
    [["--tool", "cli"], /needs a version/],
    [["--tool", "desktop=1.0.0"], /unknown tool: desktop/],
    [["--plugin", "toString=1.0.0"], /unknown plugin/],
    [["--force"], /Unknown option/],
  ])
    assert.throws(() => plannedBumps(argv, app), message, argv.join(" "));
});

test("a released page whose content changed needs its own bump, on every run", () => {
  const entry = (kind, sha256) => ({ kind, version: "1.0.0", payloads: { a: { sha256 } } });
  const plugins = {
    same: entry("page", "x"),
    moved: entry("page", "y"),
    draft: entry("page", "y"),
    theme: entry("theme", "y"),
  };
  const asked = [];
  const released = (id, tag) => {
    asked.push(tag);
    return id === "draft" ? null : entry("page", "x");
  };
  assert.deepEqual(pagesToBump(plugins, released), ["moved"]);
  assert.deepEqual(asked, ["plugins/same/v1.0.0", "plugins/moved/v1.0.0", "plugins/draft/v1.0.0"]);
});
