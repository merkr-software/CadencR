import { installSessionPresentationEffects } from "./ws-session-store";
import { updateQuestionDraft, useQuestionDraftStore } from "./question-drafts";
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { toast } from "@/lib/toast";
import { useWsSessionStore } from "./ws-session-store";
import { applyMutations, createStreamingState } from "./ws-message-processing";
import { BLOCK_CONTENT_MAX_CHARS, TRUNCATION_NOTICE } from "@/lib/block-content-budget";
import { updateSession } from "./ws-session-types";
import { savedTodosOf } from "./ws-task-todos";
import type { AgentBlockData } from "@/types/agent-block";
import { resetRowSummaryRefreshForTest } from "@/lib/row-summary-refresh";
import { invalidateWorktreeQueries } from "@/lib/worktreeQueries";
import { forceReconnectAll } from "@/lib/ws-reconnect";
import { queryClient } from "@/lib/queryClient";
import { agentCatalogKey } from "@/lib/workspace-provider";
import { setProviderCatalogMetadata } from "@/lib/provider-catalog-registry";

vi.mock("@/lib/worktreeQueries", () => ({
  invalidateWorktreeQueries: vi.fn(),
}));

// --- Mock WebSocket ---

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  private listeners: Record<string, Array<(...args: unknown[]) => void>> = {};

  constructor(_url: string) {
    MockWebSocket.instances.push(this);
    Promise.resolve().then(() => this.fireEvent("open"));
  }

  addEventListener(event: string, cb: (...args: unknown[]) => void) {
    (this.listeners[event] ??= []).push(cb);
  }

  removeEventListener() {}

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }

  fireEvent(event: string, data?: unknown) {
    for (const cb of this.listeners[event] ?? []) {
      cb(data ?? {});
    }
  }

  simulateMessage(envelope: { domain: string; action: string; ref?: string; payload: unknown }) {
    const raw = JSON.stringify({ id: "srv-1", ...envelope });
    this.fireEvent("message", { data: raw });
  }

  static reset() {
    MockWebSocket.instances = [];
  }
}

Object.assign(MockWebSocket, { OPEN: 1, CONNECTING: 0, CLOSED: 3 });

let disposePresentation: () => void;

beforeEach(() => {
  disposePresentation = installSessionPresentationEffects({ onUserPromptDispatched: vi.fn() });
  useQuestionDraftStore.setState({ drafts: new Map() });
  MockWebSocket.reset();
  canonicalMessageSequence = 1000;
  useWsSessionStore.setState({ sessions: {} });
  vi.stubGlobal("WebSocket", MockWebSocket);
  vi.stubGlobal("window", { ...globalThis.window });
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.mocked(invalidateWorktreeQueries).mockClear();
});

afterEach(() => {
  disposePresentation();
  // Disconnect all sessions to close WebSocket connections and clear pending state
  const store = useWsSessionStore.getState();
  for (const sessionId of Object.keys(store.sessions)) {
    store.disconnect(sessionId);
  }
  for (const id of activeTimerIds) clearTimeout(id);
  activeTimerIds.clear();
  vi.restoreAllMocks();
});

function getWs(): MockWebSocket {
  return MockWebSocket.instances[MockWebSocket.instances.length - 1];
}

function tick(): Promise<void> {
  return new Promise((resolve) => {
    const id = setTimeout(() => {
      activeTimerIds.delete(id);
      resolve();
    }, 10);
    activeTimerIds.add(id);
  });
}

const activeTimerIds = new Set<ReturnType<typeof setTimeout>>();
let canonicalMessageSequence = 1000;

function nextCanonicalMessageId(): number {
  const messageId = canonicalMessageSequence;
  canonicalMessageSequence += 1;
  return messageId;
}

function simulateCanonicalUserMessage(
  ws: MockWebSocket,
  text: string,
  messageUuid: string,
  promptDeliveryState?: "pending_agent",
  messageId = nextCanonicalMessageId(),
): void {
  ws.simulateMessage({
    domain: "session",
    action: "user_message",
    payload: {
      message_id: messageId,
      message_uuid: messageUuid,
      text,
      created_at: "2026-07-12T20:00:00Z",
      ...(promptDeliveryState ? { prompt_delivery_state: promptDeliveryState } : {}),
    },
  });
}

function lastSentEnvelope(ws: MockWebSocket, action: string): Record<string, unknown> {
  const envelope = ws.sent
    .map((raw) => JSON.parse(raw) as Record<string, unknown>)
    .findLast((candidate) => candidate.action === action);
  if (!envelope) throw new Error(`missing ${action} envelope`);
  return envelope;
}

async function connectInitializedSession(sessionId = "s1"): Promise<{
  store: ReturnType<typeof useWsSessionStore.getState>;
  ws: MockWebSocket;
}> {
  const store = useWsSessionStore.getState();
  store.connect(sessionId);
  await tick();
  const ws = getWs();
  ws.simulateMessage({
    domain: "session",
    action: "initialized",
    payload: { session_id: "srv-1", provider: "claude_code", model: "opus" },
  });
  return { store, ws };
}

function simulatePermissionRequest(ws: MockWebSocket, requestId: string): void {
  ws.simulateMessage({
    domain: "session",
    action: "permission.request",
    payload: {
      request_id: requestId,
      tool_name: "Bash",
      tool_input: { command: "pnpm test" },
      description: "Run tests",
      options: [{ decision: "allow_once", label: "Allow once", description: "Once" }],
    },
  });
}

function simulateQuestionRequest(ws: MockWebSocket, requestId: string): void {
  ws.simulateMessage({
    domain: "session",
    action: "permission.request",
    payload: {
      request_id: requestId,
      tool_name: "AskUserQuestion",
      tool_input: { question: "Which model?", options: ["Sonnet", "Opus"] },
    },
  });
}

