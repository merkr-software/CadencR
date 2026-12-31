// @vitest-environment happy-dom
// Offscreen turn completion checks the current route and persists unread marks.
import { updateQuestionDraft, useQuestionDraftStore } from "./question-drafts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useUnreadStore } from "@/stores/unread-store";
import { installSessionIntegration } from "@/lib/session-integration";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import { queryClient } from "@/lib/queryClient";
import { getListFeaturesQueryKey, type Feature } from "@/api/generated";
import { handleAppEnvelope } from "@/stores/session-status-handlers";
import { transitionTurn } from "@/stores/ws-turn-lifecycle";
import { getInvalidatePredicate } from "@/test-fixtures/query-client";
import { resetScheduleInvalidationForTest } from "@/lib/schedules/invalidate";
import { resetServerClock } from "@/lib/server-clock";

class MockWebSocket {
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = 1;
  private listeners: Record<string, Array<(event: unknown) => void>> = {};

  constructor(_url: string, _protocols?: string | string[]) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(event: string, cb: (event: unknown) => void): void {
    (this.listeners[event] ??= []).push(cb);
  }

  send(_data: string): void {}

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }

  simulateMessage(envelope: { domain: string; action: string; payload: unknown }): void {
    for (const cb of this.listeners.message ?? []) {
      cb({ data: JSON.stringify({ id: "app-test", ...envelope }) });
    }
  }

  static reset(): void {
    MockWebSocket.instances = [];
  }
}

