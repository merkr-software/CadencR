import type { AgentBlockData } from "@/types/agent-block";
import type { HistoryGap } from "@/types/agent-stream";
import { blockMessageDbId, messageDbId } from "./ws-message-identity";

export type { HistoryGap };

/** Which side of a gap a fill loads from, toward the reader. */
export type HistoryGapFillDirection =
  /** The messages just above `beforeId`, newest first (`before` paging). */
  | "older"
  /** The messages just below `afterId`, oldest first (`after` paging). */
  | "newer";

/** No gap: one shared empty list, so an unchanged value keeps its identity. */
export const NO_HISTORY_GAPS: HistoryGap[] = [];

let nextGapId = 0;

function newGapId(): string {
  nextGapId += 1;
  return `history-gap-${nextGapId}`;
}

/** No integer id strictly between the bounds: nothing can be missing. */
function isEmptyGap(afterId: number | null, beforeId: number): boolean {
  return afterId !== null && beforeId - afterId <= 1;
}

/**
 * The gaps left once every message with `from <= id <= to` is loaded. Open
 * bounds (`-Infinity`, `Infinity`) say the range runs to the start or the end
 * of the session. A gap the range cuts in two keeps its id on the older part.
 * Gaps stay in database order; when none changes, `gaps` itself comes back,
 * so an update that closes nothing re-renders nothing.
 */
export function markHistoryLoaded(gaps: HistoryGap[], from: number, to: number): HistoryGap[] {
  if (gaps.length === 0 || from > to) return gaps;
  let changed = false;
  const next: HistoryGap[] = [];
  for (const gap of gaps) {
    const after = gap.afterId ?? -Infinity;
    if (to <= after || from >= gap.beforeId) {
      next.push(gap);
      continue;
    }
    changed = true;
    const older =
      from > after && !isEmptyGap(gap.afterId, from) ? { ...gap, beforeId: from } : null;
    const newer = to < gap.beforeId && !isEmptyGap(to, gap.beforeId) ? to : null;
    if (older) next.push(older);
    if (newer !== null) {
      next.push({ id: older ? newGapId() : gap.id, afterId: newer, beforeId: gap.beforeId });
    }
  }
  return changed ? (next.length === 0 ? NO_HISTORY_GAPS : next) : gaps;
}

/**
 * {@link markHistoryLoaded} for a page covering `from..to`, plus the rows the
 * server ships outside it (the session's first prompt ahead of the latest
 * page, the tool call a page's result belongs to): each is an island of its
 * own, its neighbours unknown, so the gap around it splits and it renders
 * between two gap rows instead of beside rows it does not follow.
 */
export function markPageLoaded(
  gaps: HistoryGap[],
  blocks: readonly AgentBlockData[],
  from: number,
  to: number,
): HistoryGap[] {
  if (gaps.length === 0) return gaps;
  let next = markHistoryLoaded(gaps, from, to);
  if (next.length === 0) return next;
  for (const block of blocks) {
    const id = blockMessageDbId(block);
    if (id !== null && (id < from || id > to)) {
      next = markHistoryLoaded(next, id, id);
      if (next.length === 0) return next;
    }
  }
  return next;
}

/** What a history snapshot (the latest page of a session) says is loaded. */
export interface HistorySnapshot {
  blocks: readonly AgentBlockData[];
  hasMore: boolean;
  oldestMessageId: number | null;
  maxMessageId?: number | null;
}

/**
 * The gaps of a transcript hydrated from a snapshot: the latest page starts at
 * `oldestMessageId`, and everything before it is a gap, but for the rows
 * shipped ahead of the page (see {@link markPageLoaded}).
 */
export function snapshotHistoryGaps({
  blocks,
  hasMore,
  oldestMessageId,
}: HistorySnapshot): HistoryGap[] {
  if (!hasMore || oldestMessageId === null) return NO_HISTORY_GAPS;
  const unloaded: HistoryGap[] = [{ id: newGapId(), afterId: null, beforeId: oldestMessageId }];
  return markPageLoaded(unloaded, blocks, oldestMessageId, Infinity);
}

function maxBlockTreeMessageDbId(
  blocks: readonly AgentBlockData[],
  max: number | null,
): number | null {
  for (const block of blocks) {
    const id = blockMessageDbId(block);
    if (id !== null && (max === null || id > max)) max = id;
    if (block.childBlocks?.length) max = maxBlockTreeMessageDbId(block.childBlocks, max);
  }
  return max;
}

/**
 * Highest positive persisted database message id loaded across `blocks`
 * (including nested `childBlocks`) and `lastAppliedMessageId`.
 */
export function maxLoadedMessageDbId(
  blocks: readonly AgentBlockData[],
  lastAppliedMessageId: number | null,
): number | null {
  return maxBlockTreeMessageDbId(blocks, messageDbId(lastAppliedMessageId) ?? null);
}

/**
 * Reconciles `existingGaps` (covering up through `existingTailId`) with an
 * incoming persisted snapshot (newer, overlapping, or stale older). Preserves
 * existing gap ids where possible, closes only ranges covered by the snapshot,
 * and opens an internal gap when a newer page starts past the already-covered
 * tail so unseen messages in between remain loadable.
 */
export function mergeSnapshotHistoryGaps(
  existingGaps: HistoryGap[],
  existingTailId: number | null,
  snapshot: HistorySnapshot,
): HistoryGap[] {
  let coveredTail = messageDbId(existingTailId) ?? null;
  for (const gap of existingGaps) {
    if (coveredTail === null || gap.beforeId > coveredTail) coveredTail = gap.beforeId;
  }
  if (coveredTail === null) return snapshotHistoryGaps(snapshot);

  const blockMax = maxLoadedMessageDbId(snapshot.blocks, snapshot.maxMessageId ?? null);
  const effectiveMax = blockMax ?? (snapshot.maxMessageId != null ? snapshot.maxMessageId : null);
  const pageEnd = effectiveMax !== null && effectiveMax < coveredTail ? effectiveMax : Infinity;

  if (!snapshot.hasMore) {
    if (effectiveMax === null) return existingGaps;
    if (pageEnd === Infinity) return NO_HISTORY_GAPS;
    return markPageLoaded(existingGaps, snapshot.blocks, -Infinity, pageEnd);
  }
  if (snapshot.oldestMessageId === null) return existingGaps;

  const withBridge = !isEmptyGap(coveredTail, snapshot.oldestMessageId)
    ? [
        ...existingGaps,
        { id: newGapId(), afterId: coveredTail, beforeId: snapshot.oldestMessageId },
      ]
    : existingGaps;
  if (withBridge.length === 0) return withBridge;
  if (effectiveMax === null) return withBridge;
  return markPageLoaded(withBridge, snapshot.blocks, snapshot.oldestMessageId, pageEnd);
}
