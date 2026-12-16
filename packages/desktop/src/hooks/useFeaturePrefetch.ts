import { useQueryClient } from "@tanstack/react-query";
import { getGetBranchQueryOptions, getGetStatsQueryOptions } from "@/api/generated";
import { useDebouncedCallback, type DebouncedCallback } from "@/hooks/useDebouncedCallback";
import { preloadConversation } from "@/lib/conversation-preload";

/**
 * How long the pointer rests on a row before its conversation is fetched.
 * Shorter than a deliberate hover, longer than a row takes to cross in a
 * cursor sweep down the sidebar.
 */
const PREFETCH_DWELL_MS = 60;

/**
 * Debounced prefetch of what opening a feature row needs: the conversation's
 * first page and layout (`preloadConversation`, the snapshot its workspace
 * opens on), the git branch (per project) and the git stats. Wire onto
 * `onMouseEnter` and `onFocus` so keyboard users get the same warm start (per
 * `keyboard-shortcuts.md`), and its `cancel` onto `onMouseLeave` and `onBlur`.
 *
 * Each row has its own dwell: cancelling it when the pointer leaves is what
 * stops a fast cursor sweep across the sidebar from firing one request per row
 * crossed; a single prefetch lands once the user pauses on a row.
 */
export function useFeaturePrefetch(
  featureId: number | undefined,
  projectId: number | undefined,
): DebouncedCallback<[]> {
  const queryClient = useQueryClient();

  return useDebouncedCallback(() => {
    if (featureId == null) return;
    preloadConversation(featureId);
    if (projectId == null) return;
    const branch = getGetBranchQueryOptions({ project_id: projectId });
    void queryClient.prefetchQuery(branch).then(() => {
      const current = queryClient.getQueryState(branch.queryKey);
      if (current?.status !== "success" || !current.data?.has_git) return;
      return queryClient.prefetchQuery(
        getGetStatsQueryOptions({ feature_id: featureId, mode: "worktree" }),
      );
    });
  }, PREFETCH_DWELL_MS);
}
