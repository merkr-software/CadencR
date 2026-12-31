import { SessionTransportRegistry } from "./ws-session-transport";
import { describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import { toast } from "@/lib/toast";
import * as api from "@/api/generated";

import type { AgentBlockData } from "@/types/agent-block";
import { handleMessageBatch } from "./ws-message-envelope-handler";
import { handleEnvelope, type StoreAccessors } from "./ws-envelope-handler";
import { createSessionEntry, type SessionEntry, type WsSessionStore } from "./ws-session-types";
import { transitionTurn } from "./ws-turn-lifecycle";
import { selectGitDisplayStatus, selectGitStatus, useGitStatusStore } from "./useGitStatusStore";
import { createMockGitStatus } from "@/test-fixtures";
import {
  clearRateLimit,
  forceReconnect,
  registerReconnector,
  unregisterReconnector,
} from "@/lib/ws-reconnect";

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

function createTestContext(session: SessionEntry): StoreAccessors {
  let state = { sessions: { s1: session } } as unknown as WsSessionStore;

  return {
    get: (): WsSessionStore => state,
    set: (partial: Partial<WsSessionStore>): void => {
      state = { ...state, ...partial };
    },
    transport: new SessionTransportRegistry(),
    getSession: (sessionId: string): SessionEntry => state.sessions[sessionId],
  };
}

function makeTaskBlock(toolUseId: string): AgentBlockData {
  return {
    id: `block-${toolUseId}`,
    type: "tool_call",
    content: "",
    toolName: "Task",
    toolUseId,
    childBlocks: [],
    taskComplete: false,
  };
}

describe("handleEnvelope turn_complete", () => {
  it("marks every active subtask stream complete", () => {
    const session = createSessionEntry();
    const taskA = makeTaskBlock("task-a");
    const taskB = makeTaskBlock("task-b");

    session.blocks = [taskA, taskB];
    session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
    session.streamingState.toolUseIdToBlock.set("task-a", taskA);
    session.streamingState.toolUseIdToBlock.set("task-b", taskB);
    session.streamingState.streams.set("child-a", {
      model: null,
      contentBlockIds: new Map(),
      parentToolUseId: "task-a",
      messageIds: new Map(),
    });
    session.streamingState.streams.set("child-b", {
      model: null,
      contentBlockIds: new Map(),
      parentToolUseId: "task-b",
      messageIds: new Map(),
    });

    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "turn_complete",
      payload: {},
    });

    const updated = ctx.getSession("s1");
    expect(updated.lifecycle).toEqual({ phase: "terminal", reason: "completed" });
    expect(updated.blocks[0].taskComplete).toBe(true);
    expect(updated.blocks[1].taskComplete).toBe(true);
    for (const stream of updated.streamingState.streams.values()) {
      expect(stream.parentToolUseId).toBeNull();
    }
  });

  it("rejects a malformed terminal payload without mutating the turn", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
    session.blocks = [
      {
        id: "pending-user",
        type: "user_message",
        content: "hello",
        messageUuid: crypto.randomUUID(),
        promptDeliveryState: "pending_agent",
      },
    ];
    const ctx = createTestContext(session);
    const before = ctx.getSession("s1");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "ended",
      payload: null,
    });

    expect(ctx.getSession("s1")).toBe(before);
    expect(toast.error).toHaveBeenCalledWith(
      "The agent sent an invalid turn-complete update. The conversation was not changed.",
      { scope: undefined },
    );
    warnSpy.mockRestore();
  });

  it.each([
    {
      name: "reports a network error on the open socket",
      socketOpen: true,
      failure: new AxiosError("Network Error", "ERR_NETWORK"),
      reported: "Network Error",
    },
    {
      name: "reports a service error once the socket is gone",
      socketOpen: false,
      failure: new AxiosError("Request failed with status code 500", "ERR_BAD_RESPONSE"),
      reported: "Request failed with status code 500",
    },
    {
      name: "leaves a network error once the socket is gone to the next turn end",
      socketOpen: false,
      failure: new AxiosError("Network Error", "ERR_NETWORK"),
      reported: null,
    },
  ])(
    "$name when the post-turn repair fails, and keeps the repair armed",
    async ({ socketOpen, failure, reported }) => {
      vi.mocked(toast.error).mockClear();
      const read = vi.spyOn(api, "getFeatureAgentState").mockRejectedValue(failure);
      try {
        const session = { ...createSessionEntry(), featureId: 42, sessionDbId: 7 };
        session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
        session.streamingState.tailRepairNeeded = true;
        const ctx = createTestContext(session);
        ctx.transport.ensure("s1").conn = {
          isOpen: () => socketOpen,
          isConnecting: () => false,
          send: vi.fn(() => true),
          sendJson: vi.fn(() => true),
          close: vi.fn(),
        };

        handleEnvelope(ctx, "s1", { domain: "session", action: "turn_complete", payload: {} });
        await vi.waitFor(() =>
          expect(ctx.getSession("s1").streamingState.tailRepairNeeded).toBe(true),
        );

        expect(read).toHaveBeenCalledWith(42, { session: 7 });
        if (reported === null) {
          expect(toast.error).not.toHaveBeenCalled();
        } else {
          expect(toast.error).toHaveBeenCalledWith("Could not refresh this conversation", {
            scope: { featureId: 42 },
            id: "tail-repair:s1",
            description: reported,
          });
        }
      } finally {
        read.mockRestore();
      }
    },
  );
});

