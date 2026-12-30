import { SessionTransportRegistry } from "./ws-session-transport";
import { AxiosError } from "axios";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { TodoItem } from "@/types/agent";
import type { AgentBlockData } from "@/types/agent-block";
import {
  createSessionEntry,
  WS_RECONNECTING_CODE,
  type HistoryLoadFailure,
  type SessionEntry,
  type WsSessionStore,
} from "./ws-session-types";
import { repairPersistedBlocksAfterTurn, resyncMessagesOnReconnect } from "./ws-session-resync";
import { handleError } from "./ws-envelope-error-handler";
import type { StoreAccessors } from "./ws-envelope-handler";
import { handleMessageBatch } from "./ws-message-envelope-handler";

const apiMocks = vi.hoisted(() => ({
  getFeatureAgentState: vi.fn(),
}));

vi.mock("@/api/generated", () => ({
  getFeatureAgentState: apiMocks.getFeatureAgentState,
  getListFeatureSubagentsQueryKey: (featureId: number) => [`/api/features/${featureId}/subagents`],
}));

function makeBlock(id: string, content: string): AgentBlockData {
  return { id, type: "text", content };
}

function createCtx(session: SessionEntry): StoreAccessors {
  let state = { sessions: { s1: session } } as unknown as WsSessionStore;
  return {
    get: () => state,
    set: (partial: Partial<WsSessionStore>) => {
      state = { ...state, ...partial } as WsSessionStore;
    },
    transport: new SessionTransportRegistry(),
    getSession: (sessionId: string) => state.sessions[sessionId],
  };
}

function createSession(
  blocks: AgentBlockData[],
  lastAppliedMessageId: number | null,
): SessionEntry {
  return {
    ...createSessionEntry(),
    blocks,
    featureId: 1077,
    sessionDbId: 2586,
    lastAppliedMessageId,
    lastAppliedContentRevision: 7,
  };
}

function makeOpenConnection() {
  return {
    isOpen: () => true,
    isConnecting: () => false,
    send: vi.fn(),
    sendJson: vi.fn(),
    close: vi.fn(),
  };
}

const reconnectNotice: AgentBlockData = {
  id: "ws-err-close-1",
  type: "error",
  content: "Connection lost while streaming. Reconnecting…",
  errorCode: WS_RECONNECTING_CODE,
};

const afterCursor = (cursor: number, revision = 0) => ({
  session: 2586,
  after: JSON.stringify({ 2586: cursor }),
  after_revisions: JSON.stringify({ 2586: revision }),
});

