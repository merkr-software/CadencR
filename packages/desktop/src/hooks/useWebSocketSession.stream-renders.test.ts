// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { AgentBlockData } from "@/types/agent-block";

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureAgentState: vi.fn(() => ({ data: undefined, isLoading: false })),
}));
vi.mock("@/hooks/ws-session-retention", () => ({ retainWsSession: () => () => {} }));

import { useSessionTranscript, useWebSocketSessionControls } from "./useWebSocketSession";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";

const SESSION_ID = "ws-feature-7";

function patchSession(patch: Partial<SessionEntry>): void {
  useWsSessionStore.setState((state) => ({
    sessions: { ...state.sessions, [SESSION_ID]: { ...state.sessions[SESSION_ID], ...patch } },
  }));
}

/** A streamed token: new block objects, as the store's delta mutations produce. */
function streamDelta(text: string): void {
  const block = { id: "assistant-1", type: "text", content: text } as AgentBlockData;
  patchSession({ blocks: [block], rootBlocks: [block] });
}

beforeEach(() => {
  vi.spyOn(useWsSessionStore.getState(), "connect").mockImplementation(() => {});
  useWsSessionStore.setState({
    sessions: { [SESSION_ID]: { ...createSessionEntry(), persistedLoaded: true } },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  useWsSessionStore.setState({ sessions: {} });
});

describe("session controls during a stream", () => {
  it("keeps the controls snapshot while the transcript streams", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useWebSocketSessionControls(SESSION_ID, 7);
    });
    act(() => streamDelta("Hel"));
    const afterFirstBlock = { snapshot: result.current, renders };

    act(() => streamDelta("Hello"));
    act(() => streamDelta("Hello, wor"));

    expect(result.current).toBe(afterFirstBlock.snapshot);
    expect(renders).toBe(afterFirstBlock.renders);
    expect(result.current.hasBlocks).toBe(true);
  });

  it("follows a control change", () => {
    const { result } = renderHook(() => useWebSocketSessionControls(SESSION_ID, 7));

    act(() => patchSession({ permissionMode: "plan" }));

    expect(result.current.permissionMode).toBe("plan");
  });

  it("gives the transcript every streamed token", () => {
    const { result } = renderHook(() => useSessionTranscript(SESSION_ID, null));

    act(() => streamDelta("Hel"));
    act(() => streamDelta("Hello"));

    expect(result.current.blocks).toEqual([{ id: "assistant-1", type: "text", content: "Hello" }]);
    expect(result.current.status).toBe("idle");
  });
});
