#!/usr/bin/env node
// Deletes the GitHub Actions caches that a newer one has replaced.
//
//   node scripts/prune-ci-caches.mjs [--dry-run]
//
// The repository's caches share one quota (10 GB). Past it GitHub evicts the
// least recently used, whatever they are worth: the CodeQL database each push to
// `main` leaves behind once pushed out the macOS release cache, which takes 18
// minutes to build again. `.github/workflows/prune-ci-caches.yml` runs this
// after each workflow that saves caches.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// The keys whose tail (a lockfile hash, a commit) changes while the cache keeps
// its purpose. Each captures what stays. A key no pattern knows is left alone.
const FAMILIES = [
  // Swatinem/rust-cache: <job or shared key>-<system>-<toolchain hash>-<lockfile hash>
  /^(v0-rust-.+)-[0-9a-f]{8}-[0-9a-f]{8}$/,
  // ci.yml: turbo-<job>-<system>-<commit>
  /^(turbo-.+)-[0-9a-f]{40}$/,
  // actions/setup-node: node-cache-<system>-<package manager>-<lockfile hash>
  /^(node-cache-.+)-[0-9a-f]{64}$/,
  // github/codeql-action: …-<languages>-<CodeQL version>-<commit>-<run>-<attempt>
  /^(codeql-overlay-base-database-.+?)-\d+\.\d+\.\d+-[0-9a-f]{40}-\d+-\d+$/,
];

function family({ ref, key }) {
  for (const pattern of FAMILIES) {
    const name = pattern.exec(key)?.[1];
    // A branch cannot read another one's caches: each keeps its own.
    if (name) return `${ref} ${name}`;
  }
  return null;
}

/**
 * The caches nothing uses any more: a newer one of the same family exists, and
 * no run has read them since it was saved. Pure.
 */
export function supersededCaches(caches) {
  const families = Map.groupBy(caches, family);
  families.delete(null);
  return [...families.values()].flatMap((members) => {
    const newest = Math.max(...members.map((cache) => Date.parse(cache.created_at)));
    return members.filter(
      (cache) =>
        Date.parse(cache.created_at) < newest && Date.parse(cache.last_accessed_at) < newest,
    );
  });
}

const gibibytes = (caches) =>
  `${(caches.reduce((sum, cache) => sum + cache.size_in_bytes, 0) / 2 ** 30).toFixed(1)} GiB`;

export function pruneCaches(github, { dryRun = false, log = console.log } = {}) {
  const caches = github.list();
  const superseded = supersededCaches(caches);
  for (const cache of superseded) {
    log(`${dryRun ? "Would delete" : "Deleting"} ${cache.key} (${cache.ref})`);
    if (!dryRun) github.delete(cache.id);
  }
  log(
    `${superseded.length} of ${caches.length} caches replaced by a newer one: ` +
      `${gibibytes(superseded)} of ${gibibytes(caches)}.`,
  );
}

function gh(...args) {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const repositoryCaches = {
  list: () =>
    gh(
      "--paginate",
      "repos/{owner}/{repo}/actions/caches?per_page=100",
      "--jq",
      ".actions_caches[]",
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  delete(id) {
    try {
      gh("--method", "DELETE", `repos/{owner}/{repo}/actions/caches/${id}`);
    } catch (error) {
      // GitHub evicted it since the list was read.
      if (!/HTTP 404/.test(error.stderr)) throw error;
    }
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean" } } });
  pruneCaches(repositoryCaches, { dryRun: values["dry-run"] });
}