describe("handleEnvelope RATE_LIMITED", () => {
  it("holds reconnects without turning the agent turn into an error", () => {
    vi.mocked(toast.error).mockClear();
    const connect = vi.fn();
    registerReconnector("rate-limited-test", connect);
    const session = createSessionEntry();
    session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: {
        code: "RATE_LIMITED",
        message: "WebSocket message rate exceeded",
        retry_after_ms: 5_000,
      },
    });
    forceReconnect("rate-limited-test");

    expect(connect).not.toHaveBeenCalled();
    expect(ctx.getSession("s1").lifecycle.phase).toBe("active");
    expect(ctx.getSession("s1").blocks).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith("WebSocket message rate exceeded");

    unregisterReconnector("rate-limited-test");
    clearRateLimit();
  });
});

describe("handleEnvelope canonical user_message", () => {
  it("upserts the persisted user message sent to every viewer", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "user_message",
      payload: {
        message_id: 42,
        message_uuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
        text: "hello from another device",
        created_at: "2026-07-12T20:00:00Z",
      },
    });

    const last = ctx.getSession("s1").blocks.at(-1);
    expect(last?.type).toBe("user_message");
    expect(last?.content).toBe("hello from another device");
    expect(last?.id).toBe("msg-42");
    expect(last?.messageUuid).toBe("a48cc11a-8a72-47f7-8577-d5c533d7909c");
  });

  it.each([false, true])(
    "keeps concurrent prompts in database order with late initialization %s",
    (lateInit) => {
      const ctx = createTestContext(createSessionEntry());
      const initialized = {
        domain: "session",
        action: "initialized",
        payload: { supports_prompt_receipts: true, prompt_receipts_at_submission: true },
      };
      const uuid = crypto.randomUUID();
      if (!lateInit) handleEnvelope(ctx, "s1", initialized);
      handleEnvelope(ctx, "s1", {
        domain: "session",
        action: "user_message",
        payload: {
          message_id: 12,
          message_uuid: uuid,
          text: "steer now",
          created_at: "2026-11-22T21:00:00Z",
          prompt_delivery_state: "pending_agent",
        },
      });
      handleMessageBatch(ctx, "s1", [
        {
          blocks: [
            {
              type: "stream_event",
              agent_message_id: 13,
              session_id: "s1",
              event: {
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "steered reply" },
              },
            },
          ],
        },
      ]);
      if (lateInit) {
        expect(ctx.getSession("s1").rootBlocks.map((block) => block.id)).toEqual([
          "msg-13",
          "msg-12",
        ]);
        handleEnvelope(ctx, "s1", initialized);
      }
      expect(ctx.getSession("s1").rootBlocks.map((block) => block.id)).toEqual([
        "msg-12",
        "msg-13",
      ]);
      expect(ctx.getSession("s1").rootBlocks[0].promptDeliveryState).toBe("pending_agent");
      handleEnvelope(ctx, "s1", {
        domain: "session",
        action: "prompt_received",
        payload: { message_uuid: uuid, delivery_state: "received_agent" },
      });
      expect(ctx.getSession("s1").rootBlocks.map((block) => block.id)).toEqual([
        "msg-12",
        "msg-13",
      ]);
      expect(ctx.getSession("s1").rootBlocks[0].promptDeliveryState).toBe("received_agent");
    },
  );

  it("applies negotiated prompt steering only to its bound session", () => {
    const session = createSessionEntry();
    session.sessionDbId = 42;
    const ctx = createTestContext(session);
    const announce = (id: string, value: unknown) =>
      handleEnvelope(ctx, "s1", {
        domain: "session",
        action: "prompt_steering",
        payload: { session_id: id, supported: value },
      });
    announce("43", true);
    announce("42", "true");
    expect(ctx.getSession("s1").supportsPromptReceipts).toBe(false);
    announce("42", true);
    expect(ctx.getSession("s1")).toMatchObject({
      supportsPromptReceipts: true,
      promptReceiptsAtSubmission: true,
    });
    const negotiated = ctx.getSession("s1");
    announce("42", true);
    expect(ctx.getSession("s1")).toBe(negotiated);
    announce("42", false);
    expect(ctx.getSession("s1")).toMatchObject({
      supportsPromptReceipts: false,
      promptReceiptsAtSubmission: false,
    });
  });

  it("moves only pending messages when the live handshake changes their placement", () => {
    const session = createSessionEntry();
    session.sessionDbId = 42;
    session.promptReceiptsAtSubmission = true;
    const pending: AgentBlockData = {
      id: "msg-2",
      type: "user_message",
      content: "pending",
      promptDeliveryState: "pending_agent",
    };
    const received: AgentBlockData = {
      id: "msg-3",
      type: "user_message",
      content: "received",
      promptDeliveryState: "received_agent",
    };
    const answer: AgentBlockData = { id: "msg-4", type: "text", content: "answer" };
    session.blocks = [pending, received, answer];
    session.rootBlocks = session.blocks;
    const ctx = createTestContext(session);
    for (const supported of [false, true]) {
      handleEnvelope(ctx, "s1", {
        domain: "session",
        action: "prompt_steering",
        payload: { session_id: "42", supported },
      });
      const expected = supported ? [pending, received, answer] : [received, answer, pending];
      expect(ctx.getSession("s1").blocks).toEqual(expected);
      expect(ctx.getSession("s1").rootBlocks).toEqual(expected);
    }
  });

  it("surfaces a malformed payload instead of silently losing the message", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", { domain: "session", action: "user_message", payload: {} });

    expect(ctx.getSession("s1").blocks).toMatchObject([
      {
        type: "error",
        errorCode: "MALFORMED_USER_MESSAGE",
      },
    ]);
  });

  it("applies an explicit delivery failure to the canonical message", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);
    const messageUuid = "a48cc11a-8a72-47f7-8577-d5c533d7909c";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "user_message",
      payload: {
        message_id: 42,
        message_uuid: messageUuid,
        text: "steer",
        created_at: "2026-07-12T20:00:00Z",
        prompt_delivery_state: "pending_agent",
      },
    });
    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "prompt_received",
      payload: { message_uuid: messageUuid, delivery_state: "delivery_failed" },
    });

    expect(ctx.getSession("s1").blocks[0].promptDeliveryState).toBe("delivery_failed");
  });

  it("does not treat a malformed receipt as an agent acknowledgement", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);
    const messageUuid = "a48cc11a-8a72-47f7-8577-d5c533d7909c";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "user_message",
      payload: {
        message_id: 42,
        message_uuid: messageUuid,
        text: "steer",
        created_at: "2026-07-12T20:00:00Z",
        prompt_delivery_state: "pending_agent",
      },
    });
    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "prompt_received",
      payload: { message_uuid: messageUuid, delivery_state: "unexpected" },
    });

    expect(ctx.getSession("s1").blocks[0].promptDeliveryState).toBe("pending_agent");
  });
});

