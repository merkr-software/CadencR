// The bench build of Cadencr differs from the shipped app by one thing: the
// loopback port of its service. The packaged app binds a fixed port, so a
// second packaged app cannot start next to the one the user runs. The bench
// copy moves every hard-coded copy of that port, and refuses to build when the
// source no longer matches what this file expects.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SHIPPED_PORT = 5004;
export const BENCH_PORT = 5114;

/** Every place shipped code hard-codes the service port, exactly as it reads. */
export const PORT_PATCHES = [
  {
    file: "packages/desktop/electron/main/sidecar-port.ts",
    from: `export const SIDECAR_PORT = ${SHIPPED_PORT};`,
    to: `export const SIDECAR_PORT = ${BENCH_PORT};`,
  },
  {
    file: "packages/cli/src/app/mod.rs",
    from: `pub(crate) const SERVICE_PORT: u16 = ${SHIPPED_PORT};`,
    to: `pub(crate) const SERVICE_PORT: u16 = ${BENCH_PORT};`,
  },
];

/** Literal ports left on purpose: test fixtures that never reach a binary. */
export const ALLOWED_LEFT = [
  {
    file: "packages/cli/src/app/connection.rs",
    text: 'write_private(&path, &Connection::new(pid, 5004, "t".into())).unwrap();',
  },
];

/** Shipped sources: every package but the marketing site and brand assets. */
const SCANNED = ["packages", ":!packages/landing", ":!packages/brand", ":!*.md"];
const NOT_TESTS = [":!*.test.ts", ":!*.test.tsx", ":!*.test.mjs", ":!*.test.mts"];

/** `git grep` hits of the shipped port in shipped sources: `{ file, text }`. */
export function scanPort(root, port = SHIPPED_PORT) {
  const result = spawnSync(
    "git",
    ["grep", "-I", "-n", "-w", String(port), "--", ...SCANNED, ...NOT_TESTS],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status === 1) return [];
  if (result.status !== 0) throw new Error(`git grep failed: ${result.stderr.trim()}`);
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const match = /^([^:]+):\d+:(.*)$/.exec(line);
      if (!match) throw new Error(`unexpected git grep line: ${line}`);
      return { file: match[1], text: match[2].trim() };
    });
}

const key = ({ file, text }) => `${file}\t${text}`;

/** Throws unless the hits are exactly `expected` (order-free). */
export function assertHits(hits, expected, when) {
  const got = new Set(hits.map(key));
  const want = new Set(expected.map(key));
  const missing = [...want].filter((entry) => !got.has(entry));
  const extra = [...got].filter((entry) => !want.has(entry));
  if (missing.length || extra.length) {
    const lines = [
      ...missing.map((entry) => `  missing: ${entry}`),
      ...extra.map((entry) => `  unexpected: ${entry}`),
    ];
    throw new Error(
      `${when}: the hard-coded service port no longer matches scripts/bench/lib/patch.mjs.\n` +
        `${lines.join("\n")}\nReview the new occurrence and update PORT_PATCHES before measuring.`,
    );
  }
}

function countOf(content, needle) {
  return content.split(needle).length - 1;
}

/**
 * Applies the port patches in `root`, checking the tree before and after.
 * Returns a restore function that writes the original bytes back.
 */
export function applyPortPatch(root) {
  const before = scanPort(root);
  assertHits(
    before,
    [...PORT_PATCHES.map(({ file, from }) => ({ file, text: from })), ...ALLOWED_LEFT],
    "before the patch",
  );
  const originals = [];
  const restore = () => {
    for (const { target, content } of originals) writeFileSync(target, content);
  };
  try {
    writePatches(root, originals);
    checkPatched(root);
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

function writePatches(root, originals) {
  for (const patch of PORT_PATCHES) {
    const target = path.join(root, patch.file);
    const content = readFileSync(target, "utf8");
    if (countOf(content, patch.from) !== 1 || countOf(content, patch.to) !== 0) {
      throw new Error(`${patch.file}: expected exactly one "${patch.from}"`);
    }
    originals.push({ target, content });
    writeFileSync(target, content.replace(patch.from, patch.to));
  }
}

function checkPatched(root) {
  assertHits(scanPort(root), ALLOWED_LEFT, "after the patch");
  const benchHits = scanPort(root, BENCH_PORT);
  assertHits(
    benchHits.filter((hit) => PORT_PATCHES.some(({ file }) => file === hit.file)),
    PORT_PATCHES.map(({ file, to }) => ({ file, text: to })),
    "after the patch (bench port)",
  );
}

/** Throws unless the built main bundle carries the bench port and not the shipped one. */
export function assertBuiltBundle(mainDir, files) {
  let bench = 0;
  for (const file of files) {
    const content = readFileSync(path.join(mainDir, file), "utf8");
    if (new RegExp(`\\b${SHIPPED_PORT}\\b`).test(content)) {
      throw new Error(`${file} still contains the shipped port ${SHIPPED_PORT}`);
    }
    bench += countOf(content, String(BENCH_PORT));
  }
  if (bench === 0) throw new Error(`no built main file contains the bench port ${BENCH_PORT}`);
}

/**
 * Puts back a port patch an interrupted build left in `root`. Only files of
 * `PORT_PATCHES` that still hold the patched line are touched; returns the
 * files restored.
 */
export function undoLeftoverPatch(root, dirtyFiles) {
  const restored = [];
  for (const file of dirtyFiles) {
    const patch = PORT_PATCHES.find((entry) => entry.file === file);
    if (!patch) return null;
    const target = path.join(root, file);
    const content = readFileSync(target, "utf8");
    if (countOf(content, patch.to) !== 1) return null;
    writeFileSync(target, content.replace(patch.to, patch.from));
    restored.push(file);
  }
  return restored;
}
