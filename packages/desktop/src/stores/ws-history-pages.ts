import { mergeCanonicalBlocks } from "./ws-user-message-reconciliation";
import { HistoryReadError } from "@/lib/history-read-error";
import { serverBlocksToAgentBlocks } from "@/hooks/useFeatureAgentState-merge";
import { AGENT_STATE_OLDER_MESSAGE_LIMIT } from "@/lib/agent-state-limits";
import type { AgentBlockData } from "@/types/agent-block";
import { fetchSessionAgentState } from "./ws-session-targets";

/**
 * A page of a session's saved history. Pages are kept inside the gap they
 * fill (`since` / `until`): the server joins consecutive text rows into one
 * block per page, so a page running into rows already loaded would repeat
 * their text under another block id.
 */
export interface HistoryPage {
  blocks: AgentBlockData[];
  /** Every message with `from <= id <= to` is now known (open bounds: to the session's edge). */
  from: number;
  to: number;
}

/**
 * The page just above `beforeId` (`before` paging), newest first, stopping
 * after `sinceId` (exclusive) when the gap has loaded rows above it.
 */
export async function fetchOlderPage(
  sessionId: string,
  featureId: number,
  sessionDbId: number,
  beforeId: number,
  sinceId: number | null,
): Promise<HistoryPage> {
  const data = await fetchSessionAgentState(sessionId, featureId, {
    session: sessionDbId,
    before: JSON.stringify({ [sessionDbId]: beforeId }),
    limit: AGENT_STATE_OLDER_MESSAGE_LIMIT,
    ...(sinceId === null ? {} : { since: JSON.stringify({ [sessionDbId]: sinceId }) }),
  });
  const session = data.sessions.find((s) => s.sessionDbId === sessionDbId);
  if (!session) throw new HistoryReadError("missing");
  const oldest = session.oldestMessageId ?? null;
  // No more rows in the bounded range: all of it came back.
  const exhausted = sinceId === null ? -Infinity : sinceId + 1;
  return {
    blocks: serverBlocksToAgentBlocks(session.blocks),
    from: session.hasMore && oldest !== null ? oldest : exhausted,
    to: beforeId - 1,
  };
}

/**
 * The page just below `afterId` (`after` paging), oldest first, stopping
 * before `untilId` (exclusive) when the gap has loaded rows below it.
 */
export async function fetchNewerPage(
  sessionId: string,
  featureId: number,
  sessionDbId: number,
  afterId: number,
  untilId: number | null,
): Promise<HistoryPage> {
  const data = await fetchSessionAgentState(sessionId, featureId, {
    session: sessionDbId,
    after: JSON.stringify({ [sessionDbId]: afterId }),
    // A revision cursor past any real one: only the forward page, not the
    // session's recently edited tool calls from elsewhere in history.
    after_revisions: JSON.stringify({ [sessionDbId]: Number.MAX_SAFE_INTEGER }),
    ...(untilId === null ? {} : { until: JSON.stringify({ [sessionDbId]: untilId }) }),
  });
  const session = data.sessions.find((s) => s.sessionDbId === sessionDbId);
  if (!session) throw new HistoryReadError("missing");
  const exhausted = untilId === null ? Infinity : untilId - 1;
  return {
    blocks: serverBlocksToAgentBlocks(session.blocks),
    from: afterId + 1,
    to: session.hasMoreIncrementalMessages ? session.maxMessageId : exhausted,
  };
}

interface ResyncPageRequest {
  /** The ws session: its machine holds the history (`fetchSessionAgentState`). */
  sessionId: string;
  featureId: number;
  sessionDbId: number;
  fetchCursor: number;
  revisionCursor: number;
  fullSnapshot: boolean;
}

export interface DrainedResyncPages {
  blocks: AgentBlockData[];
  toolCallUpdates: Record<string, string | null>;
  truncatedToolCallUpdateIds: Set<string>;
  /** The todo list as last reported; null when no page reported one. */
  todos: unknown[] | null;
  messageCursor: number;
  revisionCursor: number;
  complete: boolean;
  stalled: boolean;
  settled: boolean;
}

export async function drainResyncPages(
  request: ResyncPageRequest,
): Promise<DrainedResyncPages | null> {
  let messageCursor = request.fetchCursor;
  let revisionCursor = request.revisionCursor;
  let blocks: AgentBlockData[] = [];
  const toolCallUpdates: Record<string, string | null> = {};
  const truncatedToolCallUpdateIds = new Set<string>();
  let todos: unknown[] | null = null;
  let firstPage = true;
  let settled = true;
  let stalled = false;
  let incremental = true;

  while (true) {
    const data =
      firstPage && request.fullSnapshot
        ? await fetchSessionAgentState(request.sessionId, request.featureId, {
            session: request.sessionDbId,
          })
        : await fetchSessionAgentState(request.sessionId, request.featureId, {
            session: request.sessionDbId,
            after: JSON.stringify({ [request.sessionDbId]: messageCursor }),
            after_revisions: JSON.stringify({ [request.sessionDbId]: revisionCursor }),
          });
    const serverSession = data?.sessions?.find(
      (candidate) => candidate.sessionDbId === request.sessionDbId,
    );
    if (!serverSession) return null;
    settled &&= ["idle", "completed", "error"].includes(serverSession.status);
    incremental &&= serverSession.isIncremental === true;
    todos = serverSession.todos ?? todos;
    firstPage = false;

    blocks = mergeCanonicalBlocks(
      blocks,
      serverBlocksToAgentBlocks(serverSession.blocks),
      true, // Database pages are merged in submission order before applying the live policy.
    );
    const pageTruncatedIds = new Set(serverSession.truncatedToolCallUpdateIds ?? []);
    for (const [id, content] of Object.entries(serverSession.toolCallUpdates ?? {})) {
      toolCallUpdates[id] = content;
      if (pageTruncatedIds.has(id)) truncatedToolCallUpdateIds.add(id);
      else truncatedToolCallUpdateIds.delete(id);
    }

    const nextMessageCursor = Math.max(messageCursor, serverSession.maxMessageId ?? messageCursor);
    const nextRevisionCursor = Math.max(
      revisionCursor,
      serverSession.maxContentRevision ?? revisionCursor,
    );
    const continueMessages =
      serverSession.hasMoreIncrementalMessages && nextMessageCursor > messageCursor;
    const continueRevisions =
      serverSession.hasMoreContentRevisions && nextRevisionCursor > revisionCursor;
    messageCursor = nextMessageCursor;
    revisionCursor = nextRevisionCursor;
    if (!continueMessages && !continueRevisions) {
      stalled = !!(
        serverSession.hasMoreIncrementalMessages || serverSession.hasMoreContentRevisions
      );
      break;
    }
  }

  return {
    blocks,
    toolCallUpdates,
    truncatedToolCallUpdateIds,
    todos,
    messageCursor,
    revisionCursor,
    complete: incremental && !stalled,
    stalled,
    settled,
  };
}