describe("handleEnvelope cleared", () => {
  it("keeps the rows above the clear divider", () => {
    const session = createSessionEntry();
    session.blocks = [{ id: "old", type: "text", content: "old content" }];
    session.rootBlocks = session.blocks;
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "cleared",
      payload: { previous_session_id: "previous-session" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.blocks.map((block) => block.type)).toEqual(["text", "clear_divider"]);
    expect(updated.rootBlocks.map((block) => block.type)).toEqual(["text", "clear_divider"]);
  });
});

describe("handleEnvelope mode.changed", () => {
  it("accepts the running connector's confirmed mode despite a missing catalog mapping", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "workspace-connector", modelId: "small" };
    session.permissionMode = "default";
    const ctx = createTestContext(session);
    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "auto" },
    });
    expect(ctx.getSession("s1").permissionMode).toBe("auto");
  });

  it("accepts a mode that exists in the active provider's catalog", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    session.permissionMode = "acceptEdits";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "auto" },
    });

    expect(ctx.getSession("s1").permissionMode).toBe("auto");
  });

  it("follows a Claude session into the CLI's manual `default` mode", () => {
    // Set over the API, or the mode a runtime fell back to: the backend runs
    // and persists `default`, so the chip must stop showing the old mode.
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "haiku" };
    session.permissionMode = "auto";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "default" },
    });

    expect(ctx.getSession("s1").permissionMode).toBe("default");
  });

  it("drops a mode the active provider doesn't support (stale FE catalog guard)", () => {
    const session = createSessionEntry();
    // OpenCode has no `auto` mode — the backend would reject it via
    // MODE_NOT_SUPPORTED, but if a stale envelope reaches us we still must
    // not poison the chip state.
    session.currentSelection = { providerId: "opencode", modelId: "lmstudio/qwen-3.6:35b-a3b" };
    session.permissionMode = "acceptEdits";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "auto" },
    });

    expect(ctx.getSession("s1").permissionMode).toBe("acceptEdits");
  });

  it("accepts project-scoped OpenCode agent modes", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "opencode", modelId: "lmstudio/qwen-3.6:35b-a3b" };
    session.permissionMode = "acceptEdits";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "opencodeAgent:documentor" },
    });

    expect(ctx.getSession("s1").permissionMode).toBe("opencodeAgent:documentor");
  });
});

