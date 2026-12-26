import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { testTempDir } from "./test-temp-dir.mjs";
import { missingTarballs, writeIfChanged } from "./vendor-tab-packages.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const VENDOR_DIR = "packages/service/resources/plugin-tabs/vendor";
const tarballs = ["cadencr-tab-sdk.tgz", "cadencr-tab-kit.tgz"];

test("unchanged bytes keep their date, so Cargo recompiles nothing", (t) => {
  const path = join(testTempDir(t, "vendor-tab-"), "package.tgz");
  assert.equal(writeIfChanged(path, Buffer.from("first")), true);
  const old = new Date("2026-01-01T00:00:00Z");
  utimesSync(path, old, old);
  assert.equal(writeIfChanged(path, Buffer.from("first")), false);
  assert.equal(statSync(path).mtimeMs, old.getTime());
  assert.equal(writeIfChanged(path, Buffer.from("second")), true);
  assert.equal(readFileSync(path, "utf8"), "second");
});

test("either absent tarball asks for a build", (t) => {
  const dir = testTempDir(t, "vendor-tab-");
  mkdirSync(dir, { recursive: true });
  const paths = tarballs.map((name) => join(dir, name));
  assert.deepEqual(missingTarballs(dir), paths);
  writeFileSync(paths[0], "sdk");
  assert.deepEqual(missingTarballs(dir), [paths[1]]);
  writeFileSync(paths[1], "kit");
  assert.deepEqual(missingTarballs(dir), []);
});

test("Git ignores the tarballs, and the service embeds the ones the script writes", () => {
  const paths = tarballs.map((name) => `${VENDOR_DIR}/${name}`);
  const git = (...args) => {
    const cwd = new URL("..", import.meta.url);
    return spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
  };
  assert.equal(git("ls-files", "--", ...paths), "");
  assert.equal(git("check-ignore", ...paths), paths.join("\n"));
  const scaffold = read("packages/service/src/domain/plugin_tabs/scaffold.rs");
  const buildScript = read("packages/host/build.rs");
  for (const name of tarballs) {
    assert.ok(scaffold.includes(`resources/plugin-tabs/vendor/${name}`), name);
    assert.ok(buildScript.includes(`"${name}"`), name);
  }
});

test("app builds rebuild the tarballs before Cargo embeds them", () => {
  const { scripts } = JSON.parse(read("packages/service/package.json"));
  for (const name of ["build", "build:local"]) {
    assert.match(scripts[name], /^node \.\.\/\.\.\/scripts\/vendor-tab-packages\.mjs && /, name);
  }
  const macos = read("packages/service/scripts/build-macos-sidecars.mjs");
  const vendored = macos.indexOf("vendor-tab-packages.mjs");
  assert.ok(vendored !== -1 && vendored < macos.indexOf('run("cargo"'));
});

test("CI jobs without a full install build the tarballs before the service", () => {
  for (const [workflow, job, compiles] of [
    ["ci.yml", "rust", "@cadencr/service run lint"],
    ["release-rust-cache.yml", "warm", "-p cadencr-service"],
  ]) {
    const { steps } = parse(read(`.github/workflows/${workflow}`)).jobs[job];
    const at = (text) => steps.findIndex((step) => step.run?.includes(text));
    const vendored = at("node scripts/vendor-tab-packages.mjs");
    assert.ok(vendored !== -1 && vendored < at(compiles), workflow);
    assert.match(steps[vendored].run, /--filter @cadencr\/tab-sdk --filter @cadencr\/tab-kit/);
  }
});

test("Turbo builds both packages before any task that compiles the service", () => {
  const { tasks } = JSON.parse(read("turbo.json"));
  for (const name of ["dev", "build", "build:local", "build:debug", "test", "lint"]) {
    const { dependsOn = [] } = tasks[`@cadencr/service#${name}`];
    for (const needed of ["@cadencr/tab-sdk#build", "@cadencr/tab-kit#build"])
      assert.ok(dependsOn.includes(needed), `${name} needs ${needed}`);
  }
});
