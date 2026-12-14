// Race-safe PID file lock for serializing complexity venv setup across parallel worktrees.
// Uses a short-lived `.reclaim` mutex before unlinking any dead-PID lock so a late reader
// can never delete another live process's newly acquired lock.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const LOCK_POLL_MS = 200;
const DEFAULT_LOCK_TIMEOUT_MS = 180_000;
const RECLAIM_STALE_MS = 5_000;
const SLEEP_STATE = new Int32Array(new SharedArrayBuffer(4));

const sleepMs = (ms) => Atomics.wait(SLEEP_STATE, 0, 0, ms);

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readLockState(lockPath) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      const pid = Number(readFileSync(lockPath, "utf8").trim());
      if (pid > 0) return { state: "pid", pid };
    } catch (error) {
      if (error?.code === "ENOENT") return { state: "gone" };
      throw error;
    }
    sleepMs(20);
  }
  return { state: "empty" };
}

function tryReclaimStaleLock(lockPath, isAlive) {
  const reclaimPath = `${lockPath}.reclaim`;
  try {
    writeFileSync(reclaimPath, String(process.pid), { flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    try {
      const stats = statSync(reclaimPath);
      const pid = Number(readFileSync(reclaimPath, "utf8").trim());
      if (Date.now() - stats.mtimeMs > RECLAIM_STALE_MS && (!pid || !isAlive(pid))) {
        rmSync(reclaimPath, { force: true });
      }
    } catch (reclaimError) {
      if (reclaimError?.code !== "ENOENT") throw reclaimError;
    }
    return;
  }
  try {
    const current = readLockState(lockPath);
    if (current.state === "empty" || (current.state === "pid" && !isAlive(current.pid))) {
      rmSync(lockPath, { force: true });
    }
  } finally {
    rmSync(reclaimPath, { force: true });
  }
}

/** Acquire `lockPath`, run `fn({ waited })`, and release the lock. */
export function withVenvLock(
  lockPath,
  fn,
  { log = console.error, timeoutMs = DEFAULT_LOCK_TIMEOUT_MS, isAlive = pidAlive } = {},
) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  let waited = false;
  for (;;) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    const lock = readLockState(lockPath);
    if (lock.state === "gone") {
      waited = true;
      continue;
    }
    if (lock.state === "empty" || !isAlive(lock.pid)) {
      tryReclaimStaleLock(lockPath, isAlive);
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for complexity venv lock ${lockPath} held by pid ${lock.pid}.`,
      );
    }
    if (!announced) {
      log(`complexity: waiting for pid ${lock.pid} to finish setting up the Python environment...`);
      announced = true;
    }
    waited = true;
    sleepMs(Math.min(LOCK_POLL_MS, Math.max(1, deadline - Date.now())));
  }
  try {
    return fn({ waited });
  } finally {
    rmSync(lockPath, { force: true });
  }
}
