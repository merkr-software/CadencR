import { translateUi } from "@/lib/i18n/ui";
import { sessionToastScope } from "@/lib/ws-session-id";
import { toast } from "@/lib/toast";
import { parseErrorPayload } from "./ws-envelope-payload";
import { buildClearedGatePatch, isGateClosingErrorCode } from "./ws-gate-state";
import { blocksPatchWithDerived } from "./ws-message-processing";
import type { SessionEntry } from "./ws-session-types";
import { createStreamHealth, updateSession } from "./ws-session-types";
import { transitionTurn } from "./ws-turn-lifecycle";
import { nextProviderMode } from "@/lib/provider-modes";
import { getEnabledOptInModesFromCache } from "@/hooks/useEnabledOptInModes";
import type { AgentBlockData } from "@/types/agent-block";
import { type PermissionMode } from "@/types/permission-mode";
import { makeErrorBlock } from "./ws-session-store-helpers";
import { markPendingPromptsFailed, markPromptsReceived } from "./ws-pending-prompts";
import type { StoreAccessors } from "./ws-envelope-types";
import { returnRefusedFirstPrompt } from "./ws-first-prompt";
import { notifyRateLimited, WS_RATE_LIMIT_RETRY_MS } from "@/lib/ws-reconnect";
import { isRemoteSessionId } from "./ws-session-targets";
import { isSettingsRepairError } from "@/lib/api-errors";

/**
 * Uncorrelated errors only: a failed session command (stop, model, mode, …)
 * is presented by the command itself through `handleCommandError`. These
 * codes reach the stream path without a tracked request — a `mode.set`
 * replayed from the init queue, a prompt that went through while
 * remembering its model for the next conversation failed, or a turn that
 * carries on while recording its state failed — and are not turn failures,
 * so they toast instead of erroring the turn inline. Every other uncorrelated
 * error (e.g. `AGENT_STOP_ESCALATED`) still errors the turn inline.
 */
// LAST_USED_MODEL_SAVE_FAILED: the prompt itself went through; only
// remembering its model for the next new conversation failed.
// SESSION_STATE_NOT_SAVED: the change or turn carries on; only recording it in
// the database failed, so the running turn must not read as failed.
// SESSION_STATE_UNREADABLE: reading the conversation's saved state failed; the
// work carries on its safe branch (no queued prompt sent, nothing cleared).
const TOAST_ERROR_CODES = new Set([
  "MODE_NOT_SUPPORTED",
  "LAST_USED_MODEL_SAVE_FAILED",
  "SESSION_STATE_NOT_SAVED",
  "SESSION_STATE_UNREADABLE",
]);
// RUNTIME_CHANGE_DEFERRED: not a failure — the prompt went through, but a
// setting that needs a fresh runtime waits for the agent's background work.
const TOAST_INFO_CODES = new Set(["RUNTIME_CHANGE_DEFERRED"]);
const COMPACT_PRE_START_ERROR_CODES = new Set([
  "COMPACT_REJECTED",
  "SDK_SPAWN_ERROR",
  "UNSUPPORTED_PROVIDER",
]);

/** Errors any request can hit that are not about the request itself. */
function handleTransportError(
  ctx: StoreAccessors,
  sessionId: string,
  p: ReturnType<typeof parseErrorPayload>,
): boolean {
  if (p?.code === "RATE_LIMITED") {
    // Another machine's limit holds only that machine's socket, not this client's.
    if (!isRemoteSessionId(sessionId)) notifyRateLimited(p.retryAfterMs ?? WS_RATE_LIMIT_RETRY_MS);
    toast.error(
      p.message ??
        translateUi(
          "conversation.connection.rateLimit",
          "WebSocket message rate exceeded. Reconnecting shortly.",
        ),
    );
    return true;
  }
  // CLI refused a specific permission mode (e.g. Claude Code `auto` on a
  // non-auto-capable model). The payload carries the rejected wire mode;
  // skip past it in the Shift+Tab cycle so the chip isn't stuck.
  if (p?.code === "MODE_REJECTED_BY_CLI" && p.mode) {
    handleModeRejectedByCli(ctx, sessionId, p.mode as PermissionMode, p.message);
    return true;
  }
  return false;
}

/**
 * A tracked session command failed (its `ref` names it). The turn did not
 * error — the user acted on a control — so the failure is a toast naming the
 * command, never an inline stream error or a lifecycle change.
 */
export function handleCommandError(
  ctx: StoreAccessors,
  sessionId: string,
  failure: string,
  payload: unknown,
): void {
  const p = parseErrorPayload(payload);
  if (handleTransportError(ctx, sessionId, p)) return;
  const gatePatch = isGateClosingErrorCode(p?.code)
    ? buildClearedGatePatch(ctx.getSession(sessionId))
    : null;
  if (gatePatch) ctx.set(updateSession(ctx.get(), sessionId, gatePatch));
  toast.error(failure, {
    scope: sessionToastScope(sessionId),
    description:
      p?.message ??
      translateUi("conversation.commands.rejected", "The backend rejected the request."),
  });
}

