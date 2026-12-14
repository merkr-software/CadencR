import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  chooseComplexityPython,
  complexityCacheRoot,
  complexityPythonProblem,
  isSupportedComplexityPython,
  managedVenvDir,
  parsePinnedRequirements,
  pythonCacheTag,
  resolveVenvOverride,
} from "./complexity-python.mjs";
import { probePython } from "./python-requirement.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const SAMPLE_REQS = [
  "# comment",
  "tree-sitter==0.25.2 \\",
  `    --hash=sha256:${HASH_A}`,
  `tree_sitter_rust==0.24.2 --hash=sha256:${HASH_B}`,
].join("\n");

test("parsePinnedRequirements parses real requirements.txt and rejects unpinned or unhashed lines", () => {
  const realText = readFileSync(join(REPO_ROOT, "scripts/complexity/requirements.txt"), "utf8");
  const parsed = parsePinnedRequirements(realText);
  assert.deepEqual(Object.keys(parsed.packages).sort(), [
    "tree-sitter",
    "tree-sitter-rust",
    "tree-sitter-typescript",
  ]);
  assert.match(parsed.sha256, /^[0-9a-f]{64}$/);

  const sample = parsePinnedRequirements(SAMPLE_REQS);
  assert.deepEqual(sample.packages, { "tree-sitter": "0.25.2", "tree-sitter-rust": "0.24.2" });

  assert.throws(
    () => parsePinnedRequirements("tree-sitter==0.25.2\n"),
    /missing a pinned sha256 hash/,
  );
  assert.throws(
    () => parsePinnedRequirements(`tree-sitter>=0.25.0 --hash=sha256:${HASH_A}`),
    /Unpinned or malformed/,
  );
  assert.throws(() => parsePinnedRequirements("# empty only\n"), /contains no requirements/);
});

test("cache paths follow macOS, Linux XDG (ignoring relative XDG_CACHE_HOME), and free-threaded ABI", () => {
  assert.equal(
    complexityCacheRoot({ platform: "darwin", home: "/Users/dev", env: {} }),
    "/Users/dev/.cadencr/cache/complexity",
  );
  assert.equal(
    complexityCacheRoot({ platform: "linux", home: "/home/dev", env: {} }),
    "/home/dev/.cache/cadencr/complexity",
  );
  assert.equal(
    complexityCacheRoot({
      platform: "linux",
      home: "/home/dev",
      env: { XDG_CACHE_HOME: "/var/cache/dev" },
    }),
    "/var/cache/dev/cadencr/complexity",
  );
  assert.equal(
    complexityCacheRoot({
      platform: "linux",
      home: "/home/dev",
      env: { XDG_CACHE_HOME: "relative/cache" },
    }),
    "/home/dev/.cache/cadencr/complexity",
    "XDG spec requires ignoring non-absolute XDG_CACHE_HOME",
  );

  const regular = pythonCacheTag(
    { version: "3.14.5", implementation: "cpython", machine: "arm64" },
    "darwin",
  );
  const freeThreaded = pythonCacheTag(
    { version: "3.14.5", implementation: "cpython", abiflags: "t", machine: "arm64" },
    "darwin",
  );
  assert.equal(regular, "cpython3.14-darwin-arm64");
  assert.equal(freeThreaded, "cpython3.14t-darwin-arm64");

  assert.equal(
    managedVenvDir(
      "/home/dev/.cache/cadencr/complexity",
      { version: "3.12.4", implementation: "cpython", machine: "x86_64" },
      HASH_A,
      "linux",
    ),
    `/home/dev/.cache/cadencr/complexity/venv-cpython3.12-linux-x86_64-${HASH_A.slice(0, 12)}`,
  );
  assert.equal(
    resolveVenvOverride("/repo", { CADENCR_COMPLEXITY_VENV: ".cadencr/custom-venv" }),
    resolve("/repo", ".cadencr/custom-venv"),
  );
  assert.equal(resolveVenvOverride("/repo", {}), null);
});

test("chooseComplexityPython discovers CPython 3.10 via pythonCandidates, stays lazy when python3 matches, and deduplicates", () => {
  assert.equal(isSupportedComplexityPython("3.9.18"), false);
  assert.equal(isSupportedComplexityPython("3.10.0"), true);
  assert.equal(isSupportedComplexityPython("3.14.5"), true);
  assert.equal(isSupportedComplexityPython("3.15.0"), false);

  assert.match(
    complexityPythonProblem({ version: "3.12.0", path: "/p", implementation: "pypy" }),
    /pypy.*CPython 3\.10-3\.14/,
  );

  // When python3 on PATH qualifies, directory scanning must not happen at all.
  const fast = chooseComplexityPython({
    env: { PATH: "/bin" },
    listDir: () => assert.fail("must not scan directories when python3 already qualifies"),
    probe: () => ({
      version: "3.14.5",
      path: "/opt/homebrew/bin/python3.14",
      implementation: "cpython",
      machine: "arm64",
    }),
  });
  assert.equal(fast.version, "3.14.5");

  // Fallback through real pythonCandidates must discover python3.10 when only 3.10 qualifies.
  const tree = {
    "/usr/bin": ["python3", "python3.9"],
    "/opt/homebrew/bin": ["python3.15", "python3.10"],
  };
  const probes = [];
  const infos = {
    python3: {
      version: "3.15.0",
      path: "/opt/homebrew/bin/python3.15",
      implementation: "cpython",
      machine: "arm64",
    },
    "/opt/homebrew/bin/python3.15": {
      version: "3.15.0",
      path: "/opt/homebrew/bin/python3.15",
      implementation: "cpython",
      machine: "arm64",
    },
    "/opt/homebrew/bin/python3.10": {
      version: "3.10.14",
      path: "/opt/homebrew/bin/python3.10",
      implementation: "cpython",
      machine: "arm64",
    },
  };
  const found310 = chooseComplexityPython({
    env: { PATH: "/usr/bin" },
    home: "/Users/dev",
    platform: "darwin",
    listDir: (dir) => tree[dir] ?? [],
    probe: (cmd) => {
      probes.push(cmd);
      return infos[cmd] ?? { version: null, problem: "ENOENT" };
    },
  });
  assert.equal(found310.path, "/opt/homebrew/bin/python3.10");
  assert.equal(
    probes.includes("/opt/homebrew/bin/python3.15"),
    false,
    "symlink target already probed via python3 must not be spawned twice",
  );

  assert.throws(
    () =>
      chooseComplexityPython({
        candidates: ["python3", "/opt/py315"],
        probe: (cmd) =>
          cmd === "python3"
            ? { version: "3.9.6", path: "/usr/bin/python3", implementation: "cpython" }
            : { version: "3.15.0", path: "/opt/py315", implementation: "cpython" },
      }),
    /no CPython 3\.10-3\.14 found.*3\.9\.6.*3\.15\.0.*install CPython 3\.10-3\.14/s,
  );
});

test("probePython reports real interpreter version, path, implementation, and machine", () => {
  const real = probePython("python3");
  assert.match(real.version ?? "", /^\d+\.\d+\.\d+$/);
  assert.ok(real.path && real.path.length > 0);
  assert.ok(real.implementation && real.implementation.length > 0);
  assert.ok(real.machine && real.machine.length > 0);
});
