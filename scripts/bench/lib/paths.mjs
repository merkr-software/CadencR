import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository that holds the bench scripts. */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Everything the bench writes: builds, homes, runs. Never inside the repository. */
export function benchRoot(env = process.env) {
  const root = path.resolve(env.CADENCR_BENCH_ROOT || path.join(os.tmpdir(), "cadencr-bench"));
  if (root === repoRoot || root.startsWith(`${repoRoot}${path.sep}`)) {
    throw new Error(`CADENCR_BENCH_ROOT must be outside the repository: ${root}`);
  }
  mkdirSync(root, { recursive: true });
  return root;
}

/** A new run folder named after the time and the measured commit. */
export function runDir(root, sha, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const dir = path.join(root, "runs", `${stamp}-${sha.slice(0, 12)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
