// Track A for CadencR, in ADEMark's order on one seeded app: launches (A1,
// A2), then one relaunch sampled from its start for rest (A5, A6), new thread
// (A3), first word (A4), streams (A7, A8) and the long thread (A11). A10 runs
// in its own session with 20 seeded threads.
import { mkdirSync } from "node:fs";
import {
  endSession,
  newSession,
  openNewThread,
  prepareSession,
  quitSession,
  startSession,
  waitNoActiveWork,
} from "./cadencr.mjs";
import { chooseInput } from "./input.mjs";
import { log } from "./log.mjs";
import { startProxy } from "./proxy.mjs";
import { startReplay } from "./replay.mjs";
import { agentMatcher, startSampler } from "./sampler.mjs";
import {
  clickThread,
  firstWord,
  launchToReady,
  longThread,
  newThreadToReady,
  repeatValid,
  seedTurn,
} from "./track-a-speed.mjs";
import {
  fightWeight,
  typingLag,
  typingUnderLoad,
  waitStreamsEnd,
  weighIn,
  startStreams,
} from "./track-a-weight.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The last word of the seed answer ("... the repository is unchanged."): the turn has streamed to its end.
export const SEED_MARKER = "unchanged";
const wants = (tests, ...names) => names.some((name) => tests.includes(name));