describe("handleEnvelope provider.set.ok", () => {
  it("updates provider state but does NOT touch permissionMode (mode.changed follows)", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    session.permissionMode = "plan";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "codex_cli", model: "gpt-5-codex" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.currentSelection).toEqual({ providerId: "codex_cli", modelId: "gpt-5-codex" });
    expect(updated.supportsPromptReceipts).toBe(false);
    // No optimistic update — the chip stays on the old mode until the backend
    // emits a `mode.changed` envelope as the second half of the provider switch.
    expect(updated.permissionMode).toBe("plan");
  });

  it("updates prompt receipt support from provider capabilities", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: {
        provider: "opencode",
        model: "lmstudio/qwen-3.6:35b-a3b",
        supports_prompt_receipts: true,
      },
    });

    expect(ctx.getSession("s1").supportsPromptReceipts).toBe(true);
  });

  it("subsequent mode.changed from the backend lands the chip on the new provider's default", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    session.permissionMode = "plan";
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "codex_cli", model: "gpt-5-codex" },
    });
    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "mode.changed",
      payload: { mode: "default" },
    });

    expect(ctx.getSession("s1").permissionMode).toBe("default");
  });

  it("ignores provider.set.ok when the payload is missing the model half", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "opencode" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.currentSelection).toEqual({ providerId: "claude_code", modelId: "opus" });
  });

  it("applies the provider change when the backend reports no usable model", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "sonnet" };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "codex_cli", model: "", supports_prompt_receipts: true },
    });

    // The empty model is information ("this provider exposes none"), not an
    // absent field: the provider change must still land.
    expect(ctx.getSession("s1").currentSelection).toEqual({
      providerId: "codex_cli",
      modelId: "",
    });
  });

  it("ignores a provider.set.ok whose model field is absent", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "sonnet" };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: { provider: "codex_cli" },
    });

    expect(ctx.getSession("s1").currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "sonnet",
    });
  });

  it("ignores model.set.ok when the payload is missing the provider half", () => {
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "model.set.ok",
      payload: { model: "lmstudio/qwen-3.6:35b-a3b" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.currentSelection).toEqual({ providerId: "claude_code", modelId: "opus" });
  });
});

