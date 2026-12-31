import { createSessionInit } from "@/lib/ws-envelope";
import { translateUi } from "@/lib/i18n/ui";
import type { WsConnection } from "@/lib/ws-connection";
import {
  openLifecycleSocket,
  registerSocketRetry,
  WS_CLOSE_NORMAL,
  type SocketDrop,
} from "@/lib/ws-lifecycle";
import { flushStreamDeltas } from "./ws-delta-coalescer";
import type { StoreAccessors } from "./ws-envelope-types";
import { appendErrorBlockPatch } from "./ws-session-store-helpers";
import {
  createSessionEntry,
  createStreamHealth,
  type SessionEntry,
  updateSession,
  WS_RECONNECTING_CODE,
} from "./ws-session-types";
import { isTurnActive, transitionTurn } from "./ws-turn-lifecycle";
import { abandonInFlight, expireQueuedCommands, queuedCommandHooks } from "./ws-session-commands";
import { recoverFirstPrompt } from "./ws-first-prompt";
import { resyncMessagesOnReconnect } from "./ws-session-resync";
import { sessionSocketTarget, type SessionSocketTarget } from "./ws-session-targets";
import { handleSocketMessage } from "./ws-session-socket-handler";

export function forceReconnectSession(ctx: StoreAccessors, sessionId: string): void {
  const { set, get, transport } = ctx;
  const resources = transport.get(sessionId);
  if (resources?.conn) {
    flushStreamDeltas(ctx, sessionId);
    const session = get().sessions[sessionId];
    abandonInFlight(ctx, sessionId);
    const conn = resources.conn;
    resources.conn = null;
    conn.close(1000, "force-reconnect");
    // The close handler ignores this intentional close, so drop a sent init here.
    set(
      updateSession(get(), sessionId, {
        isConnected: false,
        isConnecting: false,
        runtimeConfigReady: false,
        initRequestId: initRequestIdAfterDrop(session, resources.outboundQueue),
      }),
    );
  }
  get().connect(sessionId);
}

function reinitOnReconnect(ctx: StoreAccessors, sessionId: string): void {
  const { get } = ctx;
  const session = get().sessions[sessionId];
  if (!session?.featureId || !session.serverSessionId || !session.cwd) return;
  ctx.transport.send(
    sessionId,
    createSessionInit({
      cwd: session.cwd,
      featureId: session.featureId,
      provider: session.currentSelection?.providerId || undefined,
      model: session.currentSelection?.modelId || undefined,
      thinkingEffort: session.currentThinkingEffort,
      permissionMode: session.permissionMode,
    }),
  );
}

/**
 * An init already on the wire is lost with the socket: dropping its id lets a
 * still-queued prompt re-run it once the transport is back. One still parked
 * in the outbound queue is replayed on reconnect, so it stays in flight.
 */
function initRequestIdAfterDrop(
  session: SessionEntry | undefined,
  outboundQueue: readonly { id: string }[],
): string | null {
  const id = session?.initRequestId ?? null;
  return id !== null && outboundQueue.some((envelope) => envelope.id === id) ? id : null;
}

/**
 * The socket dropped (the lifecycle reports the first error or close only,
 * and schedules the retry after this). A browser reports a service that went
 * away as an error then a 1006 close: either way this is a lost connection,
 * never a turn error — the turn goes on server-side and the reconnect resyncs it.
 */
