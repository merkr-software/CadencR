import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkEnv } from "./git-hook-env.mjs";
import { rehearsals, scratchRepository } from "./rehearse-plugin-releases.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const policy = JSON.parse(readFileSync("plugins/release-policy.json", "utf8"));

test("every theme and page of the policy is rehearsed, under its release tag", () => {
  const found = rehearsals(policy);
  const expected = Object.values(policy.plugins).filter(({ kind }) => kind !== "lsp");
  assert.equal(found.length, expected.length, "a new kind needs its own way to be rehearsed");
  for (const { id, tag } of found)
    assert.equal(tag, `plugins/${id}/v${policy.plugins[id].version}`);
  assert.deepEqual(
    rehearsals(policy, ["theme-ember"]).map(({ id }) => id),
    ["theme-ember"],
  );
  assert.throws(() => rehearsals(policy, ["lsp-biome"]), /not a theme or a page/);
});

test("the release tags exist in the scratch repository only", (t) => {
  const git = (args, env = checkEnv(process.env)) => {
    const result = spawnSync("git", args, { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const before = git(["tag", "--list"]);
  const commit = git(["rev-parse", "HEAD"]);
  const directory = join(testTempDir(t, "cadencr-rehearsal-"), "source.git");
  const tag = "plugins/theme-ember/v99.0.0";
  const env = scratchRepository(process.cwd(), directory, commit, [tag]);
  assert.equal(git(["-C", directory, "rev-parse", `refs/tags/${tag}^{commit}`], env), commit);
  assert.equal(
    git(["-C", directory, "show", `${tag}:plugins/release-policy.json`], env),
    git(["show", `${commit}:plugins/release-policy.json`]),
  );
  assert.equal(git(["tag", "--list"]), before);
});
