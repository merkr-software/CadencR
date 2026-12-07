// Track B (TESTS.md §3): every request of a "hi" (B1) and of one read-only
// question (B3), split main thread / side calls, plus the anatomy of B1's first
// main request (B2). Same window as ADEMark's runPromptRep: new thread, send,
// end of turn, then 30 s for side calls.
import { readFileSync } from "node:fs";
import path from "node:path";
import { nowMs } from "./cdp.mjs";
import { log } from "./log.mjs";
import { classify, summarizeRep } from "./tokens.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const SIDE_CALL_WAIT_MS = 30_000;
export const PINNED = { model: "claude-opus-5-5", effort: "high" };
export const PROMPT_TASKS = {
  B1: { id: "B1-hello", capS: 120, reps: 3 },
  B3: { id: "B3-real-prompt", capS: 300, reps: 3 },
};

export const loadPrompt = (ademarkDir, taskId) =>
  readFileSync(path.join(ademarkDir, "tasks", taskId, "prompt.md"), "utf8");

/** Reads a logged request body back as JSON (null when it is not JSON). */
export function bodyReader(dir) {
  return (row) => {
    try {
      return JSON.parse(readFileSync(path.join(dir, row.body), "utf8"));
    } catch {
      return null;
    }
  };
}

const inWindow = (rows, from, to) =>
  rows.filter((row) => row.t_request >= from && row.t_request <= to);

/** Waits for the main thread's `end_turn` answer, read from the capture as it arrives. */
async function waitTurnEnd({ proxy, from, prompt, readBody, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = inWindow(proxy.rows, from, nowMs());
    const ended = classify(rows, prompt, readBody).some(
      (row) => row.main && row.stop_reason === "end_turn",
    );
    if (ended) return { done: true, reason: null };
    await sleep(500);
  }
  return { done: false, reason: `no end of turn within ${timeoutMs / 1000} s` };
}

/** Tool calls of the main thread: tool_use blocks after the task in its last request. */
function toolCalls(classified, readBody) {
  const last = classified.filter((row) => row.main).at(-1);
  const messages = last ? (readBody(last)?.messages ?? []) : [];
  return messages
    .filter((message) => message?.role === "assistant" && Array.isArray(message.content))
    .flatMap((message) => message.content)
    .filter((block) => block?.type === "tool_use").length;
}

/**
 * One repetition through `driver` (`newThread()`, `send(prompt)`), counted
 * from the rows `proxy` logged inside the window.
 */
export async function runPromptRep({ driver, proxy, dir, prompt, capS, prices }) {
  const readBody = bodyReader(dir);
  const from = nowMs();
  await driver.newThread();
  log("thread ready, sending");
  await driver.send(prompt);
  const done = await waitTurnEnd({ proxy, from, prompt, readBody, timeoutMs: capS * 1000 });
  log(done.done ? "turn ended, waiting 30 s for side calls" : done.reason);
  await sleep(SIDE_CALL_WAIT_MS);
  const to = nowMs();
  const classified = classify(inWindow(proxy.rows, from, to), prompt, readBody);
  const summary = summarizeRep(classified, prices);
  const drift = [];
  if (summary.main_model && summary.main_model.replace(/-\d{8}$/, "") !== PINNED.model)
    drift.push(summary.main_model);
  if (summary.main_effort && summary.main_effort !== PINNED.effort)
    drift.push(`effort ${summary.main_effort}`);
  const invalid = [
    summary.invalid,
    done.reason,
    drift.length ? `not the pinned model: ${drift.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    window: { from, to },
    ...summary,
    "tool-calls": toolCalls(classified, readBody),
    invalid: invalid || null,
    rows: classified.map(
      ({ n, t_request, model, main, effort, tools, usage, stop_reason, user_agent, body }) => ({
        n,
        t_request,
        model,
        main,
        effort,
        tools,
        usage,
        stop_reason,
        user_agent,
        body,
      }),
    ),
  };
}
