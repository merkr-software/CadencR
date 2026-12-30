import { HistoryReadError } from "@/lib/history-read-error";
import { isCanonicalMcpToolName, isMcpPlaceholderToolName } from "@/lib/mcp-tool-parser";
/**
 * Stream-loss recovery. Separate persistence recovery replaces captured unsaved
 * copies only after confirmed repair and a complete, unchanged, idle snapshot.
 *   1. Orphan deltas synthesise an in-flight block; rebind restates unflushed text.
 *   2. A per-stream sequence gap triggers an immediate canonical resync and arms
 *      tailRepairNeeded.
 *   3. Reconnect, manual and gap resyncs append missed persisted rows, deduped
 *      by UUID / DB id. Live deltas can still race these reads.
 *   4. At turn completion repairPersistedBlocksAfterTurn can safely replace
 *      truncated content and graft missing children from the DB.
 *
 * Cursor note (layers 3/4): only a completed server snapshot/resync advances
 * `lastAppliedMessageId`. A later live DB id is not a safe cursor because an
 * earlier envelope may have been dropped. Resync intentionally overlaps live
 * blocks, then merges the batch by canonical UUID / DB id.
 */
import type { WsConnection } from "@/lib/ws-connection";
import {
  isLiveSocket,
  recoverConnectedHistory,
  recoverDisconnectedHistory,
  withoutReconnectNotices,
} from "./ws-session-history-recovery";
import { drainResyncPages, type DrainedResyncPages } from "./ws-history-pages";
import { adoptSubagentCarriers } from "@/lib/subagents/subagent-carriers";
import { serverBlocksToAgentBlocks, applyToolCallUpdates } from "@/lib/agent-state-blocks";
import type { AgentBlockData } from "@/types/agent-block";
import { blocksPatchWithDerived, type StreamingState } from "./ws-message-processing";
import {
  sameTranscript,
  updateSession,
  type ResyncTarget,
  type SessionEntry,
} from "./ws-session-types";
import { fetchSessionAgentState } from "./ws-session-targets";
import { refreshedTodosPatch } from "./ws-task-todos";
import type { StoreAccessors } from "./ws-envelope-types";
import { pendingPromptFetchCursor } from "./ws-pending-prompts";
import { mergeCanonicalBlocks } from "./ws-user-message-reconciliation";
import { isServiceStopMarker } from "@/lib/agent-message-origin";
import { invalidateFeatureSubagents } from "@/hooks/useFeatureSubagents";
import {
  type PersistenceRepairPlan,
  capturePersistenceRepair,
  removeRepairedSyntheticTail,
} from "./ws-persistence-repair-plan";

// Streaming state survives socket changes, but is fresh on clear or release,
// even when another viewer uses the same store key and database id.
const reconnectResyncs = new WeakMap<
  StreamingState,
  { connection: WsConnection | null; dbId: number; pending: Promise<void> }
>();

/** One guarded cold repair; an active/racing turn retries at its next completion. */
export async function resyncRecoveredPersistence(
  ctx: StoreAccessors,
  sessionId: string,
): Promise<void> {
  const owner = ctx.get().sessions[sessionId];
  if (!owner) return;
  await reconnectResyncs.get(owner.streamingState)?.pending;
  const session = ctx.get().sessions[sessionId];
  if (!sameTranscript(session, owner)) return;
  const repair = capturePersistenceRepair(session);
  if (repair) {
    if (session.featureId) invalidateFeatureSubagents(session.featureId);
    await performMessageResync(ctx, sessionId, undefined, repair);
  }
}

/**
 * Without a target, a failed read never rejects: it is shown as the session's
 * `historyLoadFailure` or left to the socket's reconnect (see
 * `ws-session-history-recovery`). A targeted read rejects for its caller to report.
 */
