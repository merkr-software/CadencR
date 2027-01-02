// @vitest-environment happy-dom
/**
 * The app socket (session status, app events) through the shared lifecycle
 * (`lib/ws-lifecycle`), with the real reconnect registry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import {
  clearRateLimit,
  isRateLimited,
  unregisterReconnector,
  WS_RATE_LIMIT_RETRY_MS,
} from "@/lib/ws-reconnect";
import { QueryObserver } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { createAppWsConnection } from "./session-status-connection";
import {
  installSessionStatusEffects,
  useSessionStatusStore,
  type SessionStatusState,
} from "./session-status-store";
import { isSessionIdle } from "./session-status-selectors";
import { useConnectionStatusStore } from "./connection-status-store";

vi.mock("./forge-visibility", () => ({ subscribeForgeStatus: vi.fn(() => vi.fn()) }));
vi.mock("./pr-autopilot-store", () => ({ refreshPrAutopilots: vi.fn() }));
vi.mock("./pr-status-hydration", () => ({
  hydratePrStatuses: vi.fn().mockResolvedValue(undefined),
}));

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  private listeners: Record<string, Array<(event: unknown) => void>> = {};
  constructor() {
    MockWebSocket.instances.push(this);
  }
  addEventListener(event: string, callback: (event: unknown) => void) {
    (this.listeners[event] ??= []).push(callback);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  fire(event: string, payload: unknown = {}) {
    for (const callback of this.listeners[event] ?? []) callback(payload);
  }
  open() {
    this.readyState = 1;
    this.fire("open");
  }
  drop(code: number) {
    this.readyState = 3;
    this.fire("close", { code });
  }
  subscriptions(): string[] {
    return this.sent
      .map((raw) => (JSON.parse(raw) as { action: string }).action)
      .filter((action) => action.startsWith("subscribe."));
  }
}

function harness() {
  return createStore<SessionStatusState>((set, get) => ({
    bySession: {},
    isConnected: false,
    connectionEpoch: 0,
    hasSnapshot: false,
    epoch: null,
    snapshotSeq: 0,
    ...createAppWsConnection(set, get, vi.fn()),
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", MockWebSocket);
  MockWebSocket.instances = [];
});
afterEach(() => {
  clearRateLimit();
  unregisterReconnector("app-ws");
  useConnectionStatusStore.getState().clearSource("app-ws");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("app socket lifecycle", () => {
  it("waits for the new socket's snapshot before treating an absent session as idle", async ({
    onTestFinished,
  }) => {
    const dispose = installSessionStatusEffects({
      handleEnvelope: vi.fn(),
      snapshotApplied: vi.fn(),
      updateApplied: vi.fn(),
    });
    onTestFinished(() => {
      useSessionStatusStore.getState().disconnect();
      useSessionStatusStore.setState(useSessionStatusStore.getInitialState());
      dispose();
    });
    const snapshot = (socket: MockWebSocket, payload: object) =>
      socket.fire("message", {
        data: JSON.stringify({
          id: "app-test",
          domain: "app",
          action: "session_status.snapshot",
          payload,
        }),
      });
    const previous = { states: { 7: { feature_id: 1, status: "agent" } }, seq: 4, epoch: 1 };
    const status = useSessionStatusStore.getState;
    status().connect();
    const first = MockWebSocket.instances.at(-1)!;
    first.open();
    snapshot(first, previous);
    expect(isSessionIdle(status(), 8)).toBe(true);
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(WS_RATE_LIMIT_RETRY_MS * 3);
    const second = MockWebSocket.instances.at(-1)!;
    second.open();
    snapshot(first, { states: {}, seq: 5, epoch: 1 });
    expect(status().bySession[7]?.status).toBe("agent");
    expect(isSessionIdle(status(), 8)).toBe(false);
    snapshot(second, previous);
    expect(isSessionIdle(status(), 8)).toBe(true);
    second.drop(1006);
    await vi.advanceTimersByTimeAsync(WS_RATE_LIMIT_RETRY_MS * 3);
    const third = MockWebSocket.instances.at(-1)!;
    third.open();
    expect(isSessionIdle(status(), 8)).toBe(false);
    snapshot(third, { states: {}, seq: 1, epoch: 2 });
    expect(isSessionIdle(status(), 7)).toBe(true);
    expect(isSessionIdle(status(), 8)).toBe(true);
  });

  it("holds every socket off on an overload close, then reconnects and replays its subscriptions", async () => {
    const store = harness();
    store.getState().connect();
    const first = MockWebSocket.instances[0];
    first.open();
    const subscribed = first.subscriptions();
    expect(subscribed).toContain("subscribe.session_status");

    first.drop(1013);
    // One overloaded service: the other sockets wait too.
    expect(isRateLimited()).toBe(true);
    expect(store.getState().isConnected).toBe(false);
    expect(useConnectionStatusStore.getState().sources["app-ws"]?.status).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(WS_RATE_LIMIT_RETRY_MS - 100);
    expect(MockWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(MockWebSocket.instances).toHaveLength(2);

    const second = MockWebSocket.instances[1];
    second.open();
    expect(second.subscriptions()).toEqual(subscribed);
    expect(store.getState().connectionEpoch).toBe(2);
    expect(useConnectionStatusStore.getState().sources["app-ws"]?.status).toBe("connected");
    store.getState().disconnect();
  });

  it("reads limits again after a reconnect: a change sent meanwhile was missed", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const quotaReads = () =>
      invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === "/api/quotas").length;
    const store = harness();
    store.getState().connect();
    MockWebSocket.instances[0].open();
    const before = quotaReads();
    MockWebSocket.instances[0].drop(1013);
    await vi.advanceTimersByTimeAsync(WS_RATE_LIMIT_RETRY_MS + 100);
    MockWebSocket.instances[1].open();
    expect(quotaReads()).toBe(before + 1);
    store.getState().disconnect();
    invalidate.mockRestore();
  });

  it("reads goals again after a reconnect: a change sent meanwhile was missed", async () => {
    const read = vi.fn(() => Promise.resolve(null));
    const observer = new QueryObserver(queryClient, {
      queryKey: ["/api/sessions/7/goal"],
      queryFn: read,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    const store = harness();
    store.getState().connect();
    await vi.advanceTimersByTimeAsync(0);
    read.mockClear();
    MockWebSocket.instances[0].open();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    unsubscribe();
    queryClient.removeQueries({ queryKey: ["/api/sessions/7/goal"] });
    store.getState().disconnect();
  });

  it("retries once for an error and the close that follows it", async () => {
    const store = harness();
    store.getState().connect();
    const first = MockWebSocket.instances[0];
    first.open();
    first.fire("error");
    first.drop(1006);
    await vi.advanceTimersByTimeAsync(WS_RATE_LIMIT_RETRY_MS * 3);
    expect(MockWebSocket.instances).toHaveLength(2);
    store.getState().disconnect();
  });
});
