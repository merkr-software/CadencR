import { beforeEach, describe, expect, it } from "vitest";
import { installRemoteSessionSync, syncRemoteSessions } from "@/lib/mesh/remote-session-sync";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import type { SessionStatusEntry } from "@/stores/session-status-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";

const NODE = "node-b";
const REMOTE = `ws-remote-${NODE}-4`;
const OTHER = "ws-remote-node-c-4";

const question = (requestId: string): SessionStatusEntry => ({
  status: "question",
  kind: "question",
  featureId: 4,
  seq: 1,
  requestId,
});

function seed(sessionId: string): void {
  useWsSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [sessionId]: {
        ...createSessionEntry(),
        sessionDbId: 9,
        pendingRequestId: "req-1",
        pendingQuestions: [{ question: "ping or pong?" }] as never,
      },
    },
  }));
}

describe("syncRemoteSessions", () => {
  beforeEach(() => {
    useWsSessionStore.setState({ sessions: {} });
    seed(REMOTE);
    seed(OTHER);
  });

  it("closes a gate answered elsewhere once that machine's book says so", () => {
    syncRemoteSessions(NODE, { 9: question("req-1") }, {});
    const session = useWsSessionStore.getState().sessions[REMOTE];
    expect(session?.pendingRequestId).toBe("");
    expect(session?.pendingQuestions).toEqual([]);
    // Another machine's session with the same ids is left alone.
    expect(useWsSessionStore.getState().sessions[OTHER]?.pendingRequestId).toBe("req-1");
  });

  it("keeps a newer gate than the one that closed", () => {
    syncRemoteSessions(NODE, { 9: question("req-0") }, {});
    expect(useWsSessionStore.getState().sessions[REMOTE]?.pendingRequestId).toBe("req-1");
  });

  it("follows each machine's book once installed, and stops when removed", () => {
    const book = (bySession: Record<number, SessionStatusEntry>) => ({
      byMachine: { [NODE]: { epoch: 1, snapshotSeq: 1, bySession, byFeature: {} } },
    });
    useRemoteStatusStore.setState(book({ 9: question("req-1") }));
    const remove = installRemoteSessionSync();
    try {
      useRemoteStatusStore.setState(book({}));
    } finally {
      remove();
    }
    expect(useWsSessionStore.getState().sessions[REMOTE]?.pendingRequestId).toBe("");
    expect(useWsSessionStore.getState().sessions[OTHER]?.pendingRequestId).toBe("req-1");

    seed(REMOTE);
    useRemoteStatusStore.setState(book({ 9: question("req-1") }));
    useRemoteStatusStore.setState(book({}));
    expect(useWsSessionStore.getState().sessions[REMOTE]?.pendingRequestId).toBe("req-1");
  });
});
