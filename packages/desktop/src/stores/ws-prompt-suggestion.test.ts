import { describe, expect, it, vi } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import { handleEnvelope, type StoreAccessors } from "./ws-envelope-handler";
import { SessionTransportRegistry } from "./ws-session-transport";
import { useWsSessionStore } from "./ws-session-store";
import { createSessionEntry, type SessionEntry, type WsSessionStore } from "./ws-session-types";
import { patchSessionEntry } from "./ws-session-update";

const BLOCKS: AgentBlockData[] = [
  { id: "msg-1", type: "user_message", content: "add a test" },
  { id: "msg-2", type: "text", content: "done" },
];

/** A connected conversation whose turn just ended. */
function atRest(patch: Partial<SessionEntry> = {}): SessionEntry {
  return {
    ...createSessionEntry(),
    isConnected: true,
    sessionDbId: 42,
    currentSelection: { providerId: "claude_code", modelId: "haiku" },
    lifecycle: { phase: "terminal", reason: "completed" },
    blocks: BLOCKS,
    ...patch,
  };
}

function receive(session: SessionEntry, payload: unknown): SessionEntry {
  let state = { sessions: { s1: session } } as unknown as WsSessionStore;
  const ctx: StoreAccessors = {
    get: () => state,
    set: (partial: Partial<WsSessionStore>) => {
      state = { ...state, ...partial };
    },
    transport: new SessionTransportRegistry(),
    getSession: (id: string) => state.sessions[id],
  };
  handleEnvelope(ctx, "s1", { domain: "session", action: "prompt_suggestion", payload });
  return state.sessions.s1;
}

const SUGGESTED = { session_id: "42", text: "run the tests\nand commit" };

describe("receiving a suggestion", () => {
  it("keeps it for the session it names", () => {
    expect(receive(atRest(), SUGGESTED).promptSuggestion).toBe("run the tests\nand commit");
    expect(receive(atRest(), { ...SUGGESTED, session_id: "43" }).promptSuggestion).toBeNull();
    expect(receive(atRest({ sessionDbId: null }), SUGGESTED).promptSuggestion).toBeNull();
  });

  it.each<[string, Partial<SessionEntry>]>([
    ["a turn is running", { lifecycle: { phase: "active" } }],
    ["the agent asks something", { lifecycle: { phase: "paused", reason: "question" } }],
    [
      "a plan waits for approval",
      { pendingPlanApproval: {} as SessionEntry["pendingPlanApproval"] },
    ],
    ["the socket is closed", { isConnected: false }],
  ])("drops it when %s", (_, patch) => {
    expect(receive(atRest(patch), SUGGESTED).promptSuggestion).toBeNull();
  });

  it("drops a malformed one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(receive(atRest(), { session_id: "42", text: "  " }).promptSuggestion).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("a suggestion once shown", () => {
  const shown = atRest({ promptSuggestion: "run the tests" });

  it.each<[string, Partial<SessionEntry>]>([
    ["a turn starts", { lifecycle: { phase: "active" } }],
    ["the connection drops", { isConnected: false }],
    ["the conversation is rewound", { blocks: BLOCKS.slice(0, 1) }],
    ["the agent changes", { currentSelection: { providerId: "codex", modelId: "gpt" } }],
    ["the model changes", { currentSelection: { providerId: "claude_code", modelId: "opus" } }],
    ["the conversation gets another session", { sessionDbId: 43 }],
  ])("goes away when %s", (_, patch) => {
    expect(patchSessionEntry(shown, patch).promptSuggestion).toBeNull();
  });

  it("stays while the conversation does not move", () => {
    const closing: AgentBlockData = { id: "msg-3", type: "text", content: "Worked for 3 s" };
    const next = patchSessionEntry(shown, {
      blocks: [...BLOCKS, closing],
      currentSelection: { providerId: "claude_code", modelId: "haiku" },
    });
    expect(next.promptSuggestion).toBe("run the tests");
  });

  // The composer empties a moment before the turn starts.
  it("goes away as soon as a message is sent", () => {
    useWsSessionStore.setState({ sessions: { s1: { ...shown, serverSessionId: "42" } } });
    useWsSessionStore.getState().sendPrompt("s1", "commit");
    const sent = useWsSessionStore.getState().sessions.s1;
    expect(sent.lifecycle.phase).toBe("terminal");
    expect(sent.promptSuggestion).toBeNull();
    useWsSessionStore.setState({ sessions: {} });
  });
});
