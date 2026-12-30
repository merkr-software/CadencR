#!/usr/bin/env node
// The version records of the app and of what is released beside it, found in
// the tree rather than listed: a crate or package added under `packages/`
// carries the app version unless it is one of the tools (release-tools.mjs).
//
//   node scripts/release-versions.mjs X.Y.Z
//
// fails when a record of the app is not at X.Y.Z, when two records of a tool
// disagree, or when a lockfile still names an older version of a crate of this
// repository. `scripts/release.sh` runs it; `scripts/release-prepare.mjs`
// writes the records.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCrateManifest, workspaceMembers } from "./cargo-workspace.mjs";
import { TOOLS } from "./release-tools.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The lockfiles that pin crates of this repository by path. The port monitor
 * example is its own workspace, so a Cargo command at the root never refreshes it.
 */
export const LOCKS = [
  { lock: "Cargo.lock", manifest: "Cargo.toml" },
  {
    lock: "examples/custom-tabs/port-monitor/backend/Cargo.lock",
    manifest: "examples/custom-tabs/port-monitor/backend/Cargo.toml",
  },
];

/** The version records of each tool, by tool id. */
export const TOOL_FILES = {
  "cadencr-tab-backend": ["packages/tab-backend-sdk-rs/Cargo.toml"],
  "cadencr-provider-sdk": ["packages/provider-plugin-sdk-rs/Cargo.toml"],
  "tab-sdk": ["packages/tab-sdk/package.json", "packages/tab-sdk/src/version.ts"],
  "tab-kit": ["packages/tab-kit/package.json"],
  cli: ["packages/cli/Cargo.toml", "packages/cli/package.json"],
};

const providerFiles = (id) =>
  ["Cargo.toml", "package.json", "package-template.json", "readiness.json"].map(
    (name) => `plugins/providers/${id}/${name}`,
  );

/**
 * The version records of the official plugins whose code is in this repository.
 * Themes and language servers are absent: their packages come from their own scripts.
 */
export const PLUGIN_FILES = {
  "provider-cursor": providerFiles("cursor"),
  "provider-antigravity": providerFiles("antigravity"),
  "page-github-issues": [
    "plugins/pages/github-issues/tab.json",
    "plugins/pages/package-templates/github-issues.json",
  ],
};

/** Every `packages/*` manifest that carries the app version, sorted. */
export function appVersionFiles(root = repoRoot) {
  const tools = new Set(TOOLS.map((tool) => tool.dir));
  const files = [];
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    const dir = `packages/${entry.name}`;
    if (!entry.isDirectory() || tools.has(dir)) continue;
    for (const name of ["Cargo.toml", "package.json"]) {
      const file = `${dir}/${name}`;
      if (!existsSync(join(root, file))) continue;
      if (readVersion(file, readFileSync(join(root, file), "utf8")) !== null) files.push(file);
    }
  }
  return files.sort();
}

// Where each kind of file keeps its version. The first match is the record; a
// JSON one is confirmed by `jsonVersion`, since the key can also sit elsewhere.
function pattern(file) {
  if (file.endsWith(".toml"))
    return /(^\[package\]\s*$(?:\n(?!\[).*)*?\nversion\s*=\s*")([^"]+)(")/m;
  if (file.endsWith(".ts")) return /(SDK_VERSION = ")([^"]+)(")/;
  if (file.endsWith(".json")) return /("version"\s*:\s*")([^"]+)(")/;
  throw new Error(`${file}: no version is kept in this kind of file`);
}

function jsonVersion(file, text) {
  const json = JSON.parse(text);
  if (json.package) return (json.package.agent ?? json.package.tab).version;
  if (file.endsWith("/readiness.json")) return json.plugin.version;
  return json.version ?? null;
}

/** The version `file` records, or null when it records none. */
export function readVersion(file, text) {
  if (file.endsWith(".json")) return jsonVersion(file, text);
  return text.match(pattern(file))?.[2] ?? null;
}

/** `text` with its version record set to `version`, and nothing else changed. */
export function withVersion(file, text, version) {
  const next = text.replace(pattern(file), (_, before, _old, after) => before + version + after);
  if (readVersion(file, next) !== version) {
    throw new Error(`${file}: could not set the version to ${version}`);
  }
  return next;
}

/** Sets `version` in each of `files`, and returns those it changed. */
export function setVersions(files, version, root = repoRoot) {
  return files.filter((file) => {
    const path = join(root, file);
    const text = readFileSync(path, "utf8");
    if (readVersion(file, text) === version) return false;
    writeFileSync(path, withVersion(file, text, version));
    return true;
  });
}

/** Lock entries of this repository's crates that lag behind their manifest. */
export function lockProblems(root = repoRoot) {
  const versions = new Map(
    workspaceMembers(root).map((member) => {
      const manifest = parseCrateManifest(readFileSync(join(root, member, "Cargo.toml"), "utf8"));
      return [manifest.package.name, manifest.package.version];
    }),
  );
  return LOCKS.flatMap(({ lock }) =>
    parseCrateManifest(readFileSync(join(root, lock), "utf8"))
      // An entry with a `source` comes from a registry, whatever its name.
      .package.filter(({ name, source }) => source === undefined && versions.has(name))
      .filter(({ name, version }) => version !== versions.get(name))
      .map(
        ({ name, version }) => `${lock} has ${name} ${version}, its manifest ${versions.get(name)}`,
      ),
  );
}

function disagreement(label, files, root) {
  const records = files.map((file) => [
    file,
    readVersion(file, readFileSync(join(root, file), "utf8")),
  ]);
  if (new Set(records.map(([, version]) => version)).size === 1) return [];
  return [`${label}: ${records.map(([file, version]) => `${file} is ${version}`).join(", ")}`];
}

/** Everything that keeps the tree from being released as app version `version`. */
export function versionProblems(version, root = repoRoot) {
  return [
    ...appVersionFiles(root)
      .map((file) => [file, readVersion(file, readFileSync(join(root, file), "utf8"))])
      .filter(([, found]) => found !== version)
      .map(([file, found]) => `${file} is ${found}, not ${version}`),
    ...Object.entries({ ...TOOL_FILES, ...PLUGIN_FILES }).flatMap(([id, files]) =>
      disagreement(id, files, root),
    ),
    ...lockProblems(root),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, ...rest] = process.argv.slice(2);
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || rest.length > 0) {
    console.error("usage: node scripts/release-versions.mjs X.Y.Z");
    process.exit(2);
  }
  const problems = versionProblems(version);
  for (const problem of problems) console.error(`release: ${problem}`);
  if (problems.length > 0) {
    console.error(`release: run \`pnpm release:prepare v${version}\` and commit its changes`);
    process.exit(1);
  }
  console.log(`Every version record is ready for ${version}.`);
}
