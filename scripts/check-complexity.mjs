// Run scripts/complexity in a cached, hash-pinned Python virtual environment.
//
//   node scripts/check-complexity.mjs                         # check working tree
//   node scripts/check-complexity.mjs --staged --base HEAD    # what pre-commit runs
//   node scripts/check-complexity.mjs --with-tests            # also run analyzer tests
//   node scripts/check-complexity.mjs --tighten               # retire unused allowances
//   node scripts/check-complexity.mjs --inventory             # print metrics without failing
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SignalInterruptedError, ensureComplexityVenv } from "./complexity-venv.mjs";
import { checkEnv, withHookGitEnv } from "./git-hook-env.mjs";
import { exitStatus } from "./captured-process.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = dirname(dirname(scriptPath));

export const USAGE =
  "usage: node scripts/check-complexity.mjs [--staged] [--base <ref>] [--quiet] [--with-tests] [--tighten | --inventory] [--json <path>]";

export class UsageError extends Error {}

/** Parse CLI arguments for scripts/check-complexity.mjs. Pure. */
export function parseComplexityArgs(argv) {
  const options = {
    mode: "check",
    staged: false,
    base: null,
    quiet: false,
    withTests: false,
    json: null,
    help: false,
  };
  let mode = null;
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw === "--") continue;
    if (raw === "--help" || raw === "-h") {
      options.help = true;
      continue;
    }
    const eq = raw.indexOf("=");
    const flag = eq === -1 ? raw : raw.slice(0, eq);
    const inlineValue = eq === -1 ? null : raw.slice(eq + 1);
    if (flag === "--staged" && inlineValue === null) options.staged = true;
    else if (flag === "--quiet" && inlineValue === null) options.quiet = true;
    else if (flag === "--with-tests" && inlineValue === null) options.withTests = true;
    else if (
      (flag === "--check" || flag === "--tighten" || flag === "--inventory") &&
      inlineValue === null
    ) {
      const nextMode = flag.slice(2);
      if (mode && mode !== nextMode) {
        throw new UsageError(`conflicting mode flags: --${mode} and ${flag}\n${USAGE}`);
      }
      mode = nextMode;
    } else if (flag === "--base" || flag === "--json") {
      const value = inlineValue !== null ? inlineValue : argv[index + 1];
      if (!value || (inlineValue === null && value.startsWith("-"))) {
        throw new UsageError(`${flag} requires a value\n${USAGE}`);
      }
      options[flag.slice(2)] = value;
      if (inlineValue === null) index += 1;
    } else {
      throw new UsageError(`unknown argument: ${raw}\n${USAGE}`);
    }
  }
  options.mode = mode ?? "check";
  if (options.help) return options;
  if (options.base && options.mode !== "check") {
    throw new UsageError(
      `--base requires check mode (cannot combine with --${options.mode})\n${USAGE}`,
    );
  }
  if (options.staged && options.mode === "tighten") {
    throw new UsageError(`--staged cannot be used with --tighten\n${USAGE}`);
  }
  return options;
}

/** Build the argv passed to `python scripts/complexity ...`. Pure. */
export function complexityPythonArgs(options, callerCwd = process.cwd()) {
  const args = ["scripts/complexity"];
  if (options.mode === "check") args.push("--check");
  else if (options.mode === "tighten") args.push("--tighten");
  if (options.staged) args.push("--staged");
  if (options.base) args.push("--base", options.base);
  if (options.quiet) args.push("--quiet");
  if (options.json) args.push("--json", resolve(callerCwd, options.json));
  return args;
}

function spawnPython(python, args, { cwd, env }) {
  const result = spawnSync(python, args, { cwd, env, stdio: "inherit" });
  if (result.error) throw result.error;
  return exitStatus(result);
}

/**
 * Ensure the complexity venv is ready, optionally run scripts/complexity's own
 * unit tests (with GIT_* stripped), and execute scripts/complexity (preserving
 * GIT_INDEX_FILE/GIT_DIR while dropping GIT_PREFIX).
 */
export function runComplexityCheck(
  options,
  {
    repoRoot = defaultRepoRoot,
    callerCwd = process.cwd(),
    env = process.env,
    log = console.error,
    ensureVenv = ensureComplexityVenv,
    exec = spawnPython,
  } = {},
) {
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const cleanEnv = checkEnv(env);
  const { python } = ensureVenv({ repoRoot, env: cleanEnv, log });

  if (options.withTests) {
    const testStatus = exec(python, ["-m", "unittest", "discover", "-s", "scripts/complexity"], {
      cwd: repoRoot,
      env: cleanEnv,
    });
    if (testStatus !== 0) return testStatus;
  }

  return exec(python, complexityPythonArgs(options, callerCwd), {
    cwd: repoRoot,
    env: withHookGitEnv(cleanEnv, env),
  });
}

function main(argv) {
  const options = parseComplexityArgs(argv);
  return runComplexityCheck(options);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof SignalInterruptedError) {
      console.error(`complexity: ${error.message}`);
      process.exitCode = exitStatus({ status: null, signal: error.signal });
    } else {
      console.error(`complexity: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = error instanceof UsageError ? 2 : 1;
    }
  }
}
