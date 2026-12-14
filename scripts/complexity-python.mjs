// Requirements parsing, CPython 3.10-3.14 discovery, and platform cache paths
// for scripts/complexity. Reuses scripts/python-requirement.mjs and node-requirement.mjs.
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { satisfiesRange } from "./node-requirement.mjs";
import { findPython, probePython, pythonCandidates } from "./python-requirement.mjs";

export const SUPPORTED_PYTHON_RANGE = "3.10-3.14";
const SUPPORTED_PYTHON_SEMVER = ">=3.10 <3.15";
const COMPLEXITY_PYTHON_FIX =
  `install CPython ${SUPPORTED_PYTHON_RANGE} (Homebrew \`python@3.14\`, your distribution's ` +
  "python3.1x package, uv or pyenv); the hook searches python3 on PATH, versioned python3.1x on " +
  "PATH, and the usual Homebrew, pyenv, uv and /usr locations without changing your PATH";

const normalizePkgName = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");
const firstLine = (value) => String(value ?? "").split("\n")[0];

/** Parse pinned `name==version --hash=sha256:...` entries and hash the raw requirements file. */
export function parsePinnedRequirements(text) {
  const joined = text.replace(/\\\r?\n/g, " ");
  const packages = {};
  for (const rawLine of joined.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)==([^\s\\]+)(.*)$/);
    if (!match) {
      throw new Error(
        `Unpinned or malformed requirement in scripts/complexity/requirements.txt: ${line}`,
      );
    }
    const [, name, version, rest] = match;
    if (!/--hash=sha256:[0-9a-f]{64}\b/.test(rest)) {
      throw new Error(`Requirement ${name}==${version} is missing a pinned sha256 hash`);
    }
    packages[normalizePkgName(name)] = version;
  }
  if (Object.keys(packages).length === 0) {
    throw new Error("scripts/complexity/requirements.txt contains no requirements");
  }
  const sha256 = createHash("sha256").update(text).digest("hex");
  return { packages, sha256 };
}

/** Platform cache root for complexity venvs (macOS: ~/.cadencr/cache, Linux: XDG cache). */
export function complexityCacheRoot({
  env = process.env,
  home = homedir(),
  platform = process.platform,
} = {}) {
  if (platform === "darwin") return join(home, ".cadencr", "cache", "complexity");
  const xdgCache = env.XDG_CACHE_HOME?.trim();
  const base = xdgCache && isAbsolute(xdgCache) ? xdgCache : join(home, ".cache");
  return join(base, "cadencr", "complexity");
}

/** Stable directory tag for a probed Python interpreter's wheel ABI. */
export function pythonCacheTag(python, platform = process.platform) {
  const [major, minor] = python.version.split(".");
  const impl = (python.implementation || "cpython").toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  const abi = (python.abiflags || "").toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  const machine = (python.machine || process.arch).toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  return `${impl}${major}.${minor}${abi}-${platform}-${machine}`;
}

export const managedVenvDir = (cacheRoot, python, requirementsHash, platform = process.platform) =>
  join(cacheRoot, `venv-${pythonCacheTag(python, platform)}-${requirementsHash.slice(0, 12)}`);

export const resolveVenvOverride = (repoRoot, env = process.env) => {
  const override = env.CADENCR_COMPLEXITY_VENV?.trim();
  return override ? resolve(repoRoot, override) : null;
};

export const venvPythonPath = (venvDir) => join(venvDir, "bin", "python");

/** Whether `version` ("3.14.5") has pinned CPython wheels in scripts/complexity/requirements.txt. */
export const isSupportedComplexityPython = (version) =>
  satisfiesRange(version, SUPPORTED_PYTHON_SEMVER);

/** Why `python` cannot run scripts/complexity, or null when it can. Pure. */
export function complexityPythonProblem(python, name = "python3") {
  if (python.version === null) return `${name} not runnable: ${firstLine(python.problem)}`;
  if (python.implementation && python.implementation.toLowerCase() !== "cpython") {
    return `${name} is ${python.implementation} ${python.version} (pinned wheels require CPython ${SUPPORTED_PYTHON_RANGE})`;
  }
  if (!isSupportedComplexityPython(python.version)) {
    return (
      `${name} ${python.version} at ${python.path} is outside CPython ${SUPPORTED_PYTHON_RANGE} ` +
      "(pinned wheels in scripts/complexity/requirements.txt)"
    );
  }
  return null;
}

/** Resolve the real path of `python3` on `env.PATH` without spawning a subprocess, or null. */
export function resolvePathPython(env = process.env) {
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, "python3");
    try {
      accessSync(candidate, fsConstants.X_OK);
      return realpathSync(candidate);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "EACCES" || error?.code === "ENOTDIR") {
        continue;
      }
      throw error;
    }
  }
  return null;
}

/** Safe realpath that falls back to the input path when missing (for mocked paths in tests). */
export function tryRealpath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return path;
    throw error;
  }
}

/**
 * Pick the first compatible CPython 3.10-3.14 interpreter without eagerly scanning
 * PATH/well-known directories when `python3` already qualifies.
 */
export function chooseComplexityPython({
  env = process.env,
  probe = probePython,
  candidates = null,
  home = homedir(),
  platform = process.platform,
  listDir,
} = {}) {
  const seenRealpaths = new Set();
  const dedupedProbe = (command) => {
    if (command !== "python3") {
      const real = tryRealpath(command);
      if (seenRealpaths.has(real)) {
        return { version: null, problem: "already probed" };
      }
    }
    const probed = probe(command, env);
    if (probed.path) seenRealpaths.add(tryRealpath(probed.path));
    return probed;
  };

  if (candidates === null) {
    const onPath = dedupedProbe("python3");
    const onPathProblem = complexityPythonProblem(onPath, "python3");
    if (onPathProblem === null) return { ...onPath, command: "python3" };
    const fallback = pythonCandidates({
      env,
      home,
      platform,
      ...(listDir ? { listDir } : {}),
      minVersion: "3.10",
    }).filter((candidate) => candidate !== "python3");
    const { python, tried } = findPython({
      candidates: fallback,
      probe: dedupedProbe,
      problemOf: complexityPythonProblem,
    });
    if (python) return python;
    const allTried = [onPathProblem, ...tried];
    throw new Error(
      `no CPython ${SUPPORTED_PYTHON_RANGE} found for scripts/complexity. Found: ${allTried.join("; ")}. ` +
        `Fix: ${COMPLEXITY_PYTHON_FIX}.`,
    );
  }

  const { python, tried } = findPython({
    candidates,
    probe: dedupedProbe,
    problemOf: complexityPythonProblem,
  });
  if (python) return python;
  const seen = tried.length > 0 ? ` Found: ${tried.join("; ")}.` : "";
  throw new Error(
    `no CPython ${SUPPORTED_PYTHON_RANGE} found for scripts/complexity.${seen} ` +
      `Fix: ${COMPLEXITY_PYTHON_FIX}.`,
  );
}
