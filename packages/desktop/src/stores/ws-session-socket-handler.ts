import { translateUi } from "@/lib/i18n/ui";
import { type WsEnvelope, parseEnvelope } from "@/lib/ws-envelope";
import { apiErrorMessage } from "@/lib/api-errors";
import { handleEnvelope } from "./ws-envelope-handler";
import type { StoreAccessors } from "./ws-envelope-types";
import {
  appendClientTranscriptErrorPatch,
  buildQueuedInitEnvelopes,
  makeErrorBlock,
} from "./ws-session-store-helpers";
import { updateSession } from "./ws-session-types";
import { blocksPatchWithDerived } from "./ws-message-processing";
import { bufferStreamDelta, flushStreamDeltas } from "./ws-delta-coalescer";
import { SESSION_ACTION } from "./ws-session-action-names";
import { parseErrorPayload } from "./ws-envelope-payload";

/** Only `session.message` deltas are coalesced; everything else applies eagerly. */
function isStreamDeltaEnvelope(envelope: WsEnvelope): boolean {
  return envelope.domain === "session" && envelope.action === SESSION_ACTION.message;
}

/** Cheap envelope checks first: this runs for every non-delta frame. */
function isInitRefusal(ctx: StoreAccessors, sessionId: string, envelope: WsEnvelope): boolean {
  if (envelope.domain !== "session" || envelope.action !== SESSION_ACTION.error) return false;
  return envelope.ref != null && envelope.ref === ctx.get().sessions[sessionId]?.initRequestId;
}

function initRefusalMessage(payload: unknown): string {
  const message = parseErrorPayload(payload)?.message;
  return message
    ? translateUi(
        "conversation.connection.startFailedDetail",
        "The session could not start: {{message}}",
        { message },
      )
    : translateUi("conversation.connection.startFailed", "The session could not start.");
}

function flushQueuedInitActions(ctx: StoreAccessors, sessionId: string): void {
  const { set, get, transport } = ctx;
  const session = get().sessions[sessionId];
  if (!session || !session.serverSessionId) return;
  for (const envelope of buildQueuedInitEnvelopes(session)) {
    transport.send(sessionId, envelope);
  }
  transport
    .get(sessionId)
    ?.delivery.settle(session.queuedPrompts.map((prompt) => prompt.messageUuid));
  if (
    session.queuedPrompts.length === 0 &&
    !session.pendingInitAccessMode &&
    !session.pendingInitPermissionMode
  ) {
    return;
  }
  set(
    updateSession(get(), sessionId, {
      queuedPrompts: [],
      pendingInitAccessMode: null,
      pendingInitPermissionMode: null,
    }),
  );
}

/**
 * `session.init` was refused: its queued prompts will never be sent. Awaiting
 * callers get theirs back; fire-and-forget `sendPrompt` callers only see the
 * inline error block. `pendingInitAccessMode` is kept — it is still the
 * user's choice for the next init.
 */
function failQueuedInit(ctx: StoreAccessors, sessionId: string, message: string) {
  ctx.set(updateSession(ctx.get(), sessionId, { queuedPrompts: [], initRequestId: null }));
  ctx.transport.get(sessionId)?.delivery.fail(message);
}

/**
 * Handle one raw socket frame for a session. Never drops silently: an
 * unparseable frame or a `handleEnvelope` throw surfaces an inline error block
 * (a lost stream chunk otherwise shows up as text stopping mid-message with no
 * clue). Stream deltas are buffered into the coalescer; every other envelope
 * flushes the pending buffer first so it can never overtake preceding deltas.
 */
export function handleSocketMessage(ctx: StoreAccessors, sessionId: string, data: string): void {
  let envelope: WsEnvelope;
  try {
    envelope = parseEnvelope(data);
  } catch (err) {
    console.warn("[ws-session] dropping unparseable envelope:", err);
    // Flush pending deltas first so the error block lands after the text it
    // follows, not before a frame's worth of buffered tokens.
    flushStreamDeltas(ctx, sessionId);
    const session = ctx.getSession(sessionId);
    ctx.set(
      updateSession(
        ctx.get(),
        sessionId,
        appendClientTranscriptErrorPatch(session, "UNPARSEABLE_ENVELOPE"),
      ),
    );
    return;
  }

  // Coalesce a burst of stream deltas into one commit per frame (see
  // ws-delta-coalescer.ts). Every other envelope flushes the pending buffer.
  if (isStreamDeltaEnvelope(envelope)) {
    bufferStreamDelta(ctx, sessionId, envelope.payload);
    return;
  }
  flushStreamDeltas(ctx, sessionId);
  try {
    handleEnvelope(ctx, sessionId, envelope);
    if (envelope.domain === "session" && envelope.action === SESSION_ACTION.initialized) {
      flushQueuedInitActions(ctx, sessionId);
    } else if (isInitRefusal(ctx, sessionId, envelope)) {
      failQueuedInit(ctx, sessionId, initRefusalMessage(envelope.payload));
    }
  } catch (err) {
    console.error("[ws-session] handleEnvelope error:", err);
    const session = ctx.getSession(sessionId);
    const errorBlock = makeErrorBlock(
      session,
      translateUi("conversation.stream.internalError", "Internal error: {{detail}}", {
        detail: apiErrorMessage(err, translateUi("common.unknown", "unknown")),
      }),
    );
    ctx.set(
      updateSession(
        ctx.get(),
        sessionId,
        blocksPatchWithDerived(session.streamingState, [...session.blocks, errorBlock]),
      ),
    );
  }
}
