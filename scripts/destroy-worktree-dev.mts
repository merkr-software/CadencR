// `pnpm dev:destroy-worktree [--dry-run]`: the counterpart of
// `pnpm dev:configure-worktree`, meant as a project's worktree destroy commands.
// CadencR runs them inside a linked worktree just before it removes it; they
// release what developing in that checkout left OUTSIDE it, since everything
// inside (node_modules, target/, .env, the dev database) goes with the folder:
//   - isolated QA runs started from it (`pnpm qa:up`), stopped and purged;
//   - processes running its code: dev stack, tests, builds, its CodeGraph daemon;
//   - CodeGraph's daemon registry entry for it;
//   - its Electron dev profile (`CADENCR_DEV_USER_DATA_SUFFIX`);
//   - the Docker volumes `scripts/linux-container.sh` labelled with it;
//   - Claude Code scratchpads of sessions that ran in it (transcripts are kept).
// Running it twice is harmless: a retried destroy step runs it again.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import {
  claudeScratchDirs,
  codegraphEntries,
  electronDevProfile,
  isCode,
  message,
  ownedQaRuns,
  processesToStop,
  qaRunsUnder,
} from "./destroy-worktree-dev/targets.mts";
import { DESKTOP_ENV, readEnvFile } from "./dev-env.mjs";
import { gitCheckout, listGitWorktrees, runGit } from "./git-worktrees.mts";
import { down } from "./isolated-qa/down.mjs";
import {
  ancestorPids,
  readProcessTable,
  signalRows,
  waitForExit,
} from "./isolated-qa/processes.mjs";
import { runsRoot } from "./isolated-qa/run.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const STOP_PASSES = 2;
// What isolated QA run processes carry on their command line (`<run>/bin/…`, `--user-data-dir=<run>/…`).
const QA_RUN_PROCESS = /\/bin\/cadencr-service|--user-data-dir=/;

export interface DestroyOptions {
  /** The worktree, canonical. */
  root: string;
  /** Other spellings of `root` (symlinked paths) that commands may carry. */
  aliases?: string[];
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  uid?: number;
  /** The Docker CLI to call (tests point it at a missing command). */
  docker?: string;
  /** Where shared QA runs live; default `CADENCR_QA_ROOT` and `$TMPDIR/cadencr-qa` (tests use their own). */
  qaRoots?: string[];
  log?: (line: string) => void;
}

interface Context {
  roots: string[];
  /** The repository's other checkouts (main included), whose belongings are never taken. */
  others: string[];
  dryRun: boolean;
  log: (line: string) => void;
  remove: (path: string) => void;
  step: (name: string, run: () => Promise<void> | void) => Promise<void>;
}

/** Each source scanned on its own: one unreadable folder does not hold back the others' runs. */
async function releaseQaRuns(ctx: Context, qaRoots: (() => string)[], scratchDirs: string[]) {
  const skip = (dir: string, reason: string) => ctx.log(`skip ${dir}: ${reason}`);
  const sources = [
    ...qaRoots.map((where, index) => ({ name: `QA root ${index + 1}`, where, scratch: false })),
    ...scratchDirs.map((dir) => ({ name: dir, where: () => dir, scratch: true })),
  ];
  for (const { name, where, scratch } of sources) {
    await ctx.step(`QA runs in ${name}`, async () => {
      // Resolved inside the step: a bad CADENCR_QA_ROOT holds back only its own source.
      const dir = where();
      const found = qaRunsUnder(dir, { deep: scratch });
      const owned = scratch
        ? ownedQaRuns([], found, ctx.roots, skip)
        : ownedQaRuns(found, [], ctx.roots, skip);
      for (const runDir of owned) {
        await ctx.step(`QA run ${runDir}`, async () => {
          ctx.log(`qa:down --purge ${runDir}`);
          if (!ctx.dryRun) await down({ target: runDir, purge: true });
        });
      }
    });
  }
}