export function resyncMessagesOnReconnect(
  ctx: StoreAccessors,
  sessionId: string,
  target?: ResyncTarget,
): Promise<void> {
  if (target) {
    invalidateFeatureSubagents(target.featureId);
    return performMessageResync(ctx, sessionId, target);
  }
  const session = ctx.get().sessions[sessionId];
  if (!session?.featureId || !session.sessionDbId) return Promise.resolve();
  const { featureId, sessionDbId: dbId, streamingState } = session;
  const existing = reconnectResyncs.get(streamingState);
  const connection = ctx.transport.get(sessionId)?.conn ?? null;
  if (existing?.connection === connection && existing.dbId === dbId) return existing.pending;
  // A read started on a previous socket can predate this disconnect's missed rows.
  // Finish it first so the new read uses the last confirmed cursor, even if the old read failed.
  const read = async () => {
    if ((ctx.transport.get(sessionId)?.conn ?? null) !== connection) return;
    if (!sameTranscript(ctx.get().sessions[sessionId], session, dbId)) return;
    invalidateFeatureSubagents(featureId);
    const fetchHistory = () => performMessageResync(ctx, sessionId);
    // Checked when the read runs: it may have waited for the previous socket's read.
    if (connection?.isOpen()) {
      await recoverConnectedHistory(ctx, sessionId, connection, fetchHistory);
    } else {
      await recoverDisconnectedHistory(ctx, sessionId, connection, fetchHistory);
    }
  };
  const pending = (existing ? existing.pending.then(read, read) : read()).finally(() => {
    if (reconnectResyncs.get(streamingState)?.pending === pending)
      reconnectResyncs.delete(streamingState);
  });
  reconnectResyncs.set(streamingState, { connection, dbId, pending });
  return pending;
}

/** Overlap pending prompts and unsaved content without moving the confirmed cursor back. */
function planResync(
  sessionId: string,
  session: SessionEntry,
  target: ResyncTarget | undefined,
  persistenceRepair: PersistenceRepairPlan | null,
) {
  const featureId = target?.featureId ?? session.featureId;
  const sessionDbId = target?.sessionDbId ?? session.sessionDbId;
  if (!featureId || !sessionDbId) return null;
  const cursor = target?.cursor ?? session.lastAppliedMessageId ?? 0;
  const fetchCursor = target ? cursor : pendingPromptFetchCursor(session.blocks, cursor);
  const revisionCursor = session.lastAppliedContentRevision ?? 0;
  return {
    initialDbId: session.sessionDbId,
    cursor,
    target,
    persistenceRepair,
    request: {
      sessionId,
      featureId,
      sessionDbId,
      fetchCursor: persistenceRepair
        ? Math.min(fetchCursor, persistenceRepair.cursor)
        : fetchCursor,
      revisionCursor,
      fullSnapshot: !persistenceRepair && !target && fetchCursor === 0,
    },
  };
}

async function performMessageResync(
  ctx: StoreAccessors,
  sessionId: string,
  target?: ResyncTarget,
  persistenceRepair: PersistenceRepairPlan | null = null,
): Promise<void> {
  const session = ctx.get().sessions[sessionId];
  if (!session) return;
  const plan = planResync(sessionId, session, target, persistenceRepair);
  if (!plan) return;
  const { initialDbId, request } = plan;
  const connection = !target && !persistenceRepair ? ctx.transport.get(sessionId)?.conn : null;
  const pages = await drainResyncPages(request);
  if (!pages) {
    if (connection?.isOpen()) throw new HistoryReadError("notFound");
    return;
  }
  if (connection && pages.stalled) {
    if (!connection.isOpen()) return;
    throw new HistoryReadError("stalled");
  }
  const current = ctx.get().sessions[sessionId];
  // A targeted import may have bound an initially unbound session while reading.
  if (
    !sameTranscript(current, session, initialDbId) &&
    !sameTranscript(current, session, request.sessionDbId)
  )
    return;
  const caughtUp = !!connection && isLiveSocket(ctx, sessionId, connection);
  ctx.set(updateSession(ctx.get(), sessionId, resyncPatch(current, plan, pages, caughtUp)));
}

