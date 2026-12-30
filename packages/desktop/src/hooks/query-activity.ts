import { useCallback, useSyncExternalStore } from "react";
import {
  hashKey,
  notifyManager,
  useQueryClient,
  type MutationFilters,
  type QueryKey,
} from "@tanstack/react-query";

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

/**
 * Whether a mutation matching `filters` is pending.
 *
 * Use it instead of `useIsMutating`, which reads the mutation cache again at
 * every one of its events. A component calling `useMutation` with inline
 * options emits one (`observerOptionsUpdated`) each time it renders: opening a
 * conversation emitted about 480, each waking every subscriber of every mounted
 * workspace. A mutation can only become pending, settle or leave through the
 * three events followed here.
 */
export function useMutationPending(filters: Omit<MutationFilters, "status">): boolean {
  const cache = useQueryClient().getMutationCache();
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      // Batched like TanStack's own hooks: a cache event can fire mid-render.
      const notify = notifyManager.batchCalls(onChange);
      return cache.subscribe(({ type }) => {
        if (type === "added" || type === "updated" || type === "removed") notify();
      });
    },
    [cache],
  );
  const getSnapshot = (): boolean =>
    cache.find({ exact: false, ...filters, status: "pending" }) !== undefined;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Whether a write of this kind (variables `{ id }`) to this conversation waits for the backend. */
export function useFeatureWritePending(
  mutationKey: readonly unknown[],
  featureId: number,
): boolean {
  return useMutationPending({
    mutationKey,
    predicate: ({ state: { variables } }) =>
      typeof variables === "object" &&
      variables !== null &&
      "id" in variables &&
      variables.id === featureId,
  });
}
