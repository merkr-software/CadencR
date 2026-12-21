import type { Query, QueryClient, QueryCacheNotifyEvent } from "@tanstack/react-query";
import { persistQueryClientSave, type Persister } from "@tanstack/react-query-persist-client";
import { isPersistedQueryKey, shouldDehydrateQuery } from "./persistedQueries";
import { scheduleIdleAfter } from "./schedule-idle";

/** How long changes to persisted queries gather before one write. */
export const PERSIST_DELAY_MS = 1_000;
/** How long that write may then wait for an idle main thread. */
const PERSIST_IDLE_TIMEOUT_MS = 1_000;

/** Whether `event` can change what a write would contain. */
function changesPersistedState(event: QueryCacheNotifyEvent): boolean {
  if (event.type === "updated") {
    // A fetch that starts, pauses or fails once leaves the saved data as it was;
    // so does an invalidation, which a restore applies to every query anyway.
    const { type } = event.action;
    if (type !== "success" && type !== "setState" && type !== "error") return false;
  } else if (event.type !== "added" && event.type !== "removed") {
    return false;
  }
  return isPersistedQueryKey((event.query as Query).queryKey);
}

/**
 * Saves the persisted queries (`persistedQueries.ts`) a moment after one of
 * them changes, at idle time.
 *
 * TanStack's `persistQueryClientSubscribe` builds the whole snapshot, a walk of
 * the query cache testing every key, synchronously at every event of either
 * cache, and only then throttles the write. Opening a conversation emits
 * hundreds of events while it mounts, so the walks ran before the prompt could
 * take a key. Here an event costs one key test, and none while a save waits.
 */
export function subscribePersistedQueries(client: QueryClient, persister: Persister): () => void {
  let cancelSave: (() => void) | null = null;
  const save = (): void => {
    cancelSave = null;
    // Not caught: a failure reaches the renderer's global error report.
    void persistQueryClientSave({
      queryClient: client,
      persister,
      dehydrateOptions: { shouldDehydrateQuery },
    });
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (cancelSave !== null || !changesPersistedState(event)) return;
    cancelSave = scheduleIdleAfter(PERSIST_DELAY_MS, save, { timeout: PERSIST_IDLE_TIMEOUT_MS });
  });
  return () => {
    unsubscribe();
    cancelSave?.();
    cancelSave = null;
  };
}