/** Reconcile against the live entry at completion, including deltas received during the read. */
function resyncPatch(
  current: SessionEntry,
  plan: NonNullable<ReturnType<typeof planResync>>,
  pages: DrainedResyncPages,
  caughtUp: boolean,
): Partial<SessionEntry> {
  const {
    cursor,
    target,
    persistenceRepair,
    request: { sessionDbId },
  } = plan;
  const idPatch = current.sessionDbId === sessionDbId ? {} : { sessionDbId };
  const currentWithUpdates = applyToolCallUpdates(
    removeRepairedSyntheticTail(
      current,
      persistenceRepair,
      pages.blocks,
      pages.complete && pages.settled,
    ),
    pages.toolCallUpdates,
    pages.truncatedToolCallUpdateIds,
  );
  const incomingWithUpdates = applyToolCallUpdates(
    pages.blocks,
    pages.toolCallUpdates,
    pages.truncatedToolCallUpdateIds,
  );
  const blocks = mergeCanonicalBlocks(
    currentWithUpdates,
    incomingWithUpdates,
    current.promptReceiptsAtSubmission,
  );
  const merged =
    caughtUp || incomingWithUpdates.some(isServiceStopMarker)
      ? withoutReconnectNotices(blocks)
      : blocks;
  return {
    ...idPatch,
    ...(merged === current.blocks ? {} : blocksPatchWithDerived(current.streamingState, merged)),
    ...refreshedTodosPatch(current, merged, pages.todos),
    lastAppliedMessageId:
      target && current.sessionDbId === sessionDbId && cursor > (current.lastAppliedMessageId ?? 0)
        ? current.lastAppliedMessageId
        : Math.max(current.lastAppliedMessageId ?? 0, cursor, pages.messageCursor),
    lastAppliedContentRevision: Math.max(
      current.lastAppliedContentRevision ?? 0,
      pages.revisionCursor,
    ),
  };
}

/**
 * Detect a dropped `session.message` envelope via the backend's per-stream
 * `seq` stamp. A gap means content was lost in transit — resync missed rows
 * from the DB now, and mark the stream for a tail repair at turn end (a
 * truncated in-flight block can't be rewritten while deltas still race in).
 * A seq lower than expected is a stream-reader restart, not a gap.
 */
export function trackStreamSeq(
  ctx: StoreAccessors,
  sessionId: string,
  state: StreamingState,
  seq: number | null,
): void {
  if (seq == null) return;
  const last = state.lastMessageSeq;
  state.lastMessageSeq = seq;
  if (last == null || seq <= last + 1) return;
  console.warn("[ws-session] stream envelope gap detected; resyncing", {
    expected: last + 1,
    received: seq,
  });
  state.tailRepairNeeded = true;
  // Never rejects: a failed read is shown as the history failure, or retried by the reconnect.
  void resyncMessagesOnReconnect(ctx, sessionId);
}

/**
 * Post-turn repair for a stream that dropped envelopes mid-turn (detected via
 * the `seq` gap). The reconnect resync above only *appends* missed rows — a
 * block we already hold whose deltas were lost stays truncated because its id
 * is deduped. Once the turn has ended (no more in-flight deltas to race), the
 * DB is the authoritative transcript: refetch it and overwrite any held block
 * whose persisted content is longer than what we rendered.
 */