function handleConnectionDrop(ctx: StoreAccessors, sessionId: string, drop: SocketDrop): void {
  const { get, set } = ctx;
  // Apply buffered tokens before the connection error so transcript order is stable.
  flushStreamDeltas(ctx, sessionId);
  const session = get().sessions[sessionId];
  abandonInFlight(ctx, sessionId);
  const transport = ctx.transport.ensure(sessionId);
  transport.conn = null;
  const wasRunning = session != null && isTurnActive(session.lifecycle);
  const alreadyReportedReconnect = session?.blocks.at(-1)?.errorCode === WS_RECONNECTING_CODE;
  const closedDerived =
    wasRunning && !alreadyReportedReconnect
      ? appendErrorBlockPatch(
          session,
          translateUi(
            "conversation.connection.interrupted",
            "Connection lost while streaming. Reconnecting…",
          ),
          {
            code: WS_RECONNECTING_CODE,
            idPrefix: "ws-err-close",
          },
        )
      : { blocks: session?.blocks ?? [] };
  set(
    updateSession(get(), sessionId, {
      isConnected: false,
      isConnecting: false,
      runtimeConfigReady: false,
      initRequestId: initRequestIdAfterDrop(session, transport.outboundQueue),
      // Session IDs are stable across transport hiccups; the reopen replays init.
      lifecycle: transitionTurn(session?.lifecycle ?? createSessionEntry().lifecycle, {
        type: "connection_lost",
      }),
      // The lost connection's own row takes its place. A retry still waiting is
      // told again at its next attempt only.
      streamHealth: createStreamHealth(),
      ...closedDerived,
    }),
  );
  if (drop.code !== WS_CLOSE_NORMAL) {
    console.warn("Session WebSocket dropped unexpectedly", {
      cause: drop.cause,
      code: drop.code,
      sessionId,
    });
  }
}

function createSessionConnection(
  ctx: StoreAccessors,
  sessionId: string,
  reconnectKey: string,
  target: SessionSocketTarget,
): WsConnection {
  return openLifecycleSocket({
    key: reconnectKey,
    url: target.url,
    protocols: target.protocols,
    createSocket: target.createSocket,
    statusChannel: target.statusChannel,
    peer: target.statusChannel === undefined,
    // A replaced mobile socket can remain registered while its close is in
    // flight, so every callback verifies it still owns the shared store entry.
    isCurrent: (connection) => ctx.transport.get(sessionId)?.conn === connection,
    onConnected: () =>
      ctx.set(updateSession(ctx.get(), sessionId, { isConnected: true, isConnecting: false })),
    // Rebind this viewer to the service-owned session before delivering
    // prompts and responses queued while the socket was down.
    replay: () => {
      reinitOnReconnect(ctx, sessionId);
      const flush = (): void => ctx.transport.flush(sessionId, queuedCommandHooks(ctx, sessionId));
      // Another prompt leaving first would start the conversation, and hide that one was lost.
      const recovering = recoverFirstPrompt(ctx, sessionId);
      if (recovering) void recovering.then(flush);
      else flush();
    },
    // Catch up on agent output streamed while the client was disconnected.
    resync: () => void resyncMessagesOnReconnect(ctx, sessionId),
    onMessage: (data) => handleSocketMessage(ctx, sessionId, data),
    onDrop: (drop) => handleConnectionDrop(ctx, sessionId, drop),
    reconnect: () => ctx.get().connect(sessionId),
    onRetriesExhausted: () => expireQueuedCommands(ctx, sessionId),
  });
}

export function connectSession(ctx: StoreAccessors, sessionId: string, reconnectKey: string): void {
  const { get, set } = ctx;
  const existing = get().sessions[sessionId];
  const transport = ctx.transport.ensure(sessionId);
  if (transport.conn && (transport.conn.isOpen() || transport.conn.isConnecting())) {
    return;
  }
  // A conversation of another machine waits for that machine's client: the
  // view connects again once the registry reaches it.
  const target = sessionSocketTarget(sessionId);
  if (!target) return;

  const entry = existing ?? createSessionEntry();
  transport.reconnectKey = reconnectKey;
  registerSocketRetry(
    reconnectKey,
    () => forceReconnectSession(ctx, sessionId),
    () => expireQueuedCommands(ctx, sessionId),
    { reportsStatus: target.statusChannel !== undefined },
  );
  transport.conn = createSessionConnection(ctx, sessionId, reconnectKey, target);

  set({
    sessions: {
      ...get().sessions,
      [sessionId]: {
        ...entry,
        isConnected: false,
        isConnecting: true,
      },
    },
  });
}
