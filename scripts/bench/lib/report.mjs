// report.md for one run: each measured test next to ADEMark v2's leader (the
// best published app other than the Bare CLI) and next to the Bare CLI, both
// published and measured here, so a slower or faster machine shows as a ratio.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { publishedResults } from "./ademark.mjs";
import { median } from "./sampler.mjs";

const BARE = "bare-cli";
// Test key, unit, and how it was taken here when that differs from ADEMark.
const ROWS = [
  ["A1/cold", "s", "no purge before launch; ready = probe in the DOM + 2 frames, not OCR"],
  ["A2/relaunch", "s", "ready = probe in the DOM + 2 frames, not OCR"],
  ["A3/default-mode", "ms", "ready = probe in the DOM + 2 frames, not OCR"],
  ["A4/total", "ms", "end = a new LEDGERMARK visible in the DOM + 2 frames"],
  ["A4/before-request", "ms", ""],
  ["A4/on-screen", "ms", ""],
  ["A5/app", "MB", ""],
  ["A5/total", "MB", ""],
  ["A6/front", "%", "window state as recorded in `input`"],
  ["A7/total-p95", "MB", ""],
  ["A8/p95", "ms", "echo = composer text grew in the DOM + 2 frames"],
  ["A10/mb-per-thread", "MB", "(rest with 20 threads - A5 with 5) / 15"],
  ["A10/lag-p95-20", "ms", ""],
  ["A11/open", "ms", "end = later of the last DOM change and LONGTHREAD-END drawn"],
  ["A11/switch", "ms", "end = later of the last DOM change and LONGTHREAD-END drawn"],
  ["A12/slope", "MB/h", "first 30 min of replayed streams, not Track C; ADEMark ranks no leader"],
  ["A12/slope-whole", "MB/h", "the whole replayed window"],
  [
    "A12/slope-steady",
    "MB/h",
    "from minute 15 to the end, once five streams reached their working set",
  ],
  ["A12/rest-delta", "MB", "app at rest after the window minus before it"],
  ["B1/total", "tokens", "fresh + cache write + cache read + output + side"],
  ["B1/usd", "$", ""],
  ["B2/tools", "tokens", "count_tokens per segment, else chars / 4"],
  ["B3/total", "tokens", ""],
  ["B3/usd", "$", ""],
];
const TOKEN_PARTS = ["fresh-input", "cache-write", "cache-read", "output", "side-tokens"];

const valid = (items) =>
  Array.isArray(items) ? items.filter((item) => item && !item.invalid) : [];
const med = (values) => {
  const numbers = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  return numbers.length ? median(numbers) : null;
};
const resultOf = (block) => (block && !block.error ? block.result : null);

function tokenMetrics(out, test, reps) {
  const sound = valid(reps);
  for (const part of [...TOKEN_PARTS, "usd"])
    out[`${test}/${part}`] = med(sound.map((rep) => rep[part]));
  out[`${test}/total`] = med(
    sound.map((rep) => TOKEN_PARTS.reduce((sum, part) => sum + (rep[part] ?? 0), 0)),
  );
  out[`${test}/reps`] = `${sound.length}/${reps?.length ?? 0}`;
}

function speedMetrics(out, a) {
  out["A1/cold"] = med(valid(a.A1).map((run) => run.s));
  out["A2/relaunch"] = med(valid(a.A2).map((run) => run.s));
  out["A3/default-mode"] = med(valid(a.A3).map((run) => run.ms));
  for (const part of ["total", "before-request", "on-screen"])
    out[`A4/${part}`] = med(valid(a.A4).map((run) => run[part]));
  if (a.A5) for (const part of ["app", "agents", "total"]) out[`A5/${part}`] = a.A5[part];
  if (a.A6) out["A6/front"] = a.A6.cpu;
  if (a.A7 && !a.A7.invalid)
    for (const part of ["app-p95", "agents-p95", "total-p95"]) out[`A7/${part}`] = a.A7[part];
  if (a.A8 && !a.A8.invalid) for (const part of ["p50", "p95"]) out[`A8/${part}`] = a.A8[part];
  if (a.A11) {
    out["A11/open"] = med(a.A11.open ?? []);
    out["A11/switch"] = med(a.A11.switch ?? []);
  }
}

/** The run's results as ADEMark test keys (medians of the valid repetitions). */
export function flatten(results) {
  const app = {};
  const bare = {};
  const a = resultOf(results.app.A);
  if (a) speedMetrics(app, a);
  const scale = resultOf(results.app.A10);
  if (scale) {
    app["A10/rest-20"] = scale["rest-20"];
    app["A10/lag-p95-20"] = scale["lag-p95-20"];
    if (typeof app["A5/app"] === "number")
      app["A10/mb-per-thread"] = (scale["rest-20"] - app["A5/app"]) / 15;
  }
  const leak = resultOf(results.app.A12);
  if (leak && !leak.invalid) {
    app["A12/slope"] = leak.A12?.mbPerH;
    app["A12/slope-whole"] = leak.whole?.mbPerH;
    app["A12/slope-steady"] = leak.steady?.mbPerH;
    const rest = leak.rest;
    if (typeof rest?.after.app === "number" && typeof rest.before.app === "number")
      app["A12/rest-delta"] = rest.after.app - rest.before.app;
  }
  const b = resultOf(results.app.B);
  for (const test of ["B1", "B3"]) if (b?.[test]) tokenMetrics(app, test, b[test]);
  if (b?.B2 && !b.B2.invalid)
    for (const part of ["system", "tools", "mcp-tools", "injected", "params"])
      app[`B2/${part}`] = b.B2[part];
  for (const test of ["B1", "B3"])
    if (resultOf(results.bare[test])) tokenMetrics(bare, test, resultOf(results.bare[test]));
  const bareA5 = resultOf(results.bare.A5);
  if (bareA5) bare["A5/total"] = bareA5.agents;
  const bareA1 = resultOf(results.bare.A1);
  if (bareA1) bare["A1/cold"] = med(bareA1);
  return { app, bare };
}