describe("handleEnvelope commands.list", () => {
  it("stores command kind and defaults missing kind to command", () => {
    const session = createSessionEntry();
    session.slashCommandsRequestRef = "commands-1";
    session.slashCommandsLoading = true;
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "commands",
      action: "list",
      ref: "commands-1",
      payload: {
        prompt_command_policy: {
          slash_command_placement: "prompt_start",
          skill_reference_trigger: "dollar",
          user_shell: true,
        },
        commands: [
          { name: "review", description: "Review code", kind: "command" },
          { name: "finish-job", description: "Finish safely", kind: "skill" },
          { name: "compact", description: "Compact context" },
        ],
      },
    });

    expect(ctx.getSession("s1").slashCommands).toEqual([
      { name: "review", description: "Review code", kind: "command" },
      { name: "finish-job", description: "Finish safely", kind: "skill" },
      { name: "compact", description: "Compact context", kind: "command" },
    ]);
    expect(ctx.getSession("s1").slashCommandsLoading).toBe(false);
    expect(ctx.getSession("s1").promptCommandPolicy).toEqual({
      slashCommandPlacement: "prompt_start",
      skillReferenceTrigger: "dollar",
      userShell: true,
    });
  });

  it("keeps the provider's discovery error for the menu", () => {
    const session = createSessionEntry();
    session.slashCommandsRequestRef = "commands-2";
    session.slashCommandsLoading = true;
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "commands",
      action: "list",
      ref: "commands-2",
      payload: {
        commands: [{ name: "cadencr:status", kind: "cadencr" }],
        error: "Provider commands could not be loaded: output was rejected",
      },
    });

    expect(ctx.getSession("s1").slashCommandsError).toBe(
      "Provider commands could not be loaded: output was rejected",
    );
    expect(ctx.getSession("s1").slashCommands).toHaveLength(1);
  });

  it("lets a live update win over a pre-session list that lands after it", () => {
    const session = createSessionEntry();
    session.slashCommandsRequestRef = "commands-3";
    session.slashCommandsLoading = true;
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "commands",
      action: "updated",
      payload: { commands: [{ name: "live-only", kind: "command" }] },
    });
    handleEnvelope(ctx, "s1", {
      domain: "commands",
      action: "list",
      ref: "commands-3",
      payload: { commands: [{ name: "stale", kind: "command" }], error: "late" },
    });

    expect(ctx.getSession("s1").slashCommands).toEqual([
      { name: "live-only", description: "", kind: "command" },
    ]);
    expect(ctx.getSession("s1").slashCommandsError).toBeNull();
    expect(ctx.getSession("s1").slashCommandsLoading).toBe(false);
  });
});

describe("handleEnvelope workflow worktree events", () => {
  it("bumps the per-feature watcher epoch on worktree.created", () => {
    // The git-status subscription hook listens to this counter so it can
    // re-issue subscribe and force the backend to re-resolve `worktree_path`
    // once the worktree exists. Drives both feature-view and ws-session.
    useGitStatusStore.setState(useGitStatusStore.getInitialState());
    const ctx = createTestContext(createSessionEntry());

    handleEnvelope(ctx, "s1", {
      domain: "workflow",
      action: "worktree.created",
      payload: { feature_id: 42, path: "/tmp/wt", branch: "feature/x" },
    });

    expect(useGitStatusStore.getState().watcherEpoch[42]).toBe(1);
  });

  it("draws the project folder's Git status until the new worktree answers", () => {
    useGitStatusStore.setState(useGitStatusStore.getInitialState());
    const folder = createMockGitStatus({ feature_id: 42 });
    useGitStatusStore.getState().setStatus(folder, null);

    handleEnvelope(createTestContext(createSessionEntry()), "s1", {
      domain: "workflow",
      action: "worktree.created",
      payload: { feature_id: 42, path: "/tmp/wt", branch: "feature/x" },
    });

    const git = useGitStatusStore.getState();
    expect(selectGitStatus(42)(git)).toBeUndefined();
    expect(selectGitDisplayStatus(42)(git)).toEqual(folder);
  });

  it("also bumps on worktree.ready (re-emit path on a fresh frontend session)", () => {
    useGitStatusStore.setState({ ...useGitStatusStore.getInitialState(), watcherEpoch: { 42: 5 } });
    const ctx = createTestContext(createSessionEntry());

    handleEnvelope(ctx, "s1", {
      domain: "workflow",
      action: "worktree.ready",
      payload: { feature_id: 42 },
    });

    expect(useGitStatusStore.getState().watcherEpoch[42]).toBe(6);
  });

  it("keeps the Git status on worktree.ready once worktree.created bound it", () => {
    useGitStatusStore.setState({ ...useGitStatusStore.getInitialState(), watcherEpoch: { 42: 1 } });
    const ctx = createTestContext({ ...createSessionEntry(), worktreePath: "/tmp/wt" });

    handleEnvelope(ctx, "s1", {
      domain: "workflow",
      action: "worktree.ready",
      payload: { feature_id: 42 },
    });

    expect(useGitStatusStore.getState().watcherEpoch[42]).toBe(1);
  });

  it("does not bump for unrelated workflow envelopes", () => {
    useGitStatusStore.setState(useGitStatusStore.getInitialState());
    const ctx = createTestContext(createSessionEntry());

    handleEnvelope(ctx, "s1", {
      domain: "workflow",
      action: "worktree.creating",
      payload: { feature_id: 42 },
    });

    expect(useGitStatusStore.getState().watcherEpoch[42]).toBeUndefined();
  });
});

