import assert from "node:assert/strict";
import { test } from "node:test";
import { installProbe } from "./lib/cdp.mjs";
import { usageOf } from "./lib/proxy.mjs";
import { flatten, leaders } from "./lib/report.mjs";
import { selectTests } from "./lib/run.mjs";
import { median, percentile } from "./lib/sampler.mjs";
import { phase } from "./lib/cadencr-a.mjs";
import { longThreadEnd, repeatValid } from "./lib/track-a-speed.mjs";

test("selectTests: --tests wins over --tracks", () => {
  assert.deepEqual(selectTests({ tracks: "A,B", tests: "A4, B1" }), ["A4", "B1"]);
  assert.deepEqual(selectTests({ tracks: "B" }), ["B1", "B2", "B3"]);
  assert.ok(selectTests({ tracks: "a" }).includes("A11"));
});

test("longThreadEnd: a thread shown by a style change ends when it is drawn", () => {
  // The DOM was last changed before the click, the thread is drawn at 120.
  assert.equal(longThreadEnd(40, 120), 120);
  // Content that keeps changing after it is drawn still ends the time.
  assert.equal(longThreadEnd(300, 120), 300);
  assert.equal(longThreadEnd(null, 120), 120);
  assert.equal(longThreadEnd(80, null), 80);
  assert.equal(longThreadEnd(null, null), null);
});

test("median and percentile", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(percentile([10, 20, 30, 40], 0.5), 20);
});

test("usageOf reads usage from an SSE stream", () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":3,"cache_read_input_tokens":100}}}',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}',
  ].join("\n\n");
  const parsed = usageOf("text/event-stream", sse);
  assert.equal(parsed.model, "claude-opus-5-5");
  assert.equal(parsed.stopReason, "end_turn");
  assert.equal(parsed.usage.output_tokens, 7);
  assert.equal(parsed.usage.cache_read_input_tokens, 100);
});

const block = (result) => ({ result, load_before: {}, load_after: {} });

test("flatten keeps the medians of valid repetitions only", () => {
  const rep = (total) => ({
    "fresh-input": 1,
    "cache-write": 2,
    "cache-read": total,
    output: 3,
    "side-tokens": 4,
    usd: 0.1,
    invalid: null,
  });
  const { app, bare } = flatten({
    app: {
      A: block({
        A1: [{ s: 1 }, { s: 3 }, { invalid: "x" }],
        A4: [{ total: 300, "before-request": 100, "on-screen": 200 }],
        A5: { app: 400, agents: 0, total: 400 },
      }),
      A10: block({ "rest-20": 430, "lag-p95-20": 50 }),
      B: block({ B1: [rep(10), { ...rep(1000), invalid: "drift" }] }),
    },
    bare: { A1: block([0.5, 0.7]), A5: { error: "failed" } },
  });
  assert.equal(app["A1/cold"], 2);
  assert.equal(app["A4/before-request"], 100);
  assert.equal(app["A10/mb-per-thread"], 2);
  assert.equal(app["B1/total"], 20);
  assert.equal(app["B1/reps"], "1/2");
  assert.equal(bare["A1/cold"], 0.6);
  assert.equal(bare["A5/total"], undefined);
});

test("leaders skip the Bare CLI and sum B totals", () => {
  const parts = (n) => ({
    "B1/fresh-input": { m: n },
    "B1/cache-write": { m: n },
    "B1/cache-read": { m: n },
    "B1/output": { m: n },
    "B1/side-tokens": { m: n },
  });
  const best = leaders({
    apps: {
      "bare-cli": { tests: { "A1/cold": { m: 0.1 }, ...parts(1) } },
      one: { tests: { "A1/cold": { m: 2 }, ...parts(10) } },
      two: { tests: { "A1/cold": { m: 1.5 }, ...parts(20) } },
    },
  });
  assert.deepEqual(best["A1/cold"], { m: 1.5, app: "two" });
  assert.deepEqual(best["B1/total"], { m: 50, app: "one" });
});

/** A CDP page double: records the methods sent; the binding exists once `Runtime.enable` came first. */
function fakePage({ bindingAppears }) {
  const sent = [];
  return {
    sent,
    send: async (method) => sent.push(method),
    evaluate: async (expression) => {
      if (expression !== "typeof window.__cbench") return undefined;
      return bindingAppears(sent) ? "function" : "undefined";
    },
  };
}

test("installProbe enables Runtime before adding the binding", async () => {
  const page = fakePage({
    bindingAppears: (sent) => sent.indexOf("Runtime.enable") < sent.indexOf("Runtime.addBinding"),
  });
  await installProbe(page);
  assert.deepEqual(page.sent.slice(0, 2), ["Runtime.enable", "Runtime.addBinding"]);
});

test("installProbe fails when the page has no binding", async () => {
  const page = fakePage({ bindingAppears: () => false });
  await assert.rejects(installProbe(page), /__cbench binding is missing/);
});

test("repeatValid re-runs invalid and failed runs until enough are valid", async () => {
  const plan = [{ invalid: "missed" }, { ms: 1 }, "throw", { ms: 2 }, { ms: 3 }];
  const results = await repeatValid({
    runs: 2,
    maxAttempts: 5,
    once: async ({ attempt }) => {
      if (plan[attempt] === "throw") throw new Error("no text report");
      return plan[attempt];
    },
  });
  assert.deepEqual(results, [
    { invalid: "missed" },
    { ms: 1 },
    { invalid: "no text report" },
    { ms: 2 },
  ]);
});

test("repeatValid stops at maxAttempts", async () => {
  const results = await repeatValid({
    runs: 3,
    maxAttempts: 2,
    once: async () => ({ invalid: "x" }),
  });
  assert.equal(results.length, 2);
});

test("phase keeps a failure under its tests and lets the next phase run", async () => {
  const out = { A3: [{ ms: 1 }] };
  await phase(out, ["A3", "A4"], async () => {
    throw new Error("page gone");
  });
  await phase(out, ["A7"], async () => ({ A7: { "app-p95": 1 } }));
  assert.deepEqual(out, { A3: [{ ms: 1 }], A4: { error: "page gone" }, A7: { "app-p95": 1 } });
});

test("repeatValid gives up after two throws in a row", async () => {
  let calls = 0;
  const results = await repeatValid({
    runs: 3,
    maxAttempts: 9,
    once: async () => {
      calls += 1;
      throw new Error("page gone");
    },
  });
  assert.equal(calls, 2);
  assert.equal(results.length, 2);
});
