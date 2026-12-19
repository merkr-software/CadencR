import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRemoteStatusEnvelope,
  installRemoteTransitionsListener,
  useRemoteStatusStore,
} from "./remote-status-store";

const NODE = "node-b";

function update(fields: Record<string, unknown>): Record<string, unknown> {
  return { session_id: 1, feature_id: 11, turn_started_at_ms: 1_000, ...fields };
}

function gate(featureId: number, requestId: string): Record<string, unknown> {
  return {
    feature_id: featureId,
    status: "question",
    kind: "permission",
    request_id: requestId,
    turn_started_at_ms: 500,
  };
}

function snapshot(
  epoch: number,
  seq: number,
  states: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  return { epoch, seq, states };
}

describe("applyRemoteStatusEnvelope", () => {
  beforeEach(() => {
    useRemoteStatusStore.setState({ byMachine: {} });
  });

  it("reports a session moving from working to a gate, with its request", () => {
    applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 1, status: "agent" }));

    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.update",
      update({ seq: 2, status: "question", kind: "permission", request_id: "req-1" }),
    );

    expect(transitions).toEqual([
      {
        sessionId: 1,
        featureId: 11,
        prevStatus: "agent",
        nextStatus: "question",
        failed: false,
        requestId: "req-1",
        prevRequestId: null,
        turnStartedAtMs: 1_000,
      },
    ]);
    const book = useRemoteStatusStore.getState().byMachine[NODE];
    expect(book?.bySession[1]?.status).toBe("question");
    expect(book?.byFeature[11]).toBe("question");
  });

  it("reports a failed turn end", () => {
    applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 1, status: "agent" }));
    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.update",
      update({ seq: 2, status: "idle", outcome: "failed" }),
    );
    expect(transitions).toEqual([
      expect.objectContaining({ prevStatus: "agent", nextStatus: "idle", failed: true }),
    ]);
  });

  it("only reports gates a snapshot of the same run shows that were not open yet", () => {
    applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(5, 3, { "1": gate(11, "req-1") }),
    );

    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(5, 10, { "1": gate(11, "req-1"), "2": gate(12, "req-2") }),
    );

    expect(transitions).toEqual([
      {
        sessionId: 2,
        featureId: 12,
        prevStatus: undefined,
        nextStatus: "question",
        failed: false,
        requestId: "req-2",
        prevRequestId: null,
        turnStartedAtMs: 500,
      },
    ]);
  });

  it("reports a gate a live update opens in place of another, with both requests", () => {
    applyRemoteStatusEnvelope(
      NODE,
      "session_status.update",
      update({ seq: 1, status: "question", kind: "permission", request_id: "req-1" }),
    );

    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.update",
      update({ seq: 2, status: "question", kind: "permission", request_id: "req-2" }),
    );

    expect(transitions).toEqual([
      expect.objectContaining({
        prevStatus: "question",
        nextStatus: "question",
        requestId: "req-2",
        prevRequestId: "req-1",
      }),
    ]);
  });

  it("reports a gate a snapshot shows in place of the one the book saw", () => {
    applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(5, 3, { "1": gate(11, "req-1") }),
    );

    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(5, 10, { "1": gate(11, "req-2") }),
    );

    expect(transitions).toEqual([
      expect.objectContaining({
        sessionId: 1,
        prevStatus: "question",
        nextStatus: "question",
        requestId: "req-2",
        prevRequestId: "req-1",
      }),
    ]);
  });

  it("reports every open gate after the machine restarted (a new epoch)", () => {
    applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(5, 3, { "1": gate(11, "req-1") }),
    );

    const transitions = applyRemoteStatusEnvelope(
      NODE,
      "session_status.snapshot",
      snapshot(6, 1, { "1": gate(11, "req-1"), "2": gate(12, "req-2") }),
    );

    expect(transitions.map((t) => [t.sessionId, t.requestId])).toEqual([
      [1, "req-1"],
      [2, "req-2"],
    ]);
    expect(useRemoteStatusStore.getState().byMachine[NODE]?.epoch).toBe(6);
  });

  it("leaves the store untouched when an envelope changes nothing", () => {
    applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 2, status: "agent" }));
    const before = useRemoteStatusStore.getState();

    // A stale update (already folded in) and a repeat of the same value.
    expect(
      applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 1, status: "idle" })),
    ).toEqual([]);
    const repeat = applyRemoteStatusEnvelope(
      NODE,
      "session_status.update",
      update({ seq: 3, status: "agent" }),
    );
    expect(repeat).toEqual([expect.objectContaining({ prevStatus: "agent", nextStatus: "agent" })]);
    expect(applyRemoteStatusEnvelope(NODE, "session_status.unknown", {})).toEqual([]);

    expect(useRemoteStatusStore.getState()).toBe(before);
  });

  it("keeps machines' books apart", () => {
    applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 1, status: "agent" }));
    applyRemoteStatusEnvelope(
      "node-c",
      "session_status.update",
      update({ seq: 1, status: "question", kind: "question", request_id: "c" }),
    );
    const { byMachine } = useRemoteStatusStore.getState();
    expect(byMachine[NODE]?.bySession[1]?.status).toBe("agent");
    expect(byMachine["node-c"]?.bySession[1]?.status).toBe("question");
  });

  it("hands transitions to the installed listener, and only while installed", () => {
    const listener = vi.fn();
    const remove = installRemoteTransitionsListener(listener);
    try {
      expect(() => installRemoteTransitionsListener(vi.fn())).toThrow();
      applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 1, status: "agent" }));
      expect(applyRemoteStatusEnvelope(NODE, "session_status.unknown", {})).toEqual([]);
    } finally {
      remove();
    }
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(NODE, [
      expect.objectContaining({ sessionId: 1, nextStatus: "agent" }),
    ]);
    applyRemoteStatusEnvelope(NODE, "session_status.update", update({ seq: 2, status: "idle" }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