/** Best published value per test among the apps other than the Bare CLI (all tests here: lower is better). */
export function leaders(published) {
  const best = {};
  for (const [id, entry] of Object.entries(published.apps)) {
    if (id === BARE) continue;
    for (const [key, value] of Object.entries(entry.tests ?? {})) {
      // Reliability tests run once per app and are not ranked (a negative slope is no win).
      if (key.startsWith("A12/")) continue;
      const m = typeof value === "object" ? value?.m : value;
      if (typeof m === "number" && (best[key] === undefined || m < best[key].m))
        best[key] = { m, app: id };
    }
  }
  for (const test of ["B1", "B3"]) {
    for (const [id, entry] of Object.entries(published.apps)) {
      if (id === BARE) continue;
      const parts = TOKEN_PARTS.map((part) => entry.tests?.[`${test}/${part}`]?.m);
      if (parts.some((m) => typeof m !== "number")) continue;
      const total = parts.reduce((sum, m) => sum + m, 0);
      if (!best[`${test}/total`] || total < best[`${test}/total`].m)
        best[`${test}/total`] = { m: total, app: id };
    }
  }
  return best;
}

function publishedBare(published) {
  const tests = published.apps[BARE]?.tests ?? {};
  const out = Object.fromEntries(Object.entries(tests).map(([key, value]) => [key, value?.m]));
  for (const test of ["B1", "B3"])
    out[`${test}/total`] = TOKEN_PARTS.reduce(
      (sum, part) => sum + (out[`${test}/${part}`] ?? 0),
      0,
    );
  return out;
}

const fmt = (value, unit) => {
  if (typeof value !== "number") return "–";
  if (unit === "$") return value.toFixed(3);
  if (unit === "tokens") return `${(value / 1000).toFixed(1)}K`;
  return value >= 100 ? value.toFixed(0) : value.toFixed(2);
};

/** Tests that failed inside a block, and A3/A4 valid runs out of their attempts. */
function testNotes(results) {
  const a = resultOf(results.app.A) ?? {};
  const lines = [];
  for (const [test, value] of Object.entries(a)) {
    if (value?.error) lines.push(`- ${test}: error: ${value.error}`);
  }
  const leak = resultOf(results.app.A12);
  if (leak?.invalid) lines.push(`- A12: invalid: ${leak.invalid}`);
  for (const test of ["A3", "A4"]) {
    if (Array.isArray(a[test]))
      lines.push(`- ${test}: ${valid(a[test]).length}/${a[test].length} valid runs`);
  }
  return lines;
}

function loadNotes(results) {
  const lines = [];
  for (const group of ["bare", "app"]) {
    for (const [name, block] of Object.entries(results[group])) {
      const load = `${block.load_before.loadavg[0].toFixed(1)} → ${block.load_after.loadavg[0].toFixed(1)}`;
      const flag = block.under_load ? " **under load**" : "";
      lines.push(
        `- ${group}.${name}: load ${load}${flag}${block.error ? ` — error: ${block.error}` : ""}`,
      );
    }
  }
  return lines;
}

/** Writes `<runDir>/report.md` and returns its text. */
export function writeReport(runDir, ademarkDir) {
  const results = JSON.parse(readFileSync(path.join(runDir, "results.json"), "utf8"));
  const published = publishedResults(ademarkDir);
  const best = leaders(published);
  const pubBare = publishedBare(published);
  const { app, bare } = flatten(results);
  const meta = results.meta;
  const input = resultOf(results.app.A)?.input;
  const lines = [
    `# Cadencr bench — ${meta.ref} (${meta.sha.slice(0, 12)})`,
    "",
    `ADEMark ${meta.ademark.commit.slice(0, 12)}${meta.ademark.pinned ? "" : " (not the pinned commit)"}, claude ${meta.claude}, ` +
      `${meta.host.cpus} cores, ${meta.host.memory_gb} GB. Input: ${input ? `${input.mode}${input.why ? ` (${input.why})` : ""}` : "–"}.`,
    "",
    "| Test | Unit | CadencR | ADEMark leader | Bare local | Bare ADEMark | Note |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [key, unit, note] of ROWS) {
    if (app[key] === undefined && bare[key] === undefined) continue;
    const lead = best[key] ? `${fmt(best[key].m, unit)} (${best[key].app})` : "–";
    lines.push(
      `| ${key} | ${unit} | ${fmt(app[key], unit)} | ${lead} | ${fmt(bare[key], unit)} | ${fmt(pubBare[key], unit)} | ${note} |`,
    );
  }
  lines.push("", "## Machine factor (local Bare CLI / ADEMark Bare CLI)", "");
  for (const key of ["A1/cold", "A5/total", "B1/total"]) {
    const ratio =
      typeof bare[key] === "number" && pubBare[key] ? (bare[key] / pubBare[key]).toFixed(2) : "–";
    lines.push(`- ${key}: ${ratio}`);
  }
  lines.push(
    "",
    "## Load and failures per block",
    "",
    ...loadNotes(results),
    ...testNotes(results),
    "",
    "## Bench build vs shipped app",
    "",
  );
  lines.push(...meta.build.differences.map((difference) => `- ${difference}`), "");
  const text = lines.join("\n");
  writeFileSync(path.join(runDir, "report.md"), text);
  return text;
}
