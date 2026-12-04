import type { AgentQuestion } from "@/types/agent-question";
import { parseAskUserQuestions } from "@/lib/agent-question-parser";
import {
  parseClearedPayload,
  parseGateClosedPayload,
  parseInitializedPayload,
  parseMcpServersPayload,
  parsePermissionPayload,
  parsePromptReceivedPayload,
  parsePromptSteeringPayload,
  parseCanonicalUserMessagePayload,
  parseTranscriptBlockPayload,
} from "./ws-envelope-payload";
import {
  messageDbIdFromBlockId,
  upsertCanonicalUserMessage,
  orderPendingPrompts,
} from "./ws-user-message-reconciliation";
import type { AgentBlockData } from "@/types/agent-block";
import { buildClearedGatePatch } from "./ws-gate-state";
import { blocksPatchWithDerived, createStreamingState } from "./ws-message-processing";
import { normalizeContextWindow } from "@/types/agent";
import { parseAccessMode } from "@/types/access-mode";
import { parsePermissionMode, type PermissionMode } from "@/types/permission-mode";
import { providerAcceptsMode } from "@/lib/provider-modes";
import type { SessionEntry } from "./ws-session-types";
import { createSessionConfigState, createStreamHealth, updateSession } from "./ws-session-types";
import { transitionTurn } from "./ws-turn-lifecycle";
import { upsertPendingPermission } from "@/lib/pending-permission-queue";
import { appendClientTranscriptErrorPatch } from "./ws-session-store-helpers";
import { markPromptDeliveryFailed, markPromptReceived } from "./ws-pending-prompts";
import type { StoreAccessors } from "./ws-envelope-types";

/**
 * Append a row the backend wrote to the transcript itself — a turn's closing
 * line, a model switch the CLI reported. Every device viewing the conversation
 * receives the same persisted row, under the id history returns it with.
 */
export function handleTranscriptBlock(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const p = parseTranscriptBlockPayload(payload);
  const session = ctx.getSession(sessionId);
  if (!p) {
    console.warn("[ws-session] dropped malformed transcript_block envelope", payload);
    ctx.set(
      updateSession(
        ctx.get(),
        sessionId,
        appendClientTranscriptErrorPatch(session, "MALFORMED_TRANSCRIPT_BLOCK"),
      ),
    );
    return;
  }
  // Rows go to every device viewing the feature: a conversation that does not
  // know its own id yet cannot tell a sibling's row from its own.
  if (session.sessionDbId == null || String(session.sessionDbId) !== p.session_id) return;
  if (session.blocks.some((block) => block.id === p.block.id)) return;
  const block: AgentBlockData = {
    id: p.block.id,
    type: p.block.type,
    content: p.block.content,
    createdAt: p.block.createdAt ?? undefined,
    messageDbId: messageDbIdFromBlockId(p.block.id) ?? undefined,
  };
  ctx.set(
    updateSession(
      ctx.get(),
      sessionId,
      blocksPatchWithDerived(session.streamingState, [...session.blocks, block]),
    ),
  );
}

export function handleGateClosed(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const p = parseGateClosedPayload(payload);
  if (!p) return;
  const session = ctx.getSession(sessionId);
  const gatePatch = buildClearedGatePatch(session);
  if (!gatePatch) return;
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...gatePatch,
      lifecycle: transitionTurn(session.lifecycle, {
        type: "turn_ended",
        reason: p.reason === "escape" ? "denied" : "streamClosed",
      }),
    }),
  );
}

/**
 * The initialization reply owns the current mode. Keep an explicit chip
 * choice only while the replay still has to send it to the confirmed provider.
 */
function initializedPermissionMode(
  session: SessionEntry,
  provider: string | undefined,
  reported: string | undefined,
): PermissionMode | null {
  const providerId = provider ?? session.currentSelection?.providerId;
  const pending = session.pendingInitPermissionMode;
  if (!reported) return null;
  if (providerId && pending && providerAcceptsMode(providerId, pending)) return pending;
  return parsePermissionMode(reported);
}

