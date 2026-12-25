import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { SCRIPT_TEST_GROUPS, scriptTests } from "./script-tests.mjs";

test("the groups cover every root script test once", () => {
  const all = readdirSync(import.meta.dirname)
    .filter((name) => /\.test\.m[jt]s$/.test(name))
    .map((name) => `scripts/${name}`);
  const grouped = SCRIPT_TEST_GROUPS.flatMap((group) => {
    const files = scriptTests(group);
    assert.ok(files.length > 0, `${group} runs nothing: a listed file was renamed`);
    return files;
  });
  assert.deepEqual(grouped.toSorted(), all.toSorted());
});

test("a file nobody listed belongs to the group that runs on every change", () => {
  const names = ["new.test.mjs", "new.mjs", "official-plugin-release.test.mjs"];
  assert.deepEqual(scriptTests("repository", names), ["scripts/new.test.mjs"]);
  assert.throws(() => scriptTests("other", names), /usage/);
});
