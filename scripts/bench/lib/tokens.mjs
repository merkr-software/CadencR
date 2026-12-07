// Token accounting of a capture (TESTS.md §3): main thread versus side calls,
// split into fresh input, cache write, cache read and output, priced with
// ADEMark's price table.
import { readFileSync } from "node:fs";
import path from "node:path";

const isCompletion = (row) => /\/v1\/messages$/.test(row.path.split("?")[0].replace(/\/+$/, ""));

function userText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

const hasToolResult = (content) =>
  Array.isArray(content) && content.some((b) => b?.type === "tool_result");

function systemText(system) {
  if (typeof system === "string") return system;
  return Array.isArray(system) ? system.map((block) => block?.text ?? "").join("\n") : "";
}

/** The task of a request: its last user message that is not a tool answer. */
export function shapeOf(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const users = messages.filter((message) => message?.role === "user");
  const task = [...users].reverse().find((message) => !hasToolResult(message.content));
  return {
    taskText: task ? userText(task.content).trim() : "",
    tools: Array.isArray(body?.tools) ? body.tools.length : 0,
    userTurn: /cc_turn_origin=(human|sdk)\b/.test(systemText(body?.system)),
  };
}

/**
 * Marks each completion row `main: true|false`. Main: the task is the prompt
 * itself, or (when the app wraps it) the user turn that holds the prompt with
 * the most tools, and every tool answer of that same thread.
 */
export function classify(rows, prompt, readBody) {
  const completions = rows.filter(isCompletion);
  const bodies = new Map(completions.map((row) => [row, readBody(row)]));
  const shapes = new Map(completions.map((row) => [row, shapeOf(bodies.get(row))]));
  const wanted = prompt.trim();
  const exact = completions.some((row) => shapes.get(row).taskText === wanted);
  let wrapped = null;
  if (!exact) {
    for (const row of completions) {
      const shape = shapes.get(row);
      if (!shape.userTurn || !shape.taskText.includes(wanted)) continue;
      if (!wrapped || shape.tools > shapes.get(wrapped).tools) wrapped = row;
    }
  }
  const wrappedShape = wrapped ? shapes.get(wrapped) : null;
  return completions.map((row) => {
    const shape = shapes.get(row);
    const main = exact
      ? shape.taskText === wanted
      : wrappedShape !== null &&
        shape.taskText === wrappedShape.taskText &&
        shape.tools === wrappedShape.tools;
    const effort = bodies.get(row)?.output_config?.effort ?? null;
    return { ...row, main, effort, tools: shape.tools };
  });
}

const component = (usage) => ({
  fresh: usage?.input_tokens ?? 0,
  cacheWrite: usage?.cache_creation_input_tokens ?? 0,
  cacheRead: usage?.cache_read_input_tokens ?? 0,
  output: usage?.output_tokens ?? 0,
});

const sum = (parts) => parts.fresh + parts.cacheWrite + parts.cacheRead + parts.output;

export function loadPrices(ademarkDir) {
  return JSON.parse(readFileSync(path.join(ademarkDir, "prices", "2026-10.json"), "utf8"));
}

function priceOf(row, prices) {
  const model = (row.model ?? row.request_model ?? "").replace(/\[1m\]$/, "");
  const price = prices.models[model] ?? prices.models[model.replace(/-\d{8}$/, "")];
  if (!price) return { usd: null, missing: model };
  const parts = component(row.usage);
  const usd =
    (parts.fresh * price.input +
      parts.cacheWrite * price.cache_write_5m +
      parts.cacheRead * price.cache_read +
      parts.output * price.output) /
    1e6;
  return { usd, missing: null };
}

/** One repetition: the main-thread split, the side-call total, the request count and $. */
export function summarizeRep(classified, prices) {
  const main = { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let side = 0;
  let sideCalls = 0;
  let usd = 0;
  const missing = new Set();
  const noUsage = [];
  for (const row of classified) {
    if (row.usage === null && row.status < 400) noUsage.push(row.n);
    const parts = component(row.usage);
    if (row.main) for (const key of Object.keys(main)) main[key] += parts[key];
    else {
      side += sum(parts);
      sideCalls += 1;
    }
    const price = priceOf(row, prices);
    if (price.usd === null) missing.add(price.missing);
    else usd += price.usd;
  }
  const mainRows = classified.filter((row) => row.main);
  return {
    "fresh-input": main.fresh,
    "cache-write": main.cacheWrite,
    "cache-read": main.cacheRead,
    output: main.output,
    "side-tokens": side,
    total: sum(main) + side,
    usd: missing.size ? null : usd,
    requests: mainRows.length,
    side_calls: sideCalls,
    models: [...new Set(classified.map((row) => row.model ?? row.request_model))],
    main_model: mainRows[0]?.model ?? null,
    main_effort: mainRows[0]?.effort ?? null,
    invalid:
      mainRows.length === 0
        ? "no main-thread request captured"
        : noUsage.length
          ? `a call has no usage (${noUsage.join(", ")})`
          : null,
  };
}