export function handleInitialized(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const p = parseInitializedPayload(payload);
  if (!p) return;
  const session = ctx.getSession(sessionId);
  const updates: Partial<SessionEntry> = {
    serverSessionId: p.session_id ?? "",
    runtimeConfigReady: p.config_ready,
    ...(p.runtime_session_id ? { runtimeSessionId: p.runtime_session_id } : {}),
    lifecycle: transitionTurn(session.lifecycle, { type: "initialized" }),
    mcpServers: null,
    mcpServersError: null,
    supportsPromptReceipts: p.supports_prompt_receipts ?? false,
    ...promptPlacement(session, p.prompt_receipts_at_submission ?? false),
    initRequestId: null,
    // A fresh stream: a retry reported on the previous connection (whose
    // recovery or turn end may have been missed) no longer applies.
    streamHealth: createStreamHealth(),
  };
  if (
    (p.config_ready && !session.runtimeConfigReady) ||
    (p.runtime_session_id && p.runtime_session_id !== session.runtimeSessionId)
  ) {
    Object.assign(updates, createSessionConfigState());
  }
  if (p.sessionDbId != null) updates.sessionDbId = p.sessionDbId;
  // Empty models are valid for providers that negotiate models at runtime.
  // Older initialization payloads also omit the model; never retain another
  // provider's model when accepting their authoritative provider.
  if (p.provider) {
    updates.currentSelection = { providerId: p.provider, modelId: p.model ?? "" };
    if (p.provider !== session.currentSelection?.providerId) {
      Object.assign(updates, createSessionConfigState());
    }
  }
  if (p.profile) updates.currentProfile = p.profile;
  const permissionMode = initializedPermissionMode(session, p.provider, p.permission_mode);
  if (permissionMode) updates.permissionMode = permissionMode;
  if (p.permission_mode === session.pendingInitPermissionMode) {
    updates.pendingInitPermissionMode = null;
  }
  if (p.runtime_overrides) updates.runtimeOverrides = p.runtime_overrides;
  const accessMode = p.access_mode ?? p.codex_permission_mode;
  if (accessMode) {
    updates.accessMode = parseAccessMode(accessMode);
    if (accessMode === session.pendingInitAccessMode) updates.pendingInitAccessMode = null;
  }
  updates.currentThinkingEffort = p.thinking_effort;
  updates.fastMode = p.fast_mode ?? false;
  if (p.input_tokens != null || p.output_tokens != null) {
    // Same rule as `session.usage_update`: this payload is a complete snapshot
    // read from the session row, so an absent window means unknown. Falling
    // back to the in-memory one would let a reconnect resurrect a window a
    // model switch had already retracted.
    updates.contextUsage = {
      inputTokens: p.input_tokens ?? 0,
      outputTokens: p.output_tokens ?? 0,
      contextWindow: normalizeContextWindow(p.context_window),
      wasCompacted: false,
    };
  }
  ctx.set(updateSession(ctx.get(), sessionId, updates));
}

function promptPlacement(session: SessionEntry, atSubmission: boolean): Partial<SessionEntry> {
  if (atSubmission !== session.promptReceiptsAtSubmission) {
    const ordered = orderPendingPrompts(session.blocks, atSubmission);
    if (ordered !== session.blocks) {
      return {
        promptReceiptsAtSubmission: atSubmission,
        ...blocksPatchWithDerived(session.streamingState, ordered),
      };
    }
  }
  return { promptReceiptsAtSubmission: atSubmission };
}

export function handlePromptSteering(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const parsed = parsePromptSteeringPayload(payload);
  if (!parsed) return;
  const session = ctx.getSession(sessionId);
  const { supported, session_id } = parsed;
  if (session.sessionDbId == null || String(session.sessionDbId) !== session_id) return;
  if (
    session.supportsPromptReceipts === supported &&
    session.promptReceiptsAtSubmission === supported
  )
    return;
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      supportsPromptReceipts: supported,
      ...promptPlacement(session, supported),
    }),
  );
}

export function handleMcpServers(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const p = parseMcpServersPayload(payload);
  if (!p) return;
  const session = ctx.getSession(sessionId);
  if (session.sessionDbId == null || String(session.sessionDbId) !== p.sessionId) return;
  if (session.mcpServersError === p.error && mcpServersEqual(session.mcpServers, p.mcpServers)) {
    return;
  }
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      mcpServers: p.mcpServers,
      mcpServersError: p.error,
    }),
  );
}

function mcpServersEqual(
  current: SessionEntry["mcpServers"],
  next: SessionEntry["mcpServers"],
): boolean {
  if (current === next) return true;
  if (!current || !next || current.length !== next.length) return false;
  return current.every(
    (server, index) => server.name === next[index]?.name && server.status === next[index]?.status,
  );
}

