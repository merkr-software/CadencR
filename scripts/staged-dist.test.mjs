import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { stagedDist } from "./staged-dist.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const HELPER = new URL("./staged-dist.mjs", import.meta.url).href;

/** Runs `body` as a package build script, with `next`, `publish` and `dist` in scope. */
function build(dist, body) {
  const source = `import { writeFileSync } from "node:fs";
    import { stagedDist } from ${JSON.stringify(HELPER)};
    const dist = ${JSON.stringify(dist)};
    const { next, publish } = stagedDist(dist);
    ${body}`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
}

test("dist keeps its files until the new ones are complete, then holds only those", (t) => {
  const root = testTempDir(t, "staged-dist-");
  const dist = join(root, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "old.js"), "old");
  const { next, publish } = stagedDist(dist);
  writeFileSync(join(next, "index.js"), "new");
  assert.deepEqual(readdirSync(dist), ["old.js"]);
  publish();
  assert.deepEqual(readdirSync(dist), ["index.js"]);
  assert.equal(readFileSync(join(dist, "index.js"), "utf8"), "new");
});

test("the first build publishes, and leaves nothing beside dist", (t) => {
  const root = testTempDir(t, "staged-dist-");
  const result = build(join(root, "dist"), "writeFileSync(`${next}/index.js`, ''); publish();");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(root), ["dist"]);
});

test("a failed build leaves the previous dist, and nothing beside it", (t) => {
  const root = testTempDir(t, "staged-dist-");
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist/index.js"), "previous");
  const result = build(
    join(root, "dist"),
    "writeFileSync(`${next}/index.js`, ''); process.exit(3);",
  );
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(readdirSync(root), ["dist"]);
  assert.equal(readFileSync(join(root, "dist/index.js"), "utf8"), "previous");
});

test("both tab packages build through it", () => {
  for (const name of ["tab-sdk", "tab-kit"]) {
    const script = new URL(`../packages/${name}/scripts/build.mjs`, import.meta.url);
    assert.ok(existsSync(script), name);
    const source = readFileSync(script, "utf8");
    assert.match(source, /stagedDist\(join\(root, "dist"\)\)/, name);
    assert.match(source, /^publish\(\);$/m, name);
  }
});
