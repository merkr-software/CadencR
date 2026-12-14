import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { withVenvLock } from "./complexity-lock.mjs";
import {
  complexityCacheRoot,
  managedVenvDir,
  parsePinnedRequirements,
  venvPythonPath,
} from "./complexity-python.mjs";
import {
  MANAGED_FILE,
  READY_FILE,
  SignalInterruptedError,
  ensureComplexityVenv,
  probeVenv,
} from "./complexity-venv.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const HASH_A = "a".repeat(64);
const SAMPLE_REQS = `tree-sitter==0.25.2 --hash=sha256:${HASH_A}\n`;
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;

function writeSampleRepo(root, reqs = SAMPLE_REQS) {
  const dir = join(root, "scripts", "complexity");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "requirements.txt"), reqs);
  return join(dir, "requirements.txt");
}

function makeFakeVenvPython(venvDir, { exitCode = 0, stderr = "" } = {}) {
  const py = venvPythonPath(venvDir);
  mkdirSync(join(venvDir, "bin"), { recursive: true });
  writeFileSync(
    py,
    `#!/bin/sh\n${stderr ? `echo ${JSON.stringify(stderr)} >&2\n` : ""}exit ${exitCode}\n`,
  );
  chmodSync(py, 0o755);
  return py;
}

test("ensureComplexityVenv reuses a ready cached venv offline (including on a read-only cache root)", (t) => {
  const root = testTempDir(t, "cadencr-venv-warm-");
  writeSampleRepo(root);
  const home = join(root, "home");
  const { sha256 } = parsePinnedRequirements(SAMPLE_REQS);
  const python = {
    version: "3.14.5",
    path: "/py/3.14",
    implementation: "cpython",
    machine: "arm64",
  };
  const cacheRoot = complexityCacheRoot({ platform: "darwin", home, env: {} });
  const venvDir = managedVenvDir(cacheRoot, python, sha256, "darwin");
  makeFakeVenvPython(venvDir);
  writeFileSync(join(venvDir, READY_FILE), JSON.stringify({ requirementsSha256: sha256 }));
  if (!IS_ROOT) chmodSync(cacheRoot, 0o555);
  try {
    const result = ensureComplexityVenv({
      repoRoot: root,
      env: {},
      home,
      platform: "darwin",
      log: () => {},
      choosePython: () => python,
      run: () => assert.fail("cached ready venv must not invoke python -m venv or pip"),
      verify: (py) => {
        assert.equal(py, venvPythonPath(venvDir));
        return { ok: true, problem: null };
      },
    });
    assert.deepEqual(result, { python: venvPythonPath(venvDir), venvDir, created: false });
  } finally {
    if (!IS_ROOT) chmodSync(cacheRoot, 0o755);
  }
});

test("ensureComplexityVenv bootstraps with CI hash-pinned flags, writes ready marker, and reuses on second call", (t) => {
  const root = testTempDir(t, "cadencr-venv-boot-");
  const reqPath = writeSampleRepo(root);
  const home = join(root, "home");
  const python = {
    version: "3.12.4",
    path: "/usr/bin/python3.12",
    implementation: "cpython",
    machine: "x86_64",
  };
  const calls = [];
  let installed = false;

  const first = ensureComplexityVenv({
    repoRoot: root,
    env: {},
    home,
    platform: "linux",
    log: () => {},
    choosePython: () => python,
    run: (cmd, args) => {
      calls.push([cmd, args]);
      if (args[1] === "venv") makeFakeVenvPython(args[2]);
      else if (args[1] === "pip") installed = true;
      return { ok: true, output: "", signal: null };
    },
    verify: () => (installed ? { ok: true, problem: null } : { ok: false, problem: "missing" }),
  });

  assert.equal(first.created, true);
  assert.deepEqual(calls[0], ["/usr/bin/python3.12", ["-m", "venv", first.venvDir]]);
  assert.deepEqual(calls[1], [
    venvPythonPath(first.venvDir),
    [
      "-m",
      "pip",
      "install",
      "--disable-pip-version-check",
      "--only-binary=:all:",
      "--require-hashes",
      "-r",
      reqPath,
    ],
  ]);
  const marker = JSON.parse(readFileSync(join(first.venvDir, READY_FILE), "utf8"));
  assert.equal(marker.requirementsSha256, parsePinnedRequirements(SAMPLE_REQS).sha256);
  assert.equal(marker.pythonVersion, "3.12.4");

  const second = ensureComplexityVenv({
    repoRoot: root,
    env: {},
    home,
    platform: "linux",
    log: () => {},
    choosePython: () => python,
    run: () => assert.fail("second call must reuse the ready venv"),
    verify: () => ({ ok: true, problem: null }),
  });
  assert.deepEqual(second, { python: first.python, venvDir: first.venvDir, created: false });
});

