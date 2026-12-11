import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStatusStore } from "./session-status-store";
import { useWsSessionStore } from "./ws-session-store";
import { setDeltaFlushScheduler } from "./ws-delta-scheduler";
import { updateSession } from "./ws-session-types";
import { resetServerClock } from "@/lib/server-clock";
import { notifyAgentNeedsInput } from "@/lib/notify-agent-done";
import { queryClient } from "@/lib/queryClient";
import { getListFeaturesQueryKey, type Feature } from "@/api/generated";
import { installSessionIntegration } from "@/lib/session-integration";

vi.mock("@/lib/worktreeQueries", () => ({ invalidateWorktreeQueries: vi.fn() }));
vi.mock("@/lib/notify-agent-done", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notify-agent-done")>()),
  isViewingFeature: vi.fn(() => false),
  notifyAgentDone: vi.fn(),
  notifyAgentNeedsInput: vi.fn(),
}));

/** One mock for both sockets: the app socket and the per-feature session socket. */
class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  private listeners: Record<string, Array<(event: unknown) => void>> = {};

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(event: string, cb: (event: unknown) => void): void {
    (this.listeners[event] ??= []).push(cb);
  }

  removeEventListener(): void {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }

  fire(event: string, data?: unknown): void {
    for (const cb of this.listeners[event] ?? []) cb(data ?? {});
  }

  emit(envelope: { domain: string; action: string; payload: unknown }): void {
    this.fire("message", { data: JSON.stringify({ id: "srv", ...envelope }) });
  }
}

const SESSION_DB_ID = 7;
const FEATURE_ID = 70;

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function assistantText(text: string): unknown {
  return {
    blocks: [{ type: "assistant", message: { content: [{ type: "text", text }] } }],
  };
}

function appStatus(appWs: MockWebSocket, seq: number, status: string, extra = {}): void {
  appWs.emit({
    domain: "app",
    action: "session_status.update",
    payload: { session_id: SESSION_DB_ID, feature_id: FEATURE_ID, status, seq, ...extra },
  });
}

/** An initialized conversation on its feature socket, plus a connected app socket. */
async function openConversation(): Promise<{ featureWs: MockWebSocket; appWs: MockWebSocket }> {
  useWsSessionStore.getState().connect("s1");
  const featureWs = MockWebSocket.instances.at(-1)!;
  // Only the feature socket opens: the app socket's open handler needs a DOM.
  featureWs.fire("open");
  await tick();
  featureWs.emit({ domain: "session", action: "initialized", payload: { session_id: "srv-1" } });
  useWsSessionStore.setState((state) =>
    updateSession(state, "s1", { sessionDbId: SESSION_DB_ID, featureId: FEATURE_ID }),
  );
  useSessionStatusStore.getState().connect();
  const appWs = MockWebSocket.instances.at(-1)!;
  return { featureWs, appWs };
}

function session() {
  return useWsSessionStore.getState().sessions.s1;
}

function turnSummaries(): number {
  return session().blocks.filter((block) => block.type === "turn_summary").length;
}

/** The backend writes the turn summary and sends it on the feature socket. */
function backendTurnSummary(featureWs: MockWebSocket): void {
  featureWs.emit({
    domain: "session",
    action: "transcript_block",
    payload: {
      session_id: String(SESSION_DB_ID),
      block: { id: "turn-summary-1", type: "turn_summary", content: "Worked - 1s" },
    },
  });
}

