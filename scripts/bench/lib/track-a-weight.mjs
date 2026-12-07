// Track A weight (TESTS.md §2): RAM and CPU at rest (A5, A6), RAM while five
// agents stream (A7), typing lag during those streams (A8), and growth with
// 20 threads (A10). All from the 4 Hz sampler of the app's process tree.
import { openNewThread, sendPrompt, waitComposer } from "./cadencr.mjs";
import { collect } from "./cdp.mjs";
import { makeInput } from "./input.mjs";
import { log } from "./log.mjs";
import { between, cpuPercent, median, percentile, toMb, waitSettled } from "./sampler.mjs";
import { clickThread, reportTime } from "./track-a-speed.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const STREAM_MS = 180_000;

/** A5 and A6 over one 60 s window after the app group settles. */
export async function weighIn({ sampler, windowNote }) {
  const settle = await waitSettled(sampler);
  const from = Date.now();
  await sleep(60_000);
  const window = between(sampler.ticks, from, Date.now());
  return {
    A5: {
      app: toMb(median(window.map((tick) => tick.app))),
      agents: toMb(median(window.map((tick) => tick.agents))),
      "agent-count": median(window.map((tick) => tick.agentCount)),
      total: toMb(median(window.map((tick) => tick.app + tick.agents))),
      settle: settle.settled ? `settled in ${Math.round(settle.ms / 1000)} s` : "did not settle",
    },
    A6: { cpu: cpuPercent(window, "app"), window: windowNote },
  };
}

/** Opens five threads and sends `replay:stream-1..5` 2 s apart; returns the conversations and start time. */
export async function startStreams(session) {
  const threads = [];
  const started = Date.now();
  for (let index = 1; index <= 5; index += 1) {
    const feature = await openNewThread(session.page, session.project.id);
    await sendPrompt(session.page, `replay:stream-${index}`);
    threads.push(feature);
    if (index < 5) await sleep(2_000);
  }
  return { threads, started, spread: Date.now() - started };
}

/** A7: the whole stream window, thread 1 in front. */
export async function fightWeight({ session, sampler }) {
  const streams = await startStreams(session);
  await clickThread(session.page, streams.threads[0].id);
  await sleep(Math.max(0, streams.started + STREAM_MS - Date.now()));
  const window = between(sampler.ticks, streams.started, Date.now());
  const busy = window.filter((tick) => tick.agentCount >= 5);
  const busyMs = busy.length ? busy.at(-1).t - busy[0].t : 0;
  const perAgent = window
    .filter((tick) => tick.agentCount > 0)
    .map((tick) => tick.agents / tick.agentCount);
  return {
    "app-p95": toMb(
      percentile(
        window.map((tick) => tick.app),
        0.95,
      ),
    ),
    "agents-p95": toMb(
      percentile(
        window.map((tick) => tick.agents),
        0.95,
      ),
    ),
    "total-p95": toMb(
      percentile(
        window.map((tick) => tick.app + tick.agents),
        0.95,
      ),
    ),
    "app-peak": toMb(Math.max(...window.map((tick) => tick.appPeak))),
    "per-agent-p95": toMb(percentile(perAgent, 0.95)),
    "agent-count": median(window.map((tick) => tick.agentCount)),
    spread_ms: streams.spread,
    invalid:
      busyMs < 150_000
        ? `5 agents were alive together for ${Math.round(busyMs / 1000)} s (< 150 s)`
        : null,
  };
}

/**
 * Typing lag: `count` probe keys every 250 ms ±20 % into the focused composer;
 * each key's latency is its echo (composer length grew) minus its send time.
 */
export async function typingLag({ session, native, inputMode, count }) {
  const page = session.page;
  await waitComposer(page, 30_000);
  const base = await page.evaluate("(document.activeElement?.textContent || '').length");
  const echoes = collect(page, "echo");
  await page.evaluate("window.__cbenchWatch({ kind: 'echo' })");
  const keys = [];
  const input = makeInput({ mode: inputMode, native, pid: session.pid, page });
  const stop = input.probe({ intervalMs: 250, max: count, onKey: (key) => keys.push(key) });
  await sleep(count * 300 + 2_500);
  await stop();
  const reports = echoes.stop();
  const latencies = [];
  let missed = 0;
  let paint = "raf";
  for (const key of keys.filter((entry) => entry.posted)) {
    const echo = reports.find((report) => report.length >= base + key.k + 1);
    const end = echo ? reportTime(echo, session.clock) : null;
    if (!end || end.t - key.t > 2_000) {
      missed += 1;
      continue;
    }
    if (end.paint === "dom") paint = "dom";
    latencies.push(end.t - key.t);
  }
  await page.evaluate(
    "window.__cbenchWatch({ kind: 'none' }), document.execCommand('selectAll'), document.execCommand('delete'), true",
  );
  return {
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    max: latencies.length ? Math.max(...latencies) : null,
    missed,
    keys: keys.length,
    paint,
  };
}

/** A8: a second 5-stream window, then 60 keys in thread 1's composer. */
export async function typingUnderLoad({ session, native, inputMode }) {
  const streams = await startStreams(session);
  await clickThread(session.page, streams.threads[0].id);
  await sleep(1_500);
  const lag = await typingLag({ session, native, inputMode, count: 60 });
  const ended = Date.now() - streams.started > STREAM_MS;
  log(`A8: ${lag.keys} keys, ${lag.missed} missed`);
  return { ...lag, invalid: ended ? "the streams ended before the 60 keys" : null, streams };
}

/** Waits until the streams started at `started` are over (plus a margin), so the next window starts quiet. */
export async function waitStreamsEnd(started) {
  await sleep(Math.max(0, started + STREAM_MS + 10_000 - Date.now()));
}
