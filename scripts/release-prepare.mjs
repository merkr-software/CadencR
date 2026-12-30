#!/usr/bin/env node
// Writes everything a release derives from its version numbers: the version
// records, the lockfiles (the port monitor example's included) and the digests
// of the official pages. The changelog and the news stay by hand.
//
//   pnpm release:prepare vX.Y.Z [--tool <id>=<version>] [--plugin <id>=<version>]
//   pnpm release:prepare --tool cli=0.16.0          # tools alone, no app version
//
// It never commits, tags or publishes. Running it again with the same versions
// changes nothing, so it also repairs a preparation done partly by hand.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exitStatus } from "./captured-process.mjs";
import { compareSemver } from "./release-tools.mjs";
import {
  appVersionFiles,
  LOCKS,
  PLUGIN_FILES,
  readVersion,
  setVersions,
  TOOL_FILES,
  versionProblems,
} from "./release-versions.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const POLICY = "plugins/release-policy.json";
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const USAGE = `usage: pnpm release:prepare [vX.Y.Z] [--tool <id>=<version>] [--plugin <id>=<version>]
  tools:   ${Object.keys(TOOL_FILES).join(", ")}
  plugins: ${Object.keys(PLUGIN_FILES).join(", ")}`;

function bumps(values, known, kind) {
  return values.map((value) => {
    const [id, version, ...rest] = value.split("=");
    if (!Object.hasOwn(known, id)) throw new Error(`unknown ${kind}: ${id}`);
    if (rest.length > 0 || !STABLE.test(version ?? "")) {
      throw new Error(`${kind} ${id} needs a version, as in ${id}=1.2.3`);
    }
    return { label: `${kind} ${id}`, version, files: known[id] };
  });
}

/** What to set, from the command line: one `{ label, version, files }` per release. */
export function plannedBumps(argv, appFiles) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      tool: { type: "string", multiple: true, default: [] },
      plugin: { type: "string", multiple: true, default: [] },
    },
  });
  if (positionals.length > 1) throw new Error("only one app version can be prepared");
  const planned = [
    ...bumps(values.tool, TOOL_FILES, "tool"),
    ...bumps(values.plugin, PLUGIN_FILES, "plugin"),
  ];
  if (positionals.length === 1) {
    const version = positionals[0].replace(/^v/, "");
    if (!STABLE.test(version)) throw new Error(`the app version must be vX.Y.Z: ${positionals[0]}`);
    planned.unshift({ label: "app", version, files: appFiles });
  }
  if (planned.length === 0) throw new Error("nothing to prepare");
  return planned;
}

/** A version only goes up: a lower one is a typo, and a published one never returns. */
function assertForward({ label, version, files }, root) {
  for (const file of files) {
    const current = readVersion(file, readFileSync(join(root, file), "utf8"));
    if (compareSemver(version, current) < 0) {
      throw new Error(`${label}: ${version} is older than ${current} in ${file}`);
    }
  }
}

function run(command, args) {
  console.error(`+ ${[command, ...args].join(" ")}`);
  // `cargo metadata` prints the whole graph: only its side effect on the lock is wanted.
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed with status ${exitStatus(result)}`);
  }
}

function refreshLocks() {
  for (const { manifest } of LOCKS) {
    const args = ["cargo", "metadata", "--format-version", "1", "--manifest-path", manifest];
    run(process.execPath, ["scripts/cargo-env.mjs", ...args]);
  }
}

/**
 * The official pages whose content no longer is what their version released.
 * `releasedEntry(tag)` is the page's policy entry at that tag, or null when the
 * version was never released: a released version can never carry new content.
 */
export function pagesToBump(plugins, releasedEntry) {
  return Object.entries(plugins)
    .filter(([id, entry]) => {
      if (entry.kind !== "page") return false;
      const released = releasedEntry(id, `plugins/${id}/v${entry.version}`);
      return released && JSON.stringify(released.payloads) !== JSON.stringify(entry.payloads);
    })
    .map(([id]) => id);
}

const git = (...args) =>
  execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function releasedEntry(id, tag) {
  if (git("tag", "--list", tag).trim() === "") return null;
  return JSON.parse(git("show", `refs/tags/${tag}:${POLICY}`)).plugins[id];
}

function main(argv) {
  let planned;
  try {
    planned = plannedBumps(argv, appVersionFiles());
    for (const bump of planned) assertForward(bump, repoRoot);
  } catch (error) {
    console.error(`release: ${error.message}\n${USAGE}`);
    return 2;
  }
  // `pagesToBump` reads the released pages at their tags.
  run("git", ["fetch", "--quiet", "--tags", "origin"]);
  for (const { label, version, files } of planned) {
    const changed = setVersions(files, version);
    console.error(`${label} ${version}: ${changed.length} of ${files.length} record(s) changed`);
  }
  refreshLocks();

  // A page bundles the tab SDK and kit, so their versions change its digests too.
  run("pnpm", ["run", "update:plugin:pages"]);
  const { plugins } = JSON.parse(readFileSync(join(repoRoot, POLICY), "utf8"));

  const app = readVersion(
    "packages/desktop/package.json",
    readFileSync(join(repoRoot, "packages/desktop/package.json"), "utf8"),
  );
  const problems = [
    ...versionProblems(app),
    ...pagesToBump(plugins, releasedEntry).map(
      (id) => `${id} changed since its release: also pass --plugin ${id}=<next version>`,
    ),
  ];
  for (const problem of problems) console.error(`release: ${problem}`);
  if (problems.length > 0) return 1;
  console.error(
    "Version records, lockfiles and page digests are ready. Review them with git diff.",
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  }
}
