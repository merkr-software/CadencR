import assert from "node:assert/strict";

function sameSession(before, after) {
  assert.equal(after.sessionDbId, before.sessionDbId);
  assert.equal(after.runtimeSessionId, before.runtimeSessionId);
  assert.deepEqual(after.blocks.slice(0, before.blocks.length), before.blocks);
}

export function checkStopped(before, after) {
  sameSession(before, after);
  assert.equal(after.blocks.length, before.blocks.length, "stopped turn gained history");
  assert.equal(after.status, before.status);
}

export function checkRecovery(before, after, providerEvents) {
  sameSession(before, after);
  assert.equal(after.status, "completed");
  const extra = after.blocks.slice(before.blocks.length);
  assert.deepEqual(
    extra.map((block) => block.type),
    ["turn_summary", "turn_interrupted", "user_message", "text", "turn_summary"],
  );
  const [, marker, continuation, response] = extra;
  assert.equal(marker.content, "restart");
  assert.equal(continuation.origin?.originKind, "system_generated");
  assert.equal(continuation.origin.note, "restart_continuation");
  assert(
    continuation.messageUuid &&
      !before.blocks.some((b) => b.messageUuid === continuation.messageUuid),
  );
  assert.match(continuation.content, /^Cadencr restarted while you were working/);
  // The local provider returns its default answer to a system continuation.
  assert.equal(response.content, "__FEATURE_NAME_START__QA session__FEATURE_NAME_END__");

  const thread = before.runtimeSessionId;
  assert.deepEqual(
    providerEvents.map((e) => [e.event, e.thread]),
    [
      ["thread/resume", thread],
      ["start", thread],
    ],
    "expected exactly one provider resume and turn on the interrupted thread",
  );
  const [resume, start] = providerEvents;
  assert.equal(resume.pid, start.pid);
  assert.equal(start.prompt, continuation.content);
}

export function checkVisibleRecovery(text) {
  assert.deepEqual(
    text.match(
      /probe-network|begin-network|middle-network|end-network|Resumed after restart|QA session/g,
    ),
    ["probe-network", "begin-network", "Resumed after restart", "QA session"],
  );
  assert.doesNotMatch(
    text,
    /Cadencr restarted while you were working|Interrupted by a Cadencr restart/,
  );
}
