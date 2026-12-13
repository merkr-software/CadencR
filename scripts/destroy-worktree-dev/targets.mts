// What `pnpm dev:destroy-worktree` looks for: which processes run a checkout's
// code, and where its Electron profile, Claude scratchpads, CodeGraph entry and
// isolated QA runs live. Reads only; ../destroy-worktree-dev.mts acts on them.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectDescendantPids } from "../dev-cleanup.mjs";
import { ancestorPids } from "../isolated-qa/processes.mjs";
import { readState, RUN_MARKER, STATE_FILE } from "../isolated-qa/run.mjs";

// Interpreters whose first non-flag argument is the program they run.
const INTERPRETER = /^(node|bun|deno|python[\d.]*|ruby|perl|sh|bash|zsh|dash)$/;
// Deep enough for `<session>/scratchpad/<dir>/<dir>/<run>/state.json`; the
// destroy script's check for QA run processes covers a run nested deeper still.
const RUN_SEARCH_DEPTH = "8";

export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  startedAt: string;
  command: string;
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const isCode = (error: unknown, code: string) =>
  (error as NodeJS.ErrnoException | null)?.code === code;
/**
 * Whether `command` runs code of the checkout at `root`: an executable under it,
 * an interpreter whose program is under it (`node <root>/node_modules/...`), or a
 * CodeGraph daemon serving it. A shell, editor or agent that merely works on
 * files there does not.
 */
export function runsCodeOf(command: string, root: string): boolean {
  if (command.startsWith(`${root}/`)) return true;
  const served = command.indexOf(`--path ${root}`);
  if (command.includes("codegraph") && served >= 0) {
    const next = command[served + `--path ${root}`.length];
    if (next === undefined || next === " " || next === "/") return true;
  }
  const [argv0 = "", ...args] = command.split(/\s+/);
  if (!INTERPRETER.test(basename(argv0))) return false;
  return args.find((arg) => !arg.startsWith("-"))?.startsWith(`${root}/`) ?? false;
}

/**
 * Processes running `roots`' code and their descendants, except this command's
 * ancestors: an ancestor running the code (this worktree's dev service, say) is
 * spared, and so is its other offspring unless it runs the code itself.
 */
export function processesToStop(table: ProcessRow[], roots: string[], selfPid = process.pid) {
  const ancestors = ancestorPids(table, selfPid);
  const pids = new Set<number>();
  for (const row of table) {
    if (ancestors.has(row.pid) || pids.has(row.pid)) continue;
    if (!roots.some((root) => runsCodeOf(row.command, root))) continue;
    for (const pid of collectDescendantPids(table, row.pid)) pids.add(pid);
  }
  for (const pid of ancestors) pids.delete(pid);
  return table.filter((row) => pids.has(row.pid));
}

/** Where Electron keeps the dev profile: mirrors `devUserDataPath` in packages/desktop/electron/main/dev-user-data.ts. */
export function electronDevProfile(
  suffix: string | undefined,
  { platform, env, home }: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string },
): string | null {
  const safe = (suffix ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Without a suffix the profile is the shared `desktop-dev`: never this worktree's.
  if (!safe) return null;
  const appData =
    platform === "darwin"
      ? join(home, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || join(home, ".config");
  return join(appData, "@cadencr", `desktop-dev-${safe}`);
}

/** Claude Code's per-project temp dirs: `/tmp/claude-<uid>/<cwd, every non-alphanumeric as ->`. */
export function claudeScratchDirs(roots: string[], uid: number): string[] {
  return roots.map((root) => join("/tmp", `claude-${uid}`, root.replace(/[^A-Za-z0-9]/g, "-")));
}

/**
 * CodeGraph daemon registry files (`~/.codegraph/daemons/*.json`) that name one
 * of `roots`. An unreadable file belongs to no one we know: reported, kept.
 */
export function codegraphEntries(
  home: string,
  roots: string[],
  skip: (file: string, reason: string) => void,
): string[] {
  const dir = join(home, ".codegraph", "daemons");
  if (!existsSync(dir)) return [];
  const owned: string[] = [];
  for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".json"))) {
    const file = join(dir, name);
    try {
      const entry = JSON.parse(readFileSync(file, "utf8")) as { root?: unknown } | null;
      if (typeof entry?.root === "string" && roots.includes(entry.root)) owned.push(file);
    } catch (error) {
      skip(file, message(error));
    }
  }
  return owned;
}

/** A run's canonical directory (runs record it: macOS's `/tmp` is `/private/tmp`), or null once gone. */
function canonicalRun(dir: string): string | null {
  try {
    const state = JSON.parse(readFileSync(join(dir, STATE_FILE), "utf8")) as { marker?: unknown };
    return state?.marker === RUN_MARKER ? realpathSync(dir) : null;
  } catch (error) {
    if (isCode(error, "ENOENT") || isCode(error, "ENOTDIR") || error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}

/** Isolated QA run directories under `dir`: its entries, or anything down to RUN_SEARCH_DEPTH. */
export function qaRunsUnder(dir: string, { deep }: { deep: boolean }): string[] {
  if (!existsSync(dir)) return [];
  let dirs = readdirSync(dir).map((name) => join(dir, name));
  if (deep) {
    const found = spawnSync("find", [dir, "-maxdepth", RUN_SEARCH_DEPTH, "-name", STATE_FILE], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (found.error) throw found.error;
    if (found.status !== 0) throw new Error(`find ${dir}: ${found.stderr.trim()}`);
    dirs = found.stdout.split("\n").filter(Boolean).map(dirname);
  }
  return [...new Set(dirs.map(canonicalRun).filter((run): run is string => run !== null))];
}

/**
 * The runs to stop: those of the QA root started from one of `roots`, and every
 * run inside the scratchpads, which go with the worktree whoever started them.
 * A run whose state does not check out is reported through `skip`, never removed.
 */
export function ownedQaRuns(
  shared: string[],
  scratch: string[],
  roots: string[],
  skip: (dir: string, reason: string) => void,
): string[] {
  const owned: string[] = [];
  for (const dir of new Set([...shared, ...scratch])) {
    try {
      const state = readState(dir);
      if (scratch.includes(dir) || roots.includes(state.repoRoot)) owned.push(dir);
    } catch (error) {
      skip(dir, message(error));
    }
  }
  return owned;
}