/** The replay server, the logging proxy in front of it, and the agent's environment for them. */
export async function replayStack({ ademarkDir, dir, token }) {
  mkdirSync(dir, { recursive: true });
  const replay = await startReplay({ ademarkDir, dir });
  const proxy = await startProxy({ dir, mode: "replay", upstream: replay.url });
  return {
    dir,
    replay,
    proxy,
    envExtra: {
      CLAUDE_CODE_OAUTH_TOKEN: token,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.port}`,
    },
    stop: async () => {
      await proxy.stop();
      await replay.stop();
    },
  };
}

/** Seeds `count` finished threads with `replay:seed`; returns their ids. */
export async function seedThreads(session, count) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const feature = await openNewThread(session.page, session.project.id);
    await seedTurn(session.page, "replay:seed", SEED_MARKER);
    ids.push(feature.id);
  }
  await sleep(2_000);
  return ids;
}

/** A1 (after a 10 s quiet wait, no purge) and A2 (right after a normal quit), `runs` each. */
async function launches({ native, build, session, inputMode, tests, runs }) {
  const out = { A1: [], A2: [] };
  for (const test of ["A1", "A2"].filter((name) => tests.includes(name))) {
    for (let run = 0; run < runs; run += 1) {
      await sleep(test === "A1" ? 10_000 : 2_000);
      log(`${test} run ${run + 1}/${runs}`);
      try {
        out[test].push(await launchToReady({ native, build, session, inputMode }));
      } catch (error) {
        out[test].push({ invalid: error.message });
      }
      await sleep(2_000);
      const quit = await quitSession({ native, build, session });
      if (!quit.clean) throw new Error(`quit failed: ${quit.left.join(", ")}`);
    }
  }
  return out;
}

/** Relaunches untimed and starts the sampler at the launch. */
async function relaunchSampled({ native, build, session, claudeBinary }) {
  await startSession({ native, build, session });
  const sampler = startSampler({
    native,
    root: session.root,
    appPath: build.appPath,
    isAgent: agentMatcher(claudeBinary),
  });
  await prepareSession(session);
  return sampler;
}

// A run that misses its end is re-run, as ADEMark does, up to this many extra attempts.
const EXTRA_ATTEMPTS = 4;

/** A3 then A4, `runs` valid each (invalid runs re-run), on the seeded app. */
async function threadTimings({ native, session, stack, inputMode, tests, runs, seeded }) {
  const out = {};
  const maxAttempts = runs + EXTRA_ATTEMPTS;
  const onInvalid = (test) => (result, attempt) =>
    log(`${test} attempt ${attempt + 1} invalid: ${result.invalid}`);
  if (tests.includes("A3")) {
    out.A3 = await repeatValid({
      runs,
      maxAttempts,
      onInvalid: onInvalid("A3"),
      once: async ({ attempt }) => {
        await clickThread(session.page, seeded[attempt % seeded.length]);
        await sleep(1_500);
        log(`A3 attempt ${attempt + 1}`);
        const result = await newThreadToReady({ native, session, inputMode });
        // Untimed: the new thread gets its answer too; a failed seed does not undo the time,
        // but the next attempt waits for its turn to end.
        if (result.ms !== undefined) {
          await seedTurn(session.page, "replay:seed", SEED_MARKER).catch(async (error) => {
            result.seed_error = error.message;
            log(`A3 seed after attempt ${attempt + 1} failed: ${error.message}`);
            await waitNoActiveWork(session.page, 60_000);
          });
        }
        return result;
      },
    });
  }
  if (tests.includes("A4")) {
    out.A4 = await repeatValid({
      runs,
      maxAttempts,
      onInvalid: onInvalid("A4"),
      once: ({ attempt }) => {
        log(`A4 attempt ${attempt + 1}`);
        return firstWord({ native, session, proxy: stack.proxy, inputMode, dir: stack.dir });
      },
    });
  }
  return out;
}

/** A11: builds a short and the long thread through the app, then opens and switches to the long one. */
async function longThreadTest({ session, runs }) {
  // A short thread of its own, seeded now: by A11 the first seeded threads have left the sidebar's recent rows.
  const short = await openNewThread(session.page, session.project.id);
  await seedTurn(session.page, "replay:seed", SEED_MARKER);
  const long = await openNewThread(session.page, session.project.id);
  log("A11: building the 2,000-message thread");
  const started = Date.now();
  await seedTurn(session.page, "replay:long-2000", "LONGTHREAD-END", 30 * 60_000);
  const built = Date.now() - started;
  await sleep(5_000);
  const times = await longThread({ session, shortId: short.id, longId: long.id, runs });
  return { ...times, build_ms: built };
}

/**
 * Runs one group of tests and merges its result into `out`. A failure is kept
 * under each of its tests (`{ error }`) and the later groups still run: one
 * missed end must not cost the whole block.
 */
export async function phase(out, names, fn) {
  try {
    Object.assign(out, await fn());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`${names.join(", ")} failed: ${message}`);
    for (const name of names) out[name] ??= { error: message };
  }
}

/**
 * A7 then A8 on five streams, each kept in `out` as soon as it is measured.
 * Whatever fails, the streams it started run to their end before the next test.
 */
async function streamTests({ out, session, sampler, native, inputMode, tests }) {
  await sleep(5_000);
  let started = Date.now();
  try {
    out.A7 = await fightWeight({ session, sampler });
    await sleep(10_000);
    if (tests.includes("A8")) {
      started = Date.now();
      const { streams, ...lag } = await typingUnderLoad({ session, native, inputMode });
      out.A8 = lag;
      started = streams.started;
    }
  } finally {
    await waitStreamsEnd(started);
  }
  return {};
}

/** Track A on the bench app: `{ input, A1, A2, A3, A4, A5, A6, A7, A8, A11 }`. */
export async function appTrackA({
  root,
  native,
  build,
  ademark,
  tests,
  dir,
  token,
  claudeBinary,
  runs,
}) {
  const stack = await replayStack({ ademarkDir: ademark.dir, dir, token });
  const session = newSession({ root, ademark, name: "cadencr-A", envExtra: stack.envExtra });
  const out = {};
  const chosen = (...names) => names.filter((name) => tests.includes(name));
  let sampler = null;
  try {
    await startSession({ native, build, session });
    await prepareSession(session, { seed: true, native });
    out.window = session.window;
    out.input = await chooseInput(native, session.pid);
    const inputMode = out.input.mode;
    log(`input: ${inputMode}${out.input.why ? ` (${out.input.why})` : ""}`);
    const seeded = await seedThreads(session, 5);
    await quitSession({ native, build, session });
    if (wants(tests, "A1", "A2")) {
      await phase(out, chosen("A1", "A2"), () =>
        launches({ native, build, session, inputMode, tests, runs }).catch(async (error) => {
          await endSession({ native, build, session });
          throw error;
        }),
      );
    }
    sampler = await relaunchSampled({ native, build, session, claudeBinary });
    if (wants(tests, "A5", "A6"))
      await phase(out, chosen("A5", "A6"), () =>
        weighIn({ sampler, windowNote: out.input.why ?? "front" }),
      );
    await phase(out, chosen("A3", "A4"), () =>
      threadTimings({ native, session, stack, inputMode, tests, runs, seeded }),
    );
    if (wants(tests, "A7", "A8"))
      await phase(out, chosen("A7", "A8"), () =>
        streamTests({ out, session, sampler, native, inputMode, tests }),
      );
    if (tests.includes("A11"))
      await phase(out, ["A11"], async () => ({
        A11: await longThreadTest({ session, runs: Math.min(runs, 5) }),
      }));
  } finally {
    await sampler?.stop();
    await endSession({ native, build, session });
    await stack.stop();
  }
  return out;
}

/** A10: 20 seeded threads, rest median after a relaunch, then lag with 5 streams. */
export async function appScale({ root, native, build, ademark, dir, token, claudeBinary }) {
  const stack = await replayStack({ ademarkDir: ademark.dir, dir, token });
  const session = newSession({ root, ademark, name: "cadencr-A10", envExtra: stack.envExtra });
  let sampler = null;
  try {
    await startSession({ native, build, session });
    await prepareSession(session, { seed: true, native });
    const input = await chooseInput(native, session.pid);
    await seedThreads(session, 20);
    await quitSession({ native, build, session });
    sampler = await relaunchSampled({ native, build, session, claudeBinary });
    const rest = await weighIn({ sampler, windowNote: input.why ?? "front" });
    const streams = await startStreams(session);
    await clickThread(session.page, streams.threads[0].id);
    await sleep(1_500);
    const lag = await typingLag({ session, native, inputMode: input.mode, count: 30 });
    await waitStreamsEnd(streams.started);
    return { "rest-20": rest.A5.app, settle: rest.A5.settle, "lag-p95-20": lag.p95, lag, input };
  } finally {
    await sampler?.stop();
    await endSession({ native, build, session });
    await stack.stop();
  }
}