export async function repairPersistedBlocksAfterTurn(
  ctx: StoreAccessors,
  sessionId: string,
): Promise<void> {
  const session = ctx.get().sessions[sessionId];
  if (!session?.featureId || !session.sessionDbId) return;

  const { sessionDbId } = session;
  const data = await fetchSessionAgentState(sessionId, session.featureId, {
    session: sessionDbId,
  });
  const serverSession = data.sessions.find((s) => s.sessionDbId === sessionDbId);
  if (!serverSession) return;

  const current = ctx.get().sessions[sessionId];
  if (!sameTranscript(current, session, sessionDbId)) return;
  const fetched = serverBlocksToAgentBlocks(serverSession.blocks);

  const serverById = new Map<string, AgentBlockData>();
  collectBlockTree(fetched, serverById);

  const held = adoptSubagentCarriers(current.blocks, fetched);
  let changed = held !== current.blocks;
  const markChanged = () => {
    changed = true;
  };
  const repaired = held.map((block) => repairBlockTree(block, serverById, markChanged));

  const merged = mergeCanonicalBlocks(repaired, fetched, current.promptReceiptsAtSubmission);
  const appended = merged.length - repaired.length;
  const todos = refreshedTodosPatch(current, merged, serverSession.todos);

  if (!changed && appended === 0 && merged === repaired) {
    if (todos.todos) ctx.set(updateSession(ctx.get(), sessionId, todos));
    return;
  }
  console.warn("[ws-session] repaired stream-truncated blocks from persisted transcript", {
    replaced: changed,
    appended,
  });
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...blocksPatchWithDerived(current.streamingState, merged),
      ...todos,
      lastAppliedMessageId: Math.max(
        current.lastAppliedMessageId ?? 0,
        serverSession.maxMessageId ?? 0,
      ),
      lastAppliedContentRevision: Math.max(
        current.lastAppliedContentRevision ?? 0,
        serverSession.maxContentRevision ?? 0,
      ),
    }),
  );
}

function collectBlockTree(blocks: AgentBlockData[], into: Map<string, AgentBlockData>): void {
  for (const block of blocks) {
    into.set(block.id, block);
    if (block.childBlocks?.length) collectBlockTree(block.childBlocks, into);
  }
}

/**
 * Overwrite a held block's content with the persisted version when the DB has
 * strictly more of it. This runs at turn end, once the backend has written
 * every delta: it forwards text/thinking deltas before writing them (they are
 * buffered for up to one flush window), so mid-turn the DB can be *behind*
 * what was streamed, but by turn end a lost delta can only leave the client
 * behind the DB. A viewer attaching mid-stream is caught up separately, by the
 * reader's `content_block_snapshot` (`ws-message-processing-stream.ts`), since
 * its history snapshot may lack text already streamed. Recurses into children and
 * grafts on any server children that never arrived (a lost `content_block_start`
 * under a task/tool parent), so a whole subtree isn't left missing. Returns the
 * original reference when nothing changed so React sees no-ops.
 */
function repairBlockTree(
  block: AgentBlockData,
  serverById: Map<string, AgentBlockData>,
  markChanged: () => void,
): AgentBlockData {
  let next = block;

  const server = serverById.get(block.id);
  const upgradedToolName =
    server &&
    block.type === "tool_call" &&
    isMcpPlaceholderToolName(block.toolName) &&
    isCanonicalMcpToolName(server.toolName);
  const contentExpanded =
    server && server.content !== block.content && server.content.length > block.content.length;
  if (server && (upgradedToolName || contentExpanded)) {
    next = {
      ...block,
      ...(upgradedToolName ? { toolName: server.toolName } : {}),
      content: server.content || block.content,
      toolArgs: server.toolArgs || block.toolArgs,
    };
    markChanged();
  }

  const heldChildren = block.childBlocks ?? [];
  const serverChildren = server?.childBlocks ?? [];
  // Leaf on both sides: nothing to repair or graft — skip all per-node work.
  if (heldChildren.length === 0 && serverChildren.length === 0) return next;

  // Rebuild children in the authoritative server order, preferring the repaired
  // held version, and grafting any server children we never received (a lost
  // `content_block_start` under a task/tool parent). Server order is display
  // order, so appending missing children at the end would misplace one that was
  // lost from the middle. Held-only children (not yet on the server) trail.
  const repairedById = new Map(
    heldChildren.map((child) => [child.id, repairBlockTree(child, serverById, markChanged)]),
  );
  const serverIds = new Set(serverChildren.map((child) => child.id));
  const mergedChildren = [
    ...serverChildren.map((child) => repairedById.get(child.id) ?? child),
    ...heldChildren
      .filter((child) => !serverIds.has(child.id))
      .map((child) => repairedById.get(child.id) ?? child),
  ];

  const childrenChanged =
    mergedChildren.length !== heldChildren.length ||
    mergedChildren.some((child, i) => child !== heldChildren[i]);
  if (childrenChanged) {
    markChanged();
    next = { ...next, childBlocks: mergedChildren };
  }

  return next;
}
