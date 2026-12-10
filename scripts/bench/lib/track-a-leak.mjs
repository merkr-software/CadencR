// A12 Leak (TESTS.md §2 A12): RAM growth of the app group while it works.
// ADEMark reads it passively from the Track C sampler (real API, 3 to 30 min);
// here the work is replayed for a set time (60 min by default): batches of
// five streams in new threads, the user switching between them, then a
// follow-up turn in one of the seeded threads. The 4 Hz sampler splits
// the app by process; the renderer's JS heap, DOM counters and visibility are
// read every 5 min, the app is read at rest before and after the window (and
// after the end snapshot's GC), and a heap snapshot is written before and after.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { SEED_MARKER, replayStack, seedThreads } from "./cadencr-a.mjs";
import {
  endSession,
  isThreadRoute,
  newSession,
  openThreadRoute,
  prepareSession,
  quitSession,
  startSession,
  waitNoActiveWork,
} from "./cadencr.mjs";
import { keepRendererVisible, rendererMemory, takeHeapSnapshot } from "./inspect.mjs";
import {
  ROLES,
  checkpointTable,
  drift,
  makeRoleOf,
  restOf,
  samplesCsv,
  seriesOf,
} from "./leak.mjs";
import { log } from "./log.mjs";
import { freePort } from "./replay.mjs";
import { agentMatcher, between, startSampler, waitSettled } from "./sampler.mjs";
import { clickThread, seedTurn } from "./track-a-speed.mjs";
import { STREAM_MS, startStreams, waitStreamsEnd } from "./track-a-weight.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const ADEMARK_WINDOW_MIN = 30;
// Five streams take the app from rest to its working set in about 15 min. Past that, what still grows is
// drift plus state that scales with the threads the work keeps creating (5 per batch).
export const STEADY_FROM_MIN = 15;
// A step failing this many times in a row means the work stopped: the window is invalid.
const MAX_FAILURES_IN_A_ROW = 3;
const CHECKPOINT_MS = 5 * 60_000;
const SWITCH_MS = 15_000;

const routeOf = (page) => page.evaluate("location.hash");
const now = () => new Date().toISOString();

/**
 * Shows a thread like a user (its sidebar row). The recent rows reorder as
 * threads work, so a click can land on a neighbour: the route is checked and
 * set directly when the click missed.
 */
async function showThread(session, featureId, errors) {
  const page = session.page;
  try {
    await clickThread(page, featureId, 5_000);
    await sleep(300);
  } catch (error) {
    errors.push({ at: now(), step: "click", error: error.message });
  }
  if (isThreadRoute(await routeOf(page), featureId)) return;
  errors.push({ at: now(), step: "click", error: `missed ${featureId}` });
  await openThreadRoute(page, session.project.id, featureId);
  const deadline = Date.now() + 5_000;
  while (!isThreadRoute(await routeOf(page), featureId)) {
    if (Date.now() > deadline) throw new Error(`could not open thread ${featureId}`);
    await sleep(100);
  }
}

/** Five streams in new threads, the user switching between them every 15 s until they end. */
async function streamBatch(session, errors) {
  const streams = await startStreams(session);
  const ids = streams.threads.map((thread) => thread.id);
  for (let k = 0; Date.now() < streams.started + STREAM_MS; k += 1) {
    await showThread(session, ids[k % ids.length], errors);
    await sleep(SWITCH_MS);
  }
  await waitStreamsEnd(streams.started);
  return ids.length;
}

/**
 * Runs batches until `until`, each followed by a follow-up turn in one of the
 * `seeded` threads: the replay server answers a thread after its first prompt,
 * so a follow-up in a stream thread would replay the whole stream again. A
 * failed step is recorded and the next batch starts once the app is idle; the
 * work stops after `MAX_FAILURES_IN_A_ROW`. A batch started just before
 * `until` runs past it: the load stays on until the window closes.
 */
async function workload(session, seeded, until) {
  const out = { batches: 0, threads: 0, followUps: 0, errors: [], stopped: null };
  let failures = 0;
  while (Date.now() < until && !out.stopped) {
    try {
      out.threads += await streamBatch(session, out.errors);
      out.batches += 1;
      await showThread(session, seeded[out.batches % seeded.length], out.errors);
      await sleep(1_000);
      await seedTurn(session.page, "replay:seed", SEED_MARKER);
      out.followUps += 1;
      failures = 0;
    } catch (error) {
      failures += 1;
      out.errors.push({ at: now(), step: "batch", error: error.message });
      log(`A12 batch ${out.batches}: ${error.message}`);
      const busy = await waitNoActiveWork(session.page, STREAM_MS);
      if (busy.length) out.errors.push({ at: now(), step: "idle", error: `${busy.length} busy` });
      if (failures >= MAX_FAILURES_IN_A_ROW) out.stopped = `${failures} failures in a row`;
    }
  }
  return out;
}

/** Reads the renderer every 5 min from `from` until `stop()`; logs the app sum beside it. */
function checkpoints(session, sampler, from) {
  const rows = [];
  let stopped = false;
  const read = async () => {
    const minute = Math.round((Date.now() - from) / 60_000);
    try {
      rows.push({ minute, ...(await rendererMemory(session.page)) });
    } catch (error) {
      rows.push({ minute, error: error.message });
    }
    const tick = sampler.ticks.findLast((entry) => !entry.error);
    const mb = (bytes) => Math.round((bytes ?? 0) / 1024 / 1024);
    log(
      `A12 ${minute} min: app ${mb(tick?.app)} MB, renderer ${mb(tick?.roles?.renderer)} MB, ` +
        `JS heap ${Math.round(rows.at(-1).heapUsedMb ?? -1)} MB, ${rows.at(-1).visibility ?? rows.at(-1).error}`,
    );
  };
  const loop = (async () => {
    for (let next = from; !stopped; next += CHECKPOINT_MS) {
      while (!stopped && Date.now() < next) await sleep(1_000);
      if (!stopped) await read();
    }
  })();
  return {
    rows,
    stop: async () => {
      stopped = true;
      await loop;
      return rows;
    },
  };
}