describe("handleEnvelope error handling", () => {
  it.each(["SETTINGS_INVALID", "SETTINGS_READ_FAILED"])(
    "reports %s for a new prompt without ending the earlier turn or failing its receipts",
    (code) => {
      const session = createSessionEntry();
      session.lifecycle = transitionTurn(session.lifecycle, { type: "prompt_sent" });
      session.blocks = [
        {
          id: "earlier-prompt",
          type: "user_message",
          content: "Already sent",
          messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
          promptDeliveryState: "pending_agent",
        },
      ];
      const ctx = createTestContext(session);
      handleEnvelope(ctx, "s1", {
        domain: "session",
        action: "error",
        ref: "refused-prompt",
        payload: { code, message: "Could not read settings.json" },
      });

      expect(ctx.getSession("s1").lifecycle).toEqual(session.lifecycle);
      expect(ctx.getSession("s1").blocks[0].promptDeliveryState).toBe("pending_agent");
      expect(ctx.getSession("s1").blocks.at(-1)?.content).toBe("Could not read settings.json");
    },
  );

  it("fails pending prompts even when the terminal error has no message text", () => {
    const session = createSessionEntry();
    session.blocks = [
      {
        id: "pending",
        type: "user_message",
        content: "steer",
        messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
        promptDeliveryState: "pending_agent",
      },
    ];
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "SDK_ERROR" },
    });

    expect(ctx.getSession("s1").blocks[0].promptDeliveryState).toBe("delivery_failed");
  });

  it("reconciles observed receipts before failing remaining prompts on terminal error", () => {
    const session = createSessionEntry();
    session.blocks = [
      {
        id: "first",
        type: "user_message",
        content: "first",
        messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
        promptDeliveryState: "pending_agent",
      },
      {
        id: "second",
        type: "user_message",
        content: "second",
        messageUuid: "293319b5-bf87-48a4-a454-cf9a452d3581",
        promptDeliveryState: "pending_agent",
      },
    ];
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: {
        code: "SDK_ERROR",
        message: "stream failed",
        received_prompt_message_uuids: ["a48cc11a-8a72-47f7-8577-d5c533d7909c"],
      },
    });

    expect(
      ctx
        .getSession("s1")
        .blocks.slice(0, 2)
        .map((block) => block.promptDeliveryState),
    ).toEqual(["received_agent", "delivery_failed"]);
  });

  it("routes RUNTIME_CHANGE_DEFERRED to an info toast without failing the turn", () => {
    vi.mocked(toast.info).mockClear();
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "active" } as SessionEntry["lifecycle"];
    const ctx = createTestContext(session);
    const message =
      "The agent is waiting on background work, so your new reasoning effort will apply to your first message after it finishes.";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "RUNTIME_CHANGE_DEFERRED", message },
    });

    expect(toast.info).toHaveBeenCalledWith(message, { id: "RUNTIME_CHANGE_DEFERRED:s1" });
    expect(toast.error).not.toHaveBeenCalled();
    const updated = ctx.getSession("s1");
    expect(updated.lifecycle).toEqual({ phase: "active" });
    expect(updated.blocks).toHaveLength(0);
  });

  it("routes MODE_NOT_SUPPORTED to a toast and leaves the agent stream untouched", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "idle" } as SessionEntry["lifecycle"];
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: {
        code: "MODE_NOT_SUPPORTED",
        message: "Provider opencode does not support permission mode auto",
      },
    });

    expect(toast.error).toHaveBeenCalledWith(
      "Provider opencode does not support permission mode auto",
      { scope: undefined },
    );
    const updated = ctx.getSession("s1");
    // Lifecycle untouched (no turn was active) and no error block injected.
    expect(updated.lifecycle).toEqual({ phase: "idle" });
    expect(updated.blocks).toHaveLength(0);
  });

  it("routes SESSION_STATE_NOT_SAVED to a toast without failing the running turn", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "active" } as SessionEntry["lifecycle"];
    const ctx = createTestContext(session);
    const message = "Cadencr could not save that the agent is working for this conversation.";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "SESSION_STATE_NOT_SAVED", message },
    });

    expect(toast.error).toHaveBeenCalledWith(message, { scope: undefined });
    const updated = ctx.getSession("s1");
    expect(updated.lifecycle).toEqual({ phase: "active" });
    expect(updated.blocks).toHaveLength(0);
  });

  it("routes SESSION_STATE_UNREADABLE to a toast without failing the running turn", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "active" } as SessionEntry["lifecycle"];
    const ctx = createTestContext(session);
    const message = "Cadencr could not read this conversation's saved state (disk I/O error).";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "SESSION_STATE_UNREADABLE", message },
    });

    expect(toast.error).toHaveBeenCalledWith(message, { scope: undefined });
    const updated = ctx.getSession("s1");
    expect(updated.lifecycle).toEqual({ phase: "active" });
    expect(updated.blocks).toHaveLength(0);
  });

  it("keeps an uncorrelated AGENT_STOP_ESCALATED on the inline turn-error path", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "active" } as SessionEntry["lifecycle"];
    const ctx = createTestContext(session);
    const message = "The agent did not stop; Cadencr ended its process.";

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "AGENT_STOP_ESCALATED", message },
    });

    expect(toast.error).not.toHaveBeenCalled();
    const updated = ctx.getSession("s1");
    expect(updated.lifecycle).toEqual({ phase: "error", message });
    expect(updated.blocks.at(-1)?.content).toBe(message);
  });

  it("MODE_REJECTED_BY_CLI silently auto-advances past rejected auto mode", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.lifecycle = { phase: "idle" } as SessionEntry["lifecycle"];
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    session.permissionMode = "auto";
    const setPermissionMode = vi.fn();
    let state = {
      sessions: { s1: session },
      setPermissionMode,
    } as unknown as WsSessionStore;
    const ctx: StoreAccessors = {
      get: (): WsSessionStore => state,
      set: (partial: Partial<WsSessionStore>): void => {
        state = { ...state, ...partial };
      },
      transport: new SessionTransportRegistry(),
      getSession: (id: string): SessionEntry => state.sessions[id],
    };

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: {
        code: "MODE_REJECTED_BY_CLI",
        message: "auto mode unavailable for this model",
        mode: "auto",
      },
    });

    // Claude Code cycle (no opt-ins) is acceptEdits → plan → auto → wrap to
    // acceptEdits. Skipping `auto` lands on acceptEdits.
    expect(setPermissionMode).toHaveBeenCalledWith("s1", "acceptEdits");
    expect(toast.error).not.toHaveBeenCalled();
    // No inline error block injected (meta-bar action handled outside chat).
    expect(ctx.getSession("s1").blocks).toHaveLength(0);
  });

  it("does not auto-cycle non-auto MODE_REJECTED_BY_CLI rejections", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.currentSelection = { providerId: "claude_code", modelId: "opus" };
    session.permissionMode = "bypassPermissions";
    const setPermissionMode = vi.fn();
    let state = {
      sessions: { s1: session },
      setPermissionMode,
    } as unknown as WsSessionStore;
    const ctx: StoreAccessors = {
      get: (): WsSessionStore => state,
      set: (partial: Partial<WsSessionStore>): void => {
        state = { ...state, ...partial };
      },
      transport: new SessionTransportRegistry(),
      getSession: (id: string): SessionEntry => state.sessions[id],
    };

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: {
        code: "MODE_REJECTED_BY_CLI",
        message: "bypassPermissions was rejected",
        mode: "bypassPermissions",
      },
    });

    expect(setPermissionMode).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("bypassPermissions was rejected", {
      scope: undefined,
    });
    expect(ctx.getSession("s1").blocks).toHaveLength(0);
  });

  it("falls back to the inline error block for ordinary errors", () => {
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "SDK_ERROR", message: "SDK exploded" },
    });

    expect(toast.error).not.toHaveBeenCalled();
    const updated = ctx.getSession("s1");
    const errorBlock = updated.blocks.find((b) => b.type === "error");
    expect(errorBlock).toBeDefined();
    expect(errorBlock?.content).toBe("SDK exploded");
    expect(errorBlock?.errorCode).toBe("SDK_ERROR");
    expect(updated.lifecycle.phase).toBe("error");
  });

  it("keeps the compaction lifecycle alive when an error arrives during /compact", () => {
    // Sending a `prompt.send` while the runtime is mid-compaction makes the
    // steering RPC fail; the backend emits `session.error` but the compaction
    // is still running. The UI must surface the error without claiming the
    // agent stopped — `pendingManualCompact` stays true and the lifecycle
    // does not flip to `error`.
    vi.mocked(toast.error).mockClear();
    const session = createSessionEntry();
    session.pendingManualCompact = true;
    session.lifecycle = { phase: "active" };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "SDK_ERROR", message: "steer failed" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.pendingManualCompact).toBe(true);
    expect(updated.lifecycle.phase).toBe("active");
    const errorBlock = updated.blocks.find((b) => b.type === "error");
    expect(errorBlock?.content).toBe("steer failed");
  });
});

