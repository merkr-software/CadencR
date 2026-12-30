#!/usr/bin/env node
// Scans the commits since the last app release for secrets with TruffleHog.
//
//   node scripts/scan-secrets.mjs [--all]
//
// CI runs it on every pull request and push, and `scripts/release.sh` before a
// tag. A finding that is no secret (a test fixture, a checksum) is allowed by
// its fingerprint in scripts/trufflehog-allowlist.txt. The fingerprint binds
// the detector and the exact value, not where the value sits: moving a fixture,
// rebasing its commit or adding a line above it does not block a release, while
// any other value still does. The value itself is never printed.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const ALLOWLIST = "scripts/trufflehog-allowlist.txt";
const EXCLUDED_PATHS = "scripts/trufflehog-exclude-paths.txt";

/** What the allowlist names: the detector and the value, the longest form of it. */
export function fingerprint({ DetectorName, Raw, RawV2 }) {
  return createHash("sha256")
    .update(JSON.stringify([DetectorName, RawV2 || Raw]))
    .digest("hex");
}

/** The fingerprints of an allowlist file; `#` starts a comment. */
export function parseAllowlist(text) {
  const entries = text
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
  const invalid = entries.find((entry) => !/^[0-9a-f]{64}$/.test(entry));
  if (invalid) throw new Error(`${ALLOWLIST}: not a SHA-256 fingerprint: ${invalid}`);
  return new Set(entries);
}

/**
 * The findings the allowlist does not cover, one per fingerprint and file:
 * the same value found in ten commits is one thing to fix.
 */
export function unexpectedFindings(findings, allowed) {
  const unexpected = new Map();
  for (const finding of findings) {
    const id = fingerprint(finding);
    if (allowed.has(id)) continue;
    const { commit, file, line } = finding.SourceMetadata.Data.Git;
    const key = `${id} ${file}`;
    if (!unexpected.has(key)) {
      unexpected.set(key, { id, detector: finding.DetectorName, commit, file, line });
    }
  }
  return [...unexpected.values()];
}

/** The tag of the latest stable app release `ref` descends from. */
export function latestRelease(ref = "HEAD", cwd = repoRoot) {
  const result = spawnSync("git", ["tag", "--merged", ref, "--sort=-v:refname", "--list", "v*"], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git tag failed: ${result.stderr.trim()}`);
  const tag = result.stdout.split("\n").find((name) => /^v\d+\.\d+\.\d+$/.test(name));
  if (!tag) throw new Error("no release tag found: fetch the tags and the history first");
  return `refs/tags/${tag}`;
}

/** Every finding TruffleHog reports in the commits of HEAD that `since` does not have. */
async function scan(since) {
  // Left to itself, TruffleHog forgets its clone of the repository, about 1 GB.
  const clones = mkdtempSync(join(tmpdir(), "cadencr-secret-scan-"));
  try {
    return await scanInto(clones, since);
  } finally {
    rmSync(clones, { recursive: true, force: true });
  }
}

async function scanInto(clones, since) {
  const args = ["git", "--branch", "HEAD", "--no-update", "--no-verification", "--json"];
  // Without this it exits with 0, and no finding, when it could not read a commit.
  args.push("--fail-on-scan-errors", "--clone-path", clones);
  if (since) args.push("--since-commit", since);
  args.push("--exclude-paths", EXCLUDED_PATHS, `file://${repoRoot}`);
  // Its log goes to stderr, without the values it finds.
  const child = spawn("trufflehog", args, { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise((resolve, reject) => {
    child.on("error", (error) =>
      reject(error.code === "ENOENT" ? new Error("trufflehog is not installed") : error),
    );
    child.on("close", (status, signal) => resolve(status ?? signal));
  });
  const findings = [];
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.trim()) findings.push(JSON.parse(line));
  }
  const status = await exited;
  if (status !== 0) throw new Error(`trufflehog stopped with ${status}`);
  return findings;
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { all: { type: "boolean" } },
  });
  const since = values.all ? null : latestRelease();
  const allowed = parseAllowlist(readFileSync(join(repoRoot, ALLOWLIST), "utf8"));
  console.error(`Scanning ${since ? `the commits since ${since}` : "the whole history"}`);
  const findings = await scan(since);
  const unexpected = unexpectedFindings(findings, allowed);
  for (const { id, detector, commit, file, line } of unexpected) {
    console.error(
      `secret scan: ${detector} in ${JSON.stringify(file)}:${line} (${commit})\n  ${id}`,
    );
  }
  if (unexpected.length === 0) {
    console.log(`No secret found; ${findings.length} known finding(s) are allowed.`);
    return 0;
  }
  console.error(
    `secret scan: revoke a real secret. A value that is not one goes in ${ALLOWLIST}, with a comment that says what it is without quoting it.`,
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`secret scan: ${error.message}`);
    process.exitCode = 1;
  }
}
