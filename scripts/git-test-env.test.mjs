import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withoutGitSigning } from "./git-test-env.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

test("signing is off for git children whatever the user's configuration says", (context) => {
  const home = testTempDir(context, "cadencr-signing-");
  writeFileSync(join(home, "gitconfig"), "[commit]\n\tgpgsign = true\n[user]\n\tname = Someone\n");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(home, "gitconfig") };
  delete env.GIT_CONFIG_COUNT;
  const read = (key, from) =>
    spawnSync("git", ["config", "--get", key], {
      cwd: home,
      env: from,
      encoding: "utf8",
    }).stdout.trim();

  assert.equal(read("commit.gpgsign", env), "true");
  assert.equal(read("commit.gpgsign", withoutGitSigning(env)), "false");
  assert.equal(read("tag.gpgsign", withoutGitSigning(env)), "false");
  const forced = {
    ...env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "commit.gpgSign",
    GIT_CONFIG_VALUE_0: "true",
  };
  assert.equal(read("commit.gpgsign", withoutGitSigning(forced)), "false", "set by a variable");
  assert.equal(read("user.name", withoutGitSigning(env)), "Someone", "the rest still applies");
});

test("settings already passed through the environment are kept, and nothing is added twice", () => {
  const env = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.longpaths",
    GIT_CONFIG_VALUE_0: "true",
  };
  const once = withoutGitSigning(env);
  assert.equal(once.GIT_CONFIG_COUNT, "3");
  assert.equal(once.GIT_CONFIG_KEY_0, "core.longpaths");
  assert.deepEqual(withoutGitSigning(once), once);
  assert.equal(env.GIT_CONFIG_COUNT, "1", "the caller's environment is not changed");
});
