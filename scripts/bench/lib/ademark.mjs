// The ADEMark harness checkout the bench reads its fixtures from: the arena,
// the replay server and sessions, the price table and the published v2
// results. Pinned to one commit so two runs use the same fixtures.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const ADEMARK_REPO = "https://github.com/zqkra/ademark";
export const ADEMARK_COMMIT = "eb03592b4bd622a1a50d0f75c0cb9a7fd17ea2e6";
const NEEDED = [
  "arena",
  "bench/replay/server.ts",
  "bench/replay/sessions",
  "prices/2026-10.json",
  "site/src/data/results.json",
];

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/**
 * The checkout to use: `explicit` (--ademark or CADENCR_BENCH_ADEMARK) as is,
 * else `<root>/ademark`, cloned at the pinned commit when missing. Returns
 * `{ dir, commit, pinned }`.
 */
export function resolveAdemark(root, explicit = process.env.CADENCR_BENCH_ADEMARK) {
  const dir = explicit ? path.resolve(explicit) : path.join(root, "ademark");
  if (!explicit && !existsSync(path.join(dir, ".git"))) {
    const cloned = spawnSync("git", ["clone", "--quiet", ADEMARK_REPO, dir], { stdio: "inherit" });
    if (cloned.status !== 0) throw new Error(`cannot clone ${ADEMARK_REPO}`);
    git(dir, "checkout", "--quiet", "--detach", ADEMARK_COMMIT);
  }
  for (const entry of NEEDED) {
    if (!existsSync(path.join(dir, entry)))
      throw new Error(`${dir} is not an ADEMark checkout (no ${entry})`);
  }
  const commit = git(dir, "rev-parse", "HEAD");
  return { dir, commit, pinned: commit === ADEMARK_COMMIT };
}

/** ADEMark v2's published medians: `{ run, apps: { <id>: { tests: { "A1/cold": { m } } } } }`. */
export function publishedResults(dir) {
  return JSON.parse(readFileSync(path.join(dir, "site", "src", "data", "results.json"), "utf8"));
}