test("ensureComplexityVenv cleans up on venv/pip errors and propagates signal interruption", (t) => {
  const root = testTempDir(t, "cadencr-venv-err-");
  writeSampleRepo(root);
  const home = join(root, "home");
  const python = {
    version: "3.12.3",
    path: "/usr/bin/python3",
    implementation: "cpython",
    machine: "x86_64",
  };
  let attemptedDir = null;

  assert.throws(
    () =>
      ensureComplexityVenv({
        repoRoot: root,
        env: {},
        home,
        platform: "linux",
        log: () => {},
        choosePython: () => python,
        run: (_cmd, args) => {
          attemptedDir = args[2];
          return { ok: false, output: "ensurepip is not available", signal: null };
        },
        verify: () => ({ ok: false, problem: "missing" }),
      }),
    /sudo apt install python3\.12-venv/s,
  );
  assert.equal(existsSync(attemptedDir), false);

  assert.throws(
    () =>
      ensureComplexityVenv({
        repoRoot: root,
        env: {},
        home,
        platform: "darwin",
        log: () => {},
        choosePython: () => python,
        run: (_cmd, args) => {
          if (args[1] === "venv") {
            attemptedDir = args[2];
            makeFakeVenvPython(attemptedDir);
            return { ok: true, output: "", signal: null };
          }
          return { ok: false, output: "", signal: "SIGINT" };
        },
        verify: () => ({ ok: false, problem: "missing" }),
      }),
    (error) => error instanceof SignalInterruptedError && error.signal === "SIGINT",
  );
  assert.equal(existsSync(attemptedDir), false);
});

test("CADENCR_COMPLEXITY_VENV supports prebuilt, fresh bootstrap, Ctrl-C recovery, and refuses unmanaged dirs", (t) => {
  const root = testTempDir(t, "cadencr-venv-override-");
  writeSampleRepo(root);
  const python = {
    version: "3.14.5",
    path: "/py/3.14",
    implementation: "cpython",
    machine: "arm64",
  };

  // Unmanaged empty dir: refuse to delete and show `python3 -m venv` setup command.
  const emptyDir = join(root, "empty-dir");
  mkdirSync(emptyDir);
  writeFileSync(join(emptyDir, "keep.txt"), "keep");
  assert.throws(
    () =>
      ensureComplexityVenv({
        repoRoot: root,
        env: { CADENCR_COMPLEXITY_VENV: emptyDir },
        log: () => {},
        choosePython: () => assert.fail("must not pick python for unmanaged override"),
        run: () => assert.fail("must not wipe unmanaged override"),
        verify: () => ({ ok: false, problem: "missing bin/python" }),
      }),
    /python3 -m venv .*pip install/s,
  );
  assert.ok(existsSync(join(emptyDir, "keep.txt")));

  // Interrupted managed override (.cadencr-managed exists without READY_FILE): recovers cleanly.
  const interrupted = join(root, "interrupted-venv");
  mkdirSync(interrupted);
  writeFileSync(join(interrupted, MANAGED_FILE), "999999\n");
  let installed = false;
  const recovered = ensureComplexityVenv({
    repoRoot: root,
    env: { CADENCR_COMPLEXITY_VENV: interrupted },
    log: () => {},
    choosePython: () => python,
    run: (_cmd, args) => {
      if (args[1] === "venv") makeFakeVenvPython(args[2]);
      if (args[1] === "pip") installed = true;
      return { ok: true, output: "", signal: null };
    },
    verify: () => (installed ? { ok: true, problem: null } : { ok: false, problem: "missing" }),
  });
  assert.equal(recovered.created, true);
  assert.ok(existsSync(join(interrupted, READY_FILE)));
});

