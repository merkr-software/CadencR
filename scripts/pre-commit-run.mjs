// Runs a pre-commit plan: its lanes side by side, the steps of a lane in order.
// The first failure stops everything.
import { availableParallelism } from "node:os";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { exitStatus, startCaptured, STOP_SIGNALS } from "./captured-process.mjs";
import { checkEnv, withHookGitEnv } from "./git-hook-env.mjs";
import { checkKey, inputsId, openPassedChecks, snapshot } from "./passed-checks.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const PROGRESS_MS = 30_000;
// Time a stopped step gets to end its own children before it is killed.
const STOP_GRACE_MS = 5000;
const STOP_POLL_MS = 50;

export function formatCommand(command) {
  return command
    .map((arg) => (/^[\w@%+=:,./*-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`))
    .join(" ");
}

/** How many lanes run at once: each keeps several CPUs busy. */
export function defaultLaneCount(cpus = availableParallelism()) {
  return Math.max(1, Math.min(4, Math.floor(cpus / 3)));
}

/** Steps grouped by lane, in plan order. Pure. */
export function planLanes(steps) {
  const lanes = new Map();
  for (const step of steps) {
    const lane = step.lane ?? "main";
    if (!lanes.has(lane)) lanes.set(lane, []);
    lanes.get(lane).push(step);
  }
  return [...lanes.values()];
}

/**
 * What is left to run of `step`: null when it already passed on these inputs. A
 * step that traces `files` only traces those that have not. Every key in `keys`
 * may be recorded once the command passes and its inputs still have this `id`.
 */
export function remainingWork(step, files, record) {
  const { command, inputs, files: traced } = step;
  if (!inputs) return { command, keys: [] };
  const id = inputsId(files, inputs);
  const base = traced ? command.slice(0, -traced.length) : command;
  const commands = traced ? traced.map((file) => [...base, file]) : [command];
  const missing = commands
    .map((single) => ({ single, key: checkKey(id, single) }))
    .filter(({ key }) => !record.has(key));
  if (missing.length === 0) return null;
  return {
    command: traced ? [...base, ...missing.map(({ single }) => single.at(-1))] : command,
    keys: missing.map(({ key }) => key),
    id,
  };
}

/** Signals every process of the group `pgid`; signal 0 only asks. Whether one was left to receive it. */
function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    // macOS says EPERM, not ESRCH, for a group whose last process has ended but
    // has not been reaped. The steps run as this user, so it means nothing else.
    if (error.code === "ESRCH" || error.code === "EPERM") return false;
    throw error;
  }
}

/**
 * Ends the process groups `pgids`, and resolves once they are empty. Whatever is
 * left after the grace period is killed: a step's own leader often ends first,
 * and leaves behind a child that takes longer.
 */
async function endGroups(pgids, signal) {
  let left = pgids.filter((pgid) => signalGroup(pgid, signal));
  const deadline = performance.now() + STOP_GRACE_MS;
  while (left.length > 0 && performance.now() < deadline) {
    await sleep(STOP_POLL_MS);
    left = left.filter((pgid) => signalGroup(pgid, 0));
  }
  for (const pgid of left) signalGroup(pgid, "SIGKILL");
}

class PlanRun {
  running = new Map();
  passed = 0;
  /** Set once: the failed step, the signal that interrupts the run, or an `error` of ours. */
  stopped = null;
  /** Settles once the processes of the steps that were stopped are gone. */
  ended = Promise.resolve();

  constructor({ env, hookEnv, cwd, log, record, steps }) {
    Object.assign(this, { env, hookEnv, cwd, log, record });
    this.files = steps.some(({ inputs }) => inputs) ? snapshot(cwd) : new Map();
  }

  /** Stops the running steps, and `failed`, whose own children may still run. */
  stop(reason, { signal = "SIGTERM", failed } = {}) {
    if (this.stopped) return;
    this.stopped = reason;
    // A command that could not start has no pid.
    const pgids = [failed, ...this.running.keys()].map((child) => child?.pid).filter(Boolean);
    this.ended = endGroups(pgids, signal);
  }

  /** Records the pass, unless a file the step reads changed while it ran. */
  recordPass(step, { keys, id }) {
    if (keys.length === 0) return;
    try {
      if (inputsId(snapshot(this.cwd), step.inputs) !== id) return;
      for (const key of keys) this.record.add(key, step.label);
    } catch (error) {
      // The check did pass: it will only run again next time.
      this.log(`  note: could not remember that ${step.label} passed: ${error.message}`);
    }
  }

  async runStep(step) {
    const work = remainingWork(step, this.files, this.record);
    if (!work) {
      this.passed += 1;
      this.log(`  same    ${step.label}: passed before on the same files`);
      return;
    }
    const { child, done } = startCaptured(work.command, {
      cwd: this.cwd,
      env: step.preserveGitIndex ? withHookGitEnv(this.env, this.hookEnv) : this.env,
      detached: true,
    });
    this.running.set(child, step.label);
    const result = await done;
    this.running.delete(child);
    if (this.stopped) return;
    const time = `${result.seconds.toFixed(1)} s`;
    if (result.status === 0) {
      this.passed += 1;
      this.log(`  ok      ${step.label} (${time})`);
      this.recordPass(step, work);
    } else {
      this.log(`  FAILED  ${step.label} (${time})`);
      const others = [...this.running.values()];
      this.stop({ ...step, ...result, command: work.command, others }, { failed: child });
    }
  }

  async runLanes(lanes, count) {
    const queue = [...lanes];
    const work = async () => {
      for (let lane = queue.shift(); lane; lane = queue.shift()) {
        for (const step of lane) {
          if (this.stopped) return;
          try {
            await this.runStep(step);
          } catch (error) {
            this.stop({ error });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(count, queue.length) }, work));
  }
}

/** `output` without the lines node:test and vitest print for a test that passed. Pure. */
function withoutPassedTests(output) {
  return output
    .split("\n")
    .filter((line) => !/^\s*[✔✓] /.test(line))
    .join("\n")
    .trimEnd();
}

function reportFailure({ label, command, status, signal, output, others }, log) {
  log(`\n---- ${label} ----\n${withoutPassedTests(output)}`);
  log(`\npre-commit: "${label}" failed (exit ${status ?? signal}).`);
  log(`rerun with:\n  ${formatCommand(command)}`);
  if (others.length > 0) log(`stopped before the end: ${others.join(", ")}`);
  log("see the whole plan with: node scripts/pre-commit.mjs --dry-run");
}

/** Runs `plan` and returns its exit status: 0, the failed step's, or 128 + a signal's number. */
export async function runPlan(plan, options = {}) {
  const { env = checkEnv(process.env), hookEnv = {}, cwd = repoRoot, log = console.log } = options;
  const { lanes = defaultLaneCount(), record = openPassedChecks(cwd, { fresh: plan.fresh }) } =
    options;
  const started = performance.now();
  const run = new PlanRun({ env, hookEnv, cwd, log, record, steps: plan.steps });
  // The steps lead their own process groups: Ctrl-C, or closing the terminal, reaches
  // this process alone.
  const interrupt = (signal) => run.stop({ signal }, { signal });
  for (const signal of STOP_SIGNALS) process.on(signal, interrupt);
  const seconds = () => Math.round((performance.now() - started) / 1000);
  const progress = setInterval(() => {
    log(`  ... ${seconds()} s, running: ${[...run.running.values()].join(", ")}`);
  }, PROGRESS_MS);
  try {
    await run.runLanes(planLanes(plan.steps), lanes);
    await run.ended;
  } finally {
    clearInterval(progress);
    for (const signal of STOP_SIGNALS) process.off(signal, interrupt);
  }
  if (!run.stopped) {
    log(`\npre-commit: ${run.passed} check(s) passed in ${seconds()} s.`);
    return 0;
  }
  if (run.stopped.error) throw run.stopped.error;
  if (run.stopped.label) reportFailure(run.stopped, log);
  else log(`\npre-commit: interrupted by ${run.stopped.signal}.`);
  return exitStatus({ status: null, ...run.stopped });
}
