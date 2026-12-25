import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testTempDir } from "./test-temp-dir.mjs";

export function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** An empty repository at `repo`, with an identity and no commit signing. */
export function initRepo(repo) {
  git(dirname(repo), "init", "--quiet", "--initial-branch=main", repo);
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "commit.gpgsign", "false");
}

/** A repository with one commit: a Rust file, a desktop file and a .gitignore. */
export function scratchRepo(context) {
  const repo = join(testTempDir(context, "cadencr-passed-checks-"), "repo");
  const write = (path, content) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  initRepo(repo);
  write(".gitignore", ".env\nignored/\n");
  write("packages/service/src/a.rs", "fn a() {}\n");
  write("packages/desktop/src/b.ts", "export {};\n");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "chore: base");
  return { repo, write };
}
