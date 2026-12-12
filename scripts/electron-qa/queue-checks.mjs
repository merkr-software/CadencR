import assert from "node:assert/strict";

export const hold = "queue-hold";

export function checkReplay(first, replay, status, content = first.content) {
  assert.equal(replay.content, first.content);
  assert.equal(replay.uuid, first.uuid, "retry changed the message UUID");
  assert.equal(replay.row.id, first.row.id, "retry created another row");
  assert.equal(replay.row.status, status);
  assert.equal(replay.row.content, content);
}

export function checkDistinct(first, second) {
  assert.equal(second.content, first.content);
  assert.notEqual(second.uuid, first.uuid, "intentional sends shared a UUID");
  assert.notEqual(second.row.id, first.row.id, "intentional sends shared a row");
}

export function checkDeliveries(posts, blocks, starts) {
  const prompts = posts.map((p) => p.content);
  assert.deepEqual(starts, ["probe-" + hold, ...prompts], "provider deliveries");
  const users = blocks.filter((b) => b.type === "user_message");
  assert.deepEqual(
    users.map((b) => b.content),
    starts,
    "saved user prompts",
  );
  assert.deepEqual(
    users.slice(1).map((b) => b.messageUuid),
    posts.map((p) => p.uuid),
    "saved message UUIDs",
  );
}