/**
 * The A12 values of a window's ticks: ADEMark's slope (first 30 min, from the
 * start of the work, so it holds the climb to the working set), the whole
 * window, the steady part after `STEADY_FROM_MIN`, and each role over that
 * steady part (the whole window when it is under twice that).
 */
export function leakResult(ticks, minutes) {
  const series = seriesOf(ticks);
  const rolesFrom = minutes >= 2 * STEADY_FROM_MIN ? STEADY_FROM_MIN : 0;
  const roles = Object.fromEntries(
    [...ROLES, "agents"].map((role) => [role, drift(series[role], minutes, rolesFrom)]),
  );
  return {
    A12: drift(series.app, Math.min(ADEMARK_WINDOW_MIN, minutes)),
    whole: drift(series.app, minutes),
    steady: drift(series.app, minutes, STEADY_FROM_MIN),
    roles,
    rolesFrom,
    table: checkpointTable(series, CHECKPOINT_MS),
  };
}

/** Seeds the session's first run with five finished threads and quits; returns their ids. */
async function seedAndQuit({ native, build, session }) {
  await startSession({ native, build, session });
  await prepareSession(session, { seed: true, native });
  const seeded = await seedThreads(session, 5);
  const quit = await quitSession({ native, build, session });
  if (!quit.clean) throw new Error(`quit after seeding failed: ${quit.left.join(", ")}`);
  return seeded;
}

/** Waits for the app to rest again after the window and reads it, before the snapshot's GC. */
async function restAgain(session, sampler) {
  const busy = await waitNoActiveWork(session.page, STREAM_MS);
  const settle = await waitSettled(sampler, { capMs: 300_000 });
  const rest = restOf(between(sampler.ticks, Date.now() - 60_000, Date.now()));
  return { rest, settle, busy: busy.length };
}

/** Why the window does not count, or null. */
function invalidity(work, renderer) {
  const hidden = renderer.filter((row) => row.visibility && row.visibility !== "visible");
  if (hidden.length) return `the page was ${hidden[0].visibility} at ${hidden[0].minute} min`;
  if (work.stopped) return `the work stopped: ${work.stopped}`;
  return null;
}

/**
 * A12 on the bench app: a seeded app relaunched with the main inspector on
 * (to keep the window visible), sampled from launch, then `minutes` of
 * replayed work once it settles.
 */
export async function appLeak({ root, native, build, ademark, dir, token, claudeBinary, minutes }) {
  const stack = await replayStack({ ademarkDir: ademark.dir, dir, token });
  const session = newSession({ root, ademark, name: "cadencr-A12", envExtra: stack.envExtra });
  let sampler = null;
  let reads = null;
  try {
    const seeded = await seedAndQuit({ native, build, session });
    const inspectPort = await freePort();
    session.extraArgs = [`--inspect=127.0.0.1:${inspectPort}`];
    await startSession({ native, build, session });
    sampler = startSampler({
      native,
      root: session.root,
      appPath: build.appPath,
      isAgent: agentMatcher(claudeBinary),
      roleOf: makeRoleOf({ rootPid: session.pid }),
    });
    await prepareSession(session);
    const visible = await keepRendererVisible(inspectPort);
    const page = session.page;
    const snapshots = {
      start: await takeHeapSnapshot(page, path.join(dir, "renderer-start.heapsnapshot")),
    };
    const afterGcStart = await rendererMemory(page);
    const settle = await waitSettled(sampler, { capMs: 300_000 });
    // The probe keeps Runtime enabled, so V8 keeps console messages: start the window without them.
    await page.send("Runtime.discardConsoleEntries");
    const from = Date.now();
    const restBefore = restOf(between(sampler.ticks, from - 60_000, from));
    log(`A12: window of ${minutes} min starts (${settle.settled ? "settled" : "did not settle"})`);
    reads = checkpoints(session, sampler, from);
    const work = await workload(session, seeded, from + minutes * 60_000);
    const renderer = await reads.stop();
    const ticks = between(sampler.ticks, from, from + minutes * 60_000);
    writeFileSync(path.join(dir, "a12-samples.csv"), samplesCsv(ticks, from));
    const after = await restAgain(session, sampler);
    log(
      `A12: at rest ${Math.round(restBefore.app)} MB before, ${Math.round(after.rest.app)} MB after`,
    );
    snapshots.end = await takeHeapSnapshot(page, path.join(dir, "renderer-end.heapsnapshot"));
    // The snapshot collected the renderer's garbage: what is left at rest is what the work kept.
    await sleep(10_000);
    const afterGc = restOf(between(sampler.ticks, Date.now() - 10_000, Date.now()));
    return {
      ...leakResult(ticks, minutes),
      minutes,
      settle,
      rest: {
        before: restBefore,
        after: after.rest,
        afterGc,
        settleAfter: after.settle,
        busy: after.busy,
      },
      visible,
      renderer,
      afterGc: { start: afterGcStart, end: await rendererMemory(page) },
      snapshots,
      work,
      samples: "a12-samples.csv",
      invalid: invalidity(work, renderer),
    };
  } finally {
    await reads?.stop();
    await sampler?.stop();
    await endSession({ native, build, session });
    await stack.stop();
  }
}