/** Errors that say nothing of the turn: a toast is all they need. */
function showAsToast(sessionId: string, p: ReturnType<typeof parseErrorPayload>): boolean {
  if (p?.code && TOAST_ERROR_CODES.has(p.code) && p.message) {
    toast.error(p.message, { scope: sessionToastScope(sessionId) });
    return true;
  }
  if (p?.code && TOAST_INFO_CODES.has(p.code)) {
    // Keyed so that a repeat (one per prompt while it waits) replaces it.
    toast.info(p.message, {
      scope: sessionToastScope(sessionId),
      id: `${p.code}:${sessionId}`,
    });
    return true;
  }
  return false;
}

export function handleError(ctx: StoreAccessors, sessionId: string, payload: unknown): void {
  const p = parseErrorPayload(payload);

  if (handleTransportError(ctx, sessionId, p)) return;

  if (showAsToast(sessionId, p)) return;
  if (returnRefusedFirstPrompt(ctx, sessionId, p)) return;

  const session = ctx.getSession(sessionId);
  if (isSettingsRepairError(p?.code ?? null) && p?.message) {
    const blocks = withErrorBlock(
      session.blocks,
      makeErrorBlock(session, p.message, { code: p.code, blockId: p.blockId }),
    );
    ctx.set(
      updateSession(ctx.get(), sessionId, blocksPatchWithDerived(session.streamingState, blocks)),
    );
    return;
  }
  const gatePatch = isGateClosingErrorCode(p?.code) ? buildClearedGatePatch(session) : null;
  const compactWasRejectedBeforeStart =
    session.compactRequestPending &&
    !session.pendingManualCompact &&
    p?.code !== undefined &&
    COMPACT_PRE_START_ERROR_CODES.has(p.code);
  const compactFailedAfterStart = session.pendingManualCompact && p?.code === "COMPACT_ERROR";
  const turnErroredPatch: Partial<SessionEntry> = {
    lifecycle: transitionTurn(session.lifecycle, {
      type: "turn_errored" as const,
      ...(p?.message ? { message: p.message } : {}),
    }),
    compactRequestPending: false,
    pendingManualCompact: false,
    // The turn may end on this error alone: nothing else would clear its retry.
    // The wait before an automatic resume is announced after it.
    streamHealth: createStreamHealth(),
  };
  // A manual compaction holds the prompt turn — a follow-up `prompt.send` while
  // compacting fails the steering RPC and the backend emits `session.error`,
  // but the underlying compaction is still running. Surface the error inline
  // (so the user sees what happened) without flipping the turn to `error` or
  // clearing the compaction flag — both of those would lie about the agent
  // having stopped.
  let lifecyclePatch: Partial<SessionEntry>;
  if (compactWasRejectedBeforeStart) {
    lifecyclePatch = { compactRequestPending: false, pendingManualCompact: false };
  } else if (compactFailedAfterStart) {
    lifecyclePatch = turnErroredPatch;
  } else if (session.pendingManualCompact) {
    lifecyclePatch = {};
  } else {
    lifecyclePatch = turnErroredPatch;
  }
  const receivedBlocks = markPromptsReceived(session.blocks, p?.receivedPromptMessageUuids ?? []);
  const resolvedBlocks = markPendingPromptsFailed(receivedBlocks);
  if (!p?.message) {
    const blocksPatch =
      resolvedBlocks === session.blocks
        ? {}
        : blocksPatchWithDerived(session.streamingState, resolvedBlocks);
    const patch = { ...lifecyclePatch, ...blocksPatch, ...gatePatch };
    if (Object.keys(patch).length === 0) return;
    ctx.set(updateSession(ctx.get(), sessionId, patch));
    return;
  }
  const errorBlock = makeErrorBlock(session, p.message, {
    code: p.code,
    blockId: p.blockId,
  });
  const blocks = withErrorBlock(resolvedBlocks, errorBlock);
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...lifecyclePatch,
      ...blocksPatchWithDerived(session.streamingState, blocks),
      ...gatePatch,
    }),
  );
}

/**
 * A history read can land the error's saved row before its event does. Only
 * the event knows the error's code, which picks the card's action.
 */
function withErrorBlock(blocks: AgentBlockData[], error: AgentBlockData): AgentBlockData[] {
  if (!blocks.some((block) => block.id === error.id)) return [...blocks, error];
  return blocks.map((block) =>
    block.id === error.id ? { ...block, errorCode: error.errorCode } : block,
  );
}

function handleModeRejectedByCli(
  ctx: StoreAccessors,
  sessionId: string,
  rejectedMode: PermissionMode,
  rejectedMessage?: string,
): void {
  if (rejectedMode !== "auto") {
    toast.error(rejectedMessage ?? `${rejectedMode} mode was rejected by the provider.`, {
      scope: sessionToastScope(sessionId),
    });
    return;
  }

  const session = ctx.get().sessions[sessionId];
  if (!session) return;
  const providerId = session.currentSelection?.providerId;
  if (providerId == null) return;
  const optInModes = getEnabledOptInModesFromCache(providerId);
  const next = nextProviderMode(providerId, rejectedMode, optInModes);
  if (next === rejectedMode) return;
  ctx.get().setPermissionMode(sessionId, next);
}