describe("resyncMessagesOnReconnect", () => {
  beforeEach(() => {
    apiMocks.getFeatureAgentState.mockReset();
  });

  it("applies the task updates missed while disconnected to the todo list", async () => {
    const task = { taskId: "3", content: "Older task", activeForm: "" };
    const ctx = createCtx({
      ...createSession([makeBlock("msg-10", "before the drop")], 10),
      todos: [{ content: "Older task", activeForm: "", status: "in_progress" }],
      savedTodos: { items: [{ ...task, status: "in_progress" }], fromMessageId: 10 },
    });
    const args = JSON.stringify({ taskId: "3", status: "completed" });
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            {
              id: "msg-11",
              type: "tool_call",
              toolName: "TaskUpdate",
              content: args,
              toolArgs: args,
            },
          ],
          todos: [{ ...task, status: "completed" }],
          maxMessageId: 11,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.getSession("s1").todos).toEqual([
      { content: "Older task", activeForm: "", status: "completed" },
    ]);
  });

  it.each([
    ["resync", resyncMessagesOnReconnect],
    ["turn repair", repairPersistedBlocksAfterTurn],
  ])("a %s takes the plan its row, above the loaded messages, was edited to", async (_, read) => {
    const step = (status: string) => ({ content: "Step", activeForm: "", status });
    const ctx = createCtx({
      ...createSession([makeBlock("msg-10", "the last message")], 10),
      todos: [step("in_progress") as TodoItem],
      savedTodos: { items: [step("in_progress") as TodoItem], fromMessageId: 10 },
    });
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [makeBlock("msg-10", "the last message")],
          todos: [step("completed")],
          maxMessageId: 10,
        },
      ],
    });

    await read(ctx, "s1");

    expect(ctx.getSession("s1").todos).toEqual([step("completed")]);
  });

  it("keeps the list shown when the read reports none", async () => {
    const live = { content: "Written live", activeForm: "", status: "completed" as const };
    const ctx = createCtx({
      ...createSession([makeBlock("msg-10", "the last message")], 10),
      todos: [live],
      savedTodos: { items: [{ ...live, content: "At opening" }], fromMessageId: 10 },
    });
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [{ sessionDbId: 2586, blocks: [], todos: null, maxMessageId: 10 }],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.getSession("s1").todos).toEqual([live]);
  });

  it("recognizes a divider and an error shown live once their saved rows are read", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before")], 10));
    const boundary = (id: number) => ({
      type: "system",
      subtype: "compact_boundary",
      agent_message_id: id,
      compact_metadata: { trigger: "manual", pre_tokens: null },
    });
    handleMessageBatch(ctx, "s1", [{ blocks: [boundary(11)] }]);
    // A second compaction right after the first is a divider of its own.
    handleMessageBatch(ctx, "s1", [{ blocks: [boundary(12)] }]);
    handleError(ctx, "s1", { code: "SDK_ERROR", message: "Overloaded", agent_message_id: 13 });
    const live = ctx.getSession("s1").blocks.map((block) => block.type);
    expect(live).toEqual(["text", "compact_divider", "compact_divider", "error"]);
    const divider = { type: "compact_divider", content: '{"trigger":"manual"}' };
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            { id: "msg-11", ...divider },
            { id: "msg-12", ...divider },
            { id: "msg-13", type: "error", content: "Overloaded" },
          ],
          maxMessageId: 13,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.getSession("s1").blocks.map((block) => block.id)).toEqual([
      "msg-10",
      "msg-11",
      "msg-12",
      "msg-13",
    ]);
  });

  it.each(["SDK_ERROR", "SETTINGS_INVALID"])(
    "shows once a %s whose saved row was read before its event arrived",
    (code) => {
      const saved: AgentBlockData = { id: "msg-11", type: "error", content: "Overloaded" };
      const ctx = createCtx(createSession([makeBlock("msg-10", "before"), saved], 11));

      handleError(ctx, "s1", { code, message: "Overloaded", agent_message_id: 11 });

      const { blocks } = ctx.getSession("s1");
      expect(blocks.map((block) => block.id)).toEqual(["msg-10", "msg-11"]);
      expect(blocks[1].errorCode).toBe(code);
    },
  );

  it("isolates simultaneous offline reads for the same key in independent stores", async () => {
    const first = createCtx(createSession([], 10));
    const second = createCtx(createSession([], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        { sessionDbId: 2586, blocks: [makeBlock("msg-11", "caught up")], maxMessageId: 11 },
      ],
    });
    await Promise.all([
      resyncMessagesOnReconnect(first, "s1"),
      resyncMessagesOnReconnect(second, "s1"),
    ]);
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(2);
    expect(first.getSession("s1").lastAppliedMessageId).toBe(11);
    expect(second.getSession("s1").lastAppliedMessageId).toBe(11);
  });

  it.each([
    ["reconnect", resyncMessagesOnReconnect],
    ["turn repair", repairPersistedBlocksAfterTurn],
  ] as const)(
    "ignores %s after release and reuse of the same session key and DB id",
    async (_, read) => {
      const ctx = createCtx(createSession([], 10));
      const stale = Promise.withResolvers<unknown>();
      apiMocks.getFeatureAgentState.mockReturnValueOnce(stale.promise);
      const pending = read(ctx, "s1");
      const replacement = createSession([], 10);
      ctx.set({ sessions: { s1: replacement } });
      stale.resolve({
        sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-11", "stale")], maxMessageId: 11 }],
      });
      await pending;
      expect(ctx.getSession("s1")).toBe(replacement);
    },
  );

  it("appends messages that streamed while the socket was disconnected", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before sleep")], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [makeBlock("msg-11", "during sleep"), makeBlock("msg-12", "more")],
          maxMessageId: 12,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    const session = ctx.get().sessions.s1;
    expect(session.blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11", "msg-12"]);
    expect(session.lastAppliedMessageId).toBe(12);
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it.each([1, 2])("reconciles a Stop after missed text in %i replay pages", async (pages) => {
    const stop = (id: string): AgentBlockData => ({ id, type: "turn_interrupted", content: "" });
    const ctx = createCtx(createSession([makeBlock("msg-10", "first"), stop("interrupted-1")], 10));
    const text = makeBlock("msg-11", "missed");
    if (pages === 2) {
      apiMocks.getFeatureAgentState.mockResolvedValueOnce({
        sessions: [{ sessionDbId: 2586, blocks: [text], maxMessageId: 11 }],
      });
      await resyncMessagesOnReconnect(ctx, "s1");
    }
    const blocks = pages === 1 ? [text, stop("msg-12")] : [stop("msg-12")];
    apiMocks.getFeatureAgentState.mockResolvedValueOnce({
      sessions: [{ sessionDbId: 2586, blocks, maxMessageId: 12 }],
    });
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11", "msg-12"]);
  });

  it("keeps a live Stop when a later turn has its own persisted Stop", async () => {
    const ctx = createCtx(
      createSession(
        [
          makeBlock("msg-10", "first"),
          { id: "interrupted-1", type: "turn_interrupted", content: "" },
        ],
        10,
      ),
    );
    apiMocks.getFeatureAgentState.mockResolvedValueOnce({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            { id: "msg-11", type: "user_message", content: "second" },
            { id: "msg-12", type: "turn_interrupted", content: "" },
          ],
          maxMessageId: 12,
        },
      ],
    });
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual([
      "msg-10",
      "interrupted-1",
      "msg-11",
      "msg-12",
    ]);
  });

  it("reconciles live Stop markers with their persisted rows across multiple turns", async () => {
    const stop = (id: string): AgentBlockData => ({ id, type: "turn_interrupted", content: "" });
    const first = makeBlock("msg-10", "first");
    const second = makeBlock("msg-13", "second");
    const ctx = createCtx(
      createSession(
        [
          first,
          stop("interrupted-1"),
          { id: "msg-12", type: "turn_summary", content: "{}" },
          second,
          stop("interrupted-2"),
        ],
        10,
      ),
    );
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [stop("msg-11"), second, stop("msg-14"), stop("msg-15")],
          maxMessageId: 15,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual([
      "msg-10",
      "msg-11",
      "msg-12",
      "msg-13",
      "msg-14",
      "msg-15",
    ]);
  });

  it("drops the stale reconnect notice once the server reports a restart", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "working"), reconnectNotice], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [{ id: "msg-11", type: "turn_interrupted", content: "restart" }],
          maxMessageId: 11,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.get().sessions.s1.blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11"]);
  });

  it.each(["open", "replaced", "offline"] as const)(
    "only clears the reconnect notice for a socket that stayed open during catch-up (%s)",
    async (state) => {
      const connection = makeOpenConnection();
      const ctx = createCtx(createSession([makeBlock("msg-10", "working"), reconnectNotice], 10));
      const transport = ctx.transport.ensure("s1");
      if (state !== "offline") transport.conn = connection;
      apiMocks.getFeatureAgentState.mockResolvedValue({
        sessions: [
          {
            sessionDbId: 2586,
            blocks: [{ id: "msg-11", type: "turn_interrupted", content: "" }],
            maxMessageId: 11,
          },
        ],
      });

      const pending = resyncMessagesOnReconnect(ctx, "s1");
      if (state === "replaced") transport.conn = makeOpenConnection();
      await pending;

      expect(ctx.get().sessions.s1.blocks.some((b) => b.id === reconnectNotice.id)).toBe(
        state !== "open",
      );
    },
  );

  it("de-dupes messages already received live while using the snapshot cursor", async () => {
    // A live message is present, but only the completed snapshot cursor is a
    // safe assertion that every preceding row was received.
    const ctx = createCtx(
      createSession([makeBlock("msg-10", "a"), makeBlock("msg-11", "live")], 10),
    );
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-11", "live")], maxMessageId: 11 }],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    const session = ctx.get().sessions.s1;
    expect(session.blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11"]);
    expect(session.lastAppliedMessageId).toBe(11);
    // The overlapping fetch is reconciled rather than skipped.
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it("reads beyond an older socket's in-flight snapshot after another reconnect", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before")], 10));
    const oldRead = Promise.withResolvers<unknown>();
    const transport = ctx.transport.ensure("s1");
    const socket = makeOpenConnection();
    transport.conn = socket;
    apiMocks.getFeatureAgentState.mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce({
      sessions: [
        { sessionDbId: 2586, blocks: [makeBlock("msg-12", "second gap")], maxMessageId: 12 },
      ],
    });
    const first = resyncMessagesOnReconnect(ctx, "s1");
    transport.conn = makeOpenConnection();
    const second = resyncMessagesOnReconnect(ctx, "s1");
    expect(resyncMessagesOnReconnect(ctx, "s1")).toBe(second);
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(1);
    oldRead.resolve({
      sessions: [
        { sessionDbId: 2586, blocks: [makeBlock("msg-11", "first gap")], maxMessageId: 11 },
      ],
    });
    await Promise.all([first, second]);
    expect(apiMocks.getFeatureAgentState.mock.calls).toEqual([
      [1077, afterCursor(10, 7)],
      [1077, afterCursor(11, 7)],
    ]);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11", "msg-12"]);
  });

  it("does not apply an old session's rows when the same socket binds to another session", async () => {
    const ctx = createCtx(createSession([], 10));
    ctx.transport.ensure("s1").conn = makeOpenConnection();
    const old = Promise.withResolvers<unknown>();
    apiMocks.getFeatureAgentState.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
      sessions: [{ sessionDbId: 2587, blocks: [makeBlock("msg-12", "current")], maxMessageId: 12 }],
    });
    const first = resyncMessagesOnReconnect(ctx, "s1");
    ctx.getSession("s1").sessionDbId = 2587;
    const rebound = resyncMessagesOnReconnect(ctx, "s1");
    old.resolve({
      sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-11", "stale")], maxMessageId: 11 }],
    });
    await Promise.all([first, rebound]);
    expect(ctx.getSession("s1").blocks.map((b) => b.content)).toEqual(["current"]);
  });

  it("keeps an earlier gap retryable when a targeted CLI sync succeeds", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before")], 10));
    ctx.transport.ensure("s1").conn = makeOpenConnection();
    apiMocks.getFeatureAgentState
      .mockResolvedValueOnce({ sessions: [] })
      .mockResolvedValueOnce({
        sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-12", "CLI")], maxMessageId: 12 }],
      })
      .mockResolvedValueOnce({
        sessions: [
          {
            sessionDbId: 2586,
            blocks: [makeBlock("msg-11", "missed"), makeBlock("msg-12", "CLI")],
            maxMessageId: 12,
          },
        ],
      });
    await resyncMessagesOnReconnect(ctx, "s1");
    await resyncMessagesOnReconnect(ctx, "s1", { featureId: 1077, sessionDbId: 2586, cursor: 11 });
    expect(ctx.getSession("s1").historyLoadFailure).not.toBeNull();
    expect(ctx.getSession("s1").lastAppliedMessageId).toBe(10);
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(apiMocks.getFeatureAgentState.mock.lastCall).toEqual([1077, afterCursor(10, 7)]);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11", "msg-12"]);
    expect(ctx.getSession("s1").historyLoadFailure).toBeNull();
  });

  it("does not treat an explicitly stamped live DB id as a gap-free cursor", async () => {
    const liveUser: AgentBlockData = {
      id: "legacy-local-user-1",
      type: "user_message",
      content: "live",
      messageDbId: 11,
      messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
    };
    const ctx = createCtx(createSession([makeBlock("msg-10", "a"), liveUser], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [{ sessionDbId: 2586, blocks: [], maxMessageId: 11 }],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it("recovers an earlier dropped row even after a later canonical event arrived", async () => {
    const liveUser: AgentBlockData = {
      id: "msg-12",
      type: "user_message",
      content: "later live message",
      messageDbId: 12,
      messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
    };
    const ctx = createCtx(createSession([makeBlock("msg-10", "snapshot"), liveUser], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [makeBlock("msg-11", "dropped"), { ...liveUser }],
          maxMessageId: 12,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    const session = ctx.get().sessions.s1;
    expect(session.blocks.map((block) => block.id)).toEqual(["msg-10", "msg-11", "msg-12"]);
    expect(session.lastAppliedMessageId).toBe(12);
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it("reconciles the former ws-user id with its canonical persisted clone", async () => {
    const messageUuid = "a48cc11a-8a72-47f7-8577-d5c533d7909c";
    const liveUser: AgentBlockData = {
      id: "legacy-local-user-1",
      type: "user_message",
      content: "live",
      messageUuid,
    };
    const ctx = createCtx(createSession([makeBlock("msg-10", "a"), liveUser], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            {
              id: "msg-11",
              type: "user_message",
              content: "live",
              messageDbId: 11,
              messageUuid,
            },
          ],
          maxMessageId: 11,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    const users = ctx.get().sessions.s1.blocks.filter((block) => block.type === "user_message");
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: "msg-11", messageDbId: 11, messageUuid });
  });

  it("reconciles a slept pending prompt from persisted delivery state", async () => {
    const pending: AgentBlockData = {
      id: "msg-11",
      type: "user_message",
      content: "steer before sleep",
      messageDbId: 11,
      messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
      promptDeliveryState: "pending_agent",
    };
    const ctx = createCtx(createSession([pending], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          status: "completed",
          blocks: [{ ...pending, promptDeliveryState: "delivery_unknown" }],
          maxMessageId: 11,
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.get().sessions.s1.blocks[0].promptDeliveryState).toBe("delivery_unknown");
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it("recovers separate receipts across two steers without moving their streamed answers", async () => {
    const pending = (id: number): AgentBlockData => ({
      id: `msg-${id}`,
      type: "user_message",
      content: `request ${id}`,
      messageDbId: id,
      messageUuid: crypto.randomUUID(),
      promptDeliveryState: "pending_agent",
    });
    const first = pending(12);
    const second = pending(14);
    const answer = makeBlock("msg-13", "first response");
    const ctx = createCtx({
      ...createSession([first, answer, second], 15),
      promptReceiptsAtSubmission: true,
    });
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          maxMessageId: 16,
          blocks: [
            { ...first, promptDeliveryState: "received_agent" },
            answer,
            { ...second, promptDeliveryState: "delivery_failed" },
            makeBlock("msg-16", "original command returned"),
          ],
        },
      ],
    });
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(11, 7));
    expect(ctx.getSession("s1").rootBlocks.map((b) => [b.id, b.promptDeliveryState])).toEqual([
      ["msg-12", "received_agent"],
      ["msg-13", undefined],
      ["msg-14", "delivery_failed"],
      ["msg-16", undefined],
    ]);
  });

  it("coalesces concurrent reconnect and gap resyncs", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before")], 10));
    let resolveRequest: ((value: unknown) => void) | undefined;
    apiMocks.getFeatureAgentState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const first = resyncMessagesOnReconnect(ctx, "s1");
    const second = resyncMessagesOnReconnect(ctx, "s1");
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(1);
    resolveRequest?.({
      sessions: [{ sessionDbId: 2586, blocks: [], maxMessageId: 10 }],
    });
    await Promise.all([first, second]);
  });

  it("applies a late tool-call revision even when no new message row exists", async () => {
    const tool: AgentBlockData = {
      id: "msg-9",
      type: "tool_call",
      content: '{"path":"before"}',
      toolArgs: '{"path":"before"}',
      toolName: "Read",
    };
    const ctx = createCtx(createSession([tool, makeBlock("msg-10", "done")], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [],
          maxMessageId: 10,
          maxContentRevision: 8,
          toolCallUpdates: { "msg-9": '{"path":"after"}' },
          truncatedToolCallUpdateIds: ["msg-9"],
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.get().sessions.s1.blocks[0]).toMatchObject({
      content: '{"path":"after"}',
      toolArgs: '{"path":"after"}',
      truncatedContent: true,
    });
    expect(ctx.get().sessions.s1.lastAppliedContentRevision).toBe(8);
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, afterCursor(10, 7));
  });

  it("maps a persisted tool revision onto a live block id via messageDbId", async () => {
    const tool: AgentBlockData = {
      id: "live-tool-call",
      messageDbId: 9,
      type: "tool_call",
      content: "{}",
    };
    const ctx = createCtx(createSession([tool], 10));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [],
          maxMessageId: 10,
          maxContentRevision: 8,
          toolCallUpdates: { "msg-9": '{"path":"after"}' },
          truncatedToolCallUpdateIds: ["msg-9"],
        },
      ],
    });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.get().sessions.s1.blocks[0]).toMatchObject({
      id: "live-tool-call",
      content: '{"path":"after"}',
      truncatedContent: true,
    });
  });

  it("drains bounded incremental message pages while the cursor progresses", async () => {
    const ctx = createCtx(createSession([makeBlock("msg-10", "before")], 10));
    const publish = vi.spyOn(ctx, "set");
    apiMocks.getFeatureAgentState
      .mockResolvedValueOnce({
        sessions: [
          {
            sessionDbId: 2586,
            blocks: [makeBlock("msg-11", "page one")],
            maxMessageId: 11,
            maxContentRevision: 7,
            hasMoreIncrementalMessages: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        sessions: [
          {
            sessionDbId: 2586,
            blocks: [makeBlock("msg-12", "page two")],
            maxMessageId: 12,
            maxContentRevision: 7,
            hasMoreIncrementalMessages: false,
          },
        ],
      });

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(ctx.get().sessions.s1.blocks.map((block) => block.id)).toEqual([
      "msg-10",
      "msg-11",
      "msg-12",
    ]);
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(1, 1077, afterCursor(10, 7));
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(2, 1077, afterCursor(11, 7));
    expect(publish).toHaveBeenCalledOnce();
  });

  it("continues past a bounded pending-prompt overlap without skipping new rows", async () => {
    const pending: AgentBlockData = {
      id: "msg-20",
      messageDbId: 20,
      type: "user_message",
      content: "pending",
      promptDeliveryState: "pending_agent",
    };
    const ctx = createCtx(createSession([pending, makeBlock("msg-100", "confirmed")], 100));
    const publish = vi.spyOn(ctx, "set");
    const page = (start: number, end: number, hasMore: boolean) => ({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: Array.from({ length: end - start + 1 }, (_, index) =>
            makeBlock(`msg-${start + index}`, `row ${start + index}`),
          ),
          maxMessageId: end,
          maxContentRevision: 7,
          hasMoreIncrementalMessages: hasMore,
        },
      ],
    });
    apiMocks.getFeatureAgentState
      .mockResolvedValueOnce(page(20, 59, true))
      .mockResolvedValueOnce(page(60, 99, true))
      .mockResolvedValueOnce(page(100, 139, true))
      .mockResolvedValueOnce(page(140, 141, false));

    await resyncMessagesOnReconnect(ctx, "s1");

    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(4);
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(1, 1077, afterCursor(19, 7));
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(2, 1077, afterCursor(59, 7));
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(3, 1077, afterCursor(99, 7));
    expect(apiMocks.getFeatureAgentState).toHaveBeenNthCalledWith(4, 1077, afterCursor(139, 7));
    expect(ctx.get().sessions.s1.lastAppliedMessageId).toBe(141);
    expect(ctx.get().sessions.s1.blocks.some((block) => block.id === "msg-141")).toBe(true);
    expect(publish).toHaveBeenCalledOnce();
  });

  it("grafts every child when bounded reconnect pages split a persisted task subtree", async () => {
    const parent: AgentBlockData = {
      id: "msg-10",
      messageDbId: 10,
      type: "tool_call",
      toolUseId: "task-1",
      content: "live parent",
      childBlocks: [],
    };
    const pending: AgentBlockData = {
      id: "msg-20",
      messageDbId: 20,
      type: "user_message",
      content: "pending",
      promptDeliveryState: "pending_agent",
    };
    const ctx = createCtx(createSession([parent, pending, makeBlock("msg-100", "confirmed")], 100));
    const parentPage = (start: number, end: number, hasMore: boolean) => ({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            {
              ...parent,
              content: "persisted parent",
              childBlocks: Array.from({ length: end - start + 1 }, (_, index) =>
                makeBlock(`msg-${start + index}`, `child ${start + index}`),
              ),
            },
          ],
          maxMessageId: end,
          maxContentRevision: 7,
          hasMoreIncrementalMessages: hasMore,
        },
      ],
    });
    apiMocks.getFeatureAgentState
      .mockResolvedValueOnce(parentPage(20, 59, true))
      .mockResolvedValueOnce(parentPage(60, 99, true))
      .mockResolvedValueOnce(parentPage(100, 104, false));

    await resyncMessagesOnReconnect(ctx, "s1");

    const restoredParent = ctx.get().sessions.s1.blocks.find((block) => block.id === "msg-10");
    expect(restoredParent?.content).toBe("live parent");
    expect(restoredParent?.childBlocks).toHaveLength(85);
    expect(new Set(restoredParent?.childBlocks?.map((child) => child.id)).size).toBe(85);
  });

  it("hydrates from a full snapshot before the initial cursor exists", async () => {
    const ctx = createCtx(createSession([], null));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-1", "restored")], maxMessageId: 1 }],
    });
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, { session: 2586 });
    expect(ctx.get().sessions.s1.blocks.map((block) => block.id)).toEqual(["msg-1"]);
  });
});

