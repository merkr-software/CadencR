// Cached Python virtual environment for scripts/complexity.
//
// Matches CI's pinned wheel installation (`pip install --only-binary=:all:
// --require-hashes -r scripts/complexity/requirements.txt`) in a content-
// addressed cache directory shared across worktrees:
//   macOS: ~/.cadencr/cache/complexity/venv-<pythonTag>-<reqHash>
//   Linux: ${XDG_CACHE_HOME:-~/.cache}/cadencr/complexity/venv-<pythonTag>-<reqHash>
//
// Set CADENCR_COMPLEXITY_VENV to use (or bootstrap into) a specific venv path.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { withVenvLock } from "./complexity-lock.mjs";
import {
  SUPPORTED_PYTHON_RANGE,
  chooseComplexityPython,
  complexityCacheRoot,
  managedVenvDir,
  parsePinnedRequirements,
  resolvePathPython,
  resolveVenvOverride,
  tryRealpath,
  venvPythonPath,
} from "./complexity-python.mjs";
import { listDirOrEmpty } from "./node-requirement.mjs";

export const READY_FILE = ".cadencr-ready.json";
export const MANAGED_FILE = ".cadencr-managed";

const VENV_PROBE = [
  "import importlib.metadata, json, sys",
  "import tree_sitter, tree_sitter_rust, tree_sitter_typescript",
  "expected = json.loads(sys.argv[1])",
  "for name, want in expected.items():",
  "    got = importlib.metadata.version(name)",
  '    if got != want: raise SystemExit(f"{name}=={got} (expected {want})")',
].join("\n");

const VENV_TIMEOUT_MS = 60_000;
const PIP_TIMEOUT_MS = 180_000;
const UNWRITABLE_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

const lastNonEmptyLine = (value) =>
  String(value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1) ?? "";

export class SignalInterruptedError extends Error {
  constructor(signal, message) {
    super(message);
    this.signal = signal;
  }
}

/** Check whether `pythonPath` exists, imports tree-sitter grammars, and matches pinned versions. */
export function probeVenv(pythonPath, packages, env = process.env) {
  const result = spawnSync(pythonPath, ["-c", VENV_PROBE, JSON.stringify(packages)], {
    encoding: "utf8",
    env,
    timeout: 15_000,
  });
  if (result.error) {
    const problem = result.error.code === "ENOENT" ? `missing ${pythonPath}` : result.error.message;
    return { ok: false, problem };
  }
  if (result.signal) return { ok: false, problem: `killed by ${result.signal}` };
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
    return { ok: false, problem: lastNonEmptyLine(detail) || `exit ${result.status}` };
  }
  return { ok: true, problem: null };
}

