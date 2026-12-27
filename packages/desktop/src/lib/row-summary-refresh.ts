import { getGetFeatureRowSummaryQueryKey, getGetFeatureRowDetailsQueryKey } from "@/api/generated";
import { createLeadingSettleCoalescer } from "@/lib/coalesceInvalidation";
import { queryClient } from "@/lib/queryClient";
import { isRemoteSessionId } from "@/stores/ws-session-targets";

/** Features whose todo list changed since the last flush. */
let changedFeatures = new Set<number>();

/**
 * An agent can write a dozen tasks in a row, and each new invalidation cancels
 * the read in flight and issues it again: the first one runs at once, the rest
 * of the burst folds into one.
 */
const coalescer = createLeadingSettleCoalescer(() => {
  const features = changedFeatures;
  changedFeatures = new Set();
  for (const featureId of features) {
    void queryClient.invalidateQueries({ queryKey: getGetFeatureRowSummaryQueryKey(featureId) });
    // The list itself, while its details show.
    void queryClient.invalidateQueries({ queryKey: getGetFeatureRowDetailsQueryKey(featureId) });
  }
}, 250);

/**
 * The sidebar row counts the same todos as the conversation's composer: read
 * its summary again when that list changes, so both show the same count
 * without waiting for the row's own poll. Another machine's row keeps its pace:
 * each request there counts against this device's rate limit on it.
 */
export function refreshRowSummary(sessionId: string, featureId: number | null): void {
  if (featureId === null || isRemoteSessionId(sessionId)) return;
  changedFeatures.add(featureId);
  coalescer.trigger();
}

/** Test-only: drop the open settle window so cases don't inherit each other's. */
export function resetRowSummaryRefreshForTest(): void {
  changedFeatures = new Set();
  coalescer.reset();
}