/** SIGTERM, then SIGKILL; a second pass catches what the first one's processes spawned while stopping. */
async function stopProcesses(ctx: Context) {
  for (let pass = 0; pass < STOP_PASSES; pass += 1) {
    const rows = processesToStop(readProcessTable(), ctx.roots);
    if (rows.length === 0) return;
    for (const row of rows) ctx.log(`stop ${row.pid} ${row.command.slice(0, 120)}`);
    if (ctx.dryRun) return;
    signalRows(rows, "SIGTERM");
    const stubborn = await waitForExit(rows, 5_000);
    signalRows(stubborn, "SIGKILL");
    const remaining = await waitForExit(stubborn, 5_000);
    if (remaining.length > 0) {
      throw new Error(`survived SIGKILL: ${remaining.map((row) => row.pid).join(", ")}`);
    }
  }
  const late = processesToStop(readProcessTable(), ctx.roots);
  if (late.length > 0) throw new Error(`still starting: ${late.map((row) => row.pid).join(", ")}`);
}

function removeDockerVolumes(ctx: Context, docker: string) {
  // Not installed, or installed with its daemon stopped: nothing can hold a volume.
  const probe = spawnSync(docker, ["version"], { stdio: "ignore", timeout: 15_000 });
  if (isCode(probe.error, "ENOENT")) return ctx.log("docker not installed: no volume to check");
  if (probe.error) throw new Error(`docker version: ${probe.error.message}`);
  if (probe.status !== 0) return ctx.log("docker daemon not running: no volume to check");
  const volumes = ctx.roots.flatMap((root) => {
    const filter = `label=cadencr.checkout=${root}`;
    const ls = spawnSync(docker, ["volume", "ls", "-q", "--filter", filter], {
      encoding: "utf8",
      timeout: 15_000,
    });
    if (ls.status !== 0) throw new Error(`docker volume ls: ${ls.stderr?.trim() || ls.error}`);
    return ls.stdout.split("\n").filter(Boolean);
  });
  if (volumes.length === 0) return;
  ctx.log(`docker volume rm ${volumes.join(" ")}`);
  if (ctx.dryRun) return;
  const rm = spawnSync(docker, ["volume", "rm", ...volumes], { encoding: "utf8", timeout: 60_000 });
  if (rm.status !== 0) throw new Error(`docker volume rm: ${rm.stderr?.trim() || rm.error}`);
}

/** Scratch dirs of `roots` that no other checkout's path also encodes to (`a-b`, `a_b` and `a.b` do). */
function ownScratchDirs(ctx: Context, uid: number): string[] {
  const theirs = new Set(claudeScratchDirs(ctx.others, uid));
  return claudeScratchDirs(ctx.roots, uid).filter((dir) => {
    if (!theirs.has(dir)) return true;
    ctx.log(`skip ${dir}: another checkout of this repository has the same scratchpad`);
    return false;
  });
}

/** A scratchpad still holding a QA run, or its processes, keeps it: they would outlive their state. */
function removeScratchDirs(ctx: Context, scratchDirs: string[]) {
  for (const dir of scratchDirs.filter((scratch) => existsSync(scratch))) {
    if (!ctx.dryRun) {
      const runs = qaRunsUnder(dir, { deep: true });
      if (runs.length > 0)
        throw new Error(`kept ${dir}: it still holds QA runs ${runs.join(", ")}`);
      const table = readProcessTable();
      const self = ancestorPids(table);
      const users = table.filter(
        (row) =>
          !self.has(row.pid) && row.command.includes(`${dir}/`) && QA_RUN_PROCESS.test(row.command),
      );
      if (users.length > 0) {
        const pids = users.map((row) => row.pid).join(", ");
        throw new Error(`kept ${dir}: processes ${pids} still use it`);
      }
    }
    ctx.remove(dir);
  }
}

