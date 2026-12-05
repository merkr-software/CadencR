import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(new URL("../packages/desktop/package.json", import.meta.url));

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), "cadencr-packaging-security-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  mkdirSync(join(source, "native"), { recursive: true });
  writeFileSync(join(source, "index.js"), "module.exports = 42;\n");
  writeFileSync(join(source, "native", "binding.node"), "native fixture\n");
  writeFileSync(join(source, ".hidden"), "hidden fixture\n");
  return { root, source };
}

test("ASAR packs files and unpacks native globs using the patched minimatch API", async (context) => {
  const { root, source } = fixture(context);
  const asar = require("@electron/asar");
  context.after(() => asar.uncacheAll());
  for (const [name, options] of [
    ["file", { unpack: "*.node" }],
    ["directory", { unpackDir: "**/native" }],
  ]) {
    const archive = join(root, `${name}.asar`);
    await asar.createPackageWithOptions(source, archive, options);
    assert.equal(asar.extractFile(archive, "index.js").toString(), "module.exports = 42;\n");
    assert.equal(asar.extractFile(archive, ".hidden").toString(), "hidden fixture\n");
    assert.equal(asar.statFile(archive, "native/binding.node").unpacked, true);
    assert.equal(
      readFileSync(join(`${archive}.unpacked`, "native", "binding.node"), "utf8"),
      "native fixture\n",
    );
  }
});

test("dir-compare applies include and exclude globs with the named minimatch export", async (context) => {
  const { root, source } = fixture(context);
  const other = join(root, "other");
  mkdirSync(join(other, "native"), { recursive: true });
  writeFileSync(join(other, "index.js"), "module.exports = 42;\n");
  const compare = require("dir-compare");
  for (const options of [{ includeFilter: "*.js" }, { excludeFilter: "native,.hidden" }]) {
    const result = await compare.compare(source, other, { ...options, compareContent: true });
    assert.equal(result.same, true);
    assert.equal(result.distinct, 0);
  }
  assert.equal((await compare.compare(source, other, { compareContent: true })).same, false);
});

test("filelist preserves recursive and brace matches with minimatch 11", (context) => {
  const { source } = fixture(context);
  const { FileList } = require("filelist");
  const files = new FileList();
  files.include(join(source, "**", "*.{js,node}"));
  files.exclude(join(source, "**", "*.node"));
  assert.deepEqual(files.toArray(), [join(source, "index.js")]);
});

test("ASAR crawls a sorted file list with dotfiles through glob 14", async (context) => {
  const { root, source } = fixture(context);
  const asar = require("@electron/asar");
  context.after(() => asar.uncacheAll());
  const archive = join(root, "listed.asar");
  await asar.createPackage(source, archive);
  assert.deepEqual(asar.listPackage(archive), [
    "/.hidden",
    "/index.js",
    "/native",
    "/native/binding.node",
  ]);
});

test("packaging minimatch bounds globparts amplification without dropping normal matches", () => {
  const builderRequire = createRequire(require.resolve("app-builder-lib/package.json"));
  const { Minimatch } = builderRequire("minimatch");
  const options = { optimizationLevel: 2, braceExpandMax: 16 };
  // The patched minimatch refuses an amplified pattern outright instead of truncating it.
  assert.throws(() => new Minimatch("**/../a/b/".repeat(8) + "file", options), RangeError);
  const matcher = new Minimatch("**/*.{js,node}", options);
  assert.equal(matcher.match("native/binding.node"), true);
  assert.equal(matcher.match("index.js"), true);
  assert.equal(matcher.match("README.md"), false);
});

test("rimraf 2 removes glob matches through glob 14 in callback and sync modes", async (context) => {
  const { source } = fixture(context);
  const winstallerRequire = createRequire(require.resolve("electron-winstaller/package.json"));
  const tempRequire = createRequire(winstallerRequire.resolve("temp/package.json"));
  const rimraf = tempRequire("rimraf");
  assert.equal(tempRequire("rimraf/package.json").version, "2.6.3");
  for (const name of ["a.tmp", "b.tmp", "c.tmp"]) writeFileSync(join(source, name), "temp\n");

  await new Promise((resolve, reject) => {
    rimraf(join(source, "{a,b}.tmp"), (error) => (error ? reject(error) : resolve()));
  });
  rimraf.sync(join(source, "*.tmp"));
  rimraf.sync(join(source, "native"));

  assert.deepEqual(readdirSync(source).sort(), [".hidden", "index.js"]);
});
