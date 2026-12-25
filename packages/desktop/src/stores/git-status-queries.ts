import type { QueryClient } from "@tanstack/react-query";

const STATS_PREFIX = "/api/git/stats";

export const GIT_CONTENT_INVALIDATION_PREFIXES = [
  "/api/git/changed-files",
  "/api/git/diff",
  "/api/git/file-diff",
  "/api/git/file-blob-shas",
  STATS_PREFIX,
  "/api/git/stashes",
  "/api/git/uncommitted-files",
  "/api/git/has-uncommitted-changes",
] as const;

// The graph reads every loaded page. Refresh it when history moves.
export const GIT_HISTORY_INVALIDATION_PREFIXES = [
  "/api/git/commit-log",
  "/api/git/commit-graph",
] as const;

export const GIT_STATUS_INVALIDATION_PREFIXES = [
  ...GIT_CONTENT_INVALIDATION_PREFIXES,
  ...GIT_HISTORY_INVALIDATION_PREFIXES,
] as const;

/** What depends on the checkout itself, its line counts aside. */
const CHECKOUT_PREFIXES: readonly string[] = [
  ...GIT_STATUS_INVALIDATION_PREFIXES.filter((prefix) => prefix !== STATS_PREFIX),
  "/api/git/file-content",
  "/api/git/path-prefix",
];

export function queryParamsMatchFeature(params: unknown, featureId: number): boolean {
  return (
    params != null &&
    typeof params === "object" &&
    "feature_id" in params &&
    params.feature_id === featureId
  );
}

export function gitQueryFilter(featureId: number, prefixes: readonly string[]) {
  return {
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      const [url, params] = queryKey;
      return (
        typeof url === "string" &&
        prefixes.some((prefix) => url.startsWith(prefix)) &&
        queryParamsMatchFeature(params, featureId)
      );
    },
  };
}

/** Drops everything read of a checkout that was replaced or is gone. */
export function clearGitCheckoutQueries(queryClient: QueryClient, featureId: number): void {
  queryClient.removeQueries(gitQueryFilter(featureId, [...CHECKOUT_PREFIXES, STATS_PREFIX]));
}

/**
 * On the first answer of an opened conversation's checkout: the data read
 * before cannot seed its view or retire review comments. Its line counts are
 * only drawn, so the last ones stay on screen until they are read again.
 */
export function renewGitCheckoutQueries(queryClient: QueryClient, featureId: number): void {
  queryClient.removeQueries(gitQueryFilter(featureId, CHECKOUT_PREFIXES));
  void queryClient.invalidateQueries(gitQueryFilter(featureId, [STATS_PREFIX]));
}