describe("ws-session-store", () => {
  it("connect creates a WebSocket and sets isConnected on open", async () => {
    useWsSessionStore.getState().connect("s1");
    await tick();
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session).toBeDefined();
    expect(session.isConnected).toBe(true);
    expect(MockWebSocket.instances.length).toBe(1);
  });

  it("connect is a no-op if already connected", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    store.connect("s1");
    store.connect("s1");
    expect(MockWebSocket.instances.length).toBe(1);
  });

  it("connect creates new connection if previous was closed", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws1 = getWs();
    ws1.readyState = MockWebSocket.CLOSED;
    store.connect("s1");
    await tick();
    expect(MockWebSocket.instances.length).toBe(2);
  });

  it("ignores events from a replaced connection", async () => {
    const { store, ws: staleWs } = await connectInitializedSession();

    staleWs.readyState = MockWebSocket.CLOSED;
    store.connect("s1");
    await tick();
    const currentWs = getWs();
    expect(currentWs).not.toBe(staleWs);

    store.sendPrompt("s1", "hello from mobile");
    const prompt = JSON.parse(currentWs.sent.at(-1) ?? "{}");
    simulateCanonicalUserMessage(currentWs, "hello from mobile", prompt.payload.message_uuid);
    const currentSentBeforeStaleEvents = currentWs.sent.length;
    staleWs.fireEvent("open");
    staleWs.simulateMessage({
      domain: "session",
      action: "user_message",
      payload: {
        message_id: 9999,
        message_uuid: "293319b5-bf87-48a4-a454-cf9a452d3581",
        text: "stale",
        created_at: "2026-07-12T20:00:00Z",
      },
    });
    staleWs.fireEvent("error");
    staleWs.fireEvent("close");

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.isConnected).toBe(true);
    expect(currentWs.sent).toHaveLength(currentSentBeforeStaleEvents);
    expect(session.blocks.filter((block) => block.type === "user_message")).toHaveLength(1);
  });

  it("disconnect closes the WebSocket and removes the session", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.disconnect("s1");
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(useWsSessionStore.getState().sessions["s1"]).toBeUndefined();
  });

  it("release closes the connection without stopping the runtime", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    store.release("s1");
    const actions = ws.sent.map((raw) => JSON.parse(raw).action);
    expect(actions).not.toContain("destroy");
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(useWsSessionStore.getState().sessions["s1"]).toBeUndefined();
  });

  it("sendPrompt waits for the canonical backend event without marking the agent running", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    store.sendPrompt("s1", "hello");
    let session = useWsSessionStore.getState().sessions["s1"];
    expect(session.lifecycle).toEqual({ phase: "idle" });
    expect(session.blocks).toHaveLength(0);
    const prompt = JSON.parse(ws.sent.at(-1) ?? "{}");
    simulateCanonicalUserMessage(ws, "hello", prompt.payload.message_uuid);
    session = useWsSessionStore.getState().sessions["s1"];
    expect(session.blocks.length).toBe(1);
    expect(session.blocks[0].type).toBe("user_message");
    expect(session.blocks[0].content).toBe("hello");
  });

  it("sendPrompt includes selected profile in prompt payload", async () => {
    const { store, ws } = await connectInitializedSession();

    store.sendPrompt("s1", "hello", { claudeProfile: "bedrock" });

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent.at(-1)).toMatchObject({
      domain: "session",
      action: "prompt.send",
      payload: {
        session_id: "srv-1",
        text: "hello",
        profile: "bedrock",
      },
    });
  });

  it("sendPrompt carries one message UUID and hydrates identity from the canonical event", async () => {
    const { store, ws } = await connectInitializedSession();

    store.sendPrompt("s1", "hello");

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    const messageUuid = sent.at(-1).payload.message_uuid;
    expect(messageUuid).toEqual(expect.any(String));
    expect(sent.at(-1).payload.track_prompt_receipt).toBeUndefined();
    expect(useWsSessionStore.getState().sessions["s1"].blocks).toHaveLength(0);

    simulateCanonicalUserMessage(ws, "hello", messageUuid, undefined, 4242);
    const block = useWsSessionStore.getState().sessions["s1"].blocks.at(-1);
    expect(block).toMatchObject({
      id: "msg-4242",
      messageDbId: 4242,
      messageUuid,
    });
  });

  it("setProfile sends a session-scoped profile.set envelope", async () => {
    const { store, ws } = await connectInitializedSession();

    store.setProfile("s1", "bedrock");

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent.at(-1)).toMatchObject({
      domain: "session",
      action: "profile.set",
      payload: {
        session_id: "srv-1",
        profile: "bedrock",
      },
    });
  });

  it("sends presence-aware runtime override patches including explicit null and false", async () => {
    const { store, ws } = await connectInitializedSession();
    const pending = store.setRuntimeOverrides("s1", { model: null, fast_mode: false });
    const envelope = ws.sent.map((raw) => JSON.parse(raw)).at(-1);
    expect(envelope).toMatchObject({
      domain: "session",
      action: "runtime_overrides.set",
      payload: { session_id: "srv-1", runtime_overrides: { model: null, fast_mode: false } },
    });
    ws.simulateMessage({
      domain: "session",
      action: "runtime_overrides.set.ok",
      ref: envelope.id,
      payload: { ok: true },
    });
    await pending;
  });

  it("applies the confirmed snapshot from a correlated runtime override reply", async () => {
    const { store, ws } = await connectInitializedSession();
    const pending = store.setRuntimeOverrides("s1", { thinking_effort: null });
    const envelope = JSON.parse(ws.sent[ws.sent.length - 1]);

    expect(useWsSessionStore.getState().sessions["s1"].runtimeOverridesPending).toBe(true);
    ws.simulateMessage({
      domain: "session",
      action: "runtime_overrides.changed",
      ref: envelope.id,
      payload: {
        runtime_overrides: { model: null, thinking_effort: null, fast_mode: null },
        effective: { model: "gpt-5", thinking_effort: "low", fast_mode: false },
      },
    });
    await pending;

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.runtimeOverrides).toEqual({
      model: null,
      thinking_effort: null,
      fast_mode: null,
    });
    expect(session.currentThinkingEffort).toBe("low");
    expect(session.runtimeOverridesPending).toBe(false);
  });

  it("rejects a failed runtime override without changing confirmed state", async () => {
    const { store, ws } = await connectInitializedSession();
    const pending = store.setRuntimeOverrides("s1", { fast_mode: false });
    const envelope = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(useWsSessionStore.getState().sessions["s1"].runtimeOverridesPending).toBe(true);
    ws.simulateMessage({
      domain: "session",
      action: "error",
      ref: envelope.id,
      payload: { error: "Profile rejected" },
    });
    await expect(pending).rejects.toThrow("Profile rejected");
    expect(useWsSessionStore.getState().sessions["s1"].runtimeOverrides).toBeUndefined();
    expect(useWsSessionStore.getState().sessions["s1"].runtimeOverridesPending).toBe(false);
  });

  it("sendPrompt marks mid-turn messages as pending when prompt receipts are supported", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "opencode",
        supports_prompt_receipts: true,
      },
    });
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "working" }] },
          },
        ],
      },
    });

    store.sendPrompt("s1", "steer now");

    const sent = JSON.parse(ws.sent[ws.sent.length - 1]);
    simulateCanonicalUserMessage(ws, "steer now", sent.payload.message_uuid, "pending_agent");
    const session = useWsSessionStore.getState().sessions["s1"];
    const pending = session.blocks.find((block) => block.type === "user_message");
    expect(sent.payload.track_prompt_receipt).toBe(true);
    expect(pending?.messageUuid).toBe(sent.payload.message_uuid);
    expect(pending?.promptDeliveryState).toBe("pending_agent");
    expect(session.rootBlocks.at(-1)?.id).toBe(pending?.id);
  });

  it("waits for the agent's receipt of a widget's answer even between turns", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "opencode", supports_prompt_receipts: true },
    });

    store.sendPrompt("s1", "typed while idle");
    store.sendPrompt("s1", '<cadencr-ui-submit widget="w">{}</cadencr-ui-submit>', {
      source: "ui_submission",
    });

    const [typed, answer] = ws.sent.slice(-2).map((raw) => JSON.parse(raw));
    expect(typed.payload.track_prompt_receipt).toBeUndefined();
    expect(answer.payload).toMatchObject({ source: "ui_submission", track_prompt_receipt: true });
  });

  it("waits for the receipt of a widget's answer queued before the session initialized", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.sendPrompt("s1", "typed before init");
    store.sendPrompt("s1", '<cadencr-ui-submit widget="w">{}</cadencr-ui-submit>', {
      source: "ui_submission",
    });
    expect(ws.sent).toHaveLength(0);

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "opencode", supports_prompt_receipts: true },
    });

    const prompts = ws.sent
      .map((raw) => JSON.parse(raw))
      .filter((envelope) => envelope.action === "prompt.send");
    expect(prompts.map((envelope) => envelope.payload.track_prompt_receipt)).toEqual([
      undefined,
      true,
    ]);
  });

  it("prompt_received clears the pending receipt indicator", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "opencode",
        supports_prompt_receipts: true,
      },
    });
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "working" }] },
          },
        ],
      },
    });
    store.sendPrompt("s1", "steer now");
    const sent = JSON.parse(ws.sent[ws.sent.length - 1]);
    simulateCanonicalUserMessage(ws, "steer now", sent.payload.message_uuid, "pending_agent");

    ws.simulateMessage({
      domain: "session",
      action: "prompt_received",
      payload: { message_uuid: sent.payload.message_uuid, delivery_state: "received_agent" },
    });

    const userBlock = useWsSessionStore
      .getState()
      .sessions["s1"].blocks.find((block) => block.type === "user_message");
    expect(userBlock?.promptDeliveryState).toBe("received_agent");
  });

  it("keeps a steering prompt pending after a compact divider until provider replay", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "claude_code",
        supports_prompt_receipts: true,
      },
    });
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "compacting" }] },
          },
        ],
      },
    });

    store.sendPrompt("s1", "steer after compaction");
    const sent = JSON.parse(ws.sent.at(-1) ?? "{}");
    simulateCanonicalUserMessage(
      ws,
      "steer after compaction",
      sent.payload.message_uuid,
      "pending_agent",
    );
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "system",
            subtype: "compact_boundary",
            uuid: "compact-1",
            session_id: "srv-1",
            compact_metadata: { trigger: "manual" },
          },
        ],
      },
    });

    let session = useWsSessionStore.getState().sessions.s1;
    let pendingIndex = session.blocks.findIndex(
      (block) => block.messageUuid === sent.payload.message_uuid,
    );
    const dividerIndex = session.blocks.findIndex((block) => block.type === "compact_divider");
    expect(pendingIndex).toBeGreaterThan(dividerIndex);
    expect(session.blocks[pendingIndex].promptDeliveryState).toBe("pending_agent");

    ws.simulateMessage({
      domain: "session",
      action: "prompt_received",
      payload: { message_uuid: sent.payload.message_uuid, delivery_state: "received_agent" },
    });

    session = useWsSessionStore.getState().sessions.s1;
    pendingIndex = session.blocks.findIndex(
      (block) => block.messageUuid === sent.payload.message_uuid,
    );
    expect(session.blocks[pendingIndex].promptDeliveryState).toBe("received_agent");
    expect(pendingIndex).toBeGreaterThan(
      session.blocks.findIndex((block) => block.type === "compact_divider"),
    );
  });

  it("keeps a terminal-unknown steering prompt and accepts a late receipt", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "claude_code",
        supports_prompt_receipts: true,
      },
    });
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "working" }] },
          },
        ],
      },
    });

    store.sendPrompt("s1", "steer now");
    const sent = JSON.parse(ws.sent[ws.sent.length - 1]);
    simulateCanonicalUserMessage(ws, "steer now", sent.payload.message_uuid, "pending_agent");
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: " still working" }] },
          },
        ],
      },
    });
    ws.simulateMessage({
      domain: "session",
      action: "ended",
      payload: { reason: "turn_complete" },
    });
    ws.simulateMessage({
      domain: "session",
      action: "turn_complete",
      payload: { reason: "turn_complete" },
    });
    store.setPersistedState("s1", {
      blocks: [
        {
          id: "persisted-assistant-1",
          type: "text",
          content: "persisted old turn",
        },
      ],
      lifecycle: { phase: "terminal", reason: "completed" },
    });

    let userBlocks = useWsSessionStore
      .getState()
      .sessions["s1"].blocks.filter((block) => block.type === "user_message");
    let session = useWsSessionStore.getState().sessions["s1"];
    expect(userBlocks).toHaveLength(1);
    expect(userBlocks[0]).toMatchObject({
      content: "steer now",
      promptDeliveryState: "delivery_unknown",
    });
    expect(session.lifecycle).toEqual({
      phase: "terminal",
      reason: "completed",
    });
    // The unresolved prompt remains the tail boundary; do not insert a stale
    // timer below it and then make both rows jump when replay resumes.
    expect(session.blocks.some((block) => block.type === "turn_summary")).toBe(false);

    store.sendPrompt("s1", "resume please");
    const resumedPrompt = JSON.parse(ws.sent[ws.sent.length - 1]);
    simulateCanonicalUserMessage(ws, "resume please", resumedPrompt.payload.message_uuid);
    ws.simulateMessage({
      domain: "session",
      action: "prompt_received",
      payload: { message_uuid: sent.payload.message_uuid, delivery_state: "received_agent" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [{ type: "text", text: "processing queued prompt" }],
            },
          },
        ],
      },
    });

    session = useWsSessionStore.getState().sessions["s1"];
    userBlocks = session.blocks.filter((block) => block.type === "user_message");
    expect(session.lifecycle).toEqual({ phase: "active" });
    expect(userBlocks).toHaveLength(2);
    expect(userBlocks[0]).toMatchObject({
      content: "steer now",
      promptDeliveryState: "received_agent",
    });
    expect(userBlocks[1]).toMatchObject({ content: "resume please" });
    expect(userBlocks[1].promptDeliveryState).toBeUndefined();
    expect(session.blocks.some((block) => block.type === "turn_summary")).toBe(false);

    ws.simulateMessage({
      domain: "session",
      action: "ended",
      payload: { reason: "turn_complete" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
      phase: "terminal",
      reason: "completed",
    });
  });

  it("sendPrompt before initialized queues prompt and flushes after initialized", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    store.setPermissionMode("s1", "plan");
    store.sendPrompt("s1", "hello");

    expect(ws.sent).toHaveLength(0);
    let session = useWsSessionStore.getState().sessions["s1"];
    expect(session.queuedPrompts).toHaveLength(1);
    expect(session.lifecycle).toEqual({ phase: "idle" });

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent).toHaveLength(2);
    expect(sent[0].action).toBe("mode.set");
    expect(sent[0].payload).toMatchObject({
      session_id: "srv-1",
      mode: "plan",
    });
    expect(sent[1].action).toBe("prompt.send");
    expect(sent[1].payload).toMatchObject({
      session_id: "srv-1",
      text: "hello",
    });

    session = useWsSessionStore.getState().sessions["s1"];
    expect(session.queuedPrompts).toHaveLength(0);
    expect(session.lifecycle).toEqual({ phase: "idle" });
  });

  it("setAccessMode sends provider access mode and waits for change event", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli" },
    });

    store.setAccessMode("s1", "autoReview");

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent.at(-1)).toMatchObject({
      action: "access_mode.set",
      payload: { session_id: "srv-1", mode: "autoReview" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe("default");

    ws.simulateMessage({
      domain: "session",
      action: "access_mode.changed",
      payload: { mode: "autoReview" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe("autoReview");
  });

  it("setPermissionMode before initialized defers mode.set until initialized", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    store.setPermissionMode("s1", "plan");
    expect(ws.sent).toHaveLength(0);
    expect(useWsSessionStore.getState().sessions["s1"].permissionMode).toBe("plan");
    expect(useWsSessionStore.getState().sessions["s1"].pendingInitPermissionMode).toBe("plan");

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent).toHaveLength(1);
    expect(sent[0].action).toBe("mode.set");
    expect(sent[0].payload).toMatchObject({
      session_id: "srv-1",
      mode: "plan",
    });
    expect(useWsSessionStore.getState().sessions["s1"].pendingInitPermissionMode).toBeNull();
  });

  it("does not replay a permission mode already acknowledged by initialization", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setPermissionMode("s1", "plan");
    store.sendPrompt("s1", "hello");
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", permission_mode: "plan" },
    });
    expect(ws.sent.map((raw) => JSON.parse(raw).action)).toEqual(["prompt.send"]);
    expect(useWsSessionStore.getState().sessions.s1).toMatchObject({
      permissionMode: "plan",
      pendingInitPermissionMode: null,
    });
  });

  it.each(["autoReview", "default", "fullAccess"] as const)(
    "replays a pre-init %s access choice before the first queued prompt",
    async (mode) => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      store.setAccessMode("s1", mode);
      store.sendPrompt("s1", "hello");
      const confirmedMode = mode === "default" ? "autoReview" : "default";

      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1", provider: "codex_cli", access_mode: confirmedMode },
      });

      const sent = ws.sent.map((raw) => JSON.parse(raw));
      expect(sent.map((envelope) => envelope.action)).toEqual(["access_mode.set", "prompt.send"]);
      expect(sent[0].payload).toEqual({ session_id: "srv-1", mode });
      expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe(confirmedMode);
      expect(useWsSessionStore.getState().sessions["s1"].pendingInitAccessMode).toBeNull();

      ws.simulateMessage({
        domain: "session",
        action: "access_mode.changed",
        payload: { mode },
      });
      expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe(mode);
    },
  );

  it.each(["autoReview", "default", "fullAccess"] as const)(
    "consumes a pre-init %s choice already confirmed by initialization without replay",
    async (mode) => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      store.setAccessMode("s1", mode);
      store.sendPrompt("s1", "hello");

      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1", provider: "codex_cli", access_mode: mode },
      });

      expect(ws.sent.map((raw) => JSON.parse(raw).action)).toEqual(["prompt.send"]);
      expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe(mode);
      expect(useWsSessionStore.getState().sessions["s1"].pendingInitAccessMode).toBeNull();
    },
  );

  it.each([undefined, "unknown"])(
    "replays an explicit default when initialization does not confirm its mode: %s",
    async (reportedMode) => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      store.setAccessMode("s1", "default");
      store.sendPrompt("s1", "hello");

      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1", provider: "codex_cli", access_mode: reportedMode },
      });

      const sent = ws.sent.map((raw) => JSON.parse(raw));
      expect(sent.map((envelope) => envelope.action)).toEqual(["access_mode.set", "prompt.send"]);
      expect(sent[0].payload.mode).toBe("default");
      expect(useWsSessionStore.getState().sessions["s1"].pendingInitAccessMode).toBeNull();
    },
  );

  it("consumes the latest pre-init access choice even without a queued prompt", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setAccessMode("s1", "fullAccess");
    store.setAccessMode("s1", "autoReview");
    const initialized = {
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", access_mode: "default" },
    };

    ws.simulateMessage(initialized);
    ws.simulateMessage(initialized);

    const accessChanges = ws.sent
      .map((raw) => JSON.parse(raw))
      .filter((envelope) => envelope.action === "access_mode.set");
    expect(accessChanges).toHaveLength(1);
    expect(accessChanges[0].payload.mode).toBe("autoReview");
    expect(useWsSessionStore.getState().sessions["s1"].pendingInitAccessMode).toBeNull();
  });

  it("keeps the initialized access policy when no pre-init choice was made", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", access_mode: "autoReview" },
    });

    expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe("autoReview");
    // Nothing was picked before init: nothing is replayed.
    expect(ws.sent).toHaveLength(0);
  });

  it("drops a pre-init access choice if the resolved provider has no access modes", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setAccessMode("s1", "autoReview");
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "claude_code" },
    });

    expect(ws.sent).toHaveLength(0);
    expect(useWsSessionStore.getState().sessions["s1"].pendingInitAccessMode).toBeNull();
  });

  // Regression test for the first-prompt permission-mode race: pre-init
  // selections for *non-plan* modes (acceptEdits, default, bypassPermissions,
  // auto) used to be silently dropped because `buildQueuedInitEnvelopes` only
  // replayed `"plan"`. The first prompt would then spawn the CLI in the
  // backend provider default, and the user saw a permission prompt for every
  // edit even though the chip showed "Auto-Accept Edits". Cycling Shift+Tab
  // recovered because `setPermissionMode` post-`serverSessionId` speaks
  // directly to the live CLI.
  it("queued prompts replay the current non-plan mode via mode.set", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    store.setPermissionMode("s1", "acceptEdits");
    store.sendPrompt("s1", "hello");
    expect(ws.sent).toHaveLength(0);

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      action: "mode.set",
      payload: { session_id: "srv-1", mode: "acceptEdits" },
    });
    expect(sent[1]).toMatchObject({
      action: "prompt.send",
      payload: { session_id: "srv-1", text: "hello" },
    });
  });

  it("accepts an initialized provider with an empty model", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    getWs().simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "pi-acp", model: "" },
    });
    expect(useWsSessionStore.getState().sessions.s1.currentSelection).toEqual({
      providerId: "pi-acp",
      modelId: "",
    });
  });

  it("does not replay a built-in permission mode to an installed ACP provider", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    store.sendPrompt("s1", "hello");
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "pi-acp" },
    });

    const sent = ws.sent.map((raw) => JSON.parse(raw));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      action: "prompt.send",
      payload: { session_id: "srv-1", text: "hello" },
    });
  });

  // A new entry is seeded with Claude's `auto`; replaying it to a session that
  // initialized on Codex made the backend answer MODE_NOT_SUPPORTED (a toast
  // on every new non-Claude conversation). The backend already runs the mode
  // it reports, so it is adopted and nothing is replayed.
  it("adopts the backend's mode when the seeded one doesn't fit the provider", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    expect(useWsSessionStore.getState().sessions.s1.permissionMode).toBe("auto");

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", permission_mode: "default" },
    });

    expect(useWsSessionStore.getState().sessions.s1.permissionMode).toBe("default");
    expect(ws.sent).toHaveLength(0);
  });

  it("adopts the confirmed provider default even when the provider also supports the UI seed", async () => {
    const provider = "example-acp";
    setProviderCatalogMetadata([
      {
        id: provider,
        label: "Example ACP",
        modes: [
          { id: "default", label: "Default" },
          { id: "auto", label: "Auto" },
        ],
      },
    ]);
    try {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      expect(useWsSessionStore.getState().sessions.s1.permissionMode).toBe("auto");

      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1", provider, permission_mode: "default" },
      });

      expect(useWsSessionStore.getState().sessions.s1.permissionMode).toBe("default");
      expect(ws.sent).toHaveLength(0);
    } finally {
      setProviderCatalogMetadata([]);
    }
  });

  it("replays both chips from the initializing workspace after another catalog was published", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    const provider = "project-acp";
    const cwd = "/project-a";
    const key = agentCatalogKey(cwd);
    queryClient.setQueryData(key, {
      providers: [
        {
          id: provider,
          label: "Agent",
          modes: [{ id: "auto", label: "Auto" }],
          access_modes: [
            { id: "default", label: "Sandboxed" },
            { id: "fullAccess", label: "Full access" },
          ],
        },
      ],
    });
    setProviderCatalogMetadata([{ id: provider, label: "Agent", modes: [], access_modes: [] }]);
    try {
      useWsSessionStore.setState(updateSession(useWsSessionStore.getState(), "s1", { cwd }));
      store.setPermissionMode("s1", "auto");
      store.setAccessMode("s1", "fullAccess");
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: {
          session_id: "srv-1",
          provider,
          permission_mode: "default",
          access_mode: "default",
        },
      });
      expect(ws.sent.map((raw) => JSON.parse(raw).action)).toEqual(["mode.set", "access_mode.set"]);
    } finally {
      queryClient.removeQueries({ queryKey: key, exact: true });
      setProviderCatalogMetadata([]);
    }
  });

  it("keeps a valid mode picked while session.init was in flight", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    store.setPermissionMode("s1", "plan");
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", permission_mode: "default" },
    });

    expect(useWsSessionStore.getState().sessions.s1.permissionMode).toBe("plan");
    expect(JSON.parse(ws.sent[0])).toMatchObject({
      action: "mode.set",
      payload: { mode: "plan" },
    });
  });

  it("setPersistedState sets blocks and lifecycle", () => {
    // Ensure session exists first
    useWsSessionStore.getState().connect("s1");
    const blocks = [{ id: "b1", type: "text" as const, content: "restored" }];
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks,
      lifecycle: { phase: "terminal", reason: "completed" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.blocks).toEqual(blocks);
    expect(session.lifecycle).toEqual({
      phase: "terminal",
      reason: "completed",
    });
    expect(session.persistedLoaded).toBe(true);
  });

  // Found in review: the history snapshot is read before the socket joins the
  // stream, and the backend writes text deltas up to one flush window after
  // forwarding them. The next delta then extended the snapshot's shorter copy
  // and the text in between never showed. The reader's catch-up restates the
  // whole block first.
  it("a mid-stream catch-up restores text the history snapshot was missing", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setPersistedState("s1", {
      blocks: [{ id: "msg-5", type: "text" as const, content: "Hel" }],
      lifecycle: { phase: "active" },
    });
    const stream = (seq: number, event: Record<string, unknown>): void =>
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          seq,
          blocks: [{ type: "stream_event", session_id: "rt", agent_message_id: 5, event }],
        },
      });
    stream(1, {
      type: "content_block_snapshot",
      index: 0,
      streaming: true,
      content_block: { type: "text", text: "Hello" },
    });
    stream(2, {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: " world" },
    });

    const blocks = useWsSessionStore.getState().sessions.s1.blocks;
    expect(blocks.filter((block) => block.id === "msg-5")).toEqual([
      expect.objectContaining({ type: "text", content: "Hello world" }),
    ]);
  });

  it("a catch-up keeps the block's model and time, and claims only a free open index", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setPersistedState("s1", {
      blocks: [
        {
          id: "msg-5",
          type: "text" as const,
          content: "Hel",
          model: "model-a",
          createdAt: "2026-11-23 10:00:00",
        },
      ],
      lifecycle: { phase: "active" },
    });
    const send = (seq: number, id: number, event: Record<string, unknown>): void =>
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          seq,
          blocks: [{ type: "stream_event", session_id: "rt", agent_message_id: id, event }],
        },
      });
    send(1, 5, {
      type: "content_block_snapshot",
      index: 0,
      streaming: true,
      content_block: { type: "text", text: "Hello" },
    });
    // An ended block of another scope at index 0 must not take the index.
    send(2, 4, {
      type: "content_block_snapshot",
      index: 0,
      streaming: false,
      content_block: { type: "text", text: "earlier", created_at: "2026-11-23 09:59:00" },
    });
    send(3, 5, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "!" } });

    const blocks = useWsSessionStore.getState().sessions.s1.blocks;
    expect(blocks.find((block) => block.id === "msg-5")).toMatchObject({
      content: "Hello!",
      model: "model-a",
      createdAt: "2026-11-23 10:00:00",
    });
    expect(blocks.find((block) => block.id === "msg-4")?.content).toBe("earlier");
  });

  it("a catch-up for a block the snapshot lacks appends it once", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    store.setPersistedState("s1", { blocks: [], lifecycle: { phase: "active" } });
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        seq: 1,
        blocks: [
          {
            type: "stream_event",
            session_id: "rt",
            agent_message_id: 9,
            event: {
              type: "content_block_snapshot",
              index: 1,
              content_block: { type: "thinking", thinking: "weighing" },
            },
          },
        ],
      },
    });
    expect(useWsSessionStore.getState().sessions.s1.blocks).toEqual([
      expect.objectContaining({ id: "msg-9", type: "thinking", content: "weighing" }),
    ]);
  });

  it("setPersistedState restores provider, model, and runtime session metadata", () => {
    useWsSessionStore.getState().connect("s1");
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks: [{ id: "b1", type: "text" as const, content: "restored" }],
      lifecycle: { phase: "terminal", reason: "completed" },
      currentSelection: { providerId: "opencode", modelId: "openai/gpt-5.3-codex" },
      runtimeSessionId: "ses_live_123",
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toEqual({
      providerId: "opencode",
      modelId: "openai/gpt-5.3-codex",
    });
    expect(session.runtimeSessionId).toBe("ses_live_123");
  });

  it("setPersistedState restores the persisted permission mode (sticky bypassPermissions)", () => {
    // Regression: a re-seed (app relaunch, dev HMR reload, reconnect rebuild)
    // must rehydrate the persisted mode rather than keep the createSessionEntry
    // default. Without this, sticky bypassPermissions silently reverts to
    // the provider default.
    useWsSessionStore.getState().connect("s1");
    expect(useWsSessionStore.getState().sessions["s1"].permissionMode).toBe("auto");
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks: [{ id: "b1", type: "text" as const, content: "restored" }],
      lifecycle: { phase: "terminal", reason: "completed" },
      currentSelection: { providerId: "claude_code", modelId: "opus" },
      permissionMode: "bypassPermissions",
    });
    expect(useWsSessionStore.getState().sessions["s1"].permissionMode).toBe("bypassPermissions");
  });

  it("setPersistedState leaves the default permission mode untouched when omitted", () => {
    useWsSessionStore.getState().connect("s1");
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks: [{ id: "b1", type: "text" as const, content: "restored" }],
      lifecycle: { phase: "terminal", reason: "completed" },
      currentSelection: { providerId: "claude_code", modelId: "haiku" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].permissionMode).toBe("auto");
  });

  it("runtime_session_id action sets runtimeSessionId on the session", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "uuid-abc-123" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.runtimeSessionId).toBe("uuid-abc-123");
  });

  it("runtime_session_id dedup guard skips update when value unchanged", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "uuid-abc-123" },
    });

    // Capture sessions reference after first set
    const sessionsAfterFirst = useWsSessionStore.getState().sessions;

    // Send the same value again
    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "uuid-abc-123" },
    });

    // Sessions object should be the same reference (no update triggered)
    const sessionsAfterSecond = useWsSessionStore.getState().sessions;
    expect(sessionsAfterSecond).toBe(sessionsAfterFirst);
    expect(sessionsAfterSecond["s1"].runtimeSessionId).toBe("uuid-abc-123");
  });

  it("keeps the active worktree controls until a new runtime binds", async () => {
    const { ws } = await connectInitializedSession("s1");
    const id = "workspace-connector";
    const key = agentCatalogKey("/tree");
    const provider = {
      id,
      origin: "installed_local",
      status: "available",
      modes: [{ id: "auto", label: "Auto" }],
    };
    queryClient.setQueryData(key, { providers: [provider] });
    try {
      useWsSessionStore.setState(
        updateSession(useWsSessionStore.getState(), "s1", {
          cwd: "/project",
          worktreePath: "/tree",
          currentSelection: { providerId: id, modelId: "small" },
        }),
      );
      const ready = (runtime_session_id: string) =>
        ws.simulateMessage({
          domain: "session",
          action: "runtime_session_id",
          payload: { runtime_session_id, config_ready: true },
        });
      ready("live-1");
      queryClient.setQueryData(key, { providers: [{ ...provider, modes: [] }] });
      ready("live-1");
      expect(useWsSessionStore.getState().sessions.s1.boundModes?.modes).toEqual(provider.modes);
      ready("live-2");
      expect(useWsSessionStore.getState().sessions.s1.boundModes?.modes).toEqual([]);
    } finally {
      queryClient.removeQueries({ queryKey: key, exact: true });
    }
  });

  it("applies mirrored runtime readiness only to its current canonical session binding", async () => {
    const { ws: viewerA } = await connectInitializedSession("s1");
    const { ws: viewerB } = await connectInitializedSession("s2");
    useWsSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        s1: { ...state.sessions.s1, featureId: 7 },
        s2: { ...state.sessions.s2, featureId: 7 },
      },
    }));
    viewerB.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-2" },
    });
    const event = {
      domain: "session",
      action: "runtime_session_id",
      payload: { session_id: "srv-1", runtime_session_id: "runtime-A", config_ready: true },
    };
    viewerA.simulateMessage(event);
    const beforeB = useWsSessionStore.getState().sessions.s2;
    viewerB.simulateMessage(event);
    expect(useWsSessionStore.getState().sessions.s1.runtimeSessionId).toBe("runtime-A");
    expect(useWsSessionStore.getState().sessions.s1.runtimeConfigReady).toBe(true);
    expect(useWsSessionStore.getState().sessions.s2).toBe(beforeB);

    viewerA.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-2" },
    });
    const rebound = useWsSessionStore.getState().sessions.s1;
    viewerA.simulateMessage(event);
    expect(useWsSessionStore.getState().sessions.s1).toBe(rebound);
    expect(rebound.runtimeConfigReady).toBe(false);
  });

  it("distinguishes a saved runtime id from the same runtime becoming ready", async () => {
    const { ws } = await connectInitializedSession();
    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "saved-id", config_ready: false },
    });
    expect(useWsSessionStore.getState().sessions.s1.runtimeConfigReady).toBe(false);

    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        sessionConfigSupported: false,
        sessionConfigError: { kind: "provider", message: "old runtime" },
      }),
    );

    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "saved-id", config_ready: true },
    });
    const ready = useWsSessionStore.getState().sessions.s1;
    expect(ready.runtimeSessionId).toBe("saved-id");
    expect(ready.runtimeConfigReady).toBe(true);
    expect(ready.sessionConfigSupported).toBeNull();
    expect(ready.sessionConfigError).toBeNull();

    ws.fireEvent("close");
    expect(useWsSessionStore.getState().sessions.s1.runtimeConfigReady).toBe(false);
  });

  it.each(["", "older-runtime"])(
    "keeps one configuration read when rebinding from %j",
    async (oldId) => {
      const { store, ws } = await connectInitializedSession();
      if (oldId) {
        ws.simulateMessage({
          domain: "session",
          action: "runtime_session_id",
          payload: { runtime_session_id: oldId, config_ready: false },
        });
      }
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1", runtime_session_id: "live-id", config_ready: true },
      });
      const session = useWsSessionStore.getState().sessions.s1;
      expect(session.runtimeSessionId).toBe("live-id");
      expect(session.runtimeConfigReady).toBe(true);
      const load = store.requestSessionConfig("s1");
      const request = lastSentEnvelope(ws, "config.get");
      ws.simulateMessage({
        domain: "session",
        action: "runtime_session_id",
        payload: { runtime_session_id: "live-id", config_ready: true },
      });
      await store.requestSessionConfig("s1");
      expect(ws.sent.filter((raw) => JSON.parse(raw).action === "config.get")).toHaveLength(1);
      expect(useWsSessionStore.getState().sessions.s1.sessionConfigLoading).toBe(true);
      ws.simulateMessage({
        domain: "session",
        action: "config.snapshot",
        ref: request.id as string,
        payload: { session_id: "srv-1", config: { options: [] } },
      });
      await load;
      expect(useWsSessionStore.getState().sessions.s1.sessionConfigSupported).toBe(true);
    },
  );

  it("preserves serverSessionId and runtimeSessionId across transient transport drops", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();

    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    ws.simulateMessage({
      domain: "session",
      action: "runtime_session_id",
      payload: { runtime_session_id: "uuid-abc-123" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].serverSessionId).toBe("srv-1");

    ws.fireEvent("close");
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.isConnected).toBe(false);
    // The WS is just transport; both the DB session id (`serverSessionId`)
    // and the underlying agent runtime session id (`runtimeSessionId`)
    // remain valid on the backend across a transport hiccup. Wiping
    // `serverSessionId` would cause the next user-initiated envelope to
    // ship `session_id: ""`, which the backend rejects as
    // `INVALID_SESSION_ID` (the post-OS-sleep failure mode users hit
    // before this was fixed). The reconnect path re-emits `session.init`
    // to rebuild the per-connection handle on the backend.
    expect(session.serverSessionId).toBe("srv-1");
    expect(session.runtimeSessionId).toBe("uuid-abc-123");
    expect(session).not.toHaveProperty("conn");
  });

  it("re-emits session.init on reconnect to rebuild the backend handle", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const initialWs = getWs();
    // Initialise the session: backend assigns a serverSessionId, the
    // renderer learns featureId / provider / model.
    store.initSession("s1", {
      cwd: "/tmp/test-worktree",
      featureId: 42,
      provider: "claude-code",
      model: "claude-sonnet-4-5",
    });
    initialWs.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "claude-code",
        model: "claude-sonnet-4-5",
      },
    });
    expect(useWsSessionStore.getState().sessions["s1"].serverSessionId).toBe("srv-1");

    // Simulate the post-sleep transport drop + the watchdog's force
    // reconnect (instead of waiting for the 1s exponential-backoff
    // timer). The store should fire a fresh session.init carrying the
    // cached config (provider, model, feature_id) so the new socket's
    // backend sdk_sessions map gets rebuilt.
    initialWs.fireEvent("close");
    forceReconnectAll();
    await tick();
    const newWs = getWs();
    expect(newWs).not.toBe(initialWs);
    const reinitEnvelopes = newWs.sent
      .map((raw) => JSON.parse(raw))
      .filter((env) => env.domain === "session" && env.action === "init");
    expect(reinitEnvelopes).toHaveLength(1);
    expect(reinitEnvelopes[0].payload).toMatchObject({
      feature_id: 42,
      cwd: "/tmp/test-worktree",
      provider: "claude-code",
      model: "claude-sonnet-4-5",
    });
  });

  it("sends gate.close and clears pending gates only after the backend confirms", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    ws.simulateMessage({
      domain: "session",
      action: "permission.request",
      payload: {
        request_id: "perm-1",
        tool_name: "Bash",
        tool_input: { command: "pnpm test" },
        description: "Run tests",
        options: [
          {
            decision: "allow_once",
            label: "Allow once",
            description: "Approve once",
          },
          {
            decision: "deny",
            label: "Deny",
            description: "Reject",
          },
        ],
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].pendingPermission?.requestId).toBe("perm-1");

    store.closeGate("s1", "escape");

    const closeEnvelope = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(closeEnvelope.domain).toBe("session");
    expect(closeEnvelope.action).toBe("gate.close");
    expect(closeEnvelope.payload).toMatchObject({
      session_id: "srv-1",
      request_id: "perm-1",
      reason: "escape",
    });
    expect(useWsSessionStore.getState().sessions["s1"].pendingPermission).not.toBeNull();

    ws.simulateMessage({
      domain: "session",
      action: "gate.closed",
      payload: { session_id: "srv-1", request_id: "perm-1", reason: "escape" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingPermission).toBeNull();
    expect(session.pendingPermissionQueue).toEqual([]);
    expect(session.pendingRequestId).toBe("");
    expect(session.pendingQuestions).toEqual([]);
    expect(session.pendingPlanApproval).toBeNull();
    expect(session.lifecycle).toEqual({ phase: "terminal", reason: "denied" });
  });

  it("drops a gate the backend reports already closed (STALE_GATE) without an error", async () => {
    const { ws, store } = await connectInitializedSession();
    simulatePermissionRequest(ws, "perm-1");
    const blocksBefore = useWsSessionStore.getState().sessions["s1"].blocks.length;

    store.closeGate("s1", "escape");
    const closeEnvelope = JSON.parse(ws.sent[ws.sent.length - 1]);
    // Answered over the API meanwhile: the backend has no open gate left.
    ws.simulateMessage({
      domain: "session",
      action: "error",
      ref: closeEnvelope.id,
      payload: { code: "STALE_GATE", message: "no gate is open" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingPermission).toBeNull();
    expect(session.pendingRequestId).toBe("");
    expect(session.blocks).toHaveLength(blocksBefore);
  });

  it("drops stale gate state when the backend reports SESSION_NOT_FOUND", async () => {
    const { ws } = await connectInitializedSession();
    simulatePermissionRequest(ws, "perm-1");
    expect(useWsSessionStore.getState().sessions["s1"].pendingPermission?.requestId).toBe("perm-1");

    // Backend asynchronously reports the session is gone (e.g. CLI died,
    // sdk_sessions handle dropped). The gate must disappear so the user
    // can move on instead of clicking buttons that bounce.
    ws.simulateMessage({
      domain: "session",
      action: "error",
      payload: { code: "SESSION_NOT_FOUND", message: "Session not found" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingPermission).toBeNull();
    expect(session.pendingPermissionQueue).toEqual([]);
    expect(session.pendingRequestId).toBe("");
    expect(session.pendingQuestions).toEqual([]);
    expect(session.pendingPlanApproval).toBeNull();
    // Error block surfaces the reason so the user understands the dismissal.
    expect(session.blocks.at(-1)).toMatchObject({
      type: "error",
      content: "Session not found",
    });
  });

  it("drops the pending question when an INVALID_STATE error arrives", async () => {
    const { ws } = await connectInitializedSession();
    simulateQuestionRequest(ws, "q-1");
    expect(useWsSessionStore.getState().sessions["s1"].pendingQuestions).toHaveLength(1);

    ws.simulateMessage({
      domain: "session",
      action: "error",
      payload: { code: "INVALID_STATE", message: "Session not active" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingQuestions).toEqual([]);
    expect(session.pendingRequestId).toBe("");
  });

  it("preserves the gate when an unrelated error (DB_ERROR) arrives", async () => {
    const { ws } = await connectInitializedSession();
    simulatePermissionRequest(ws, "perm-keep");
    ws.simulateMessage({
      domain: "session",
      action: "error",
      payload: { code: "DB_ERROR", message: "Disk full" },
    });

    // DB errors don't mean the gate is unanswerable — keep the user's UI.
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingPermission?.requestId).toBe("perm-keep");
  });

  it("clears the gate when respondToPermission reply is a session-dead error", async () => {
    const { store, ws } = await connectInitializedSession();
    simulatePermissionRequest(ws, "perm-dead");

    store.respondToPermission("s1", "perm-dead", "allow_once");
    const respondEnvelope = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(respondEnvelope.action).toBe("permission.respond");
    expect(useWsSessionStore.getState().sessions["s1"].submittingPermissionRequestId).toBe(
      "perm-dead",
    );

    // Backend replies to that envelope (matched by ref) with INVALID_STATE.
    // Because `sendRequest` intercepts the reply, `handleError` isn't
    // invoked — `respondToPermission` must clear the gate itself.
    ws.simulateMessage({
      domain: "session",
      action: "error",
      ref: respondEnvelope.id,
      payload: { code: "INVALID_STATE", message: "Session not yet active" },
    });
    await tick();

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.pendingPermission).toBeNull();
    expect(session.pendingPermissionQueue).toEqual([]);
    expect(session.pendingRequestId).toBe("");
    expect(session.submittingPermissionRequestId).toBeNull();
    expect(session.lifecycle).toEqual({
      phase: "error",
      message: "Session not yet active",
    });
    expect(session.blocks.at(-1)).toMatchObject({
      type: "error",
      content: "Session not yet active",
    });
  });

  it("keeps the gate on respondToPermission timeout so a reconnect can retry", async () => {
    const { store, ws } = await connectInitializedSession();
    simulatePermissionRequest(ws, "perm-retry");

    // Exercise the request timer: the gate stays so the user can retry.
    vi.useFakeTimers();
    try {
      store.respondToPermission("s1", "perm-retry", "allow_once");
      await vi.advanceTimersByTimeAsync(10_000);
    } finally {
      vi.useRealTimers();
    }
    await tick();

    const after = useWsSessionStore.getState().sessions["s1"];
    expect(after.pendingPermission?.requestId).toBe("perm-retry");
    expect(after.submittingPermissionRequestId).toBeNull();
  });

  it.each(["error", "timeout"])(
    "keeps question and draft on %s, then cleans only after ack",
    async (failure) => {
      const { store, ws } = await connectInitializedSession();
      useWsSessionStore.setState(
        updateSession(useWsSessionStore.getState(), "s1", { sessionDbId: 7 }),
      );
      simulateQuestionRequest(ws, "q-retry");
      updateQuestionDraft({ sessionId: 7, requestId: "q-retry" }, (draft) => ({
        ...draft,
        freeText: "kept",
      }));
      const toastError = vi.spyOn(toast, "error");
      store.respondToQuestion("s1", [["Sonnet"]]);
      const first = lastSentEnvelope(ws, "permission.respond");
      store.respondToQuestion("s1", [["Sonnet"]]);
      expect(lastSentEnvelope(ws, "permission.respond").id).toBe(first.id);
      expect(useWsSessionStore.getState().sessions.s1.pendingRequestId).toBe("q-retry");
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: String(first.id),
        payload: failure === "timeout" ? null : { code: "DB_ERROR", message: "Disk full" },
      });
      await tick();
      const after = useWsSessionStore.getState().sessions.s1;
      expect(after.pendingQuestions).toHaveLength(1);
      expect(after.submittingPermissionRequestId).toBeNull();
      // The answer failed, not the turn: a toast names it, and the
      // conversation gets no "the agent ended its turn" error.
      expect(after.blocks.some((block) => block.type === "error")).toBe(false);
      expect(after.lifecycle.phase).not.toBe("error");
      expect(toastError).toHaveBeenCalledWith("Couldn't send your response", {
        description: failure === "timeout" ? "Permission response timed out." : "Disk full",
      });
      toastError.mockRestore();
      expect(useQuestionDraftStore.getState().drafts.get(7)?.draft.freeText).toBe("kept");
      store.respondToQuestion("s1", [["Sonnet"]]);
      const retry = lastSentEnvelope(ws, "permission.respond");
      expect(retry.payload).toEqual(first.payload);
      ws.simulateMessage({ domain: "session", action: "ack", ref: String(retry.id), payload: {} });
      await tick();
      expect(useWsSessionStore.getState().sessions.s1.pendingQuestions).toEqual([]);
      expect(useQuestionDraftStore.getState().drafts.has(7)).toBe(false);
    },
  );

  it("keeps a draft on failed close and removes it on confirmed close/replacement", async () => {
    const { store, ws } = await connectInitializedSession();
    useWsSessionStore.setState(
      updateSession(useWsSessionStore.getState(), "s1", { sessionDbId: 7 }),
    );
    simulateQuestionRequest(ws, "q-close");
    updateQuestionDraft({ sessionId: 7, requestId: "q-close" }, (draft) => ({
      ...draft,
      freeText: "kept",
    }));
    store.closeGate("s1", "escape");
    ws.simulateMessage({
      domain: "session",
      action: "error",
      payload: { code: "DB_ERROR", message: "Disk full" },
    });
    expect(useQuestionDraftStore.getState().drafts.has(7)).toBe(true);
    ws.simulateMessage({
      domain: "session",
      action: "gate.closed",
      payload: { request_id: "q-close", reason: "escape" },
    });
    expect(useQuestionDraftStore.getState().drafts.has(7)).toBe(false);
    simulateQuestionRequest(ws, "q-new");
    updateQuestionDraft({ sessionId: 7, requestId: "q-new" }, (draft) => ({
      ...draft,
      freeText: "new",
    }));
    store.respondToQuestion("s1", [["Sonnet"]]);
    const response = lastSentEnvelope(ws, "permission.respond");
    simulateQuestionRequest(ws, "q-replaced");
    updateQuestionDraft({ sessionId: 7, requestId: "q-replaced" }, (draft) => ({
      ...draft,
      freeText: "replacement",
    }));
    ws.simulateMessage({ domain: "session", action: "ack", ref: String(response.id), payload: {} });
    await tick();
    expect(useWsSessionStore.getState().sessions.s1.pendingRequestId).toBe("q-replaced");
    expect(
      useWsSessionStore.getState().sessions.s1.permissionResponseMessageUuids.has("q-new"),
    ).toBe(false);
    expect(useQuestionDraftStore.getState().drafts.get(7)?.draft.freeText).toBe("replacement");
  });

  it("new session starts with no selection until the backend confirms one", async () => {
    useWsSessionStore.getState().connect("s1");
    await tick();
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toBeNull();
  });

  it("initSession does not optimistically write currentSelection", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    store.initSession("s1", { provider: "claude_code", model: "claude-haiku-4-5-20251001" });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toBeNull();
  });

  it("session.initialized applies the server-confirmed provider/model pair", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    // Frontend sends settings provider/model on init, but the pair is not
    // written locally until the backend confirms it.
    store.initSession("s1", { provider: "claude_code", model: "opus[1m]" });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toBeNull();

    // Server responds with the stored provider/model from the DB (last used)
    const ws = MockWebSocket.instances[0];
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "42", provider: "claude_code", model: "claude-haiku-4-5-20251001" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "claude-haiku-4-5-20251001",
    });
  });

  it("session.initialized clears an old model when the authoritative provider has no model", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    const ws = MockWebSocket.instances[0];
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "42", provider: "claude_code", model: "opus[1m]" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "opus[1m]",
    });

    // The model is optional in the protocol. Do not retain the old
    // provider and model when the backend confirms a different runtime.
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "42", provider: "codex_cli" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "codex_cli",
      modelId: "",
    });
  });

  it("session.initialized with codex permission mode updates the stored access chip", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "42",
        provider: "codex_cli",
        codex_permission_mode: "fullAccess",
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.accessMode).toBe("fullAccess");
  });

  it("session.initialized with a provider-neutral access mode updates the access chip", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    getWs().simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "42",
        provider: "codex_cli",
        access_mode: "autoReview",
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].accessMode).toBe("autoReview");
  });

  it("session.initialized with profile updates the stored session profile", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    getWs().simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "42",
        provider: "claude_code",
        model: "claude-sonnet-4-5",
        profile: "bedrock",
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "claude-sonnet-4-5",
    });
    expect(session.currentProfile).toBe("bedrock");
  });

  it("session.profile.changed applies its confirmed effective runtime snapshot", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    getWs().simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "42",
        provider: "claude_code",
        model: "claude-sonnet-4-5",
        profile: "default",
      },
    });

    getWs().simulateMessage({
      domain: "session",
      action: "profile.changed",
      payload: {
        provider: "claude_code",
        model: "claude-opus-4-5",
        profile: "bedrock",
        effective: { model: "claude-haiku", thinking_effort: "low", fast_mode: false },
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "claude-haiku",
    });
    expect(session.currentProfile).toBe("bedrock");
    expect(session.currentThinkingEffort).toBe("low");
  });

  it("accepts only a complete confirmed runtime override snapshot", async () => {
    const { ws } = await connectInitializedSession();
    ws.simulateMessage({
      domain: "session",
      action: "runtime_overrides.changed",
      payload: {
        runtime_overrides: { model: null, thinking_effort: "high", fast_mode: false },
        effective: { model: "gpt-5", thinking_effort: "high", fast_mode: false },
      },
    });
    expect(useWsSessionStore.getState().sessions["s1"].runtimeOverrides).toEqual({
      model: null,
      thinking_effort: "high",
      fast_mode: false,
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentThinkingEffort).toBe("high");
  });

  it("session.access_mode.changed updates the stored access chip", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "access_mode.changed",
      payload: { mode: "autoReview" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.accessMode).toBe("autoReview");
  });

  it("session.mode.changed accepts Claude bypass as a provider permission mode", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "42", provider: "claude_code", model: "opus" },
    });
    ws.simulateMessage({
      domain: "session",
      action: "mode.changed",
      payload: { mode: "bypassPermissions" },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.permissionMode).toBe("bypassPermissions");
  });

  it("session.initialized with provider updates current and runtime provider", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    store.initSession("s1", { provider: "claude_code", model: "opus[1m]" });

    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "42",
        provider: "opencode",
        model: "openai/gpt-5.3-codex",
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.currentSelection).toEqual({
      providerId: "opencode",
      modelId: "openai/gpt-5.3-codex",
    });
  });

  it("setProvider waits for provider.set.ok before mutating local state", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        currentSelection: { providerId: "stale-provider", modelId: "stale-model" },
      }),
    );
    store.setProvider("s1", "claude_code");
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "stale-provider",
      modelId: "stale-model",
    });

    ws.simulateMessage({
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "claude_code", model: "opus" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "opus",
    });
  });

  it("provider confirmation replaces profile and override state together", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        currentSelection: { providerId: "claude_code", modelId: "opus" },
        currentProfile: "bedrock",
        currentThinkingEffort: "high",
        fastMode: true,
        runtimeOverrides: { model: "opus", thinking_effort: "high", fast_mode: true },
      }),
    );
    ws.simulateMessage({
      domain: "session",
      action: "provider.set.ok",
      payload: {
        provider: "codex_cli",
        model: "chosen-model",
        profile: "codex-home",
        thinking_effort: null,
        fast_mode: false,
        runtime_overrides: { model: "chosen-model", thinking_effort: null, fast_mode: false },
      },
    });
    expect(useWsSessionStore.getState().sessions.s1).toMatchObject({
      currentSelection: { providerId: "codex_cli", modelId: "chosen-model" },
      currentProfile: "codex-home",
      currentThinkingEffort: undefined,
      fastMode: false,
      runtimeOverrides: { model: "chosen-model", thinking_effort: null, fast_mode: false },
    });
    ws.simulateMessage({
      domain: "session",
      action: "provider.set.ok",
      payload: {
        provider: "cursor",
        model: "auto",
        profile: null,
        thinking_effort: null,
        fast_mode: false,
        runtime_overrides: { model: null, thinking_effort: null, fast_mode: null },
      },
    });
    expect(useWsSessionStore.getState().sessions.s1.currentProfile).toBeUndefined();
  });

  it("setProvider with modelId sends the model in the payload", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    store.setProvider("s1", "claude_code", "sonnet");
    const sent = JSON.parse(ws.sent.at(-1) ?? "{}");
    expect(sent).toMatchObject({
      domain: "session",
      action: "provider.set",
      payload: { provider: "claude_code", model: "sonnet" },
    });
  });

  it("setModel sends catalog ownership and waits for model.set.ok", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        currentSelection: { providerId: "claude_code", modelId: "opus[1m]" },
      }),
    );
    store.setModel("s1", "haiku", "claude_code");
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "opus[1m]",
    });
    const request = JSON.parse(ws.sent.at(-1) ?? "{}");
    expect(request.payload).toMatchObject({
      session_id: "srv-1",
      model: "haiku",
      provider: "claude_code",
    });

    ws.simulateMessage({
      domain: "session",
      action: "model.set.ok",
      payload: { model: "haiku", provider: "claude_code" },
    });
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "haiku",
    });
  });

  it("model.set.ok preserves tokens and drops the outgoing model's context window", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        currentSelection: { providerId: "claude_code", modelId: "opus" },
        contextUsage: {
          inputTokens: 12345,
          outputTokens: 6789,
          contextWindow: 200000,
          wasCompacted: false,
        },
      }),
    );

    ws.simulateMessage({
      domain: "session",
      action: "model.set.ok",
      payload: { model: "sonnet", provider: "claude_code" },
    });

    const usage = useWsSessionStore.getState().sessions["s1"].contextUsage;
    expect(useWsSessionStore.getState().sessions["s1"].currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "sonnet",
    });
    expect(usage?.inputTokens).toBe(12345);
    expect(usage?.outputTokens).toBe(6789);
    // The backend could not seed a window for the incoming model, and the
    // outgoing model's does not describe it — hide the bar until the next
    // authoritative event instead of misscaling against the old window.
    expect(usage?.contextWindow).toBeNull();
  });

  it("model.set.ok applies a seeded context window without resetting tokens", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });
    useWsSessionStore.setState((state) =>
      updateSession(state, "s1", {
        currentSelection: { providerId: "claude_code", modelId: "opus" },
        contextUsage: {
          inputTokens: 1000,
          outputTokens: 200,
          contextWindow: 200000,
          wasCompacted: false,
        },
      }),
    );

    ws.simulateMessage({
      domain: "session",
      action: "model.set.ok",
      payload: { model: "claude-opus-4-7[1m]", provider: "claude_code", context_window: 1_000_000 },
    });

    const usage = useWsSessionStore.getState().sessions["s1"].contextUsage;
    expect(usage?.inputTokens).toBe(1000);
    expect(usage?.outputTokens).toBe(200);
    expect(usage?.contextWindow).toBe(1_000_000);
  });

  it.each(["model.set.ok", "initialized"] as const)(
    "%s invalidates the old configuration after a model switch or a provider switch on reconnect",
    async (action) => {
      const { ws } = await connectInitializedSession();
      ws.simulateMessage({
        domain: "session",
        action: "runtime_session_id",
        payload: { runtime_session_id: "runtime-1" },
      });
      ws.simulateMessage({
        domain: "session",
        action: "config.snapshot",
        payload: {
          session_id: "srv-1",
          config: {
            options: [
              {
                id: "model",
                name: "Model",
                type: "select",
                current_value: "opus",
                choices: {
                  layout: "ungrouped",
                  options: [{ name: "Opus", value: "opus" }],
                },
              },
            ],
          },
        },
      });

      expect(useWsSessionStore.getState().sessions.s1.sessionConfigSupported).toBe(true);
      ws.simulateMessage({
        domain: "session",
        action,
        payload: {
          session_id: "srv-1",
          provider: action === "initialized" ? "codex_cli" : "claude_code",
          model: action === "initialized" ? "gpt-5.4" : "sonnet",
        },
      });

      const session = useWsSessionStore.getState().sessions.s1;
      expect(session.currentSelection?.modelId).toBe(
        action === "initialized" ? "gpt-5.4" : "sonnet",
      );
      expect(session.sessionConfig).toBeNull();
      expect(session.sessionConfigSupported).toBeNull();
      expect(session.sessionConfigLoading).toBe(false);
      expect(session.sessionConfigError).toBeNull();
    },
  );

  it("clears optimistic thinking effort when initialized payload omits it", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();

    store.initSession("s1", {
      cwd: "/tmp/worktree",
      featureId: 1,
      provider: "opencode",
      model: "openai/gpt-5.4",
      thinkingEffort: "high",
    });

    expect(useWsSessionStore.getState().sessions["s1"].currentThinkingEffort).toBe("high");

    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: {
        session_id: "srv-1",
        provider: "opencode",
        model: "openai/gpt-5.4",
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].currentThinkingEffort).toBeUndefined();
  });

  it("updates fast mode only after the backend confirms it", async () => {
    const { store, ws } = await connectInitializedSession();

    const pending = store.setFastMode("s1", true);
    const envelope = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(envelope.action).toBe("fast_mode.set");
    expect(envelope.payload).toMatchObject({ session_id: "srv-1", enabled: true });
    expect(useWsSessionStore.getState().sessions["s1"].fastMode).toBe(false);

    ws.simulateMessage({
      domain: "session",
      action: "fast_mode.set.ok",
      ref: envelope.id,
      payload: { enabled: true },
    });
    await pending;

    expect(useWsSessionStore.getState().sessions["s1"].fastMode).toBe(true);
  });

  it("sets hasFileChanges when Write tool_call block is received", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(false);

    // Simulate an assistant message with a Write tool_use block
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-1",
                  name: "Write",
                  input: { file_path: "/tmp/test.ts", content: "hello" },
                },
              ],
            },
          },
        ],
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(true);
  });

  it("sets hasFileChanges for Edit and NotebookEdit tools", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-2",
                  name: "Edit",
                  input: { file_path: "/tmp/test.ts" },
                },
              ],
            },
          },
        ],
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(true);
  });

  it("does not set hasFileChanges for non-file-changing tools", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-3",
                  name: "Read",
                  input: { file_path: "/tmp/test.ts" },
                },
              ],
            },
          },
        ],
      },
    });

    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(false);
  });

  it("resets hasFileChanges on cleared action", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    // Set hasFileChanges via a Write tool
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-4",
                  name: "Write",
                  input: { file_path: "/tmp/test.ts", content: "x" },
                },
              ],
            },
          },
        ],
      },
    });
    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(true);

    // Clear session
    ws.simulateMessage({ domain: "session", action: "cleared", payload: {} });
    expect(useWsSessionStore.getState().sessions["s1"].hasFileChanges).toBe(false);
  });

  it("cleared action preserves existing blocks and appends clear_divider", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    // Add a message block
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "hello" }] },
          },
        ],
      },
    });
    const blocksBefore = useWsSessionStore.getState().sessions["s1"].blocks;
    expect(blocksBefore.length).toBeGreaterThan(0);

    // Clear with previous_session_id
    ws.simulateMessage({
      domain: "session",
      action: "cleared",
      payload: { previous_session_id: "cli-sess-xyz" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    // Blocks preserved + clear_divider appended
    expect(session.blocks.length).toBe(blocksBefore.length + 1);
    const lastBlock = session.blocks[session.blocks.length - 1];
    expect(lastBlock.type).toBe("clear_divider");
    expect(lastBlock.content).toBe("cli-sess-xyz");
    // runtimeSessionId reset
    expect(session.runtimeSessionId).toBe("");
    expect(session.lifecycle).toEqual({ phase: "idle" });
  });

  it("extracts todos from TodoWrite tool_call in assistant message", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-todo-1",
                  name: "TodoWrite",
                  input: {
                    todos: [
                      {
                        content: "Write tests",
                        status: "in_progress",
                        activeForm: "Writing tests",
                      },
                      {
                        content: "Deploy",
                        status: "pending",
                        activeForm: "Deploy app",
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([
      {
        content: "Write tests",
        status: "in_progress",
        activeForm: "Writing tests",
      },
      { content: "Deploy", status: "pending", activeForm: "Deploy app" },
    ]);
  });

  it("extracts todos from streamed TodoWrite (content_block_start + deltas + assistant replace)", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    // 1. content_block_start — creates tool_call with empty args
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "event",
            event: {
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: "tu-stream-1",
                name: "TodoWrite",
              },
            },
          },
        ],
      },
    });

    // 2. content_block_delta — partial JSON
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "event",
            event: {
              type: "content_block_delta",
              index: 0,
              delta: {
                type: "input_json_delta",
                partial_json: '{"todos":[{"content":"Task 1","status":"comple',
              },
            },
          },
        ],
      },
    });

    // Partial JSON shouldn't produce todos yet
    expect(useWsSessionStore.getState().sessions["s1"].todos).toEqual([]);

    // 3. assistant message with complete input — replace action (no toolName in mutation)
    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "tu-stream-1",
                  name: "TodoWrite",
                  input: {
                    todos: [
                      {
                        content: "Task 1",
                        status: "completed",
                        activeForm: "Done",
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([{ content: "Task 1", status: "completed", activeForm: "Done" }]);
  });

  it("extracts todos from streamed TodoWrite initial input", async () => {
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const ws = getWs();
    ws.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1" },
    });

    ws.simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "stream_event",
            session_id: "s1",
            event: {
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: "tu-todo-initial",
                name: "TodoWrite",
                input: {
                  todos: [
                    {
                      content: "Créer une todo de test",
                      status: "in_progress",
                      activeForm: "Créer une todo de test",
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    });

    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([
      {
        content: "Créer une todo de test",
        status: "in_progress",
        activeForm: "Créer une todo de test",
      },
    ]);
  });

  it("setPersistedState extracts todos from restored blocks", () => {
    useWsSessionStore.getState().connect("s1");
    const blocks = [
      { id: "b1", type: "text" as const, content: "hello" },
      {
        id: "b2",
        type: "tool_call" as const,
        content: JSON.stringify({
          todos: [
            {
              content: "Restored task",
              status: "pending",
              activeForm: "Restoring",
            },
          ],
        }),
        toolName: "TodoWrite",
        toolArgs: JSON.stringify({
          todos: [
            {
              content: "Restored task",
              status: "pending",
              activeForm: "Restoring",
            },
          ],
        }),
      },
      { id: "b3", type: "text" as const, content: "done" },
    ];
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks,
      lifecycle: { phase: "terminal", reason: "completed" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([
      { content: "Restored task", status: "pending", activeForm: "Restoring" },
    ]);
  });

  it("keeps counting older tasks after a live update, and refreshes the sidebar row", async () => {
    resetRowSummaryRefreshForTest();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const task = (id: number, status: "completed" | "in_progress") => ({
      taskId: String(id),
      content: `Task ${id}`,
      status,
      activeForm: "",
    });
    store.setPersistedState("s1", {
      blocks: [{ id: "msg-90", type: "text", content: "the last message" }],
      lifecycle: { phase: "terminal", reason: "completed" },
      featureId: 7,
      sessionDbId: 11,
      oldestMessageId: 90,
      savedTodos: {
        items: [task(1, "completed"), task(2, "in_progress")],
        fromMessageId: 90,
      },
    });
    const statuses = () =>
      useWsSessionStore.getState().sessions["s1"].todos.map((todo) => todo.status);
    expect(statuses()).toEqual(["completed", "in_progress"]);

    const input = { taskId: "2", status: "completed" };
    getWs().simulateMessage({
      domain: "session",
      action: "message",
      payload: {
        blocks: [
          {
            type: "assistant",
            message: { content: [{ type: "tool_use", id: "tu-1", name: "TaskUpdate", input }] },
          },
        ],
      },
    });
    expect(statuses()).toEqual(["completed", "completed"]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/features/7/row-summary"] });
    invalidate.mockRestore();
  });

  it("follows a plan whose row is above the loaded messages", async () => {
    resetRowSummaryRefreshForTest();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const store = useWsSessionStore.getState();
    store.connect("s1");
    await tick();
    const plan = (...statuses: string[]) =>
      statuses.map((status, step) => ({ content: `Step ${step}`, status, activeForm: "" }));
    store.setPersistedState("s1", {
      blocks: [{ id: "msg-100", type: "text", content: "the last message" }],
      lifecycle: { phase: "active" },
      featureId: 8,
      sessionDbId: 11,
      oldestMessageId: 100,
      savedTodos: savedTodosOf({
        todos: plan("in_progress", "pending"),
        oldestMessageId: 100,
      }),
    });
    const restate = (...statuses: string[]) =>
      getWs().simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "stream_event",
              session_id: "thread",
              agent_message_id: 50,
              tool_use_id: "plan-1",
              tool_name: "TodoWrite",
              event: {
                type: "content_block_delta",
                index: 4,
                delta: {
                  type: "input_json_delta",
                  partial_json: JSON.stringify({ todos: plan(...statuses) }),
                },
              },
            },
          ],
        },
      });
    const statuses = () =>
      useWsSessionStore.getState().sessions["s1"].todos.map((todo) => todo.status);

    restate("completed", "in_progress");
    expect(statuses()).toEqual(["completed", "in_progress"]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/features/8/row-summary"] });

    restate("completed", "completed");
    expect(statuses()).toEqual(["completed", "completed"]);
    invalidate.mockRestore();
  });

  it("setPersistedState extracts todos from child blocks", () => {
    useWsSessionStore.getState().connect("s1");
    const blocks = [
      {
        id: "b1",
        type: "tool_call" as const,
        content: "{}",
        toolName: "Agent",
        childBlocks: [
          {
            id: "b2",
            type: "tool_call" as const,
            content: JSON.stringify({
              todos: [
                {
                  content: "Child task",
                  status: "completed",
                  activeForm: "Done",
                },
              ],
            }),
            toolName: "TodoWrite",
            toolArgs: JSON.stringify({
              todos: [
                {
                  content: "Child task",
                  status: "completed",
                  activeForm: "Done",
                },
              ],
            }),
          },
        ],
      },
    ];
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks,
      lifecycle: { phase: "terminal", reason: "completed" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([
      { content: "Child task", status: "completed", activeForm: "Done" },
    ]);
  });

  it("setPersistedState without TodoWrite blocks leaves todos empty", () => {
    useWsSessionStore.getState().connect("s1");
    const blocks = [{ id: "b1", type: "text" as const, content: "no todos here" }];
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks,
      lifecycle: { phase: "terminal", reason: "completed" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    expect(session.todos).toEqual([]);
  });

  it("setPersistedState does not overwrite existing streaming blocks", () => {
    useWsSessionStore.getState().connect("s1");
    // Simulate streaming blocks already present
    const store = useWsSessionStore.getState();
    store.sessions["s1"] = {
      ...store.sessions["s1"],
      blocks: [{ id: "live-1", type: "text" as never, content: "streaming" }],
    };

    // Now call setPersistedState with different blocks (stale DB data)
    useWsSessionStore.getState().setPersistedState("s1", {
      blocks: [{ id: "db-1", type: "text" as const, content: "stale" }],
      lifecycle: { phase: "terminal", reason: "completed" },
    });
    const session = useWsSessionStore.getState().sessions["s1"];
    // Should keep the streaming blocks, not replace with stale DB blocks
    expect(session.blocks[0].id).toBe("live-1");
    expect(session.persistedLoaded).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // setPersistedState — hydration of pending permission / question gates.
  //
  // Regression target: opening a conversation while the agent was paused on a
  // permission or AskUserQuestion request used to drop those fields on the
  // floor — the sidebar (which reads the same DB columns via the unified
  // agents endpoint) showed an indicator while the conversation rendered
  // blank.
  // ---------------------------------------------------------------------------

  describe("setPersistedState pending-gate hydration", () => {
    const bashPermissionSnapshot = {
      request_id: "bd2613bf-a8e6-47d6-9929-22d71083d707",
      tool_name: "Bash",
      tool_input: { command: "find . -name '*.rs'" },
      description: "The provider requests permission to use Bash",
      pattern: null,
      preview: "find . -name '*.rs'",
      options: [
        {
          decision: "allow_once",
          option_id: null,
          label: "Allow once",
          description: "Approve this tool call only",
          collect_feedback: false,
        },
        {
          decision: "deny",
          option_id: null,
          label: "Deny",
          description: "Reject this tool call",
          collect_feedback: true,
        },
      ],
    };

    const askUserQuestionSnapshot = {
      request_id: "q-7",
      tool_name: "AskUserQuestion",
      tool_input: {
        questions: [
          {
            question: "Which strategy do you want?",
            header: "Strategy",
            multiSelect: false,
            options: [
              { label: "Option A", description: "Pick A" },
              { label: "Option B", description: "Pick B" },
            ],
          },
        ],
      },
    };

    it("shows a saved prompt where the agent took it in, whatever page it comes with", () => {
      const row = (id: number, type: AgentBlockData["type"] = "text"): AgentBlockData => ({
        id: `msg-${id}`,
        messageDbId: id,
        type,
        content: `${id}`,
      });
      const sentWhileWorking = { ...row(2, "user_message"), receivedThrough: 4 };
      const load = (blocks: AgentBlockData[]): string[] => {
        const store = useWsSessionStore.getState();
        store.setPersistedState("s1", { blocks, lifecycle: { phase: "idle" } });
        return useWsSessionStore.getState().sessions["s1"].blocks.map((block) => block.content);
      };
      useWsSessionStore.getState().connect("s1");
      expect(load([sentWhileWorking, row(5)])).toEqual(["2", "5"]);
      expect(load([row(1), row(3), row(4)])).toEqual(["1", "3", "4", "2", "5"]);
      const pending = { ...row(6, "user_message"), promptDeliveryState: "pending_agent" as const };
      const withPending = ["1", "3", "4", "2", "5", "7", "6"];
      expect(load([pending, row(7)])).toEqual(withPending);
      const settled = useWsSessionStore.getState().sessions["s1"].blocks;
      expect(load([sentWhileWorking, pending, row(7)])).toEqual(withPending);
      expect(useWsSessionStore.getState().sessions["s1"].blocks).toBe(settled);
    });

    it("hydrates pendingPermission and lifecycle from agent-state snapshot", () => {
      useWsSessionStore.getState().connect("s1");
      useWsSessionStore.getState().setPersistedState("s1", {
        blocks: [],
        lifecycle: { phase: "idle" },
        pendingPermission: bashPermissionSnapshot,
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission?.toolName).toBe("Bash");
      expect(session.pendingPermission?.requestId).toBe(bashPermissionSnapshot.request_id);
      expect(session.pendingPermissionQueue).toHaveLength(0);
      expect(session.pendingRequestId).toBe(bashPermissionSnapshot.request_id);
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "permission",
      });
      // Snake-case wire fields must be remapped to the frontend's camelCase shape.
      expect(session.pendingPermission?.options?.[0]).toMatchObject({
        decision: "allow_once",
        collectFeedback: false,
      });
    });

    it("hydrates pendingQuestions and lifecycle from agent-state snapshot", () => {
      useWsSessionStore.getState().connect("s1");
      useWsSessionStore.getState().setPersistedState("s1", {
        blocks: [],
        lifecycle: { phase: "idle" },
        pendingQuestions: askUserQuestionSnapshot,
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingQuestions).toHaveLength(1);
      expect(session.pendingQuestions[0].question).toBe("Which strategy do you want?");
      expect(session.pendingQuestionToolInput).toEqual(askUserQuestionSnapshot.tool_input);
      expect(session.pendingRequestId).toBe("q-7");
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "question",
      });
    });

    it("hydrates pendingPermission even when restored blocks already exist", () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      // Simulate the existing-blocks branch in applyPersistedState (the
      // hydration helper short-circuits to a meta-only patch when blocks
      // are already in the store).
      useWsSessionStore.setState(
        updateSession(useWsSessionStore.getState(), "s1", {
          blocks: [{ id: "live-1", type: "text" as const, content: "live block" }],
        }),
      );
      store.setPersistedState("s1", {
        blocks: [{ id: "db-1", type: "text" as const, content: "stale" }],
        lifecycle: { phase: "idle" },
        pendingPermission: bashPermissionSnapshot,
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission?.requestId).toBe(bashPermissionSnapshot.request_id);
      expect(session.pendingRequestId).toBe(bashPermissionSnapshot.request_id);
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "permission",
      });
      // Live blocks survive the hydration.
      expect(session.blocks[0].id).toBe("live-1");
    });

    it("does not clobber a live pending request that beat the snapshot", () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      // Pretend a live permission.request envelope already populated state.
      useWsSessionStore.setState(
        updateSession(useWsSessionStore.getState(), "s1", {
          pendingRequestId: "live-X",
        }),
      );
      store.setPersistedState("s1", {
        blocks: [],
        lifecycle: { phase: "idle" },
        pendingPermission: bashPermissionSnapshot,
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      // Race guard: live state wins, snapshot is dropped.
      expect(session.pendingRequestId).toBe("live-X");
      expect(session.pendingPermission).toBeNull();
    });

    it("ignores ExitPlanMode payloads stored in pending_permission (plan branch owns those)", () => {
      useWsSessionStore.getState().connect("s1");
      useWsSessionStore.getState().setPersistedState("s1", {
        blocks: [],
        lifecycle: { phase: "idle" },
        pendingPermission: {
          request_id: "exit-plan-1",
          tool_name: "ExitPlanMode",
          tool_input: { plan: "## Plan" },
        },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission).toBeNull();
      expect(session.pendingRequestId).toBe("");
    });
  });

  it("handles concurrent sessions independently", async () => {
    const store = useWsSessionStore.getState();
    store.connect("a");
    store.connect("b");
    await tick();
    expect(MockWebSocket.instances.length).toBe(2);

    const wsA = MockWebSocket.instances[0];
    wsA.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-a" },
    });
    const wsB = MockWebSocket.instances[1];
    wsB.simulateMessage({
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-b" },
    });

    store.sendPrompt("a", "msg-a");
    store.sendPrompt("b", "msg-b");
    const promptA = JSON.parse(wsA.sent.at(-1) ?? "{}");
    const promptB = JSON.parse(wsB.sent.at(-1) ?? "{}");
    simulateCanonicalUserMessage(wsA, "msg-a", promptA.payload.message_uuid);
    simulateCanonicalUserMessage(wsB, "msg-b", promptB.payload.message_uuid);

    const sessions = useWsSessionStore.getState().sessions;
    expect(sessions["a"].blocks[0].content).toBe("msg-a");
    expect(sessions["b"].blocks[0].content).toBe("msg-b");
  });

  describe("feature.renamed", () => {
    it("sets featureTitle on the session entry", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "feature.renamed",
        payload: { feature_id: 1, title: "New Feature Name" },
      });
      expect(useWsSessionStore.getState().sessions["s1"].featureTitle).toBe("New Feature Name");
    });

    it("ignores feature.renamed with no title", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "feature.renamed",
        payload: { feature_id: 1 },
      });
      expect(useWsSessionStore.getState().sessions["s1"].featureTitle).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Plan approval gate flow
  // ---------------------------------------------------------------------------

  describe("plan approval gate", () => {
    async function setupWithInit() {
      return connectInitializedSession();
    }

    function streamExitPlanMode(ws: MockWebSocket) {
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "assistant",
              message: {
                content: [
                  {
                    type: "tool_use",
                    id: "toolu_plan",
                    name: "ExitPlanMode",
                    input: { plan: "## My Plan" },
                  },
                ],
              },
            },
          ],
        },
      });
    }

    /** The backend's correlated acknowledgement of the last `permission.respond`. */
    async function acknowledgePermission(ws: MockWebSocket) {
      const sent = lastSentEnvelope(ws, "permission.respond");
      ws.simulateMessage({
        domain: "session",
        action: "acknowledged",
        ref: String(sent.id),
        payload: { action: "permission.respond" },
      });
      // The response settles on the request's promise.
      await Promise.resolve();
    }

    function sendPlanPermissionRequest(ws: MockWebSocket) {
      ws.simulateMessage({
        domain: "session",
        action: "permission.request",
        payload: {
          request_id: "req-plan-1",
          tool_name: "ExitPlanMode",
          tool_input: { plan: "## My Plan" },
          description: "Plan is ready for approval",
        },
      });
    }

    it("ExitPlanMode permission.request shows plan approval bar", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).toEqual({ plan: "## My Plan" });
      expect(session.pendingRequestId).toBe("req-plan-1");
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "planApproval",
      });
    });

    it("keeps plan approval paused when the provider sends turn_complete after the plan", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      ws.simulateMessage({
        domain: "session",
        action: "ended",
        payload: { reason: "turn_complete" },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).toEqual({ plan: "## My Plan" });
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "planApproval",
      });
    });

    it("approvePlan sends permission.respond and waits for backend mode.changed", async () => {
      const { ws } = await setupWithInit();
      // mode.changed only applies once a provider is known — seed the pair as
      // the `initialized` envelope normally would.
      useWsSessionStore.setState((state) =>
        updateSession(state, "s1", {
          currentSelection: { providerId: "claude_code", modelId: "opus" },
        }),
      );
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      const modeBeforeApproval = useWsSessionStore.getState().sessions["s1"].permissionMode;
      // Snapshot the wire boundary before approval so the post-approval
      // mode.set check ignores the init-time mode replay that
      // `buildQueuedInitEnvelopes` emits for every mode.
      const sentBeforeApproval = ws.sent.length;

      useWsSessionStore.getState().approvePlan("s1");

      // The click only marks the decision in flight: the gate stays until
      // the backend acknowledges the response.
      let session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).not.toBeNull();
      expect(session.submittingPermissionRequestId).toBe("req-plan-1");
      await acknowledgePermission(ws);

      // Acknowledged: the gate closes, but the chip is unchanged until the
      // backend bridge has actually pushed `set_permission_mode` to the CLI
      // and broadcast `mode.changed`. Anything else would let the chip lie
      // about CLI state.
      session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).toBeNull();
      expect(session.submittingPermissionRequestId).toBeNull();
      expect(session.pendingRequestId).toBe("");
      expect(session.permissionMode).toBe(modeBeforeApproval);
      expect(session.lifecycle).toEqual({ phase: "active" });

      // FE must NOT race-send `mode.set` itself — the backend bridge owns
      // the post-approval mode transition (atomic with returning Allow).
      const sent = ws.sent.map((s) => JSON.parse(s));
      const sentAfterApproval = sent.slice(sentBeforeApproval);
      const modeSet = sentAfterApproval.find(
        (m: Record<string, unknown>) => m.action === "mode.set",
      );
      expect(modeSet).toBeUndefined();

      const permResp = sent.find((m: Record<string, unknown>) => m.action === "permission.respond");
      expect(permResp).toBeDefined();
      expect(permResp.payload.request_id).toBe("req-plan-1");
      expect(permResp.payload.decision).toBe("allow_once");

      // Backend confirms post-plan mode → chip flips.
      ws.simulateMessage({
        domain: "session",
        action: "mode.changed",
        payload: { mode: "auto" },
      });
      session = useWsSessionStore.getState().sessions["s1"];
      expect(session.permissionMode).toBe("auto");
    });

    it("approvePlan does not optimistically write the chip mode (backend wins)", async () => {
      const { ws } = await setupWithInit();
      // Switch the session to Codex before approving — even though the FE
      // catalog has its own per-provider primary, the FE must not guess at
      // the post-approval mode anymore. The backend resolves it from its
      // own adapter matrix and broadcasts via `mode.changed`.
      useWsSessionStore.setState((state) =>
        updateSession(state, "s1", {
          currentSelection: { providerId: "codex_cli", modelId: "gpt-5-codex" },
        }),
      );
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      const sentBeforeApproval = ws.sent.length;
      useWsSessionStore.getState().approvePlan("s1");

      const sent = ws.sent.map((s) => JSON.parse(s));
      const sentAfterApproval = sent.slice(sentBeforeApproval);
      expect(
        sentAfterApproval.find((m: Record<string, unknown>) => m.action === "mode.set"),
      ).toBeUndefined();

      ws.simulateMessage({
        domain: "session",
        action: "mode.changed",
        payload: { mode: "default" },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.permissionMode).toBe("default");
    });

    it("approvePlan renders the backend-confirmed user message and marks the plan approved", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      useWsSessionStore.getState().approvePlan("s1");
      const permission = lastSentEnvelope(ws, "permission.respond");
      const permissionPayload = permission.payload as Record<string, unknown>;
      const messageUuid = permissionPayload.message_uuid;
      expect(messageUuid).toEqual(expect.any(String));
      if (typeof messageUuid !== "string" || messageUuid.length === 0) {
        throw new Error("missing permission message_uuid");
      }
      expect(messageUuid).toMatch(/^[0-9a-f-]{36}$/i);
      await acknowledgePermission(ws);
      simulateCanonicalUserMessage(ws, "Plan approved.", messageUuid);

      const session = useWsSessionStore.getState().sessions["s1"];
      const userMsgs = session.blocks.filter((b) => b.type === "user_message");
      expect(userMsgs).toHaveLength(1);
      expect(userMsgs[0].content).toBe("Plan approved.");

      const planBlock = session.blocks.find((b) => b.toolName === "ExitPlanMode");
      expect(planBlock?.planApprovalStatus).toBe("approved");
    });

    it("leaves live plan execution follow-up to the backend runtime", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      ws.simulateMessage({
        domain: "session",
        action: "permission.request",
        payload: {
          request_id: "req-plan-1",
          tool_name: "ExitPlanMode",
          tool_input: { plan: "## My Plan" },
        },
      });

      const sentBeforeApproval = ws.sent.length;
      useWsSessionStore.getState().approvePlan("s1");

      const sent = ws.sent.slice(sentBeforeApproval).map((message) => JSON.parse(message));
      expect(sent.map((message) => message.action)).toEqual(["permission.respond"]);

      ws.simulateMessage({
        domain: "session",
        action: "ended",
        payload: { reason: "turn_complete" },
      });
      const afterEnded = ws.sent.slice(sentBeforeApproval).map((message) => JSON.parse(message));
      expect(afterEnded.map((message) => message.action)).toEqual(["permission.respond"]);
    });

    it("requestPlanChanges sends permission.respond with deny and feedback", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      useWsSessionStore.getState().requestPlanChanges("s1", "Use a simpler approach");
      expect(useWsSessionStore.getState().sessions["s1"].pendingPlanApproval).not.toBeNull();
      await acknowledgePermission(ws);

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).toBeNull();
      expect(session.pendingRequestId).toBe("");
      expect(session.lifecycle).toEqual({ phase: "active" });

      const sent = ws.sent.map((s) => JSON.parse(s));
      const permResp = sent.find((m: Record<string, unknown>) => m.action === "permission.respond");
      expect(permResp).toBeDefined();
      expect(permResp.payload.decision).toBe("deny");
      expect(permResp.payload.feedback).toBe("Use a simpler approach");
    });

    it("requestPlanChanges renders canonical feedback and marks the plan rejected", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      useWsSessionStore.getState().requestPlanChanges("s1", "Try again differently");
      const permission = lastSentEnvelope(ws, "permission.respond");
      const permissionPayload = permission.payload as Record<string, unknown>;
      const messageUuid = permissionPayload.message_uuid;
      expect(messageUuid).toEqual(expect.any(String));
      if (typeof messageUuid !== "string" || messageUuid.length === 0) {
        throw new Error("missing permission message_uuid");
      }
      expect(messageUuid).toMatch(/^[0-9a-f-]{36}$/i);
      await acknowledgePermission(ws);
      simulateCanonicalUserMessage(ws, "Try again differently", messageUuid);

      const session = useWsSessionStore.getState().sessions["s1"];
      const userMsgs = session.blocks.filter((b) => b.type === "user_message");
      expect(userMsgs).toHaveLength(1);
      expect(userMsgs[0].content).toBe("Try again differently");

      const planBlock = session.blocks.find((b) => b.toolName === "ExitPlanMode");
      expect(planBlock?.planApprovalStatus).toBe("rejected");
    });

    it("requestPlanChanges with empty feedback skips user message block", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      useWsSessionStore.getState().requestPlanChanges("s1", "");
      await acknowledgePermission(ws);

      const session = useWsSessionStore.getState().sessions["s1"];
      const userMsgs = session.blocks.filter((b) => b.type === "user_message");
      expect(userMsgs).toHaveLength(0);

      const planBlock = session.blocks.find((b) => b.toolName === "ExitPlanMode");
      expect(planBlock?.planApprovalStatus).toBe("rejected");
    });

    it("never writes a prompt for a plan: one with no open gate sends nothing", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      const sentBefore = ws.sent.length;

      useWsSessionStore.getState().approvePlan("s1");
      useWsSessionStore.getState().requestPlanChanges("s1", "Revise it");

      expect(ws.sent.slice(sentBefore)).toEqual([]);
      expect(useWsSessionStore.getState().sessions["s1"].submittingPermissionRequestId).toBeNull();
    });

    it("records the plan's outcome when the status update closed the gate before the ack", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);
      useWsSessionStore.getState().approvePlan("s1");
      // The app socket's question→agent update lands first and closes the gate.
      useWsSessionStore.setState((state) =>
        updateSession(state, "s1", {
          pendingPlanApproval: null,
          pendingRequestId: "",
          submittingPermissionRequestId: null,
        }),
      );

      await acknowledgePermission(ws);

      const session = useWsSessionStore.getState().sessions["s1"];
      const planBlock = session.blocks.find((b) => b.toolName === "ExitPlanMode");
      expect(planBlock?.planApprovalStatus).toBe("approved");
    });

    it("retries a failed plan response with the same idempotency key", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      useWsSessionStore.getState().requestPlanChanges("s1", "Smaller steps");
      const first = lastSentEnvelope(ws, "permission.respond");
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: String(first.id),
        payload: { code: "SDK_ERROR", message: "busy" },
      });
      await Promise.resolve();
      useWsSessionStore.getState().requestPlanChanges("s1", "Smaller steps");
      const second = lastSentEnvelope(ws, "permission.respond");

      expect(second.id).not.toBe(first.id);
      const uuid = (envelope: Record<string, unknown>) =>
        (envelope.payload as Record<string, unknown>).message_uuid;
      expect(uuid(second)).toBe(uuid(first));
    });

    it("a rejected plan response keeps the gate open with the reason", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);

      const toastError = vi.spyOn(toast, "error");
      useWsSessionStore.getState().approvePlan("s1");
      const sent = lastSentEnvelope(ws, "permission.respond");
      const blocksBefore = useWsSessionStore.getState().sessions["s1"].blocks.length;
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: String(sent.id),
        payload: { code: "SDK_ERROR", message: "CLI refused the response" },
      });
      await Promise.resolve();

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).not.toBeNull();
      expect(session.submittingPermissionRequestId).toBeNull();
      // The decision failed, not the turn: no inline turn error.
      expect(session.blocks).toHaveLength(blocksBefore);
      expect(session.lifecycle.phase).not.toBe("error");
      expect(toastError).toHaveBeenCalledWith("Couldn't send your plan decision", {
        description: "CLI refused the response",
      });
      toastError.mockRestore();
      const planBlock = session.blocks.find((b) => b.toolName === "ExitPlanMode");
      expect(planBlock?.planApprovalStatus).toBeUndefined();
    });

    it("turn_complete after gate-based approval does not re-trigger approval bar", async () => {
      const { ws } = await setupWithInit();
      streamExitPlanMode(ws);
      sendPlanPermissionRequest(ws);
      useWsSessionStore.getState().approvePlan("s1");
      await acknowledgePermission(ws);

      // Simulate turn_complete after the CLI resumes
      ws.simulateMessage({
        domain: "session",
        action: "turn_complete",
        payload: {},
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPlanApproval).toBeNull();
      expect(session.lifecycle).toEqual({
        phase: "terminal",
        reason: "completed",
      });
    });
  });

  // ---------------------------------------------------------------------------
  // EnterPlanMode detection
  // ---------------------------------------------------------------------------

  describe("EnterPlanMode detection", () => {
    it("EnterPlanMode in stream switches permissionMode to plan", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "assistant",
              message: {
                content: [
                  {
                    type: "tool_use",
                    id: "tu-enter",
                    name: "EnterPlanMode",
                    input: {},
                  },
                ],
              },
            },
          ],
        },
      });

      expect(useWsSessionStore.getState().sessions["s1"].permissionMode).toBe("plan");
    });

    it("EnterPlanMode is consumed as a message-local signal", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "assistant",
              message: {
                content: [
                  {
                    type: "tool_use",
                    id: "tu-enter",
                    name: "EnterPlanMode",
                    input: {},
                  },
                ],
              },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.permissionMode).toBe("plan");
      // Lifecycle has been "active" since the prompt; permissionMode change
      // shouldn't push it to terminal/idle.
      expect(session.lifecycle).toEqual({ phase: "active" });
    });
  });

  describe("permission denial does not mark turn terminal", () => {
    async function setupPermissionPending(): Promise<MockWebSocket> {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });
      ws.simulateMessage({
        domain: "session",
        action: "permission.request",
        payload: {
          request_id: "req-1",
          tool_name: "Bash",
          tool_input: { command: "ls" },
          description: "run ls",
        },
      });
      return ws;
    }

    it("respondToPermission deny clears pending fields after backend ack", async () => {
      const ws = await setupPermissionPending();
      expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
        phase: "paused",
        reason: "permission",
      });

      useWsSessionStore.getState().respondToPermission("s1", "req-1", "deny");

      let session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission?.requestId).toBe("req-1");
      const sent = JSON.parse(ws.sent.at(-1)!);
      ws.simulateMessage({
        domain: "session",
        action: "acknowledged",
        ref: sent.id,
        payload: { action: "permission.respond" },
      });
      await Promise.resolve();

      session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission).toBeNull();
      expect(session.pendingRequestId).toBe("");
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "permission",
      });
    });

    it("respondToPermission allow clears pending fields after backend ack", async () => {
      const ws = await setupPermissionPending();

      useWsSessionStore.getState().respondToPermission("s1", "req-1", "allow_once");

      let session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission?.requestId).toBe("req-1");
      const sent = JSON.parse(ws.sent.at(-1)!);
      ws.simulateMessage({
        domain: "session",
        action: "acknowledged",
        ref: sent.id,
        payload: { action: "permission.respond" },
      });
      await Promise.resolve();

      session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingPermission).toBeNull();
      expect(session.pendingRequestId).toBe("");
      expect(session.lifecycle).toEqual({
        phase: "paused",
        reason: "permission",
      });
    });

    it("respondToPermission uses the current pending request id after the queue advances", async () => {
      const ws = await setupPermissionPending();
      ws.simulateMessage({
        domain: "session",
        action: "permission.request",
        payload: {
          request_id: "req-2",
          tool_name: "Bash",
          tool_input: { command: "pwd" },
          description: "run pwd",
        },
      });

      useWsSessionStore.getState().respondToPermission("s1", "req-1", "allow_once");
      let sent = JSON.parse(ws.sent.at(-1)!);
      ws.simulateMessage({
        domain: "session",
        action: "acknowledged",
        ref: sent.id,
        payload: { action: "permission.respond" },
      });
      await Promise.resolve();
      expect(useWsSessionStore.getState().sessions["s1"].pendingPermission?.requestId).toBe(
        "req-2",
      );

      useWsSessionStore.getState().respondToPermission("s1", "req-1", "allow_once");

      sent = JSON.parse(ws.sent.at(-1)!);
      expect(sent.payload.request_id).toBe("req-2");
    });

    it("paused lifecycle returns to active when the agent keeps streaming after a deny", async () => {
      const ws = await setupPermissionPending();
      useWsSessionStore.getState().respondToPermission("s1", "req-1", "deny");

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "assistant",
              message: { content: [{ type: "text", text: "ok, skipping" }] },
            },
          ],
        },
      });

      expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
        phase: "active",
      });
    });
  });

  describe("lifecycle recovery on backend activity", () => {
    async function setupActiveSession(): Promise<MockWebSocket> {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });
      return ws;
    }

    function streamTextMessage(ws: MockWebSocket, text: string): void {
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "assistant",
              message: { content: [{ type: "text", text }] },
            },
          ],
        },
      });
    }

    it("terminal lifecycle returns to active when a new turn streams", async () => {
      const ws = await setupActiveSession();

      ws.simulateMessage({
        domain: "session",
        action: "turn_complete",
        payload: {},
      });
      expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
        phase: "terminal",
        reason: "completed",
      });

      streamTextMessage(ws, "turn 2 starting");

      expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
        phase: "active",
      });
    });

    it("error lifecycle returns to active when the stream resumes", async () => {
      const ws = await setupActiveSession();

      ws.simulateMessage({
        domain: "session",
        action: "error",
        payload: { code: "SDK_ERROR", message: "transient" },
      });
      expect(useWsSessionStore.getState().sessions["s1"].lifecycle.phase).toBe("error");

      streamTextMessage(ws, "recovered");

      expect(useWsSessionStore.getState().sessions["s1"].lifecycle).toEqual({
        phase: "active",
      });
    });

    it("leaves a turn's closing line to the backend instead of measuring it locally", async () => {
      const ws = await setupActiveSession();
      useWsSessionStore.getState().sendPrompt("s1", "build it");
      streamTextMessage(ws, "done");
      ws.simulateMessage({ domain: "session", action: "turn_complete", payload: {} });

      const blocks = useWsSessionStore.getState().sessions["s1"].blocks;
      expect(blocks.some((block) => block.type === "turn_summary")).toBe(false);
    });
  });

  describe("worktree events", () => {
    it("handles worktree.creating event from workflow domain", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.creating",
        payload: { branch: "feature/test-abc", path: "/tmp/wt" },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("creating");
      expect(session.worktreeBranch).toBe("feature/test-abc");
      expect(session.worktreePath).toBe("/tmp/wt");
      expect(invalidateWorktreeQueries).not.toHaveBeenCalled();
    });

    it("handles worktree.created event", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.created",
        payload: { branch: "feature/test-abc", path: "/tmp/wt" },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("created");
      expect(invalidateWorktreeQueries).toHaveBeenCalledTimes(1);
    });

    it("handles worktree.setup_output appending lines", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_running",
        payload: {},
      });
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_output",
        payload: { line: "Installing deps..." },
      });
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_output",
        payload: { line: "Done." },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("setup_running");
      expect(session.worktreeSetupOutput).toEqual(["Installing deps...", "Done."]);
    });

    it("replaces setup output with one persisted replay snapshot", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_output",
        payload: { line: "stale line" },
      });

      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_output",
        payload: { line: "restored one\nrestored two", replace: true },
      });

      const output = useWsSessionStore.getState().sessions["s1"].worktreeSetupOutput;
      expect(output).toEqual(["restored one\nrestored two"]);
    });

    it("follows the setup commands through what the shell echoes", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      const workflow = (action: string, payload: Record<string, unknown>) =>
        ws.simulateMessage({ domain: "workflow", action, payload });
      const session = () => useWsSessionStore.getState().sessions["s1"];

      workflow("worktree.creating", { branch: "feature/a", path: "/tmp/wt", base: "main" });
      workflow("worktree.created", { branch: "feature/a", path: "/tmp/wt" });
      expect(session().worktreeBase).toBe("main");

      const run = { commands: ["pnpm i", "pnpm build"], started_at_ms: 5 };
      workflow("worktree.setup_running", { run });
      expect(session().worktreeSetupRun).toEqual({
        commands: ["pnpm i", "pnpm build"],
        startedAtMs: 5,
        endedAtMs: null,
      });
      expect(session().worktreeSetupReached).toBe(-1);

      workflow("worktree.setup_output", { line: "$ pnpm i" });
      workflow("worktree.setup_output", { line: "resolved 12" });
      expect(session().worktreeSetupReached).toBe(0);

      // A reconnect replays the end of the log as one snapshot: the run tells
      // which command it is on.
      workflow("worktree.setup_running", { run: { ...run, reached: 1 } });
      workflow("worktree.setup_output", { line: "…\n$ pnpm i\nbuilding", replace: true });
      expect(session().worktreeSetupReached).toBe(1);

      // The log is saved after it is sent: the run may be told behind.
      workflow("worktree.setup_running", { run: { ...run, reached: 0 } });
      expect(session().worktreeSetupReached).toBe(1);

      // A retry starts over.
      workflow("worktree.setup_running", { run: { ...run, started_at_ms: 9 } });
      expect(session()).toMatchObject({ worktreeSetupReached: -1, worktreeSetupOutput: [] });
    });

    it("follows a new branch made in the project folder", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      const branch = () => useWsSessionStore.getState().sessions["s1"].projectBranch;
      ws.simulateMessage({
        domain: "workflow",
        action: "branch.creating",
        payload: { base: "dev" },
      });
      expect(branch()).toEqual({ created: false, base: "dev", name: null });
      ws.simulateMessage({
        domain: "workflow",
        action: "branch.created",
        payload: { branch: "feature/b" },
      });
      expect(branch()).toEqual({ created: true, base: "dev", name: "feature/b" });
    });

    it("remembers where the first prompt asked to run, not the ones after it", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      getWs().simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "db-1" },
      });
      const asked = () => useWsSessionStore.getState().sessions["s1"].launchWorkspace;
      expect(asked()).toBeNull();
      store.sendPrompt("s1", "build it", {
        branchSetup: { kind: "project_branch", base: null },
      });
      expect(asked()).toBe("project_branch");
      store.sendPrompt("s1", "and test it");
      expect(asked()).toBe("project_branch");
    });

    it("handles worktree.ready event", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      getWs().simulateMessage({
        domain: "workflow",
        action: "worktree.ready",
        payload: { run: { commands: ["pnpm i"], started_at_ms: 1_000, ended_at_ms: 4_000 } },
      });
      expect(useWsSessionStore.getState().sessions["s1"]).toMatchObject({
        worktreeStatus: "ready",
        worktreeSetupRun: { commands: ["pnpm i"], startedAtMs: 1_000, endedAtMs: 4_000 },
      });
    });

    it("keeps the setup's result when its events are replayed", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      const workflow = (action: string, payload: Record<string, unknown>) =>
        ws.simulateMessage({ domain: "workflow", action, payload });
      const session = () => useWsSessionStore.getState().sessions["s1"];
      const run = { commands: ["pnpm i"], started_at_ms: 1_000, ended_at_ms: 4_000 };
      workflow("worktree.created", { branch: "feature/a", path: "/tmp/wt" });
      workflow("worktree.ready", { run });
      const before = session().worktreeSetupRun;

      workflow("worktree.created", { branch: "feature/a", path: "/tmp/wt" });
      expect(session().worktreeStatus).toBe("ready");
      expect(session().worktreeSetupRun).toEqual(before);

      // Another worktree starts from its creation.
      workflow("worktree.created", { branch: "feature/b", path: "/tmp/other" });
      expect(session().worktreeStatus).toBe("created");
    });

    it("tells the retry that failed while the connection was down", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      const workflow = (action: string, payload: Record<string, unknown>) =>
        ws.simulateMessage({ domain: "workflow", action, payload });
      const run = { commands: ["pnpm i", "pnpm build"], started_at_ms: 5 };
      workflow("worktree.setup_running", { run });
      workflow("worktree.setup_output", { line: "$ pnpm build" });
      workflow("worktree.setup_error", { run: { ...run, reached: 1 }, error: "status 1" });
      const retry = { commands: ["pnpm i --force"], started_at_ms: 9, ended_at_ms: 12, reached: 0 };
      workflow("worktree.setup_error", { run: retry, error: "status 2" });
      expect(useWsSessionStore.getState().sessions["s1"]).toMatchObject({
        worktreeError: "status 2",
        worktreeSetupReached: 0,
        worktreeSetupRun: { commands: ["pnpm i --force"], startedAtMs: 9, endedAtMs: 12 },
      });
    });

    it("forgets the failed run once a retry had nothing to run", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      const workflow = (action: string, payload: Record<string, unknown>) =>
        ws.simulateMessage({ domain: "workflow", action, payload });
      workflow("worktree.setup_running", { run: { commands: ["pnpm i"], started_at_ms: 5 } });
      workflow("worktree.setup_error", { error: "exited with status 1", output: "boom" });
      workflow("worktree.ready", { run: null });
      expect(useWsSessionStore.getState().sessions["s1"]).toMatchObject({
        worktreeStatus: "ready",
        worktreeSetupRun: null,
        worktreeSetupOutput: [],
        worktreeError: null,
      });
    });

    it("handles worktree.setup_error event", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      getWs().simulateMessage({
        domain: "workflow",
        action: "worktree.setup_error",
        payload: { error: "pnpm install failed" },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("setup_error");
      expect(session.worktreeError).toBe("pnpm install failed");
    });

    it("tells a worktree that was never made from a setup that failed", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      getWs().simulateMessage({
        domain: "workflow",
        action: "worktree.setup_error",
        payload: { stage: "create", error: "Permission denied" },
      });
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("create_error");
      expect(session.worktreeError).toBe("Permission denied");
    });

    it("replaces streamed setup output with the terminal error snapshot", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_running",
        payload: {},
      });
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_output",
        payload: { line: "partial" },
      });
      ws.simulateMessage({
        domain: "workflow",
        action: "worktree.setup_error",
        payload: { error: "failed", output: "authoritative\ntranscript" },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("setup_error");
      expect(session.worktreeSetupOutput).toEqual(["authoritative\ntranscript"]);
    });

    it("retryWorktreeSetup sends feature-scoped envelope without optimistic update", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      // Initialize session
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "db-1" },
      });
      const store = useWsSessionStore.getState();
      store.initSession("s1", { featureId: 42 });
      store.retryWorktreeSetup("s1");
      // Should NOT optimistically set status
      expect(useWsSessionStore.getState().sessions["s1"].worktreeStatus).toBe("idle");
      // Should have sent the envelope
      const sent = ws.sent.map((s) => JSON.parse(s));
      const retryMsg = sent.find((m) => m.action === "retry_worktree_setup");
      expect(retryMsg).toBeDefined();
      expect(retryMsg.payload.feature_id).toBe(42);
      ws.simulateMessage({
        domain: "session",
        action: "retry_worktree_setup.ok",
        ref: retryMsg.id,
        payload: { feature_id: 42 },
      });
    });

    it("shows retry request errors inline instead of adding conversation blocks", async () => {
      useWsSessionStore.getState().connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "db-1" },
      });

      useWsSessionStore.getState().initSession("s1", { featureId: 42 });
      useWsSessionStore.getState().retryWorktreeSetup("s1");
      const sent = ws.sent.map((s) => JSON.parse(s));
      const retryMsg = sent.find((m) => m.action === "retry_worktree_setup");
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: retryMsg.id,
        payload: {
          code: "NO_WORKTREE",
          message: "No worktree found for this feature",
        },
      });
      await Promise.resolve();

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.worktreeStatus).toBe("setup_error");
      expect(session.worktreeError).toBe("No worktree found for this feature");
      expect(
        session.blocks.some(
          (block) => block.content === "Error: No worktree found for this feature",
        ),
      ).toBe(false);
    });
  });

  describe("compaction handling", () => {
    it("compactSession renders /compact only after backend persistence", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");

      const sent = ws.sent.map((s) => JSON.parse(s));
      expect(sent.some((message) => message.action === "compact")).toBe(true);
      let session = useWsSessionStore.getState().sessions["s1"];
      expect(session.blocks).toHaveLength(0);
      const compact = sent.find((message) => message.action === "compact");
      simulateCanonicalUserMessage(ws, "/compact", compact.payload.message_uuid);
      session = useWsSessionStore.getState().sessions["s1"];
      expect(session.blocks.at(-1)?.type).toBe("user_message");
      expect(session.blocks.at(-1)?.content).toBe("/compact");
      expect(session.lifecycle).toEqual({ phase: "idle" });
      expect(session.compactRequestPending).toBe(true);
      expect(session.pendingManualCompact).toBe(false);
    });

    it("compactSession ignores duplicate manual compact while one is pending", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      store.compactSession("s1");

      const sent = ws.sent
        .map((s) => JSON.parse(s))
        .filter((message) => message.action === "compact");
      simulateCanonicalUserMessage(ws, "/compact", sent[0].payload.message_uuid);
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(sent).toHaveLength(1);
      expect(session.blocks.filter((block) => block.type === "user_message")).toHaveLength(1);
    });

    it("compact.started keeps the manual compact lifecycle running", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.lifecycle).toEqual({ phase: "idle" });
      expect(session.compactRequestPending).toBe(false);
      expect(session.pendingManualCompact).toBe(true);
    });

    it("compact.ok completes the compact lifecycle", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "compact.ok",
        payload: null,
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.lifecycle).toEqual({
        phase: "terminal",
        reason: "completed",
      });
      expect(session.pendingManualCompact).toBe(false);
    });

    it("appends a compact_divider block for system.compact_boundary", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
              compact_metadata: { trigger: "auto", pre_tokens: 90000 },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      const divider = session.blocks.find((b) => b.type === "compact_divider");
      expect(divider).toBeDefined();
      expect(divider?.content).toContain('"trigger":"auto"');
      expect(divider?.content).toContain('"pre_tokens":90000');
    });

    // Appended blocks are inserted verbatim by `applyMutations` — only the
    // *update* path runs through `mergeToolContent`. A block that arrives whole
    // (a big tool_result, a non-streamed assistant message) was therefore
    // retained at full size for the life of the session.
    it("bounds a streamed block that arrives whole", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      const huge = "x".repeat(BLOCK_CONTENT_MAX_CHARS + 50_000);
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [{ type: "assistant", message: { content: [{ type: "text", text: huge }] } }],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      const block = session.blocks.find((b) => b.type === "text");
      expect(block).toBeDefined();
      expect(block!.content.length).toBeLessThan(huge.length);
      expect(block!.content).toContain(TRUNCATION_NOTICE);
      expect(block!.truncatedContent).toBe(true);
    });

    it("leaves an ordinary streamed block untouched", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [{ type: "assistant", message: { content: [{ type: "text", text: "hello" }] } }],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      const block = session.blocks.find((b) => b.type === "text");
      expect(block?.content).toBe("hello");
      expect(block?.truncatedContent).toBeUndefined();
    });

    it("manual compact completes when the compact boundary arrives", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
              compact_metadata: { trigger: "manual", pre_tokens: 90000 },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.lifecycle).toEqual({
        phase: "terminal",
        reason: "completed",
      });
      expect(session.pendingManualCompact).toBe(false);
    });

    it("manual compact completes for compact boundaries without trigger metadata", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.lifecycle).toEqual({
        phase: "terminal",
        reason: "completed",
      });
      expect(session.pendingManualCompact).toBe(false);
    });

    it("auto compact boundary does not complete a pending manual compact", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
              compact_metadata: { trigger: "auto", pre_tokens: 90000 },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.lifecycle).toEqual({ phase: "active" });
      expect(session.pendingManualCompact).toBe(true);
    });

    it("errors during compaction surface inline without stopping the agent", async () => {
      // Steering a prompt during /compact fails on the runtime side; the
      // backend reports `session.error` even though compaction is still
      // running. The UI must surface the error inline and leave the
      // compaction lifecycle untouched (no fake "stopped" state).
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      store.compactSession("s1");
      ws.simulateMessage({
        domain: "session",
        action: "compact.started",
        payload: null,
      });
      ws.simulateMessage({
        domain: "session",
        action: "error",
        payload: { code: "SDK_ERROR", message: "compact failed" },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.pendingManualCompact).toBe(true);
      expect(session.lifecycle.phase).not.toBe("error");
      const errorBlock = session.blocks.find((b) => b.type === "error");
      expect(errorBlock?.content).toBe("compact failed");
      expect(errorBlock?.errorCode).toBe("SDK_ERROR");
    });

    it("clears pendingManualCompact when the turn ends without a compact_boundary", async () => {
      for (const reason of ["turn_interrupted", "turn_complete", "stream_closed"] as const) {
        const sessionId = `s1-${reason}`;
        const store = useWsSessionStore.getState();
        store.connect(sessionId);
        await tick();
        const ws = getWs();
        ws.simulateMessage({
          domain: "session",
          action: "initialized",
          payload: { session_id: `srv-${reason}` },
        });

        store.compactSession(sessionId);
        ws.simulateMessage({
          domain: "session",
          action: "compact.started",
          payload: null,
        });
        expect(useWsSessionStore.getState().sessions[sessionId].pendingManualCompact).toBe(true);

        ws.simulateMessage({
          domain: "session",
          action: "ended",
          payload: { reason },
        });

        expect(useWsSessionStore.getState().sessions[sessionId].pendingManualCompact).toBe(false);
      }
    });

    it("sets contextUsage.wasCompacted when compact_boundary arrives", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: {
          session_id: "srv-1",
          input_tokens: 1000,
          output_tokens: 500,
          context_window: 200000,
        },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
              compact_metadata: { trigger: "manual", pre_tokens: 180000 },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.contextUsage?.wasCompacted).toBe(true);
      // Other usage fields must be preserved.
      expect(session.contextUsage?.inputTokens).toBe(1000);
      expect(session.contextUsage?.outputTokens).toBe(500);
      expect(session.contextUsage?.contextWindow).toBe(200000);
    });

    it("seeds contextUsage when compact_boundary arrives before any usage update", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "compact_boundary",
              uuid: "cb1",
              session_id: "srv-1",
              compact_metadata: { trigger: "auto", pre_tokens: 0 },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.contextUsage?.wasCompacted).toBe(true);
    });

    it("ignores non-compact system subtypes", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "system",
              subtype: "init",
              uuid: "si1",
              session_id: "srv-1",
              model: "claude-sonnet-4-5",
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.blocks.some((b) => b.type === "compact_divider")).toBe(false);
      expect(session.contextUsage?.wasCompacted ?? false).toBe(false);
    });

    it("appends a compact_divider block for OpenCode compaction user messages", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      ws.simulateMessage({
        domain: "session",
        action: "initialized",
        payload: { session_id: "srv-1" },
      });

      ws.simulateMessage({
        domain: "session",
        action: "message",
        payload: {
          blocks: [
            {
              type: "user",
              session_id: "srv-1",
              message: {
                content: [
                  {
                    type: "compaction",
                    auto: false,
                    overflow: false,
                  },
                ],
              },
            },
          ],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.blocks.some((b) => b.type === "compact_divider")).toBe(true);
      expect(session.contextUsage?.wasCompacted).toBe(true);
    });
  });

  describe("slash command requests", () => {
    it("re-requests slash commands when the provider changes", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();

      store.requestSlashCommands("s1", "/repo", "claude_code");
      const firstRequest = JSON.parse(ws.sent[ws.sent.length - 1]);
      expect(firstRequest.payload.provider).toBe("claude_code");

      useWsSessionStore.setState((state) =>
        updateSession(state, "s1", {
          slashCommands: [{ name: "compact", description: "Compact", kind: "command" }],
          promptCommandPolicy: {
            slashCommandPlacement: "prompt_start",
            skillReferenceTrigger: "dollar",
            userShell: true,
          },
          slashCommandsLoading: false,
          slashCommandsKey: "claude_code::::/repo",
          slashCommandsRequestRef: firstRequest.id,
        }),
      );

      store.requestSlashCommands("s1", "/repo", "opencode");

      const secondRequest = JSON.parse(ws.sent[ws.sent.length - 1]);
      expect(secondRequest.payload.provider).toBe("opencode");
      expect(useWsSessionStore.getState().sessions["s1"].slashCommandsRequestRef).toBe(
        secondRequest.id,
      );
      expect(useWsSessionStore.getState().sessions["s1"].slashCommandsLoading).toBe(true);
      expect(useWsSessionStore.getState().sessions["s1"].slashCommands).toEqual([]);
      expect(useWsSessionStore.getState().sessions["s1"].promptCommandPolicy).toEqual({
        slashCommandPlacement: "prompt_start",
        skillReferenceTrigger: "slash",
        userShell: false,
      });
    });

    it("re-requests slash commands for the same provider and cwd after commands are loaded", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();

      useWsSessionStore.setState((state) =>
        updateSession(state, "s1", {
          slashCommands: [{ name: "compact", description: "Compact", kind: "command" }],
          slashCommandsLoading: false,
          slashCommandsKey: "codex_cli::::/repo",
          slashCommandsRequestRef: "previous-request",
        }),
      );

      store.requestSlashCommands("s1", "/repo", "codex_cli");

      const request = JSON.parse(ws.sent[ws.sent.length - 1]);
      const session = useWsSessionStore.getState().sessions["s1"];
      expect(request.domain).toBe("commands");
      expect(request.action).toBe("get");
      expect(request.payload.provider).toBe("codex_cli");
      expect(session.slashCommands).toEqual([
        { name: "compact", description: "Compact", kind: "command" },
      ]);
      expect(session.slashCommandsLoading).toBe(true);
      expect(session.slashCommandsRequestRef).toBe(request.id);
    });

    it("scopes slash command requests and cache identity to the selected profile", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();
      store.requestSlashCommands("s1", "/repo", "codex_cli", "work-id");
      const request = JSON.parse(ws.sent[ws.sent.length - 1]);
      expect(request.payload).toMatchObject({
        cwd: "/repo",
        provider: "codex_cli",
        profile: "work-id",
      });
      expect(useWsSessionStore.getState().sessions["s1"].slashCommandsKey).toBe(
        "codex_cli::work-id::/repo",
      );
    });

    it("ignores stale slash command responses for an older provider", async () => {
      const store = useWsSessionStore.getState();
      store.connect("s1");
      await tick();
      const ws = getWs();

      store.requestSlashCommands("s1", "/repo", "opencode");
      const request = JSON.parse(ws.sent[ws.sent.length - 1]);

      ws.simulateMessage({
        ref: "older-request",
        domain: "commands",
        action: "list",
        payload: {
          commands: [{ name: "compact", description: "Claude compact", kind: "command" }],
        },
      });

      const session = useWsSessionStore.getState().sessions["s1"];
      expect(session.slashCommands).toEqual([]);
      expect(session.slashCommandsLoading).toBe(true);
      expect(session.slashCommandsRequestRef).toBe(request.id);
    });
  });

  describe("applyMutations – toolArgs during streaming", () => {
    it("preserves toolArgs when content is partial JSON", () => {
      const validArgs = JSON.stringify({
        description: "Find files",
        prompt: "search",
      });
      const existing = [
        {
          id: "b1",
          type: "tool_call" as const,
          content: validArgs,
          toolName: "Agent",
          toolArgs: validArgs,
        },
      ];
      const streamState = createStreamingState();
      // Simulate a streaming delta that makes content partial JSON
      const result = applyMutations(
        existing,
        [
          {
            action: "replace",
            block: {
              id: "b1",
              type: "tool_call",
              content: '{"description": "Fi',
              toolName: "Agent",
            },
          },
        ],
        streamState,
      );
      // toolArgs should still hold the previous valid value
      expect(result[0].toolArgs).toBe(validArgs);
    });

    it("updates toolArgs when content becomes valid JSON", () => {
      const existing = [
        {
          id: "b1",
          type: "tool_call" as const,
          content: "",
          toolName: "Agent",
          toolArgs: "",
        },
      ];
      const streamState = createStreamingState();
      const newArgs = JSON.stringify({ description: "Run tests" });
      const result = applyMutations(
        existing,
        [
          {
            action: "replace",
            block: {
              id: "b1",
              type: "tool_call",
              content: newArgs,
              toolName: "Agent",
            },
          },
        ],
        streamState,
      );
      expect(result[0].toolArgs).toBe(newArgs);
    });

    it("preserves child block toolArgs when content is partial JSON", () => {
      const validArgs = JSON.stringify({ description: "Explore code" });
      const parent = {
        id: "p1",
        type: "tool_call" as const,
        content: "{}",
        toolName: "Agent",
        toolUseId: "tu1",
        childBlocks: [
          {
            id: "c1",
            type: "tool_call" as const,
            content: validArgs,
            toolName: "Read",
            toolArgs: validArgs,
          },
        ],
      };
      const streamState = createStreamingState();
      streamState.toolUseIdToBlock.set("tu1", parent);
      // Update targets child block (not found in root, so falls through to child search)
      applyMutations(
        [],
        [
          {
            action: "replace",
            block: {
              id: "c1",
              type: "tool_call",
              content: '{"desc',
              toolName: "Read",
            },
          },
        ],
        streamState,
      );
      const updatedChild = streamState.toolUseIdToBlock.get("tu1")!.childBlocks![0];
      expect(updatedChild.toolArgs).toBe(validArgs);
    });
  });

  describe("negotiated session configuration", () => {
    it("loads and updates authoritative snapshots without optimistic state", async () => {
      const { store, ws } = await connectInitializedSession();
      const load = store.requestSessionConfig("s1");
      const getRequest = lastSentEnvelope(ws, "config.get");
      expect(useWsSessionStore.getState().sessions.s1.sessionConfigLoading).toBe(true);

      ws.simulateMessage({
        domain: "session",
        action: "config.snapshot",
        ref: getRequest.id as string,
        payload: {
          session_id: "srv-1",
          config: {
            options: [
              {
                id: "safe_mode",
                name: "Safe mode",
                category: "_fixture",
                type: "boolean",
                current_value: false,
              },
              {
                id: "model",
                name: "Model",
                type: "select",
                current_value: "small",
                choices: {
                  layout: "grouped",
                  groups: [
                    {
                      id: "fixture",
                      name: "Fixture",
                      options: [{ name: "Small", value: "small" }],
                    },
                  ],
                },
              },
            ],
          },
        },
      });
      await load;
      let session = useWsSessionStore.getState().sessions.s1;
      expect(session.sessionConfigSupported).toBe(true);
      expect(session.sessionConfig?.options).toHaveLength(2);

      const update = store.setSessionConfigOption("s1", "safe_mode", true);
      const setRequest = lastSentEnvelope(ws, "config.set");
      session = useWsSessionStore.getState().sessions.s1;
      expect(session.pendingSessionConfigId).toBe("safe_mode");
      expect(session.sessionConfig?.options[0]).toMatchObject({ current_value: false });

      ws.simulateMessage({
        domain: "session",
        action: "config.snapshot",
        ref: setRequest.id as string,
        payload: {
          session_id: "srv-1",
          config: {
            options: [
              {
                id: "safe_mode",
                name: "Safe mode",
                type: "boolean",
                current_value: true,
              },
            ],
          },
        },
      });
      await update;
      session = useWsSessionStore.getState().sessions.s1;
      expect(session.pendingSessionConfigId).toBeNull();
      expect(session.sessionConfig?.options[0]).toMatchObject({ current_value: true });
    });

    it("hides a runtime that explicitly declines configuration", async () => {
      const { store, ws } = await connectInitializedSession();
      const load = store.requestSessionConfig("s1");
      const request = lastSentEnvelope(ws, "config.get");
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: request.id as string,
        payload: {
          code: "SESSION_CONFIG_UNSUPPORTED",
          message: "not supported",
        },
      });
      await load;
      const session = useWsSessionStore.getState().sessions.s1;
      expect(session.sessionConfigSupported).toBe(false);
      expect(session.sessionConfigError).toBeNull();
    });

    it("treats a persisted inactive runtime as unavailable without surfacing a dead retry", async () => {
      const { store, ws } = await connectInitializedSession();
      const load = store.requestSessionConfig("s1");
      const request = lastSentEnvelope(ws, "config.get");
      ws.simulateMessage({
        domain: "session",
        action: "error",
        ref: request.id as string,
        payload: {
          code: "SESSION_NOT_ACTIVE",
          message: "Session configuration is available after the runtime starts",
        },
      });
      await load;
      const session = useWsSessionStore.getState().sessions.s1;
      expect(session.sessionConfigSupported).toBe(false);
      expect(session.sessionConfigError).toBeNull();
    });
  });

  it("applies provider-advertised command updates without a request ref", async () => {
    const { ws } = await connectInitializedSession();
    ws.simulateMessage({
      domain: "commands",
      action: "updated",
      payload: {
        commands: [{ name: "review", description: "Review changes", kind: "command" }],
      },
    });
    expect(useWsSessionStore.getState().sessions.s1.slashCommands).toEqual([
      { name: "review", description: "Review changes", kind: "command" },
    ]);
  });
});