describe("session status lifecycle sync", () => {
  afterEach(() => {
    useQuestionDraftStore.setState({ drafts: new Map() });
    useSessionStatusStore.getState().disconnect();
    useSessionStatusStore.setState({
      bySession: {},
      connectionEpoch: 0,
      isConnected: false,
      hasSnapshot: false,
      epoch: null,
      snapshotSeq: 0,
    });
    useWsSessionStore.setState({ sessions: {} });
    resetServerClock();
    MockWebSocket.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(["update", "snapshot"])(
    "reconciles offscreen drafts using confirmed %s identities",
    (mode) => {
      vi.stubGlobal("WebSocket", MockWebSocket);
      useSessionStatusStore.setState({ bySession: {}, snapshotSeq: 0, epoch: null });
      useSessionStatusStore.getState().connect();
      const ws = MockWebSocket.instances.at(-1)!;
      const emit = (requestId: string, seq: number) =>
        ws.simulateMessage({
          domain: "app",
          action: "session_status.update",
          payload: {
            session_id: 7,
            feature_id: 7,
            status: "question",
            kind: "question",
            request_id: requestId,
            seq,
          },
        });
      emit("old", 1);
      updateQuestionDraft({ sessionId: 7, requestId: "new" }, (draft) => ({
        ...draft,
        freeText: "ahead of app socket",
      }));
      emit("old", 2);
      expect(useQuestionDraftStore.getState().drafts.get(7)?.draft.freeText).toBe(
        "ahead of app socket",
      );
      emit("new", 3);
      // A stale snapshot must preserve the newer status and draft.
      ws.simulateMessage({
        domain: "app",
        action: "session_status.snapshot",
        payload: { states: {}, seq: 2 },
      });
      expect(useQuestionDraftStore.getState().drafts.has(7)).toBe(true);
      if (mode === "snapshot") {
        ws.simulateMessage({
          domain: "app",
          action: "session_status.snapshot",
          payload: { states: {}, seq: 4 },
        });
      } else {
        ws.simulateMessage({
          domain: "app",
          action: "session_status.update",
          payload: { session_id: 7, feature_id: 7, status: "idle", seq: 4 },
        });
      }
      expect(useQuestionDraftStore.getState().drafts.has(7)).toBe(false);
    },
  );

  it("settles a pending Stop once the status book reports the session idle", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const realSettle = useWsSessionStore.getState().settleInterrupt;
    const settleInterrupt = vi.fn();
    const session = createSessionEntry();
    session.sessionDbId = 7;
    session.pendingCommandActions = ["interrupt"];
    useWsSessionStore.setState({ sessions: { s1: session }, settleInterrupt });
    try {
      useSessionStatusStore.getState().connect();
      const ws = MockWebSocket.instances.at(-1)!;
      const emit = (status: string, seq: number) =>
        ws.simulateMessage({
          domain: "app",
          action: "session_status.update",
          payload: { session_id: 7, feature_id: 7, status, seq },
        });
      emit("agent", 1);
      expect(settleInterrupt).not.toHaveBeenCalled();
      expect(useUnreadStore.getState().byFeature[7]).toBeUndefined();
      emit("idle", 2);
      expect(settleInterrupt).toHaveBeenCalledWith("s1");
      expect(useUnreadStore.getState().byFeature[7]).toBe(true);
    } finally {
      useUnreadStore.getState().markRead(7);
      useWsSessionStore.setState({ settleInterrupt: realSettle });
    }
  });

  it("never applies this machine's book to another machine's session with the same id", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const realSettle = useWsSessionStore.getState().settleInterrupt;
    const settleInterrupt = vi.fn();
    const remote = createSessionEntry();
    remote.sessionDbId = 7;
    remote.pendingCommandActions = ["interrupt"];
    useWsSessionStore.setState({ sessions: { "ws-remote-box-7": remote }, settleInterrupt });
    try {
      useSessionStatusStore.getState().connect();
      const ws = MockWebSocket.instances.at(-1)!;
      for (const [status, seq] of [
        ["question", 1],
        ["idle", 2],
      ] as const) {
        ws.simulateMessage({
          domain: "app",
          action: "session_status.update",
          payload: { session_id: 7, feature_id: 7, status, seq },
        });
      }
      expect(settleInterrupt).not.toHaveBeenCalled();
      expect(useWsSessionStore.getState().sessions["ws-remote-box-7"]).toBe(remote);
    } finally {
      useWsSessionStore.setState({ settleInterrupt: realSettle });
    }
  });

  it("does not clear a newer mounted gate when the older app gate closes", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const session = createSessionEntry();
    session.sessionDbId = 7;
    session.pendingRequestId = "new";
    session.pendingQuestions = [{ question: "New gate" }];
    useWsSessionStore.setState({ sessions: { s1: session } });
    useSessionStatusStore.setState({
      bySession: {
        7: { status: "question", kind: "question", requestId: "old", featureId: 7, seq: 1 },
      },
      snapshotSeq: 0,
    });
    updateQuestionDraft({ sessionId: 7, requestId: "new" }, (draft) => ({
      ...draft,
      freeText: "keep",
    }));
    useSessionStatusStore.getState().connect();
    MockWebSocket.instances.at(-1)!.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { session_id: 7, feature_id: 7, status: "agent", seq: 2 },
    });
    expect(useWsSessionStore.getState().sessions.s1.pendingRequestId).toBe("new");
    expect(useQuestionDraftStore.getState().drafts.get(7)?.draft.freeText).toBe("keep");
  });

  it("keeps the backend turn clock on the status entry and preserves no-op identities", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    useSessionStatusStore.getState().connect();
    const ws = MockWebSocket.instances.at(-1)!;
    const payload = {
      session_id: 21,
      feature_id: 2,
      status: "question",
      kind: "permission",
      seq: 1,
      turn_started_at_ms: 93_000,
      waiting_ms: 1_500,
      waiting_since_ms: 98_000,
      model: "gpt-5.5",
    };
    ws.simulateMessage({ domain: "app", action: "session_status.update", payload });
    const bySession = useSessionStatusStore.getState().bySession;
    expect(bySession[21]).toMatchObject({
      turnStartedAtMs: 93_000,
      waitingMs: 1_500,
      waitingSinceMs: 98_000,
      model: "gpt-5.5",
      compacting: false,
    });
    ws.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { ...payload, seq: 2 },
    });
    expect(useSessionStatusStore.getState().bySession).toBe(bySession);
    ws.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { ...payload, seq: 3, model: "gpt-5.5-mini" },
    });
    expect(useSessionStatusStore.getState().bySession[21]?.model).toBe("gpt-5.5-mini");
  });

  it("restores the turn clock and compaction from a snapshot", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    useSessionStatusStore.getState().connect();
    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.snapshot",
      payload: {
        seq: 5,
        epoch: 1,
        server_now_ms: 103_000,
        states: {
          23: {
            session_id: 23,
            feature_id: 2,
            status: "agent",
            turn_started_at_ms: 93_000,
            waiting_ms: 0,
            model: "claude-opus-5-5",
            compacting: true,
          },
        },
      },
    });
    expect(useSessionStatusStore.getState().bySession[23]).toMatchObject({
      turnStartedAtMs: 93_000,
      model: "claude-opus-5-5",
      compacting: true,
    });
  });

  it("replaces everything on a snapshot from a restarted server and ends its turns", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const session = createSessionEntry();
    session.sessionDbId = 24;
    session.lifecycle = { phase: "active" };
    useWsSessionStore.setState({ sessions: { s24: session } });
    // The old process had reached seq 80; the new one restarted from zero.
    useSessionStatusStore.setState({
      epoch: 1,
      bySession: { 24: { status: "agent", kind: null, featureId: 2, seq: 80 } },
    });

    useSessionStatusStore.getState().connect();
    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.snapshot",
      payload: { seq: 2, epoch: 2, states: {} },
    });

    const state = useSessionStatusStore.getState();
    expect(state.bySession).toEqual({});
    expect(state.epoch).toBe(2);
    expect(useWsSessionStore.getState().sessions.s24.lifecycle.phase).toBe("terminal");
  });

  it("leaves a local turn alone when the snapshot omits a session that was already idle", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    const session = createSessionEntry();
    session.sessionDbId = 27;
    // This device just sent a prompt; the server's "agent" has not arrived yet.
    session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
    useWsSessionStore.setState({ sessions: { s27: session } });
    useSessionStatusStore.setState({
      bySession: { 27: { status: "idle", kind: null, featureId: 2, seq: 3 } },
    });

    useSessionStatusStore.getState().connect();
    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.snapshot",
      payload: { seq: 4, states: {} },
    });

    expect(useWsSessionStore.getState().sessions.s27.lifecycle.phase).toBe("active");
  });

  it("ignores an update the snapshot already folded in", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    useSessionStatusStore.getState().connect();
    const ws = MockWebSocket.instances.at(-1);
    ws?.simulateMessage({
      domain: "app",
      action: "session_status.snapshot",
      payload: { seq: 10, epoch: 1, states: {} },
    });

    // Buffered between subscribe and snapshot: its idle successor is folded in.
    ws?.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { session_id: 25, feature_id: 2, status: "agent", seq: 9, epoch: 1 },
    });
    expect(useSessionStatusStore.getState().bySession[25]).toBeUndefined();

    ws?.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { session_id: 25, feature_id: 2, status: "agent", seq: 11, epoch: 1 },
    });
    expect(useSessionStatusStore.getState().bySession[25]?.status).toBe("agent");
  });

  it("keeps a new turn start that arrives with an unchanged status", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    useSessionStatusStore.setState({
      bySession: {
        26: { status: "agent", kind: null, featureId: 2, seq: 1, turnStartedAtMs: 1_000 },
      },
    });

    useSessionStatusStore.getState().connect();
    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: {
        session_id: 26,
        feature_id: 2,
        status: "agent",
        seq: 2,
        turn_started_at_ms: 5_000,
      },
    });

    expect(useSessionStatusStore.getState().bySession[26]?.turnStartedAtMs).toBe(5_000);
  });

  it("clears a pending gate when the session leaves the question state", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);

    const session = createSessionEntry();
    session.sessionDbId = 30;
    // Mirror of a gate that another device answered: this device still shows it.
    session.lifecycle = transitionTurn(session.lifecycle, { type: "permission_requested" });
    session.pendingPermission = {
      requestId: "req-1",
      toolName: "Bash",
      input: {},
      description: "",
      pattern: "",
      options: [],
    };
    session.pendingRequestId = "req-1";
    useWsSessionStore.setState({ sessions: { s3: session } });
    useSessionStatusStore.setState({
      bySession: { 30: { status: "question", kind: "permission", featureId: 3, seq: 1 } },
    });

    useSessionStatusStore.getState().connect();
    const ws = MockWebSocket.instances.at(-1);
    // Another device answered → backend broadcasts the session back to "agent".
    ws?.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: { session_id: 30, feature_id: 3, status: "agent", kind: null, seq: 2 },
    });

    const updated = useWsSessionStore.getState().sessions.s3;
    expect(updated.pendingPermission).toBeNull();
    expect(updated.pendingRequestId).toBe("");
  });

  it("tracks the active gate request id from snapshots and updates", () => {
    vi.stubGlobal("WebSocket", MockWebSocket);
    useSessionStatusStore.getState().connect();

    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.snapshot",
      payload: {
        seq: 1,
        states: {
          31: {
            session_id: 31,
            feature_id: 3,
            status: "question",
            kind: "permission",
            request_id: "req-31",
          },
        },
      },
    });

    expect(useSessionStatusStore.getState().hasSnapshot).toBe(true);
    expect(useSessionStatusStore.getState().bySession[31]?.requestId).toBe("req-31");

    MockWebSocket.instances.at(-1)?.simulateMessage({
      domain: "app",
      action: "session_status.update",
      payload: {
        session_id: 31,
        feature_id: 3,
        status: "question",
        kind: "permission",
        request_id: "req-32",
        seq: 2,
      },
    });

    expect(useSessionStatusStore.getState().bySession[31]?.requestId).toBe("req-32");
  });

  it("invalidates editor content and tree caches when file watcher events arrive", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    const handled = handleAppEnvelope("editor", "file_tree.changed", {
      project_path: "/workspace",
    });

    expect(handled).toBe(true);
    const predicate = getInvalidatePredicate(invalidateSpy.mock.calls[0]?.[0]);
    expect(predicate({ queryKey: ["/api/editor/read", { file_path: "a.ts" }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/read-image", { file_path: "a.png" }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree", { project_id: 1 }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree-all", { project_id: 1 }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/editor/tree-count", { project_id: 1 }] })).toBe(false);
    expect(predicate({ queryKey: ["/api/editor/search", { query: "a" }] })).toBe(true);
    expect(predicate({ queryKey: ["/api/sessions"] })).toBe(false);
    invalidateSpy.mockRestore();
  });

  it("refetches the feature and lists when an 'updated' feature_event arrives", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    const handled = handleAppEnvelope("app", "feature_event", {
      feature_id: 7,
      action: "updated",
    });

    expect(handled).toBe(true);
    // An auto-name reaches us as "updated": both the individual feature (open
    // header REST fallback) and every per-project list must refresh.
    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey?.[0],
    );
    expect(keys).toContain("/api/features/7");
    expect(keys).toContain("/api/features");
    invalidateSpy.mockRestore();
  });

  it("scopes a 'reordered' feature_event to the cached feature's project", () => {
    // Seed the per-project list cache so the handler can resolve the project.
    queryClient.setQueryData(getListFeaturesQueryKey({ project_id: 4, include_archived: true }), [
      { id: 7, project_id: 4 } as Feature,
    ]);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    handleAppEnvelope("app", "feature_event", { feature_id: 7, action: "reordered" });

    // A new user message reshuffles only its own project's list: scope the
    // list refetch to that project. The prompt also recorded the provider and
    // model the conversation's own record shows ("For me" rows read it).
    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey,
    );
    expect(keys).toContainEqual(["/api/features", { project_id: 4 }]);
    expect(keys).toContainEqual(["/api/features/7"]);
    expect(keys).not.toContainEqual(["/api/features"]);
    invalidateSpy.mockRestore();
    queryClient.clear();
  });

  it("falls back to all lists for a 'reordered' feature_event with no cached feature", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    handleAppEnvelope("app", "feature_event", { feature_id: 7, action: "reordered" });

    // Uncached (e.g. a collapsed project on another device): broad list
    // invalidation. The record refetch only reaches a mounted observer.
    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey,
    );
    expect(keys).toContainEqual(["/api/features"]);
    expect(keys).toContainEqual(["/api/features/7"]);
    invalidateSpy.mockRestore();
  });

  // Replaces a cache-shaped guess: the old code refetched after *any* canonical
  // user message whose arrival happened to coincide with an overdue cached
  // schedule, and never learned about a run whose conversation wasn't open.
  it("refetches only the schedule lists when a schedule_event arrives", () => {
    resetScheduleInvalidationForTest();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    const handled = handleAppEnvelope("app", "schedule_event", { schedule_id: 3 });

    expect(handled).toBe(true);
    // The param-less prefix — every per-conversation and per-project variant
    // hangs off it. The conversation lists are deliberately untouched: a run
    // that spawns one emits `Created` and a run into an existing one emits
    // `Reordered`, so invalidating here would just duplicate that, more broadly.
    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey?.[0],
    );
    expect(keys).toEqual(["/api/schedules"]);
    invalidateSpy.mockRestore();
  });

  // The scheduler fires up to MAX_RUNS_PER_TICK schedules per tick, and a
  // "Run now" click reaches the same invalidation twice — once from the
  // mutation, once from the broadcast echoing back.
  it("coalesces a burst of schedule_events into one refetch", () => {
    resetScheduleInvalidationForTest();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    for (let i = 0; i < 5; i++) {
      handleAppEnvelope("app", "schedule_event", { schedule_id: i });
    }

    // Leading edge only — a lone event is never delayed, and the rest collapse
    // into the trailing run after the settle window.
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    invalidateSpy.mockRestore();
  });

  it("refetches only the lists, drafts included, for a deleted feature_event", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    handleAppEnvelope("app", "feature_event", { feature_id: 7, action: "deleted" });

    // No single-feature refetch: it would 404.
    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey?.[0],
    );
    expect(keys).toContain("/api/features");
    const lists = getInvalidatePredicate(invalidateSpy.mock.calls.at(-1)?.[0]);
    expect(lists({ queryKey: ["/api/features/drafts"] })).toBe(true);
    expect(keys).not.toContain("/api/features/7");
    invalidateSpy.mockRestore();
  });

  it("scopes a created feature_event with project_id to that project's list", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    handleAppEnvelope("app", "feature_event", { feature_id: 9, project_id: 4, action: "created" });

    const keys = invalidateSpy.mock.calls.map(
      (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey,
    );
    expect(keys).toContainEqual(["/api/features", { project_id: 4 }]);
    expect(keys).not.toContainEqual(["/api/features"]);
    // A draft whose first prompt was sent is created too: its screen must know.
    expect(keys).toContainEqual(["/api/features/9"]);
    const lists = getInvalidatePredicate(invalidateSpy.mock.calls.at(-1)?.[0]);
    expect(lists({ queryKey: ["/api/features/drafts"] })).toBe(true);
    invalidateSpy.mockRestore();
  });

  it("refetches the drafts and the conversation, never the lists, for a draft feature_event", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    handleAppEnvelope("app", "feature_event", { feature_id: 9, project_id: 4, action: "draft" });

    const keys = () =>
      invalidateSpy.mock.calls.map(
        (c) => (c[0] as { queryKey?: unknown[] } | undefined)?.queryKey?.[0],
      );
    await vi.waitFor(() => expect(keys()).toContain("/api/features/drafts"));
    expect(keys()).toContain("/api/features/9");
    expect(keys()).not.toContain("/api/features");
    invalidateSpy.mockRestore();
  });

  it("refetches only the conversation's settings when its attached files come or go", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    handleAppEnvelope("app", "feature_event", { feature_id: 9, action: "attachments" });
    expect(invalidateSpy.mock.calls).toEqual([[{ queryKey: ["/api/features/9/settings"] }]]);
    invalidateSpy.mockRestore();
  });
});

// Exercise the same explicit composition that production installs before mounting.
let disposeSessionIntegration: () => void;
beforeEach(() => {
  disposeSessionIntegration = installSessionIntegration();
});
afterEach(() => disposeSessionIntegration());