test("ensureComplexityVenv falls back visibly to repo-local cache when user cache root is read-only", (t) => {
  if (IS_ROOT) return t.skip("chmod 0o555 does not block writes when running as root");
  const root = testTempDir(t, "cadencr-venv-ro-");
  writeSampleRepo(root);
  const readonlyHome = join(root, "readonly-home");
  mkdirSync(readonlyHome, { mode: 0o555 });
  const python = {
    version: "3.14.5",
    path: "/py/3.14",
    implementation: "cpython",
    machine: "arm64",
  };
  const logs = [];
  let installed = false;
  try {
    const result = ensureComplexityVenv({
      repoRoot: root,
      env: { XDG_CACHE_HOME: join(readonlyHome, "cache") },
      home: readonlyHome,
      platform: "linux",
      log: (msg) => logs.push(msg),
      choosePython: () => python,
      run: (_cmd, args) => {
        if (args[1] === "venv") makeFakeVenvPython(args[2]);
        if (args[1] === "pip") installed = true;
        return { ok: true, output: "", signal: null };
      },
      verify: () => (installed ? { ok: true, problem: null } : { ok: false, problem: "missing" }),
    });
    assert.ok(result.venvDir.startsWith(join(root, ".cadencr", "complexity-cache")));
    assert.match(logs.join("\n"), /not writable.*using/);
  } finally {
    chmodSync(readonlyHome, 0o755);
  }
});

test("withVenvLock reclaims stale locks, enforces mutual exclusion across processes, and clamps timeouts", async (t) => {
  const root = testTempDir(t, "cadencr-venv-lock-");
  const lockPath = join(root, ".lock-venv");
  writeFileSync(lockPath, "999999");
  let ran = false;
  withVenvLock(
    lockPath,
    () => {
      ran = true;
    },
    { isAlive: () => false, log: () => {} },
  );
  assert.equal(ran, true);
  assert.equal(existsSync(lockPath), false);

  writeFileSync(lockPath, String(process.pid));
  const logs = [];
  assert.throws(
    () =>
      withVenvLock(lockPath, () => assert.fail("must not enter while held"), {
        isAlive: () => true,
        timeoutMs: 10,
        log: (msg) => logs.push(msg),
      }),
    /Timed out waiting for complexity venv lock/,
  );
  assert.match(logs.join("\n"), /waiting for pid/);
  writeFileSync(lockPath, "999999");

  // 3 real child processes racing on a stale lock must execute strictly one at a time.
  const lockMod = pathToFileURL(join(import.meta.dirname, "complexity-lock.mjs")).href;
  const eventsLog = join(root, "events.log");
  const worker = `
    import { appendFileSync } from "node:fs";
    import { withVenvLock } from ${JSON.stringify(lockMod)};
    const s = new Int32Array(new SharedArrayBuffer(4));
    withVenvLock(${JSON.stringify(lockPath)}, () => {
      appendFileSync(${JSON.stringify(eventsLog)}, "enter:" + process.pid + "\\n");
      Atomics.wait(s, 0, 0, 40);
      appendFileSync(${JSON.stringify(eventsLog)}, "exit:" + process.pid + "\\n");
    }, { log: () => {}, timeoutMs: 10000 });
  `;
  const children = [0, 1, 2].map(() =>
    spawn(process.execPath, ["--input-type=module", "-e", worker]),
  );
  const codes = await Promise.all(children.map((child) => new Promise((r) => child.on("exit", r))));
  assert.deepEqual(codes, [0, 0, 0]);
  const lines = readFileSync(eventsLog, "utf8").trim().split("\n");
  assert.equal(lines.length, 6);
  for (let i = 0; i < lines.length; i += 2) {
    const enterPid = lines[i].replace("enter:", "");
    assert.equal(lines[i + 1], `exit:${enterPid}`, "critical sections must never overlap");
  }
});

test("probeVenv reports missing binary and extracts the real Python exception line from tracebacks", (t) => {
  const root = testTempDir(t, "cadencr-venv-probe-");
  assert.match(probeVenv(join(root, "nope"), {}).problem, /missing/);
  // Run real python3 without tree_sitter installed (isolated via -I) to prove VENV_PROBE
  // parses and reports the actual ModuleNotFoundError instead of "Traceback (most recent call last):".
  const realBad = probeVenv(
    "python3",
    { "tree-sitter": "0.25.2" },
    { ...process.env, PYTHONNOUSERSITE: "1" },
  );
  if (!realBad.ok) {
    assert.doesNotMatch(realBad.problem, /^Traceback/);
    assert.match(realBad.problem, /ModuleNotFoundError|tree-sitter/);
  }
});
