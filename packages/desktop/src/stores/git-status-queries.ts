import type { QueryClient } from "@tanstack/react-query";

export const GIT_CONTENT_INVALIDATION_PREFIXES = [
  "/api/git/changed-files",
  "/api/git/diff",
  "/api/git/file-diff",
  "/api/git/file-blob-shas",
  "/api/git/stats",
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

/** Old checkout data cannot seed the recovered view or retire review comments. */
export function clearGitCheckoutQueries(queryClient: QueryClient, featureId: number): void {
  queryClient.removeQueries(
    gitQueryFilter(featureId, [
      ...GIT_STATUS_INVALIDATION_PREFIXES,
      "/api/git/file-content",
      "/api/git/path-prefix",
    ]),
  );
}
