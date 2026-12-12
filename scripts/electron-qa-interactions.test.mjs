import assert from "node:assert/strict";
import test from "node:test";
import { checkResponse, checkBoundary } from "./electron-qa/interactions-checks.mjs";

const prompt = "probe-deny";
const start = { event: "start", prompt, thread: "thread-1" };
const request = {
  event: "request",
  thread: start.thread,
  request: "rpc-1",
  method: "item/commandExecution/requestApproval",
};
const denied = { decision: "decline" };
const response = {
  event: "response",
  thread: start.thread,
  request: request.request,
  result: denied,
  error: null,
};

test("a denial must reach the right provider request once without stopping the turn", () => {
  const trace = [start, request, response];
  checkResponse(trace, prompt, denied);
  for (const wrong of [
    trace.slice(0, 2),
    [start, response, request],
    [start, request, request, response],
    [...trace, { ...start, prompt: "unexpected" }],
    [...trace, response],
    [...trace, { event: "interrupt", thread: start.thread }],
    [start, request, { ...response, result: { decision: "accept" } }],
    [start, request, { ...response, request: "rpc-2" }],
    [start, request, { ...response, thread: "another-thread" }],
    [start, request, { ...response, error: "rejected" }],
  ])
    assert.throws(() => checkResponse(wrong, prompt, denied));
});

test("question answers cannot be swapped, dropped or replaced by an approval", () => {
  const answers = { palette: { answers: ["Indigo"] }, caption: { answers: ["Evening sky"] } };
  const question = { ...request, method: "item/tool/requestUserInput" };
  const verify = (result) =>
    checkResponse([start, question, { ...response, result }], prompt, { answers });
  verify({ answers });
  assert.throws(() => verify({ answers: { palette: answers.caption, caption: answers.palette } }));
  assert.throws(() => verify({ answers: { palette: answers.palette } }));
  assert.throws(() => verify({ decision: "accept" }));
});

test("a virtualized history window must contain both sides once and in order", () => {
  const all = ["anchor", "a", "b", "c", "d", "e", "f", "g"];
  const older = ["a", "b", "c"];
  checkBoundary(all, older, ["b", "c", "d", "e", "f"]);
  for (const page of [[], ["a", "c"], ["a", "a", "b", "c"], ["a", "c", "b"]])
    assert.throws(() => checkBoundary(all, page, all));
  for (const shown of [
    ["b", "c", "d"],
    ["c", "d", "e"],
    ["b", "c", "c", "d", "e"],
    ["b", "d", "e", "f"],
    ["b", "d", "c", "e"],
    ["b", "c", "other", "d", "e"],
  ])
    assert.throws(() => checkBoundary(all, older, shown));
});