function isExecutable(filePath) {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EACCES" || error?.code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

function readReadyMarker(venvDir) {
  try {
    return JSON.parse(readFileSync(join(venvDir, READY_FILE), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

const isReadyMarkerValid = (venvDir, sha256) =>
  readReadyMarker(venvDir)?.requirementsSha256 === sha256;

const isUnmanagedExistingDir = (dir) =>
  existsSync(dir) && !existsSync(join(dir, MANAGED_FILE)) && !existsSync(join(dir, READY_FILE));

function resolveManagedCacheRoot(preferredRoot, fallbackRoot, log) {
  try {
    mkdirSync(preferredRoot, { recursive: true });
    accessSync(preferredRoot, fsConstants.W_OK);
    return preferredRoot;
  } catch (error) {
    if (!UNWRITABLE_CODES.has(error?.code)) throw error;
    log(
      `complexity: cache directory ${preferredRoot} is not writable (${error.code}); using ${fallbackRoot}`,
    );
    mkdirSync(fallbackRoot, { recursive: true });
    accessSync(fallbackRoot, fsConstants.W_OK);
    return fallbackRoot;
  }
}

function runChecked(command, args, env, timeoutMs) {
  const result = spawnSync(command, args, { encoding: "utf8", env, timeout: timeoutMs });
  if (result.error) return { ok: false, output: result.error.message, signal: null };
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output, signal: result.signal ?? null };
}

function formatVenvError(python, venvDir, output) {
  const hints = [];
  if (/ensurepip|python3[^\s]*-venv|No module named ['"]?venv/i.test(output)) {
    const [major, minor] = python.version.split(".");
    hints.push(
      `On Debian/Ubuntu, install the venv package (for example: sudo apt install python${major}.${minor}-venv).`,
    );
  }
  hints.push(
    "Or point CADENCR_COMPLEXITY_VENV at an existing virtual environment with scripts/complexity/requirements.txt installed.",
  );
  return [
    `Failed to create Python virtual environment at ${venvDir} using ${python.path} (${python.version}).`,
    output ? `Output:\n${output}` : null,
    ...hints,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatPipError(python, requirementsPath, output) {
  return [
    `Failed to install pinned complexity parsers from ${requirementsPath} using ${python.path} (${python.version}).`,
    output ? `Output:\n${output}` : null,
    `Note: first-time setup downloads hash-pinned CPython ${SUPPORTED_PYTHON_RANGE} wheels for macOS or glibc Linux (x64/arm64).`,
    "If you are offline or behind a restricted network, retry once online or set CADENCR_COMPLEXITY_VENV to a prebuilt venv.",
  ]
    .filter(Boolean)
    .join("\n");
}

function writeReadyMarker(venvDir, sha256, python) {
  const marker = join(venvDir, READY_FILE);
  const temporary = join(venvDir, `.ready.${process.pid}.tmp`);
  const payload = JSON.stringify(
    {
      requirementsSha256: sha256,
      pythonVersion: python.version,
      pythonPath: python.path,
      pythonRealpath: tryRealpath(python.path),
    },
    null,
    2,
  );
  writeFileSync(temporary, `${payload}\n`);
  renameSync(temporary, marker);
}

function installVenv(venvDir, python, ctx) {
  const { requirements, env, run, verify, log } = ctx;
  log(
    `complexity: installing pinned parsers into ${venvDir} (one-time per Python/requirements)...`,
  );
  rmSync(venvDir, { recursive: true, force: true });
  try {
    mkdirSync(venvDir, { recursive: true });
    // Mark ownership before spawning venv/pip so Ctrl-C or SIGKILL leaves it recoverable.
    writeFileSync(join(venvDir, MANAGED_FILE), `${process.pid}\n`);
    const created = run(python.path, ["-m", "venv", venvDir], env, VENV_TIMEOUT_MS);
    if (created.signal) {
      throw new SignalInterruptedError(
        created.signal,
        `venv creation interrupted by ${created.signal}`,
      );
    }
    if (!created.ok) throw new Error(formatVenvError(python, venvDir, created.output));
    const venvPython = venvPythonPath(venvDir);
    const installed = run(
      venvPython,
      [
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--only-binary=:all:",
        "--require-hashes",
        "-r",
        requirements.path,
      ],
      env,
      PIP_TIMEOUT_MS,
    );
    if (installed.signal) {
      throw new SignalInterruptedError(
        installed.signal,
        `pip install interrupted by ${installed.signal}`,
      );
    }
    if (!installed.ok) throw new Error(formatPipError(python, requirements.path, installed.output));
    const checked = verify(venvPython, requirements.packages, env);
    if (!checked.ok) {
      throw new Error(
        `Installed complexity venv at ${venvDir} failed verification: ${checked.problem}`,
      );
    }
    writeReadyMarker(venvDir, requirements.sha256, python);
    return venvPython;
  } catch (error) {
    rmSync(venvDir, { recursive: true, force: true });
    throw error;
  }
}

function formatUnmanagedOverrideError(dir, problem) {
  const venvPython = venvPythonPath(dir);
  const setup = isExecutable(venvPython)
    ? `  ${venvPython} -m pip install --only-binary=:all: --require-hashes -r scripts/complexity/requirements.txt`
    : `  python3 -m venv ${dir} && ${venvPython} -m pip install --only-binary=:all: --require-hashes -r scripts/complexity/requirements.txt`;
  return `CADENCR_COMPLEXITY_VENV (${dir}) is not ready: ${problem}.\nInstall the pinned requirements into it with:\n${setup}`;
}

function ensureLockedVenv({ venvDir, refuseUnmanaged, isReady, getPython, ctx }) {
  const lockPath = join(dirname(venvDir), `.lock-${basename(venvDir)}`);
  return withVenvLock(
    lockPath,
    ({ waited }) => {
      if (waited && isReady()) {
        return { python: venvPythonPath(venvDir), venvDir, created: false };
      }
      if (refuseUnmanaged && isUnmanagedExistingDir(venvDir)) {
        const probe = ctx.verify(venvPythonPath(venvDir), ctx.requirements.packages, ctx.env);
        if (probe.ok) return { python: venvPythonPath(venvDir), venvDir, created: false };
        throw new Error(formatUnmanagedOverrideError(venvDir, probe.problem));
      }
      const python = installVenv(venvDir, getPython(), ctx);
      return { python, venvDir, created: true };
    },
    { log: ctx.log },
  );
}

function findWarmManagedVenv(roots, sha256, env) {
  const pathPython = resolvePathPython(env);
  if (!pathPython) return null;
  const suffix = `-${sha256.slice(0, 12)}`;
  for (const root of roots) {
    for (const entry of listDirOrEmpty(root)) {
      if (!entry.startsWith("venv-") || !entry.endsWith(suffix)) continue;
      const dir = join(root, entry);
      const marker = readReadyMarker(dir);
      const venvPython = venvPythonPath(dir);
      if (
        marker?.requirementsSha256 === sha256 &&
        marker?.pythonRealpath === pathPython &&
        isExecutable(venvPython)
      ) {
        return { python: venvPython, venvDir: dir, created: false };
      }
    }
  }
  return null;
}

/**
 * Return `{ python, venvDir, created }` for a verified complexity virtual environment.
 * Reuses a cached venv when valid (offline-safe, zero pre-flight spawns); bootstraps otherwise.
 */
export function ensureComplexityVenv({
  repoRoot,
  env = process.env,
  home = homedir(),
  platform = process.platform,
  log = console.error,
  choosePython = chooseComplexityPython,
  run = runChecked,
  verify = probeVenv,
} = {}) {
  const requirementsPath = join(repoRoot, "scripts/complexity/requirements.txt");
  const requirements = {
    path: requirementsPath,
    ...parsePinnedRequirements(readFileSync(requirementsPath, "utf8")),
  };
  const ctx = { requirements, env, run, verify, log };

  const overrideDir = resolveVenvOverride(repoRoot, env);
  if (overrideDir) {
    const venvPython = venvPythonPath(overrideDir);
    if (isReadyMarkerValid(overrideDir, requirements.sha256) && isExecutable(venvPython)) {
      return { python: venvPython, venvDir: overrideDir, created: false };
    }
    const probe = verify(venvPython, requirements.packages, env);
    if (probe.ok) return { python: venvPython, venvDir: overrideDir, created: false };
    try {
      return ensureLockedVenv({
        venvDir: overrideDir,
        refuseUnmanaged: true,
        isReady: () => verify(venvPython, requirements.packages, env).ok,
        getPython: () => choosePython({ env }),
        ctx,
      });
    } catch (error) {
      if (UNWRITABLE_CODES.has(error?.code) && isUnmanagedExistingDir(overrideDir)) {
        throw new Error(formatUnmanagedOverrideError(overrideDir, probe.problem));
      }
      throw error;
    }
  }

  const preferredRoot = complexityCacheRoot({ env, home, platform });
  const fallbackRoot = join(repoRoot, ".cadencr", "complexity-cache");
  const candidateRoots = [preferredRoot, fallbackRoot];

  if (choosePython === chooseComplexityPython && verify === probeVenv) {
    const warm = findWarmManagedVenv(candidateRoots, requirements.sha256, env);
    if (warm) return warm;
  }

  const python = choosePython({ env });
  for (const root of candidateRoots) {
    const existingDir = managedVenvDir(root, python, requirements.sha256, platform);
    const existingPython = venvPythonPath(existingDir);
    if (
      isReadyMarkerValid(existingDir, requirements.sha256) &&
      isExecutable(existingPython) &&
      (verify === probeVenv || verify(existingPython, requirements.packages, env).ok)
    ) {
      return { python: existingPython, venvDir: existingDir, created: false };
    }
  }

  const cacheRoot = resolveManagedCacheRoot(preferredRoot, fallbackRoot, log);
  const venvDir = managedVenvDir(cacheRoot, python, requirements.sha256, platform);
  const venvPython = venvPythonPath(venvDir);
  return ensureLockedVenv({
    venvDir,
    refuseUnmanaged: false,
    isReady: () =>
      isReadyMarkerValid(venvDir, requirements.sha256) &&
      isExecutable(venvPython) &&
      (verify === probeVenv || verify(venvPython, requirements.packages, env).ok),
    getPython: () => python,
    ctx,
  });
}
