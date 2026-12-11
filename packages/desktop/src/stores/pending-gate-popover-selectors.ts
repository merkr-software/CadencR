import { usePendingGatePopoverStore } from "@/stores/pending-gate-popover-store";
import { useRemotePendingGates, type RemotePendingGate } from "@/stores/remote-pending-gates";
import { pendingRequestIdIn } from "@/stores/session-status-selectors";
import {
  useSessionStatusStore,
  type SessionStatusEntry,
  type SessionStatusState,
} from "@/stores/session-status-store";

/**
 * Among the sessions awaiting the user (and `accept`ed, when given), the
 * entry whose pending status event is most recent (`seq`, then `sessionId`
 * as tiebreak).
 */
function mostRecentPendingEntry(
  bySession: SessionStatusState["bySession"],
  accept?: (entry: SessionStatusEntry) => boolean,
): SessionStatusEntry | null {
  let best: SessionStatusEntry | null = null;
  let bestSessionId = -1;
  for (const [idKey, entry] of Object.entries(bySession)) {
    if (entry.status !== "question" || (accept && !accept(entry))) continue;
    const sessionId = Number(idKey);
    const bestSeq = best?.seq ?? -1;
    if (entry.seq > bestSeq || (entry.seq === bestSeq && sessionId > bestSessionId)) {
      best = entry;
      bestSessionId = sessionId;
    }
  }
  return best;
}

/** The feature of `mostRecentPendingEntry`. */
export function mostRecentPendingFeatureId(
  bySession: SessionStatusState["bySession"],
  accept?: (entry: SessionStatusEntry) => boolean,
): number | null {
  return mostRecentPendingEntry(bySession, accept)?.featureId ?? null;
}

interface PendingRowFilter {
  /** Requests that don't count (plans). Already left out of `remote`. */
  skipRequestIds?: ReadonlySet<string>;
  /** Rows that count, by id (a local feature id or a remote row's handle). */
  accept?: (featureId: number) => boolean;
}

/**
 * This machine's newest request against the other machines' newest
 * (`remote`, newest first): the later gate by its opening time. A local gate
 * with no opening time keeps the lead, as before other machines' rows.
 */
export function newestPendingRow(
  bySession: SessionStatusState["bySession"],
  remote: readonly RemotePendingGate[],
  { skipRequestIds, accept }: PendingRowFilter = {},
): number | null {
  const local = mostRecentPendingEntry(
    bySession,
    (entry) =>
      !(entry.requestId && skipRequestIds?.has(entry.requestId)) &&
      (!accept || accept(entry.featureId)),
  );
  const other = remote.find((gate) => !accept || accept(gate.rowId));
  if (!other) return local?.featureId ?? null;
  if (!local) return other.rowId;
  const localSince = local.waitingSinceMs;
  return localSince != null && other.waitingSinceMs > localSince ? other.rowId : local.featureId;
}

const NO_REMOTE_GATES: readonly RemotePendingGate[] = [];

/**
 * The conversation whose newest request a quick reply can answer (plans
 * aside), this machine's or another's (its row's handle, `remoteRowId`).
 * `remote: false` leaves other machines out, for a surface that never shows
 * their rows (the rail, For me): a newer request there must not keep this
 * machine's from opening.
 */
export function useNewestQuickReplyFeatureId({ remote = true } = {}): number | null {
  const planRequestIds = usePendingGatePopoverStore((s) => s.planRequestIds);
  const remoteGates = useRemotePendingGates();
  const candidates = remote ? remoteGates : NO_REMOTE_GATES;
  return useSessionStatusStore((s) =>
    newestPendingRow(s.bySession, candidates, { skipRequestIds: planRequestIds }),
  );
}

/** Live pending `request_id` for a feature, if any session is in `question`. */
export function useFeaturePendingRequestId(featureId: number | null): string | null {
  return useSessionStatusStore((s) =>
    featureId === null ? null : pendingRequestIdIn(s.bySession, featureId),
  );
}