/** The worktree's Electron dev profile, unless another checkout of the repository names the same one. */
function removeElectronProfile(ctx: Context, options: DestroyOptions, home: string) {
  const { env = process.env, platform = process.platform } = options;
  const profileOf = (suffix: string | undefined) =>
    electronDevProfile(suffix, { platform, env, home });
  const profile = profileOf(readEnvFile(options.root, DESKTOP_ENV)?.CADENCR_DEV_USER_DATA_SUFFIX);
  if (!profile || !existsSync(profile)) return;
  for (const other of ctx.others) {
    // Read-only: another checkout's `.env` is not ours to normalize (readEnvFile chmods it).
    let suffix: string | undefined;
    try {
      suffix = parseEnv(
        readFileSync(join(other, DESKTOP_ENV), "utf8"),
      ).CADENCR_DEV_USER_DATA_SUFFIX;
    } catch (error) {
      if (isCode(error, "ENOENT")) continue;
      return ctx.log(`skip ${profile}: cannot tell whether ${other} uses it (${message(error)})`);
    }
    if (profileOf(suffix) === profile) {
      return ctx.log(`skip ${profile}: ${other} uses the same Electron dev profile`);
    }
  }
  ctx.remove(profile);
}

/** Release everything listed in the header; returns the problems met (empty when all went). */
export async function destroyWorktreeDev(options: DestroyOptions): Promise<string[]> {
  const { root, dryRun = false, env = process.env, home = homedir() } = options;
  if (!gitCheckout(root).linkedWorktree) {
    throw new Error(
      `${root} is the main checkout: dev:destroy-worktree only runs in a linked worktree`,
    );
  }
  const log =
    options.log ?? ((line: string) => console.log(`${dryRun ? "[dry-run] " : ""}${line}`));
  const problems: string[] = [];
  const roots = [...new Set([root, ...(options.aliases ?? [])])];
  const ctx: Context = {
    roots,
    others: listGitWorktrees(root)
      .map((checkout) => (existsSync(checkout) ? realpathSync(checkout) : resolve(checkout)))
      .filter((checkout) => !roots.includes(checkout)),
    dryRun,
    log,
    remove: (path) => {
      log(`remove ${path}`);
      if (!dryRun) rmSync(path, { recursive: true, force: true });
    },
    step: async (name, run) => {
      try {
        await run();
      } catch (error) {
        problems.push(`${name}: ${message(error)}`);
      }
    },
  };
  const scratchDirs = ownScratchDirs(ctx, options.uid ?? process.getuid?.() ?? 0);
  const skip = (path: string, reason: string) => log(`skip ${path}: ${reason}`);

  // CADENCR_QA_ROOT adds to the default root: runs started without it live there.
  const qaRoots = options.qaRoots?.map((dir) => () => dir) ?? [
    () => runsRoot(env, tmpdir()),
    () => runsRoot({}, tmpdir()),
  ];
  await ctx.step("QA runs", () => releaseQaRuns(ctx, qaRoots, scratchDirs));
  await ctx.step("processes", () => stopProcesses(ctx));
  await ctx.step("CodeGraph", () => codegraphEntries(home, ctx.roots, skip).forEach(ctx.remove));
  await ctx.step("Electron dev profile", () => removeElectronProfile(ctx, options, home));
  await ctx.step("Linux container volumes", () =>
    removeDockerVolumes(ctx, options.docker ?? "docker"),
  );
  await ctx.step("Claude scratchpads", () => removeScratchDirs(ctx, scratchDirs));
  return problems;
}

/**
 * The checkout the command runs in, not the one holding this script: a worktree
 * created before the script existed can run the main checkout's copy with
 * `node <main checkout>/scripts/destroy-worktree-dev.mts`. Also the spellings of
 * it the caller's shell used (pnpm's INIT_CWD, PWD).
 */
function checkoutRoots(): { root: string; aliases: string[] } {
  // Not INIT_CWD to locate it: a parent started by pnpm elsewhere may pass it down.
  const root = realpathSync(runGit(process.cwd(), ["rev-parse", "--show-toplevel"]).trim());
  const aliases = [process.env.INIT_CWD, process.env.PWD]
    .filter((path): path is string => Boolean(path) && existsSync(path!))
    .map((path) => resolve(path))
    .filter((path) => realpathSync(path) === root);
  return { root, aliases };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean", default: false } } });
  const dryRun = values["dry-run"] ?? false;
  const problems = await destroyWorktreeDev({ ...checkoutRoots(), dryRun });
  if (problems.length > 0) {
    throw new Error(`worktree cleanup incomplete:\n- ${problems.join("\n- ")}`);
  }
  console.log(`${dryRun ? "[dry-run] " : ""}worktree cleanup done`);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