describe("a resync read without an open socket", () => {
  beforeEach(() => {
    apiMocks.getFeatureAgentState.mockReset();
  });

  const caughtUp = {
    sessions: [{ sessionDbId: 2586, blocks: [makeBlock("msg-11", "missed")], maxMessageId: 11 }],
  };
  const earlierFailure: HistoryLoadFailure = {
    resyncSessionDbId: 2586,
    retrying: false,
    message: "Network Error",
  };

  function interruptedSession(historyLoadFailure: HistoryLoadFailure | null = null) {
    const session = createSession([makeBlock("msg-10", "before"), reconnectNotice], 10);
    return createCtx({ ...session, historyLoadFailure });
  }

  /** The service is closing the socket: still current, no longer open. */
  function closingSocket() {
    const ctx = interruptedSession();
    const transport = ctx.transport.ensure("s1");
    transport.conn = { ...makeOpenConnection(), isOpen: () => false };
    return { ctx, transport };
  }

  /** A socket still opening; `open()` opens it, and its own resync then follows. */
  function connectingSocket(historyLoadFailure: HistoryLoadFailure | null = null) {
    const ctx = interruptedSession(historyLoadFailure);
    let open = false;
    ctx.transport.ensure("s1").conn = {
      ...makeOpenConnection(),
      isOpen: () => open,
      isConnecting: () => !open,
    };
    const opened = () => {
      open = true;
      // The socket's own resync on open joins the read already in flight.
      return resyncMessagesOnReconnect(ctx, "s1");
    };
    return { ctx, opened };
  }

  it.each([
    {
      name: "a network error, left to the reconnect",
      failure: new AxiosError("Network Error", "ERR_NETWORK"),
      shown: null,
    },
    {
      name: "a service error, shown at once",
      failure: new AxiosError("Request failed with status code 500", "ERR_BAD_RESPONSE"),
      shown: {
        resyncSessionDbId: 2586,
        retrying: false,
        message: "Request failed with status code 500",
      },
    },
  ])("settles on $name until the reopened socket catches up", async ({ failure, shown }) => {
    const { ctx, transport } = closingSocket();
    apiMocks.getFeatureAgentState.mockRejectedValueOnce(failure).mockResolvedValueOnce(caughtUp);

    await expect(resyncMessagesOnReconnect(ctx, "s1")).resolves.toBeUndefined();
    expect(ctx.getSession("s1").historyLoadFailure).toEqual(shown);
    expect(ctx.getSession("s1").lastAppliedMessageId).toBe(10);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", reconnectNotice.id]);

    transport.conn = makeOpenConnection();
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(ctx.getSession("s1").historyLoadFailure).toBeNull();
    expect(ctx.getSession("s1").lastAppliedMessageId).toBe(11);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11"]);
  });

  it("gives a read that began before its socket opened the connected retry", async () => {
    const { ctx, opened } = connectingSocket();
    const beforeOpen = Promise.withResolvers<unknown>();
    apiMocks.getFeatureAgentState
      .mockReturnValueOnce(beforeOpen.promise)
      .mockResolvedValueOnce(caughtUp);
    const pending = resyncMessagesOnReconnect(ctx, "s1");
    expect(opened()).toBe(pending);
    beforeOpen.reject(new AxiosError("Network Error", "ERR_NETWORK"));
    await pending;
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(2);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11"]);
    expect(ctx.getSession("s1").historyLoadFailure).toBeNull();
  });

  it("clears an earlier failure when a read that began before its socket opened succeeds", async () => {
    const { ctx, opened } = connectingSocket(earlierFailure);
    const beforeOpen = Promise.withResolvers<unknown>();
    apiMocks.getFeatureAgentState.mockReturnValueOnce(beforeOpen.promise);
    const pending = resyncMessagesOnReconnect(ctx, "s1");
    expect(opened()).toBe(pending);
    beforeOpen.resolve(caughtUp);
    await pending;
    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledTimes(1);
    expect(ctx.getSession("s1").blocks.map((b) => b.id)).toEqual(["msg-10", "msg-11"]);
    expect(ctx.getSession("s1").historyLoadFailure).toBeNull();
  });

  it("keeps an earlier failure when the read succeeds with the socket still down", async () => {
    const { ctx } = connectingSocket(earlierFailure);
    apiMocks.getFeatureAgentState.mockResolvedValueOnce(caughtUp);
    await resyncMessagesOnReconnect(ctx, "s1");
    expect(ctx.getSession("s1").lastAppliedMessageId).toBe(11);
    expect(ctx.getSession("s1").historyLoadFailure).toEqual(earlierFailure);
  });
});

