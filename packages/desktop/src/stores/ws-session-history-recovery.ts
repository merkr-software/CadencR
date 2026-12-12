import { HistoryReadError } from "@/lib/history-read-error";
import { isAxiosError } from "axios";
import { apiErrorMessage } from "@/lib/api-errors";
import type { WsConnection } from "@/lib/ws-connection";
import { RECONNECT_INTERVAL_MS } from "@/lib/ws-reconnect";
import type { AgentBlockData } from "@/types/agent-block";
import type { StoreAccessors } from "./ws-envelope-types";
import { blocksPatchWithDerived } from "./ws-message-processing";
import { sameTranscript, updateSession, WS_RECONNECTING_CODE } from "./ws-session-types";

export function withoutReconnectNotices(blocks: AgentBlockData[]): AgentBlockData[] {
  if (!blocks.some((block) => block.errorCode === WS_RECONNECTING_CODE)) return blocks;
  return blocks.filter((block) => block.errorCode !== WS_RECONNECTING_CODE);
}

/** The service could not be reached: it is down or restarting. */
export function isNetworkError(error: unknown): boolean {
  return isAxiosError(error) && error.code === "ERR_NETWORK";
}

/** `connection` is still the session's socket, and open. */
export function isLiveSocket(
  ctx: StoreAccessors,
  sessionId: string,
  connection: WsConnection,
): boolean {
  return ctx.transport.get(sessionId)?.conn === connection && connection.isOpen();
}

/** A read caught up on the open socket: an earlier resync failure is resolved. */
function clearResyncFailure(ctx: StoreAccessors, sessionId: string): void {
  if (ctx.get().sessions[sessionId].historyLoadFailure?.resyncSessionDbId === undefined) return;
  ctx.set(updateSession(ctx.get(), sessionId, { historyLoadFailure: null }));
}

/**
 * Show a failed resync in the transcript, with its retry. The first load's own
 * failure stays. Once the socket is back, the failure replaces the reconnect
 * notice; while it is down, that notice still holds.
 */
function recordResyncFailure(
  ctx: StoreAccessors,
  sessionId: string,
  dbId: number,
  error: unknown,
  connected: boolean,
): void {
  const current = ctx.get().sessions[sessionId];
  if (current.historyLoadFailure && current.historyLoadFailure.resyncSessionDbId === undefined)
    return;
  const blocks = connected ? withoutReconnectNotices(current.blocks) : current.blocks;
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...(blocks === current.blocks ? {} : blocksPatchWithDerived(current.streamingState, blocks)),
      historyLoadFailure: {
        resyncSessionDbId: dbId,
        retrying: false,
        message:
          error instanceof HistoryReadError
            ? { issue: error.issue }
            : apiErrorMessage(error, "") || { issue: "incomplete" },
      },
    }),
  );
}

/** All readers on this socket share the automatic retry and its outcome. */
export async function recoverConnectedHistory(
  ctx: StoreAccessors,
  sessionId: string,
  connection: WsConnection,
  read: () => Promise<void>,
): Promise<void> {
  const session = ctx.get().sessions[sessionId];
  const dbId = session.sessionDbId;
  if (dbId == null) return;
  const isCurrent = () =>
    isLiveSocket(ctx, sessionId, connection) &&
    sameTranscript(ctx.get().sessions[sessionId], session, dbId);
  const failure = session.historyLoadFailure;
  if (failure?.resyncSessionDbId === dbId) {
    ctx.set(
      updateSession(ctx.get(), sessionId, { historyLoadFailure: { ...failure, retrying: true } }),
    );
  }
  for (let attempt = 0; isCurrent(); attempt++) {
    try {
      await read();
      if (isCurrent()) clearResyncFailure(ctx, sessionId);
      return;
    } catch (error) {
      // A socket that closed meanwhile leaves the outcome to its reconnect's resync.
      if (!isCurrent()) return;
      if (attempt === 0 && isNetworkError(error)) {
        await new Promise((resolve) => setTimeout(resolve, RECONNECT_INTERVAL_MS));
        continue;
      }
      recordResyncFailure(ctx, sessionId, dbId, error, true);
      return;
    }
  }
}

/**
 * A read made while the socket is not open: closing, not open yet, or gone.
 * The socket's reconnect resyncs from the last confirmed cursor (a failed read
 * never advances it), so that resync is this read's retry:
 * - the socket opened during the read: its resync joined this one, so the
 *   read gets the connected outcome (cleared failure) or retry now;
 * - a network error is left to the reconnect, as `recoverConnectedHistory`
 *   leaves one whose socket closed: the connection status already shows the
 *   service is unreachable, and every restart would otherwise flash a banner;
 * - any other failure is the service's answer, shown at once as on an open
 *   socket; the reconnect's resync marks it retrying and clears it.
 * It never rejects: the `void` callers (socket open, manual retry, sequence
 * gap) have nothing else to report through.
 */
export async function recoverDisconnectedHistory(
  ctx: StoreAccessors,
  sessionId: string,
  connection: WsConnection | null,
  read: () => Promise<void>,
): Promise<void> {
  const session = ctx.get().sessions[sessionId];
  const dbId = session?.sessionDbId;
  if (dbId == null) return;
  // The session was closed or rebound: its new binding reads for itself.
  const isBound = () => sameTranscript(ctx.get().sessions[sessionId], session, dbId);
  try {
    await read();
  } catch (error) {
    if (!isBound()) return;
    if (connection && isLiveSocket(ctx, sessionId, connection)) {
      await recoverConnectedHistory(ctx, sessionId, connection, read);
      return;
    }
    if (isNetworkError(error)) return;
    recordResyncFailure(ctx, sessionId, dbId, error, false);
    return;
  }
  if (isBound() && connection && isLiveSocket(ctx, sessionId, connection)) {
    clearResyncFailure(ctx, sessionId);
  }
}