export function handlePermissionRequest(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const p = parsePermissionPayload(payload);
  if (!p?.request_id || !p.tool_name) return;
  const session = ctx.get().sessions[sessionId];

  if (p.tool_name === "ExitPlanMode") {
    const current = ctx.get();
    const enrichedArgs = JSON.stringify(p.tool_input ?? {});
    const updatedBlocks = session?.blocks.map((b) =>
      b.type === "tool_call" && b.toolName === "ExitPlanMode" && b.toolUseId === p.request_id
        ? { ...b, toolArgs: enrichedArgs }
        : b,
    );
    ctx.set(
      updateSession(current, sessionId, {
        ...(updatedBlocks && session
          ? blocksPatchWithDerived(session.streamingState, updatedBlocks)
          : {}),
        pendingRequestId: p.request_id,
        pendingPlanApproval: p.tool_input ?? {},
        lifecycle: transitionTurn(session?.lifecycle ?? { phase: "idle" }, {
          type: "plan_approval_requested",
        }),
      }),
    );
  } else if (p.tool_name === "AskUserQuestion") {
    const toolInput = p.tool_input ?? {};
    // A reconnect re-sends the waiting question under the same request id: keep
    // the stored list so its identity (which names the request for the phone
    // "Later" state) holds and a question put off stays put off.
    const resent =
      session?.pendingQuestions?.length && session.pendingRequestId === p.request_id
        ? session.pendingQuestions
        : null;
    const questions: AgentQuestion[] = resent ?? parseAskUserQuestions(toolInput);
    ctx.set(
      updateSession(ctx.get(), sessionId, {
        pendingRequestId: p.request_id,
        pendingQuestions: questions,
        pendingQuestionToolInput: toolInput,
        lifecycle: transitionTurn(session?.lifecycle ?? { phase: "idle" }, {
          type: "question_requested",
        }),
      }),
    );
  } else {
    const pendingPermission = {
      toolName: p.tool_name,
      input: p.tool_input ?? {},
      description: p.description ?? "",
      pattern: p.pattern ?? "",
      preview: p.preview,
      options: p.options,
      requestId: p.request_id,
    };
    const permissionPatch = upsertPendingPermission(
      session ?? { pendingPermission: null, pendingPermissionQueue: [] },
      pendingPermission,
    );
    ctx.set(
      updateSession(ctx.get(), sessionId, {
        ...permissionPatch,
        pendingRequestId: permissionPatch.pendingPermission?.requestId ?? "",
        lifecycle: transitionTurn(session?.lifecycle ?? { phase: "idle" }, {
          type: "permission_requested",
        }),
      }),
    );
  }
}

/**
 * Upsert the backend-confirmed user message. The sender and passive viewers
 * consume this exact same persisted event; no renderer creates a competing
 * local user-message identity.
 */
export function handleCanonicalUserMessage(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const p = parseCanonicalUserMessagePayload(payload);
  if (!p) {
    console.warn("[ws-session] dropped malformed canonical user_message envelope", payload);
    const session = ctx.getSession(sessionId);
    ctx.set(
      updateSession(
        ctx.get(),
        sessionId,
        appendClientTranscriptErrorPatch(session, "MALFORMED_USER_MESSAGE"),
      ),
    );
    return;
  }
  const session = ctx.getSession(sessionId);
  const blocks = upsertCanonicalUserMessage(session.blocks, p, session.promptReceiptsAtSubmission);
  if (blocks !== session.blocks) {
    ctx.set(
      updateSession(ctx.get(), sessionId, blocksPatchWithDerived(session.streamingState, blocks)),
    );
  }
}

export function handlePromptReceived(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const p = parsePromptReceivedPayload(payload);
  if (!p) return;
  const session = ctx.getSession(sessionId);
  const blocks =
    p.delivery_state === "delivery_failed"
      ? markPromptDeliveryFailed(session.blocks, p.message_uuid)
      : markPromptReceived(session.blocks, p.message_uuid);
  if (blocks === session.blocks) return;
  ctx.set(
    updateSession(ctx.get(), sessionId, blocksPatchWithDerived(session.streamingState, blocks)),
  );
}

export function handleCleared(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const session = ctx.get().sessions[sessionId];
  const existingBlocks = session?.blocks ?? [];
  const previousSessionId = parseClearedPayload(payload)?.previous_session_id ?? "";
  const clearedBlocks = [
    ...existingBlocks,
    {
      id: `clear-${Date.now()}`,
      type: "clear_divider" as const,
      content: previousSessionId,
    },
  ];
  // Reset streamingState (clear divider drops all in-flight streams) and
  // re-prime the derived rootBlocks/toolResultMap from the new blocks list.
  const freshState = createStreamingState();
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...blocksPatchWithDerived(freshState, clearedBlocks),
      lifecycle: transitionTurn(session?.lifecycle ?? { phase: "idle" }, {
        type: "turn_cleared",
      }),
      streamingState: freshState,
      // The rows above stay where they are: `historyPrependDisplayOffset`
      // keeps counting them, or Virtuoso would read its first index moving
      // down as rows dropped from the top and shift the view.
      pendingPermission: null,
      pendingPermissionQueue: [],
      pendingRequestId: "",
      pendingQuestions: [],
      pendingPlanApproval: null,
      hasFileChanges: false,
      runtimeSessionId: "",
      runtimeConfigReady: false,
      mcpServers: null,
      mcpServersError: null,
    }),
  );
}
