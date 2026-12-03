import { useCallback, useSyncExternalStore } from "react";
import { hashKey, notifyManager, useQueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Whether the query cached under exactly `queryKey` is fetching. `enabled`
 * false answers false without following the cache.
 *
 * Use it instead of `useIsFetching({ queryKey, exact: true })`, which walks the
 * whole query cache and hashes the key again for every cached query, at every
 * cache event. Conversations stay mounted while hidden and one streaming agent
 * causes hundreds of cache events a second, so that froze the app.
 *
 * It reads the cache rather than observing the query: an observer would replace
 * the query's own options (its `queryFn` included).
 */
export function useIsQueryFetching(queryKey: QueryKey, enabled = true): boolean {
  const cache = useQueryClient().getQueryCache();
  const hash = hashKey(queryKey);
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      if (!enabled) return () => {};
      // Batched like TanStack's own hooks: a cache event can fire mid-render.
      const notify = notifyManager.batchCalls(onChange);
      return cache.subscribe((event) => {
        if (event.query.queryHash === hash) notify();
      });
    },
    [cache, enabled, hash],
  );
  const getSnapshot = (): boolean => enabled && cache.get(hash)?.state.fetchStatus === "fetching";
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
