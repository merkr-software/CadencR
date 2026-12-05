import { describe, expect, it } from "vitest";
import { parseCanonicalUserMessagePayload } from "./ws-envelope-payload-session";

function payload(promptDeliveryState?: string) {
  return {
    message_id: 7,
    message_uuid: "0b6a2f4e-6f53-4f39-9a87-3b8c2cf1a001",
    text: "hello",
    created_at: "2026-12-05 18:03:47",
    ...(promptDeliveryState ? { prompt_delivery_state: promptDeliveryState } : {}),
  };
}

describe("parseCanonicalUserMessagePayload", () => {
  it("keeps the delivery states the live echo can announce", () => {
    expect(parseCanonicalUserMessagePayload(payload("pending_agent"))?.promptDeliveryState).toBe(
      "pending_agent",
    );
    // A prompt refused before dispatch: its widget unlocks, its bubble offers a retry.
    expect(parseCanonicalUserMessagePayload(payload("delivery_failed"))?.promptDeliveryState).toBe(
      "delivery_failed",
    );
    // Receipts arrive through their own events, never on the echo.
    expect(
      parseCanonicalUserMessagePayload(payload("received_agent"))?.promptDeliveryState,
    ).toBeUndefined();
    expect(parseCanonicalUserMessagePayload(payload())?.promptDeliveryState).toBeUndefined();
  });
});