describe("handleEnvelope stream_status", () => {
  it("flips streamHealth to degraded with reason on a degraded envelope", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "stream_status",
      payload: { state: "degraded", reason: "no heartbeat for 60s" },
    });

    const updated = ctx.getSession("s1");
    expect(updated.streamHealth.state).toBe("degraded");
    expect(updated.streamHealth.reason).toBe("no heartbeat for 60s");
    expect(typeof updated.streamHealth.since).toBe("number");
  });

  it("clears streamHealth back to ok on a recovered envelope", () => {
    const session = createSessionEntry();
    session.streamHealth = { state: "degraded", reason: "reconnecting", since: 1 };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "stream_status",
      payload: { state: "recovered" },
    });

    expect(ctx.getSession("s1").streamHealth.state).toBe("ok");
  });

  it("clears a retry the provider never reported recovering from when the turn ends", () => {
    const session = createSessionEntry();
    session.streamHealth = { state: "degraded", reason: "Codex is retrying", since: 1 };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "ended",
      payload: { reason: "turn_complete" },
    });

    expect(ctx.getSession("s1").streamHealth.state).toBe("ok");
  });

  it("clears a retry when the turn ends on an error alone", () => {
    const session = createSessionEntry();
    session.streamHealth = { state: "degraded", reason: "Codex is retrying", since: 1 };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "error",
      payload: { code: "AGENT_STOPPED", message: "The agent stopped unexpectedly." },
    });

    expect(ctx.getSession("s1").streamHealth.state).toBe("ok");
  });

  it("clears a stale retry when the session is initialized again", () => {
    const session = createSessionEntry();
    session.streamHealth = { state: "degraded", reason: "Codex is retrying", since: 1 };
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "initialized",
      payload: { session_id: "srv-1", provider: "codex_cli", model: "gpt-6-luna" },
    });

    expect(ctx.getSession("s1").streamHealth.state).toBe("ok");
  });

  it("ignores envelopes with an unrecognized state without throwing", () => {
    // The handler intentionally `console.warn`s on the malformed payload —
    // silence it here so the test output stays clean.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = createSessionEntry();
    const ctx = createTestContext(session);

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "stream_status",
      payload: { state: "ascended" },
    });

    expect(ctx.getSession("s1").streamHealth.state).toBe("ok");
    warnSpy.mockRestore();
  });
});

describe("session runtime selection", () => {
  it("starts with no selection until the backend confirms one", () => {
    const session = createSessionEntry();

    expect(session.currentSelection).toBeNull();
  });

  it("model.set.ok replaces the whole pair, never half of it", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);
    ctx.set({
      sessions: { s1: session },
    });

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "model.set.ok",
      payload: {
        model: "lmstudio/qwen-3.6:35b-a3b",
        provider: "opencode",
        context_window: null,
      },
    });

    expect(ctx.getSession("s1").currentSelection).toEqual({
      providerId: "opencode",
      modelId: "lmstudio/qwen-3.6:35b-a3b",
    });
  });

  it("provider.set.ok replaces the whole pair", () => {
    const session = createSessionEntry();
    const ctx = createTestContext(session);
    ctx.set({
      sessions: { s1: session },
    });

    handleEnvelope(ctx, "s1", {
      domain: "session",
      action: "provider.set.ok",
      payload: {
        provider: "claude_code",
        model: "opus",
        supports_prompt_receipts: false,
      },
    });

    expect(ctx.getSession("s1").currentSelection).toEqual({
      providerId: "claude_code",
      modelId: "opus",
    });
  });
});