describe("session state across the app and feature sockets", () => {
  let disposeSessionIntegration: () => void;

  beforeEach(() => {
    disposeSessionIntegration = installSessionIntegration();
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    MockWebSocket.instances = [];
    useWsSessionStore.setState({ sessions: {} });
    vi.mocked(notifyAgentNeedsInput).mockClear();
  });

  afterEach(() => {
    disposeSessionIntegration();
    for (const sessionId of Object.keys(useWsSessionStore.getState().sessions)) {
      useWsSessionStore.getState().disconnect(sessionId);
    }
    useSessionStatusStore.getState().disconnect();
    useSessionStatusStore.setState({
      bySession: {},
      connectionEpoch: 0,
      isConnected: false,
      hasSnapshot: false,
      epoch: null,
      snapshotSeq: 0,
    });
    setDeltaFlushScheduler((flush) => flush());
    queryClient.clear();
    resetServerClock();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ends the turn once when the app socket goes idle before the feature socket ends it", async () => {
    const { featureWs, appWs } = await openConversation();
    appStatus(appWs, 1, "agent");
    expect(session().lifecycle).toEqual({ phase: "active" });

    appStatus(appWs, 2, "idle");
    featureWs.emit({ domain: "session", action: "ended", payload: { reason: "turn_complete" } });
    backendTurnSummary(featureWs);

    expect(session().lifecycle).toEqual({ phase: "terminal", reason: "completed" });
    expect(turnSummaries()).toBe(1);
    expect(session().blocks.at(-1)?.type).toBe("turn_summary");
  });

  it("ends the turn once when the feature socket ends it before the app socket goes idle", async () => {
    const { featureWs, appWs } = await openConversation();
    appStatus(appWs, 1, "agent");

    featureWs.emit({ domain: "session", action: "ended", payload: { reason: "turn_complete" } });
    backendTurnSummary(featureWs);
    appStatus(appWs, 2, "idle");

    expect(session().lifecycle).toEqual({ phase: "terminal", reason: "completed" });
    expect(turnSummaries()).toBe(1);
  });

  it.each(["idle", "snapshot", "question"])(
    "applies %s after the pending burst and keeps the lifecycle stable on the next frame",
    async (status) => {
      const { appWs, featureWs } = await openConversation();
      appStatus(appWs, 1, "agent");
      const pending: Array<() => void> = [];
      setDeltaFlushScheduler((flush) => pending.push(flush));
      for (const text of ["last", "words"]) {
        featureWs.emit({ domain: "session", action: "message", payload: assistantText(text) });
      }
      expect(session().blocks).toHaveLength(0);
      if (status === "snapshot") {
        appWs.emit({
          domain: "app",
          action: "session_status.snapshot",
          payload: { seq: 2, states: {} },
        });
      } else {
        appStatus(appWs, 2, status, status === "question" ? { kind: "question" } : {});
      }
      const settled = session();
      expect(settled.blocks.map((block) => block.content)).toEqual(["last", "words"]);
      expect(settled.lifecycle).toEqual(
        status === "question"
          ? { phase: "paused", reason: "question" }
          : { phase: "terminal", reason: "completed" },
      );
      for (const flush of pending) flush();
      expect(session()).toBe(settled);
    },
  );

  it("drains both conversations before applying one idle snapshot", async () => {
    const { appWs, featureWs } = await openConversation();
    useWsSessionStore.getState().connect("s2");
    const second = MockWebSocket.instances.at(-1)!;
    second.fire("open");
    second.emit({ domain: "session", action: "initialized", payload: { session_id: "8" } });
    appStatus(appWs, 1, "agent");
    appStatus(appWs, 2, "agent", { session_id: 8 });
    const pending: Array<() => void> = [];
    setDeltaFlushScheduler((flush) => pending.push(flush));
    featureWs.emit({ domain: "session", action: "message", payload: assistantText("one") });
    second.emit({ domain: "session", action: "message", payload: assistantText("two") });
    appWs.emit({
      domain: "app",
      action: "session_status.snapshot",
      payload: { seq: 3, states: {} },
    });
    const { sessions } = useWsSessionStore.getState();
    expect(sessions.s1.blocks.at(-1)?.content).toBe("one");
    expect(sessions.s2.blocks.at(-1)?.content).toBe("two");
    expect(sessions.s1.lifecycle.phase).toBe("terminal");
    expect(sessions.s2.lifecycle.phase).toBe("terminal");
    for (const flush of pending) flush();
    expect(useWsSessionStore.getState().sessions).toBe(sessions);
  });

  it("leaves streaming batches alone on unrelated, stale and active updates", async () => {
    const { appWs, featureWs } = await openConversation();
    appStatus(appWs, 3, "agent");
    const pending: Array<() => void> = [];
    setDeltaFlushScheduler((flush) => pending.push(flush));
    const before = session();
    featureWs.emit({ domain: "session", action: "message", payload: assistantText("first") });
    appStatus(appWs, 2, "idle");
    appStatus(appWs, 4, "idle", { session_id: 8 });
    appStatus(appWs, 5, "agent", { running_subagents: 1 });
    featureWs.emit({ domain: "session", action: "message", payload: assistantText("second") });
    expect(session()).toBe(before);
    expect(pending).toHaveLength(1);
    pending[0]();
    expect(session().blocks.map((block) => block.content)).toEqual(["first", "second"]);
  });

  it("notifies once when a snapshot shows a session newly awaiting the user", async () => {
    const feature = { id: FEATURE_ID, title: "Plan work", project_id: 1 } as Feature;
    queryClient.setQueryData(getListFeaturesQueryKey({ project_id: 1 }), [feature]);
    const { appWs } = await openConversation();
    const snapshot = (seq: number): void =>
      appWs.emit({
        domain: "app",
        action: "session_status.snapshot",
        payload: {
          seq,
          states: {
            [SESSION_DB_ID]: { feature_id: FEATURE_ID, status: "question", kind: "permission" },
          },
        },
      });

    snapshot(1);
    snapshot(2);

    expect(notifyAgentNeedsInput).toHaveBeenCalledTimes(1);
    expect(notifyAgentNeedsInput).toHaveBeenCalledWith(
      expect.objectContaining({ featureId: FEATURE_ID, featureTitle: "Plan work" }),
    );
    expect(session().lifecycle).toEqual({ phase: "paused", reason: "permission" });
  });
});