describe("repairPersistedBlocksAfterTurn", () => {
  beforeEach(() => {
    apiMocks.getFeatureAgentState.mockReset();
  });

  function taskWithChildren(childIds: string[]): AgentBlockData {
    return {
      ...makeBlock("msg-1", ""),
      type: "tool_call",
      childBlocks: childIds.map((id) => ({ ...makeBlock(id, id), type: "tool_call" as const })),
    };
  }

  it("grafts a nested server child that was lost from the middle, in server order", async () => {
    // Client holds [child-a, child-c]; the middle child (child-b) streamed while
    // its `content_block_start` was lost. It must be re-inserted at position 1,
    // not appended at the end — child order is display order.
    const ctx = createCtx(createSession([taskWithChildren(["child-a", "child-c"])], 1));
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [taskWithChildren(["child-a", "child-b", "child-c"])],
          maxMessageId: 1,
        },
      ],
    });

    await repairPersistedBlocksAfterTurn(ctx, "s1");

    expect(apiMocks.getFeatureAgentState).toHaveBeenCalledWith(1077, { session: 2586 });
    const repairedParent = ctx.get().sessions.s1.blocks[0];
    expect(repairedParent.childBlocks?.map((c) => c.id)).toEqual(["child-a", "child-b", "child-c"]);
  });

  it("moves what it holds of a forked skill into its card when every push was lost", async () => {
    const skill = { type: "tool_call" as const, toolName: "Skill", toolUseId: "sk" };
    const report = { ...makeBlock("msg-3", "Two issues"), type: "tool_result" as const };
    const ctx = createCtx(
      createSession(
        [
          { ...makeBlock("msg-1", "{}"), ...skill },
          { ...report, toolUseId: "sk" },
        ],
        3,
      ),
    );
    const child = { ...makeBlock("msg-2", "{}"), type: "tool_call" as const, toolUseId: "r1" };
    apiMocks.getFeatureAgentState.mockResolvedValue({
      sessions: [
        {
          sessionDbId: 2586,
          blocks: [
            {
              ...makeBlock("msg-1", "{}"),
              ...skill,
              subagent: true,
              childBlocks: [child, { ...report, toolUseId: "sk", subagent: true }],
            },
          ],
          maxMessageId: 3,
        },
      ],
    });

    await repairPersistedBlocksAfterTurn(ctx, "s1");

    const [card, ...others] = ctx.get().sessions.s1.blocks;
    expect(others).toEqual([]);
    expect(card.childBlocks?.map((block) => block.id)).toEqual(["msg-2", "msg-3"]);
  });
});
