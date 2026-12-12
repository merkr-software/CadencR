import assert from "node:assert/strict";
import test from "node:test";
import { checkDeliveries, checkDistinct, checkReplay } from "./electron-qa/queue-checks.mjs";

const content = "probe-queue-repeat";
const first = { content, uuid: "one", row: { id: 1, content, status: "pending" } };
const second = { content, uuid: "two", row: { id: 2, content, status: "pending" } };
const hold = "probe-queue-hold";
const user = (content, messageUuid) => ({ type: "user_message", content, messageUuid });

test("a retry needs both the original UUID and row, including after delivery or removal", () => {
  for (const status of ["pending", "delivered", "cancelled"]) {
    const replay = { ...first, row: { ...first.row, status } };
    checkReplay(first, replay, status);
    assert.throws(() => checkReplay(first, { ...replay, uuid: second.uuid }, status), /UUID/);
    assert.throws(() => checkReplay(first, { ...replay, row: { id: 2, status } }, status), /row/);
    assert.throws(() => checkReplay(first, replay, "error"));
    assert.throws(() => checkReplay(first, replay, status, "edited"));
  }
});

test("separately typed identical prompts cannot be coalesced by text", () => {
  checkDistinct(first, second);
  assert.throws(() => checkDistinct(first, { ...second, uuid: first.uuid }), /UUID/);
  assert.throws(() => checkDistinct(first, { ...second, row: first.row }), /row/);
});

test("fixture delivery count and persisted identities are independent witnesses", () => {
  const blocks = [user(hold), user(content, first.uuid), user(content, second.uuid)];
  const starts = [hold, content, content];
  checkDeliveries([first, second], blocks, starts);
  assert.throws(() => checkDeliveries([first, second], blocks, starts.slice(0, 2)), /provider/);
  assert.throws(() => checkDeliveries([first], blocks.slice(0, 2), starts), /provider/);
  assert.throws(() => checkDeliveries([first], blocks, starts.slice(0, 2)), /saved user/);
  assert.throws(() => checkDeliveries([second, first], blocks, starts), /saved message/);
  checkDeliveries([], [user(hold)], [hold]);
  assert.throws(() => checkDeliveries([], [user(hold)], [hold, "probe-queue-cancel"]), /provider/);
});
