// Runs the recorded test binaries several at a time and reports them one by one.
import { startCaptured } from "../captured-process.mjs";

const PASSED_TEST = /^test .+ \.\.\. (ok|ignored.*)$/;
const TEST_RESULT = /^test result: .*?(\d+) passed; (\d+) failed; (\d+) ignored;/;
// libtest names a test that has run for a minute: the only trace of a hang while output is held.
const SLOW_TEST = /^test .+ has been running for over /;

/**
 * How many binaries run at once. The host's own lasts as long as all the others
 * together, so a few lanes beside it are enough; more only adds load.
 */
export function defaultLanes(testThreads) {
  return Math.max(2, Math.min(6, Math.floor(testThreads / 2)));
}

/** Test counts from every `test result:` line of `output`. Pure. */
export function countTests(output) {
  const total = { passed: 0, failed: 0, ignored: 0 };
  for (const line of output.split("\n")) {
    const match = line.match(TEST_RESULT);
    if (!match) continue;
    total.passed += Number(match[1]);
    total.failed += Number(match[2]);
    total.ignored += Number(match[3]);
  }
  return total;
}

/** `output` without the tests that passed. Pure. */
export function withoutPassedTests(output) {
  return output
    .split("\n")
    .filter((line) => !PASSED_TEST.test(line))
    .join("\n")
    .trim();
}

async function runOne(binary, { live, log, running }) {
  const { child, done } = startCaptured(binary.command, {
    cwd: binary.cwd,
    env: binary.env,
    onLine: (line) => {
      if (live || SLOW_TEST.test(line)) log(`[${binary.name}] ${line}`);
    },
  });
  running.set(child, binary.name);
  const { status, signal, seconds, output } = await done;
  running.delete(child);
  return { ...binary, status: status ?? signal, seconds, output, ...countTests(output) };
}

function describe({ name, status, seconds, passed, failed }) {
  const time = `${seconds.toFixed(1)} s`;
  if (status === 0) return `  ok      ${name}: ${passed} passed (${time})`;
  // An abort or a kill leaves no result line, so no count to show.
  const what = failed > 0 ? `${failed} failed, ${passed} passed` : `exit ${status}`;
  return `  FAILED  ${name}: ${what} (${time})`;
}

/**
 * Runs `binaries` in order, `lanes` at a time, and never stops at a failure: one
 * run names every broken test. `running` maps each live child to its name, for
 * the caller's signal handler. Resolves to one result per binary.
 */
export async function runBinaries(
  binaries,
  { lanes, live = false, running = new Map(), log = console.log },
) {
  const queue = [...binaries];
  const results = [];
  const lane = async () => {
    for (let binary = queue.shift(); binary; binary = queue.shift()) {
      const result = await runOne(binary, { live, log, running });
      results.push(result);
      if (result.status !== 0 || result.passed > 0) log(describe(result));
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));
  return results;
}

/** Prints what failed, how to rerun it, then the totals. Returns the exit code. */
export function report(results, { live, seconds, log = console.log }) {
  const failures = results.filter(({ status }) => status !== 0);
  for (const { name, output, rerun } of failures) {
    log(`\n---- ${name} ----`);
    // A live run has already printed it.
    if (!live) log(withoutPassedTests(output));
    log(`rerun with:\n  ${rerun}`);
  }
  const sum = (key) => results.reduce((total, result) => total + result[key], 0);
  const failed = failures.length > 0 ? `, ${failures.length} binaries FAILED` : "";
  log(
    `\nRust tests: ${sum("passed")} passed, ${sum("failed")} failed, ${sum("ignored")} ignored ` +
      `in ${results.length} binaries, ${seconds.toFixed(0)} s${failed}`,
  );
  return failures.length > 0 ? 1 : 0;
}
