import assert from "node:assert/strict";

export function checkResponse(trace, prompt, expected) {
  const starts = trace.filter((e) => e.event === "start" && e.prompt === prompt);
  assert.equal(starts.length, 1, "expected one provider turn");
  const [{ thread }] = starts;
  assert(thread);
  const flow = trace.filter(
    (e) => e.thread === thread && ["start", "request", "response", "interrupt"].includes(e.event),
  );
  assert.deepEqual(
    flow.map((e) => e.event),
    ["start", "request", "response"],
    "provider turn order",
  );
  const [, request, reply] = flow;
  assert.equal(
    request.method,
    expected.answers ? "item/tool/requestUserInput" : "item/commandExecution/requestApproval",
  );
  assert(request.request);
  assert.equal(reply.request, request.request);
  assert.equal(reply.error, null);
  assert.deepEqual(reply.result, expected);
  return reply;
}

// The stream is virtualized. Require the mounted slice to span the seam,
// and compare every marker in that slice, including repeated text.
export function checkBoundary(expected, older, shown) {
  const edge = expected.indexOf(older.at(-1)) + 1;
  assert(edge > 1 && edge < expected.length, "page must end inside the transcript");
  assert.deepEqual(older, expected.slice(1, edge), "older page between the anchor and latest page");
  const offset = expected.indexOf(shown[0]);
  assert(
    offset >= 0 && offset <= edge - 2 && offset + shown.length >= edge + 2,
    "missing boundary",
  );
  assert.deepEqual(
    shown,
    expected.slice(offset, offset + shown.length),
    "rendered marker sequence",
  );
}
